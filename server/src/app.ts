import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { ApiKeyStatus, CreateGameRequest, GameDetail, HumanActionRequest, ServerInfo } from '@gb/shared';
import { canSee, GAME_ENDINGS, modelFacts } from '@gb/shared';
import { MOCK_STRATEGIES } from './agents/mock.js';
import type { OpenRouterKey } from './apiKey.js';
import { AdminAuth } from './auth.js';
import { clientIp, RequestLimiter, type LimitOptions } from './limits.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { GameManager, HttpError, type StreamMessage } from './games/manager.js';
import type { ModelCatalog } from './models.js';
import { withGamePreview } from './preview.js';

export interface AppDeps {
  cfg: Config;
  db: Db;
  manager: GameManager;
  catalog: ModelCatalog;
  openRouterKey: OpenRouterKey;
  logger?: boolean | object;
  /** Request and stream caps (tests use small ones). */
  limits?: LimitOptions;
}

/**
 * Browser-side defences. The page loads only its own script (no inline code),
 * so script-src can be strict; styles allow inline for React's style attributes,
 * plus Google Fonts. The natural voices compile WebAssembly (served from here) and
 * download their model from Hugging Face, whose files come from its *.hf.co CDN.
 */
const SECURITY_HEADERS = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self' https://huggingface.co https://*.hf.co",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  // The microphone is for speaking instead of typing, on this site's own pages only.
  'permissions-policy': 'camera=(), microphone=(self), geolocation=(), payment=()',
};

const HEARTBEAT_MS = 15_000;

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { cfg, db, manager, catalog, openRouterKey } = deps;
  const app = Fastify({
    logger: deps.logger ?? {
      serializers: {
        // Player tokens ride in the query string for SSE; keep them out of the logs.
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          url: req.url.replace(/([?&]token=)[^&]+/, '$1[redacted]'),
        }),
      },
    },
    trustProxy: true,
  });

  app.setErrorHandler((err: unknown, _req, reply) => {
    const status = err instanceof HttpError ? err.statusCode : ((err as { statusCode?: number }).statusCode ?? 500);
    // Our own HttpErrors are written for the visitor (such as OpenRouter being down); any other 500 is a bug.
    const expose = err instanceof HttpError || status < 500;
    if (!expose) app.log.error(err);
    const message = err instanceof Error ? err.message : String(err);
    void reply.status(status).send({ error: expose ? message : 'Internal server error' });
  });

  // Behind Cloudflare, send plain-http visitors to https so the login never travels
  // unencrypted, and tell browsers to stick to https from then on.
  const httpsBase = cfg.publicUrl.startsWith('https://') ? cfg.publicUrl.replace(/\/+$/, '') : null;
  app.addHook('onRequest', async (req, reply) => {
    if (httpsBase && /"scheme":"http"/.test(String(req.headers['cf-visitor'] ?? ''))) {
      return reply.redirect(`${httpsBase}${req.url}`, 301);
    }
  });
  app.addHook('onSend', async (req, reply) => {
    if (/"scheme":"https"/.test(String(req.headers['cf-visitor'] ?? ''))) {
      void reply.header('strict-transport-security', 'max-age=31536000');
    }
    void reply.headers(SECURITY_HEADERS);
  });

  // One busy or hostile client shouldn't be able to swamp a small server.
  const limiter = new RequestLimiter(deps.limits);
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/') && !limiter.allow(clientIp(req))) {
      return reply.status(429).header('retry-after', '60').send({ error: 'Too many requests. Try again in a minute.' });
    }
  });

  const auth = new AdminAuth(cfg.adminPassword);
  const requireAdmin = (req: FastifyRequest) => {
    if (!auth.isLoggedIn(req)) throw new HttpError(401, 'Log in to do that.');
  };

  const tokenOf = (req: FastifyRequest) => {
    const header = req.headers['x-player-token'];
    const query = (req.query as { token?: string }).token;
    return (typeof header === 'string' ? header : query) || undefined;
  };

  app.get('/healthz', async () => ({ ok: true }));

  app.get('/api/info', async (): Promise<ServerInfo> => ({
    hasOpenRouterKey: openRouterKey.client !== null,
    requiresAdmin: Boolean(cfg.adminPassword),
    maxConcurrentGames: cfg.maxConcurrentGames,
    runningGames: manager.runningCount,
    mockStrategies: MOCK_STRATEGIES,
  }));

  app.get('/api/session', async (req) => {
    const loggedIn = auth.isLoggedIn(req);
    // Someone who can start games is here: get the free models checked before they ask.
    if (loggedIn && auth.required) void catalog.checkFree();
    return { required: auth.required, loggedIn };
  });

  app.post('/api/login', async (req, reply) => {
    const result = auth.login(req, (req.body as { password?: unknown } | undefined)?.password);
    // Every login and every failed guess gets its own line, so attempts are easy to find
    // in the logs (search for "Admin login"). Never the password itself.
    const who = {
      ip: clientIp(req),
      country: req.headers['cf-ipcountry'],
      userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200),
    };
    if (result.ok) {
      req.log.info(who, 'Admin login: signed in');
      void catalog.checkFree();
      return reply.header('set-cookie', result.cookie).send({ ok: true });
    }
    req.log.warn({ ...who, status: result.status }, result.status === 429 ? 'Admin login: refused, locked out' : 'Admin login: wrong password');
    if (result.started === 'ip-lock') req.log.warn(who, 'Admin login: too many wrong passwords, this address is locked out for 15 minutes');
    if (result.started === 'site-lock') req.log.error(who, 'Admin login: too many wrong passwords site-wide, all logins paused for 30 minutes');
    // Slow down guessing scripts a little more.
    await new Promise((r) => setTimeout(r, 400));
    if (result.retryAfterSec) void reply.header('retry-after', String(result.retryAfterSec));
    return reply.status(result.status).send({ error: result.error });
  });

  app.post('/api/logout', async (req, reply) => reply.header('set-cookie', auth.logoutCookie(req)).send({ ok: true }));

  // Each model's average time per move from games played here, worked out at most every ten minutes.
  let moveTimes: { at: number; seconds: Map<string, number> } | null = null;
  app.get('/api/models', async () => {
    if (!moveTimes || Date.now() - moveTimes.at > 10 * 60_000) moveTimes = { at: Date.now(), seconds: db.moveSeconds() };
    const seconds = moveTimes.seconds;
    return (await catalog.list()).map((m) => (seconds.has(m.id) ? { ...m, moveSeconds: seconds.get(m.id)! } : m));
  });

  // Admin only: checking models spends requests from the daily free-model allowance.
  app.get('/api/models/free', async (req) => {
    requireAdmin(req);
    return catalog.workingFree();
  });

  app.get('/api/games', async (req) => {
    const q = req.query as { limit?: string; offset?: string; who?: unknown; ending?: unknown };
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 30));
    const offset = Math.max(0, Number(q.offset) || 0);
    const ending = GAME_ENDINGS.find((e) => e === q.ending);
    return db.listGames(limit, offset, {
      ...(typeof q.who === 'string' ? { who: q.who.slice(0, 100) } : {}),
      ...(ending ? { ending } : {}),
    });
  });

  app.post('/api/games', async (req, reply) => {
    requireAdmin(req);
    const body = (req.body ?? {}) as CreateGameRequest;
    const created = manager.createGame(body);
    return reply.status(201).send(created);
  });

  app.get('/api/games/:id', async (req): Promise<GameDetail> => {
    const { id } = req.params as { id: string };
    const game = db.getGame(id);
    if (!game) throw new HttpError(404, 'Game not found.');
    const viewer = manager.viewerFor(id, tokenOf(req));
    const events = db.events(id).filter((e) => canSee(e, viewer));
    return { ...game, events, viewer };
  });

  app.get('/api/games/:id/stream', (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { after?: string };
    const lastEventId = Number(req.headers['last-event-id']);
    const after = Number.isFinite(lastEventId) ? lastEventId : Number(q.after ?? -1);
    const viewer = manager.viewerFor(id, tokenOf(req));
    const release = limiter.openStream(clientIp(req));
    if (!release) {
      return reply.status(429).header('retry-after', '60').send({ error: 'Too many live streams open. Close some tabs and try again.' });
    }

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const write = (msg: StreamMessage) => {
      if (msg.kind === 'event') {
        res.write(`id: ${msg.event.seq}\nevent: game\ndata: ${JSON.stringify(msg.event)}\n\n`);
      } else if (msg.kind === 'status') {
        res.write(`event: status\ndata: ${JSON.stringify(msg.status)}\n\n`);
      } else {
        res.write(`event: end\ndata: ${JSON.stringify({ status: msg.status })}\n\n`);
      }
    };

    let unsubscribe: (() => void) | null = null;
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe?.();
      release();
    };
    req.raw.on('close', cleanup);

    unsubscribe = manager.subscribe(id, Number.isFinite(after) ? after : -1, {
      viewer,
      send: (msg) => {
        write(msg);
        if (msg.kind === 'end') {
          cleanup();
          res.end();
        }
      },
    });
    if (!unsubscribe) {
      // Not running (finished, or from before a restart): send what's stored and close.
      const game = db.getGame(id);
      if (!game) {
        res.write(`event: error\ndata: ${JSON.stringify({ error: 'Game not found.' })}\n\n`);
      } else {
        for (const event of db.events(id)) {
          if (event.seq > after && canSee(event, viewer)) write({ kind: 'event', event });
        }
        write({ kind: 'end', status: game.status });
      }
      cleanup();
      res.end();
    }
  });

  app.post('/api/games/:id/action', async (req, reply) => {
    const { id } = req.params as { id: string };
    const token = tokenOf(req);
    if (!token) throw new HttpError(401, 'Missing player token.');
    const body = (req.body ?? {}) as Partial<HumanActionRequest>;
    if (typeof body.requestId !== 'string') throw new HttpError(400, 'requestId is required.');
    const result = manager.submitHumanAction(id, token, body.requestId, body.response);
    if (!result.ok) return reply.status(result.status).send({ error: result.error });
    return { ok: true };
  });

  app.post('/api/games/:id/chat', async (req, reply) => {
    const { id } = req.params as { id: string };
    const token = tokenOf(req);
    if (!token) throw new HttpError(401, 'Missing player token.');
    const body = (req.body ?? {}) as { text?: unknown; to?: unknown };
    const result = manager.postChat(id, token, body.text, body.to);
    if (!result.ok) return reply.status(result.status).send({ error: result.error });
    return { ok: true };
  });

  app.post('/api/games/:id/chat/done', async (req, reply) => {
    const { id } = req.params as { id: string };
    const token = tokenOf(req);
    if (!token) throw new HttpError(401, 'Missing player token.');
    const result = manager.doneTalking(id, token);
    if (!result.ok) return reply.status(result.status).send({ error: result.error });
    return { ok: true };
  });

  app.post('/api/games/:id/continue', async (req, reply) => {
    const { id } = req.params as { id: string };
    const token = tokenOf(req);
    if (!token) throw new HttpError(401, 'Missing player token.');
    const result = manager.continueReading(id, token);
    if (!result.ok) return reply.status(result.status).send({ error: result.error });
    return { ok: true };
  });

  app.post('/api/games/:id/abort', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    if (!manager.abort(id)) throw new HttpError(404, 'That game is not running.');
    return { ok: true };
  });

  app.delete('/api/games/:id', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    if (manager.isRunning(id)) throw new HttpError(409, 'Stop the game before deleting it.');
    if (!db.deleteGame(id)) throw new HttpError(404, 'Game not found.');
    return { ok: true };
  });

  // Settings (admin only). Only whether a key is set, where from and its last 4 characters ever come back.
  app.get('/api/settings/openrouter-key', async (req): Promise<ApiKeyStatus> => {
    requireAdmin(req);
    return openRouterKey.status();
  });

  app.put('/api/settings/openrouter-key', async (req): Promise<ApiKeyStatus> => {
    requireAdmin(req);
    return openRouterKey.save((req.body as { key?: unknown } | undefined)?.key);
  });

  app.delete('/api/settings/openrouter-key', async (req): Promise<ApiKeyStatus> => {
    requireAdmin(req);
    return openRouterKey.remove();
  });

  app.get('/api/leaderboard', async (req) => {
    const q = req.query as { includeUnranked?: string; includeHumans?: string };
    const board = db.leaderboard({
      includeUnranked: q.includeUnranked === '1' || q.includeUnranked === 'true',
      // Humans are left out unless asked for: the leaderboard is about the models.
      includeHumans: q.includeHumans === '1' || q.includeHumans === 'true',
    });
    // Who made each model, where, and how open and how new it is, for grouping on the page.
    const listed = await catalog.byId();
    for (const row of board.rows) {
      if (row.kind === 'ai') row.facts = modelFacts(row.key, listed.get(row.key) ?? listed.get(row.key.replace(/:free$/, '')));
    }
    return board;
  });

  await serveWebApp(app, cfg.webDist, cfg.publicUrl, (id) => db.getGame(id));
  return app;
}

async function serveWebApp(
  app: FastifyInstance,
  webDist: string,
  publicUrl: string,
  findGame: Db['getGame'],
): Promise<void> {
  const index = path.join(webDist, 'index.html');
  if (!fs.existsSync(index)) {
    app.log.warn(`No web build at ${webDist}; serving the API only (use the Vite dev server for the UI).`);
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'Not found' }));
    return;
  }
  // Link previews (the og: tags) need full addresses, and those depend on where this copy is hosted.
  const site = publicUrl.replace(/\/+$/, '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const page = fs.readFileSync(index, 'utf8').replaceAll('__PUBLIC_URL__', site);
  await app.register(fastifyStatic, {
    root: webDist,
    wildcard: false,
    // index.html is sent by the handler below, with those addresses filled in.
    globIgnore: ['index.html'],
    setHeaders: (reply, filePath) => {
      reply.header(
        'Cache-Control',
        filePath.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
      );
    },
  });
  // Every page of the app is that one file; unknown API routes and missing assets stay 404.
  app.setNotFoundHandler((req: FastifyRequest, reply: FastifyReply) => {
    const browsing = req.method === 'GET' || req.method === 'HEAD';
    if (!browsing || req.url.startsWith('/api/') || req.url.startsWith('/assets/')) {
      return reply.status(404).send({ error: 'Not found' });
    }
    // A shared link to a game says who's playing.
    const id = /^\/game\/([\w-]+)\/?(?:\?|$)/.exec(req.url)?.[1];
    const game = id ? findGame(id) : undefined;
    return reply
      .header('Cache-Control', 'no-cache')
      .type('text/html; charset=utf-8')
      .send(game ? withGamePreview(page, site, game) : page);
  });
}

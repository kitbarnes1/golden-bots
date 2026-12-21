import type { GameSummary } from '@gb/shared';

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** "A, B, C and D" */
const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/**
 * What a link to a game says when it's shared: who's in it, never how it ended.
 * People who played aren't named, as a preview goes wherever the link does.
 */
export function gamePreview(game: GameSummary): { title: string; description: string } {
  const who = list(game.players.map((p) => (p.kind === 'human' ? 'a human' : (p.modelLabel ?? p.name).replace(/ \(free\)$/, ''))));
  const names = who.charAt(0).toUpperCase() + who.slice(1);
  return {
    title: `${game.status === 'running' ? 'Live now: ' : ''}${names} play Golden Bots`,
    description:
      game.status === 'running'
        ? 'Hidden balls, bare-faced lies and secret votes, then split or steal. Watch it live.'
        : 'Hidden balls, bare-faced lies and secret votes, then split or steal. Watch the replay to see who lied, and who walked away with the money.',
  };
}

/** The app's page with its link-preview tags describing one game. */
export function withGamePreview(page: string, site: string, game: GameSummary): string {
  const { title, description } = gamePreview(game);
  const tags: Record<string, string> = {
    'og:title': escapeHtml(title),
    'og:description': escapeHtml(description),
    'og:url': `${site}/game/${encodeURIComponent(game.id)}`,
  };
  let out = page;
  for (const [name, content] of Object.entries(tags)) {
    out = out.replace(new RegExp(`(<meta property="${name}" content=")[^"]*`), (_all, start: string) => start + content);
  }
  return out;
}

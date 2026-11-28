import type { PlayerKind } from '@gb/shared';

/**
 * What goes under a contestant's show name: the model they really are, such as
 * "Claude Sonnet 5.5" or "Honest Abe (mock)". Nothing for humans, or for games
 * from before show names, when the name already was the model.
 */
export function modelOf(p: { kind: PlayerKind; name: string; model?: string; modelLabel?: string } | undefined): string | null {
  if (!p || p.kind === 'human') return null;
  const label = p.modelLabel ?? p.model ?? null;
  return label && label !== p.name ? label : null;
}

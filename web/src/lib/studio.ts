import { useLayoutEffect } from 'react';
import type { GameView } from './gameState';

/** What the studio lights are doing: amber for the rounds, red for Bin or Win, blue for the final. */
export type StudioLights = 'amber' | 'red' | 'blue' | 'dark';

/** The lights for this moment of a game. The reveal changes them too: gold for a split, red for a steal, out if both steal. */
export function lightsFor(view: Pick<GameView, 'stage' | 'final'>): StudioLights {
  if (view.stage === 'bow') return 'red';
  if (view.stage === 'final' || view.stage === 'over') {
    switch (view.final?.outcome) {
      case 'both_split':
        return 'amber';
      case 'one_steal':
        return 'red';
      case 'both_steal':
        return 'dark';
      default:
        return view.final ? 'blue' : 'amber';
    }
  }
  return 'amber';
}

/** Sets the studio lights while a page is open; they go back to amber when it closes. */
export function useStudioLights(lights: StudioLights): void {
  useLayoutEffect(() => {
    document.documentElement.dataset.lights = lights;
    return () => {
      delete document.documentElement.dataset.lights;
    };
  }, [lights]);
}

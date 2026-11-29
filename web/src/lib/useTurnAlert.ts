import { useEffect } from 'react';

const MARK = '● Your turn · ';

/**
 * Switch away while it's your move, and the tab's title flashes "Your turn" until you come back:
 * the game waits for you (it pauses while your tab is in the background), so this is the nudge.
 * `turn` names the move waiting for you, or is null.
 */
export function useTurnAlert(turn: string | null): void {
  useEffect(() => {
    if (!turn) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const unmark = () => {
      if (document.title.startsWith(MARK)) document.title = document.title.slice(MARK.length);
    };
    const flash = () => {
      if (timer !== undefined) return;
      document.title = MARK + document.title;
      timer = setInterval(() => (document.title.startsWith(MARK) ? unmark() : (document.title = MARK + document.title)), 1000);
    };
    const stop = () => {
      clearInterval(timer);
      timer = undefined;
      unmark();
    };
    if (document.hidden) flash();
    const onVisibility = () => (document.hidden ? flash() : stop());
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stop();
    };
  }, [turn]);
}

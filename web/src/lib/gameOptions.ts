import { DEFAULT_OPTIONS, type GameOptions } from '@gb/shared';
import { prefs } from './api';

export type SetupOptions = Omit<GameOptions, 'seed'>;

export const CHAT_LENGTHS = [0, 30, 60, 90, 120, 180];
export const MESSAGE_CAPS = [6, 8, 12, 16, 24];
const EFFORTS = ['none', 'low', 'medium', 'high'];

/** What the form can offer for each option. Anything else stored (from an older version, say) is ignored. */
const ALLOWED: Record<keyof SetupOptions, readonly unknown[]> = {
  chatSeconds: CHAT_LENGTHS,
  finalChatSeconds: CHAT_LENGTHS,
  reflectSeconds: CHAT_LENGTHS,
  chatMaxMessages: MESSAGE_CAPS,
  revealModelNames: [true, false],
  readAtMyPace: [true, false],
  reasoningEffort: EFFORTS,
};
const KEYS = Object.keys(ALLOWED) as (keyof SetupOptions)[];

/** The options as they were left last time on this browser. */
export function loadOptions(): SetupOptions {
  let saved: Record<string, unknown> = {};
  try {
    saved = (JSON.parse(prefs.text('gameOptions') || '{}') as Record<string, unknown> | null) ?? {};
  } catch {
    // Not something we wrote: start afresh.
  }
  const options: Record<string, unknown> = { ...DEFAULT_OPTIONS, readAtMyPace: prefs.get('readAtMyPace', DEFAULT_OPTIONS.readAtMyPace) };
  for (const k of KEYS) if (ALLOWED[k].includes(saved[k])) options[k] = saved[k];
  return options as unknown as SetupOptions;
}

export function saveOptions(options: SetupOptions): void {
  prefs.setText('gameOptions', JSON.stringify(options));
}

/** How many of the folded-away options aren't the usual ones (reading at your own pace has its own tick box). */
export function changedOptions(options: SetupOptions): number {
  return KEYS.filter((k) => k !== 'readAtMyPace' && options[k] !== DEFAULT_OPTIONS[k]).length;
}

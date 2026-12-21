import { useMemo } from 'react';
import { chapterAt, chapters, type GameEvent } from '@gb/shared';

/** A finished game's scrub bar, with a jump to each part of the show. */
export function ReplayTimeline({
  events,
  cursor,
  onSeek,
  onJump,
}: {
  events: GameEvent[];
  /** How many events are on screen; null = the end, at rest. */
  cursor: number | null;
  /** Dragged to here: null is the end. */
  onSeek: (cursor: number | null) => void;
  /** A chapter was picked: play from here. */
  onJump: (cursor: number) => void;
}) {
  const parts = useMemo(() => chapters(events), [events]);
  if (events.length < 2 || parts.length === 0) return null;
  const at = cursor ?? events.length;
  const current = cursor === null ? -1 : chapterAt(parts, cursor);
  const where = cursor === null ? 'The end' : (parts[current]?.label ?? 'Welcome');
  return (
    <div className="timeline">
      <input
        type="range"
        className="timeline__bar"
        min={1}
        max={events.length}
        value={at}
        aria-label="Replay position"
        aria-valuetext={where}
        style={{ '--done': `${((at - 1) / (events.length - 1)) * 100}%` } as React.CSSProperties}
        onChange={(e) => {
          const to = Number(e.target.value);
          onSeek(to >= events.length ? null : to);
        }}
      />
      <div className="timeline__parts" role="group" aria-label="Jump to">
        {parts.map((p, i) => (
          <button
            key={p.label}
            type="button"
            className="timeline__part"
            {...(i === current ? { 'aria-current': 'true' as const } : {})}
            title={`Play from ${p.label}`}
            onClick={() => onJump(p.at)}
          >
            {p.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The set behind every page: a curved wall of lights over a polished black floor. Its colour comes from `data-lights` (see lib/studio.ts). */

const WIDTH = 1600;
const FLOOR = 660;
const ROWS = 18;

/** Rows of lights on a curved wall, seen from inside it: the further up, the more the ends sweep towards you. */
const rows = Array.from({ length: ROWS }, (_, i) => {
  const y = FLOOR - 22 - i * 37;
  const sweep = (FLOOR - y) * 0.42;
  return {
    // A dashed line of zero-length dashes with round ends is a row of dots.
    d: `M -40 ${y - sweep} Q ${WIDTH / 2} ${y + sweep} ${WIDTH + 40} ${y - sweep}`,
    size: 6.5 + i * 0.16,
    offset: i % 2 === 0 ? 0 : 14,
    delay: i * 45,
  };
});

export function StudioSet() {
  return (
    <div className="studio" aria-hidden>
      <svg className="studio__svg" viewBox={`0 0 ${WIDTH} 900`} preserveAspectRatio="xMidYMax slice">
        <defs>
          <linearGradient id="studio-fade" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0" />
            <stop offset="1" stopColor="#fff" stopOpacity="0.5" />
          </linearGradient>
          <mask id="studio-floor" maskUnits="userSpaceOnUse" x="0" y="0" width={WIDTH} height={FLOOR}>
            <rect y={FLOOR - 420} width={WIDTH} height="420" fill="url(#studio-fade)" />
          </mask>
        </defs>
        <g id="studio-wall">
          {rows.map((r) => (
            <path
              key={r.d}
              className="studio__row"
              d={r.d}
              strokeWidth={r.size}
              strokeDasharray="0 28"
              strokeDashoffset={r.offset}
              style={{ animationDelay: `${r.delay}ms` }}
            />
          ))}
        </g>
        <rect y={FLOOR} width={WIDTH} height={900 - FLOOR} className="studio__floor" />
        {/* The wall again, upside down and squashed: its reflection in the floor. */}
        <g transform={`translate(0 ${FLOOR * 1.55}) scale(1 -0.55)`}>
          <use href="#studio-wall" mask="url(#studio-floor)" />
        </g>
      </svg>
    </div>
  );
}

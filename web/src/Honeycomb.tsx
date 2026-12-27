import { memo, useId } from 'react';

// A grid in oblique projection. The back rows are drawn first to hide the hidden faces.
const cells = Array.from({ length: 10 }, (_, row) =>
  Array.from({ length: 13 }, (_, col) => {
    const x = col * 48 + (row % 2) * 24;
    const y = row * 24 - 14;
    const wave = Math.sin(x / 68 + row * .72) + Math.cos(x / 47 - row * .8);
    const depth = Math.round(7 + (wave + 2) * 7);
    const lit = ['4:6', '5:7', '3:8', '6:10', '7:5', '2:4', '8:8'].includes(`${row}:${col}`);
    return { x, y, depth: lit ? depth + 12 : depth, lit, tone: 0.1 + (wave + 2) * .1 };
  }),
).flat();

export const Honeycomb = memo(function Honeycomb() {
  const id = useId();
  return (
    <svg className="honeycomb" aria-hidden viewBox="0 0 576 144" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id={id + 'top'} x2=".8" y2="1">
          <stop stopColor="color-mix(in srgb, var(--honey-fill) 58%, white)" />
          <stop offset=".52" stopColor="var(--honey-fill)" />
          <stop offset="1" stopColor="color-mix(in srgb, var(--honey-fill) 78%, #a34a00)" />
        </linearGradient>
        <linearGradient id={id + 'wall'} x2="0" y2="1">
          <stop stopColor="var(--honey)" stopOpacity=".84" />
          <stop offset="1" stopColor="var(--honey)" stopOpacity=".04" />
        </linearGradient>
        <radialGradient id={id + 'halo'}>
          <stop stopColor="var(--honey-fill)" stopOpacity=".65" />
          <stop offset="1" stopColor="var(--honey-fill)" stopOpacity="0" />
        </radialGradient>
      </defs>
      {cells.map(({ x, y, depth: d, lit, tone }, i) => (
        <g key={i} transform={`translate(${x} ${y - d})`} strokeLinejoin="round" strokeWidth=".8">
          {lit && <ellipse rx="64" ry="40" fill={`url(#${id}halo)`} />}
          <path d={`M-22 7.5H22v${d}L0 ${d + 15}l-22 -7.5Z`} fill="var(--comb-base)" />
          <g stroke="var(--honey)" strokeOpacity={lit ? .78 : tone * .58}>
            <path d={`M-22 7.5L0 15v${d}l-22 -7.5Z`} fill={`url(#${id}wall)`} fillOpacity={lit ? .9 : tone * .55} />
            <path d={`M22 7.5L0 15v${d}l22 -7.5Z`} fill={`url(#${id}wall)`} fillOpacity={lit ? .5 : .05} />
            <path d="M0 -15 22 -7.5V7.5L0 15 -22 7.5V-7.5Z" fill="var(--comb-base)" />
            <path d="M0 -15 22 -7.5V7.5L0 15 -22 7.5V-7.5Z" fill={`url(#${id}top)`} fillOpacity={lit ? 1 : tone * .38} />
          </g>
          {lit && <path d="M-22 7.5 0 15 22 7.5" stroke="white" opacity=".66" fill="none" />}
        </g>
      ))}
    </svg>
  );
});

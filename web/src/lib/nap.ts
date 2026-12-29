// The sleep looks of a bot's SVG avatar, drawn into the picture: an <img> cannot be styled from outside.
// They lean on the classes the portraits share (server/bots/portrait.ts: .breathe, .head, .lids, .shut) on 64x64.

export const NAPS = ['nap', 'doze', 'night'] as const;
export type Nap = (typeof NAPS)[number];

// Pixel art: everything moves in whole cells (2 units) and jumps there, nothing rotates.
const STYLE = `.breathe{animation:nap-breathe 5.5s steps(1) infinite}
@keyframes nap-breathe{50%{transform:translateY(2px)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}.z{opacity:1}}`;

const z = (x: number, y: number, delay: number) =>
  `<path class="z" style="animation-delay:${delay}s" d="M${x} ${y}h8v2h-2v2h-2v2h4v2h-8v-2h2v-2h2v-2h-4z" fill="#fff"/>`;

const star = (x: number, y: number, delay: number) =>
  `<path class="star" style="animation-delay:${delay}s" d="M${x} ${y}h2v2h2v2h-2v2h-2v-2h-2v-2h2z" fill="#fff"/>`;

/** `css` for the avatar, `head` moves with its head, `front` lies over the whole picture. */
const LOOKS: Record<Nap, { css: string; head: string; front: string }> = {
  // Rising z's.
  nap: {
    css: `.head{animation:none;transform:translateY(2px)}
.z{opacity:0;animation:nap-rise 4.5s steps(1) infinite}
@keyframes nap-rise{0%{opacity:0}10%{opacity:1;transform:translate(0,0)}40%{opacity:1;transform:translate(2px,-4px)}70%{opacity:.7;transform:translate(4px,-8px)}90%{opacity:0}}`,
    head: '',
    front: z(44, 20, 0) + z(46, 22, 1.5) + z(44, 24, 3),
  },
  // The head nods off and jerks back up, with a snore bubble.
  doze: {
    css: `.head{animation:nap-doze 7s steps(1) infinite}
@keyframes nap-doze{0%{transform:translateY(0)}35%{transform:translateY(2px)}65%{transform:translateY(4px)}80%{transform:translateY(0)}}
.small{animation:nap-snore 3.5s steps(1) infinite}
.big{opacity:0;animation:nap-swell 3.5s steps(1) infinite}
@keyframes nap-snore{50%{opacity:0}}
@keyframes nap-swell{50%{opacity:1}}`,
    head: '<path class="small" d="M36 36h4v4h-4z" fill="#dff4ff"/><g class="big" fill="#dff4ff"><path d="M38 36h8v2h2v8h-2v2h-8v-2h-2v-8h2z" opacity=".8"/><path d="M40 38h2v2h-2z" fill="#fff"/></g>',
    front: '',
  },
  // Nightcap, moon and stars.
  night: {
    css: `.head{animation:none;transform:translateY(2px)}
.star{animation:nap-twinkle 3s steps(1) infinite}
@keyframes nap-twinkle{50%{opacity:.2}}
.pom{animation:nap-swing 5.5s steps(1) infinite}
@keyframes nap-swing{50%{transform:translateX(-2px)}}`,
    head: '<path d="M22 6h16v2h6v4h4v4h-6v-2h-28v-4h4v-2h4z" fill="#5566b8"/><path d="M14 14h32v6h-32z" fill="#f4f1ea"/><path class="pom" d="M46 16h4v2h2v4h-2v2h-4v-2h-2v-4h2z" fill="#f4f1ea"/>',
    front: `<path d="M0 0h64v64h-64z" fill="#0f1650" opacity=".26"/><path d="M10 12h6v2h-2v6h2v2h4v-2h2v4h-2v2h-8v-2h-2v-10h2z" fill="#ffe9a6"/>${star(54, 28, 0)}${star(8, 34, 1.1)}${star(54, 46, 2)}`,
  },
};

/** One look for the whole of a sleep: the same seed gives the same one, so a re-render does not switch it. */
export function napFor(seed: string): Nap {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return NAPS[(hash >>> 0) % NAPS.length];
}

/** A portrait brings its closed eyes in `.shut`; other art just squeezes `.lids` shut. */
const eyes = (svg: string): string =>
  svg.includes('class="shut"')
    ? '.lids{display:none}.shut{display:inline}'
    : '.lids{animation:none;transform:scaleY(.08)}';

/** The SVG (as a data URL) asleep; anything it cannot draw into stays as it is. */
export function napping(avatar: string, nap: Nap): string {
  const prefix = 'data:image/svg+xml;base64,';
  if (!avatar.startsWith(prefix)) return avatar;
  // atob gives one char per byte, and all that is added is ASCII: the picture's own text survives btoa unharmed.
  const svg = atob(avatar.slice(prefix.length));
  const end = svg.lastIndexOf('</svg>');
  if (end < 0) return avatar;
  const look = LOOKS[nap];
  const art = `<svg viewBox="0 0 64 64" shape-rendering="crispEdges"><g class="breathe"><g class="head">${look.head}</g></g>${look.front}</svg>`;
  return prefix + btoa(`${svg.slice(0, end)}${art}<style>${STYLE}${look.css}${eyes(svg)}</style></svg>`);
}

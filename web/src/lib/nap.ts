// The sleep looks of a bot's SVG avatar, drawn into the picture: an <img> cannot be styled from outside.
// They lean on the classes the animated avatars share (.breathe, .head, .lids) on a 64x64 canvas.

export const NAPS = ['nap', 'doze', 'night'] as const;
export type Nap = (typeof NAPS)[number];

const STYLE = `.head{transform-origin:32px 43px}
.breathe{animation:nap-breathe 5.5s ease-in-out infinite}
@keyframes nap-breathe{45%{transform:translateY(-1.4px)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}.z{opacity:1}.bubble{transform:scale(.8)}}`;

const z = (x: number, y: number, size: number, delay: number) =>
  `<path class="z" style="animation-delay:${delay}s" d="M${x} ${y}h${size}l-${size} ${size}h${size}" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;

const star = (x: number, y: number, r: number, delay: number) =>
  `<circle class="star" style="animation-delay:${delay}s" cx="${x}" cy="${y}" r="${r}" fill="#fff"/>`;

/** `css` for the avatar, `head` moves with its head, `front` lies over the whole picture. */
const LOOKS: Record<Nap, { css: string; head: string; front: string }> = {
  // Rising z's.
  nap: {
    css: `.head{animation:none;transform:rotate(7deg)}
.z{opacity:0;animation:nap-rise 4.5s ease-out infinite;transform-box:fill-box;transform-origin:center}
@keyframes nap-rise{0%{opacity:0;transform:translate(0,4px) scale(.5)}25%{opacity:1}75%{opacity:.8}100%{opacity:0;transform:translate(7px,-13px) scale(1.15)}}`,
    head: '',
    front: z(43, 27, 4, 0) + z(44, 26, 5, 1.5) + z(43, 27, 4.5, 3),
  },
  // The head nods off and jerks back up, with a snore bubble.
  doze: {
    css: `.head{animation:nap-doze 7s cubic-bezier(.5,0,.6,1) infinite}
@keyframes nap-doze{0%{transform:translateY(0) rotate(0)}70%{transform:translateY(3.5px) rotate(11deg)}76%{transform:translateY(-.8px) rotate(-1deg)}82%,100%{transform:translateY(0) rotate(0)}}
.bubble{transform-origin:34px 35px;animation:nap-snore 3.5s ease-in-out infinite}
@keyframes nap-snore{0%,100%{transform:scale(.25)}55%{transform:scale(1)}}`,
    head: '<g class="bubble"><circle cx="40" cy="40" r="6.5" fill="#dff4ff" fill-opacity=".55" stroke="#fff" stroke-width=".8"/><circle cx="38" cy="38" r="1.4" fill="#fff"/></g>',
    front: '',
  },
  // Nightcap, moon and stars.
  night: {
    css: `.head{animation:none;transform:rotate(5deg)}
.star{animation:nap-twinkle 3s ease-in-out infinite}
@keyframes nap-twinkle{50%{opacity:.2}}
.pom{transform-origin:47px 14px;animation:nap-swing 5.5s ease-in-out infinite}
@keyframes nap-swing{50%{transform:rotate(7deg)}}`,
    head: '<path d="M15 21C17 8 27 4 36 6c9 2 12 6 13 12-4-4-7-4-9-2-6-3-17-2-25 5z" fill="#5566b8"/><path d="M15 21c8-7 19-8 25-5" fill="none" stroke="#f4f1ea" stroke-width="3.4" stroke-linecap="round"/><g class="pom"><circle cx="49" cy="19" r="3.6" fill="#f4f1ea"/></g>',
    front: `<rect width="64" height="64" fill="#0f1650" opacity=".26"/><path d="M13 12a8 8 0 1 0 6 13a6.5 6.5 0 0 1-6-13z" fill="#ffe9a6"/>${star(55, 33, 1.3, 0)}${star(8, 34, 1, 1.1)}${star(54, 47, 0.9, 2)}`,
  },
};

/** One look for the whole of a sleep: the same seed gives the same one, so a re-render does not switch it. */
export function napFor(seed: string): Nap {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return NAPS[(hash >>> 0) % NAPS.length];
}

/** Closed eyes where the avatar's open ones are; art without the two eye whites just squeezes `.lids` shut. */
function eyes(svg: string): { css: string; head: string } {
  const lids = svg.indexOf('class="lids"');
  if (lids < 0) return { css: '', head: '' };
  const whites = [...svg.slice(lids).matchAll(/<ellipse cx="([\d.]+)" cy="([\d.]+)"/g)].slice(0, 2);
  if (whites.length < 2) return { css: '.lids{animation:none;transform:scaleY(.08)}', head: '' };
  return {
    css: '.lids{display:none}',
    head: whites
      .map(
        ([, x, y]) =>
          `<path d="M${Number(x) - 3.5} ${Number(y) + 0.5}q3.5 3 7 0" fill="none" stroke="#241a20" stroke-width="1.5" stroke-linecap="round"/>`,
      )
      .join(''),
  };
}

/** The SVG (as a data URL) asleep; anything it cannot draw into stays as it is. */
export function napping(avatar: string, nap: Nap): string {
  const prefix = 'data:image/svg+xml;base64,';
  if (!avatar.startsWith(prefix)) return avatar;
  // atob gives one char per byte, and all that is added is ASCII: the picture's own text survives btoa unharmed.
  const svg = atob(avatar.slice(prefix.length));
  const end = svg.lastIndexOf('</svg>');
  if (end < 0) return avatar;
  const look = LOOKS[nap];
  const shut = eyes(svg);
  const art = `<svg viewBox="0 0 64 64"><g class="breathe"><g class="head">${shut.head}${look.head}</g></g>${look.front}</svg>`;
  return prefix + btoa(`${svg.slice(0, end)}${art}<style>${STYLE}${look.css}${shut.css}</style></svg>`);
}

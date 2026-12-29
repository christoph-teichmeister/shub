// A bot's pixel portrait: 32 cells on a 64x64 canvas, as the animated SVG the app expects (tinted through the gradient
// `id="bg"`, `#working:target`, `.breathe` / `.head` / `.lids`, closed eyes in `.shut` for the sleep looks).
// Everything moves by whole cells and keeps inside the round mask; show it at a multiple of 32 px.

export interface Traits {
  skin: string;
  hair: string;
  top: string;
  /** Background; a picked bot colour replaces it. */
  bg: string;
  style: 'short' | 'bun' | 'bob' | 'curls' | 'beanie' | 'bald';
  mouth: 'smile' | 'beard' | 'moustache';
  wear: 'plain' | 'hoodie' | 'bib' | 'collar';
  extras?: ('glasses' | 'headset' | 'mic' | 'earrings' | 'freckles')[];
}

const OUT = '#2a1a28';

const mix = (hex: string, to: string, t: number): string =>
  '#' +
  [1, 3, 5]
    .map((i) => {
      const a = parseInt(hex.slice(i, i + 2), 16);
      const b = parseInt(to.slice(i, i + 2), 16);
      return Math.round(a + (b - a) * t)
        .toString(16)
        .padStart(2, '0');
    })
    .join('');

/** A layer of 32x32 cells: draw into it, then it gets its light, shade and outline on its own. */
function layer() {
  const cells = new Map<string, string>();
  const has = (x: number, y: number) => cells.has(`${x},${y}`);
  const api = {
    px(x: number, y: number, color: string) {
      if (x >= 0 && y >= 0 && x < 32 && y < 32) cells.set(`${x},${y}`, color);
      return api;
    },
    rect(x: number, y: number, w: number, h: number, color: string) {
      for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) api.px(i, j, color);
      return api;
    },
    /** An ellipse around (cx, cy), cells counted by their middle. */
    oval(cx: number, cy: number, rx: number, ry: number, color: string, keep = (_x: number, _y: number) => true) {
      for (let y = 0; y < 32; y++)
        for (let x = 0; x < 32; x++)
          if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1 && keep(x, y)) api.px(x, y, color);
      return api;
    },
    svg({ shade = true, outline = true } = {}): string {
      const out = new Map(cells);
      for (const [key, color] of cells) {
        const [x, y] = key.split(',').map(Number) as [number, number];
        if (shade) {
          if (!has(x + 1, y) || !has(x, y + 1)) out.set(key, mix(color, '#3a1740', 0.28));
          else if (!has(x - 1, y) || !has(x, y - 1)) out.set(key, mix(color, '#fff3d0', 0.24));
        }
        if (outline)
          for (const [a, b] of [
            [x - 1, y],
            [x + 1, y],
            [x, y - 1],
            [x, y + 1],
          ] as const)
            if (!has(a, b) && a >= 0 && b >= 0 && a < 32 && b < 32) out.set(`${a},${b}`, OUT);
      }
      // One path per colour, runs joined: small files, no seams.
      const paths = new Map<string, string>();
      for (let y = 0; y < 32; y++)
        for (let x = 0; x < 32; x++) {
          const color = out.get(`${x},${y}`);
          if (!color) continue;
          let w = 1;
          while (out.get(`${x + w},${y}`) === color) w++;
          paths.set(color, `${paths.get(color) ?? ''}M${x * 2} ${y * 2}h${w * 2}v2h-${w * 2}z`);
          x += w - 1;
        }
      return [...paths].map(([fill, d]) => `<path fill="${fill}" d="${d}"/>`).join('');
    },
  };
  return api;
}

const flat = { shade: false, outline: false };

/** `delay` in seconds shifts blinking and breathing, so two bots side by side do not move as one. */
export function portrait(t: Traits, delay = 0): string {
  const extra = (name: NonNullable<Traits['extras']>[number]) => !!t.extras?.includes(name);
  const dark = mix(t.top, '#000000', 0.3);

  const body = layer()
    .oval(16, 33, 12, 9, t.top)
    .rect(13, 22, 6, 4, mix(t.skin, '#000000', 0.12));
  if (t.wear === 'hoodie') body.rect(13, 25, 1, 6, '#f4f1ea').rect(18, 25, 1, 6, '#f4f1ea');
  if (t.wear === 'bib') body.rect(11, 25, 2, 3, dark).rect(19, 25, 2, 3, dark).rect(11, 28, 10, 4, dark);
  if (t.wear === 'collar') body.rect(12, 24, 3, 2, '#f4f1ea').rect(17, 24, 3, 2, '#f4f1ea').rect(15, 26, 2, 6, dark);

  const behind = layer();
  if (t.style === 'bun') behind.oval(16, 6, 4.5, 4, t.hair).oval(16, 15, 10.5, 9, t.hair);
  if (t.style === 'bob') behind.oval(16, 14, 11, 10, t.hair).rect(6, 14, 4, 9, t.hair).rect(22, 14, 4, 9, t.hair);
  if (t.style === 'curls')
    for (const [x, y] of [
      [8, 11],
      [24, 11],
      [7, 17],
      [25, 17],
      [8, 22],
      [24, 22],
      [11, 7],
      [21, 7],
      [16, 6],
    ] as const)
      behind.oval(x, y, 4, 4, t.hair);

  const head = layer().oval(16, 15, 8.5, 9, t.skin).rect(6, 15, 2, 3, t.skin).rect(24, 15, 2, 3, t.skin);

  const top = layer();
  if (t.style === 'bun' || t.style === 'bob')
    top.oval(16, 11, 9, 6, t.hair, (x, y) => y < 10 || x < 10 || (x > 21 && y < 14));
  if (t.style === 'short')
    top.oval(16, 10, 9.5, 6, t.hair, (x, y) => y < 10 || x < 9 || x > 22).rect(12, 3, 9, 2, t.hair);
  if (t.style === 'beanie')
    top
      .oval(16, 11, 10, 8, '#d94f30', (_x, y) => y < 10)
      .rect(6, 10, 20, 3, '#ef7a45')
      .oval(16, 3, 2.5, 2, '#f4ead8');
  if (t.style === 'curls')
    for (const [x, y] of [
      [11, 9],
      [15, 8],
      [19, 8.5],
      [22, 10],
    ] as const)
      top.oval(x, y, 3, 2.8, t.hair);
  if (t.style === 'bald')
    top.rect(7, 11, 3, 6, t.hair).rect(22, 11, 3, 6, t.hair).rect(11, 12, 4, 1, t.hair).rect(17, 12, 4, 1, t.hair);

  const blush = mix(t.skin, '#e0405a', 0.4);
  const face = layer()
    .rect(10, 18, 2, 1, blush)
    .rect(20, 18, 2, 1, blush)
    .rect(15, 17, 2, 2, mix(t.skin, '#000000', 0.16));
  if (t.mouth === 'beard')
    face.oval(16, 20, 8, 5, t.hair, (x, y) => y > 18 || (y > 16 && (x < 10 || x > 21))).rect(14, 21, 4, 1, '#e99a8a');
  else if (t.mouth === 'moustache')
    face.rect(11, 19, 10, 2, t.hair).px(10, 21, t.hair).px(21, 21, t.hair).rect(15, 22, 2, 1, '#8a3b45');
  else face.rect(14, 21, 4, 1, '#8a3b45').px(13, 20, '#8a3b45').px(18, 20, '#8a3b45');
  if (extra('freckles')) for (const x of [11, 13, 19, 21]) face.px(x, x % 4 === 3 ? 18 : 19, '#c06a3c');

  const eyes = layer();
  const shut = layer();
  for (const x of [12, 18]) {
    eyes.rect(x, 14, 2, 3, OUT).px(x, 14, '#ffffff');
    shut.rect(x - 1, 16, 4, 1, OUT);
  }

  // What is worn on the head, over the eyes.
  const worn = layer();
  if (extra('glasses')) {
    for (const x of [10, 18])
      worn
        .rect(x, 13, 5, 1, '#f5d76e')
        .rect(x, 17, 5, 1, '#f5d76e')
        .rect(x, 14, 1, 3, '#f5d76e')
        .rect(x + 4, 14, 1, 3, '#f5d76e');
    worn.rect(15, 14, 3, 1, '#f5d76e');
  }
  if (extra('earrings')) worn.rect(6, 18, 2, 2, '#ff7aa8').rect(24, 18, 2, 2, '#ff7aa8');
  const phones = layer();
  if (extra('headset')) {
    phones
      .oval(16, 14, 11, 11, '#ef7a45', (x, y) => y < 13 && ((x - 15.5) / 9) ** 2 + ((y - 13.5) / 9) ** 2 > 1)
      .rect(5, 13, 3, 7, '#ef7a45')
      .rect(24, 13, 3, 7, '#ef7a45');
    if (extra('mic')) phones.rect(6, 20, 1, 3, '#ef7a45').rect(7, 22, 4, 1, '#ef7a45').rect(11, 21, 2, 2, '#ffb37a');
  }

  // Dithered light behind the head.
  const back = layer();
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const r = (x - 16) ** 2 + (y - 14) ** 2;
      if ((x + y) % 2 === 0 && r < 190 && r > 110) back.px(x, y, '#ffffff');
    }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" shape-rendering="crispEdges">
<style>
.lids{transform-box:fill-box;transform-origin:center;animation:blink 5s ${delay}s steps(1) infinite}
.breathe{animation:breathe 3.6s ${delay}s steps(1) infinite}
@keyframes blink{0%,100%{transform:scaleY(1)}94%{transform:scaleY(.15)}97%{transform:scaleY(1)}}
@keyframes breathe{50%{transform:translateY(2px)}}
.shut,.work{display:none}
#working:target~.art .work{display:inline;animation:work .8s steps(1) infinite}
#working:target~.art .breathe{animation-duration:.8s}
@keyframes work{50%{transform:translateY(-2px)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
</style>
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${mix(t.bg, '#ffffff', 0.1)}"/><stop offset="1" stop-color="${mix(t.bg, '#000000', 0.25)}"/></linearGradient>
<rect width="64" height="64" fill="url(#bg)"/><g opacity=".16">${back.svg(flat)}</g>
<g id="working"/>
<g class="art"><g class="breathe">${body.svg()}<g class="head">${t.style === 'bald' || t.style === 'beanie' ? '' : behind.svg()}${head.svg()}${top.svg({ outline: t.style === 'beanie' })}${face.svg(flat)}<g class="lids">${eyes.svg(flat)}</g><g class="shut">${shut.svg(flat)}</g>${worn.svg(flat)}${phones.svg()}</g></g>
<g class="work"><path fill="#fff6c9" d="M52 40h4v4h-4zM8 36h4v4H8zM56 28h4v4h-4z"/></g></g>
</svg>
`;
}

const PICKS = {
  skin: ['#ffd2a8', '#f0b890', '#e8a981', '#b97a56', '#8d5a3c'],
  hair: ['#2f2a3a', '#6b2f3a', '#8a5a34', '#e2632f', '#e8c36a', '#d9d4cc'],
  top: ['#f4ead8', '#3c5a78', '#f2c14e', '#5d7a3f', '#2aa8a0', '#8a2f55'],
  bg: ['#c02668', '#2f7d32', '#1d5fd1', '#b8510f', '#7c3aed', '#0f766e'],
  style: ['short', 'bun', 'bob', 'curls', 'beanie', 'bald'],
  mouth: ['smile', 'smile', 'beard', 'moustache'],
  wear: ['plain', 'hoodie', 'bib', 'collar'],
  extras: [[], [], ['glasses'], ['headset'], ['freckles'], ['earrings']],
} as const;

/** The portrait a new bot starts with: picked by its id, so the same id gives the same face. */
export function portraitFor(id: string): string {
  let hash = 2166136261;
  const pick = <T>(list: readonly T[]): T => {
    for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return list[(hash >>> 0) % list.length]!;
  };
  const traits = Object.fromEntries(Object.entries(PICKS).map(([key, list]) => [key, pick<unknown>(list)]));
  return portrait(traits as unknown as Traits, (hash >>> 8) % 4);
}

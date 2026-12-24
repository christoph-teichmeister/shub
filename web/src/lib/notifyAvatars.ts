// Web push cannot draw an SVG and its payload is too small for a picture: the app leaves each bot's avatar as a PNG
// data: URL where sw.js finds it. ponytail: keyed by slug, two machines with different bots of one slug share a face.
import type { Bot } from '../../../shared/api.ts';

const SIZE = 192;
const done = new Map<string, string | undefined>();

export async function cacheNotificationAvatars(bots: Pick<Bot, 'slug' | 'avatar'>[]): Promise<void> {
  if (!globalThis.caches) return; // plain http: no service worker, no push
  const cache = await caches.open('shub-loader'); // sw.js keeps this one across its updates
  for (const { slug, avatar } of bots) {
    if (done.has(slug) && done.get(slug) === avatar) continue;
    const key = `/__shub/avatar/${slug}`;
    try {
      if (!avatar) await cache.delete(key);
      else {
        const image = new Image();
        image.src = avatar;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = SIZE;
        canvas.getContext('2d')!.drawImage(image, 0, 0, SIZE, SIZE);
        await cache.put(key, new Response(canvas.toDataURL('image/png')));
      }
      done.set(slug, avatar);
    } catch (err) {
      console.warn(`shub: avatar of ${slug} for notifications`, err);
    }
  }
}

// Files attached to a chat message. Uploading only saves them: nothing is typed into the session until the
// message is sent, so removing one is just taking it off this list.
import { api } from './api.ts';
import { toastError } from './toasts.svelte.ts';
import { store, storedJson } from '../stored.ts';

export type Shot = { name: string; path: string; image: boolean };

const key = (id: string) => `shub.attached.${id}`;
const kept = $state<Record<string, Shot[]>>({});
const busy = $state<Record<string, number>>({});

export const shotsOf = (id: string): Shot[] => kept[id] ?? (storedJson(key(id)) as Shot[] | null) ?? [];
export const uploading = (id: string) => !!busy[id];

export function setShots(id: string, list: Shot[]): void {
  kept[id] = list;
  store(key(id), list.length ? JSON.stringify(list) : null);
}

/** The files a paste or drop attaches. Copied cells or office text come with a picture of themselves: there the
 *  text is what was meant. */
export const attachable = (e: Event, data: DataTransfer | null): File[] =>
  !data || (e.type === 'paste' && data.getData('text/plain')) ? [] : [...data.files];

export async function upload(id: string, files: Iterable<File>): Promise<void> {
  busy[id] = (busy[id] ?? 0) + 1;
  try {
    for (const body of files) {
      const { path } = await api<{ path: string }>('pasteSave', { body });
      const image = body.type.startsWith('image/');
      if (image) pictures.set(path, URL.createObjectURL(body)); // shown without loading it back
      setShots(id, [...shotsOf(id), { name: body.name, path, image }]);
    }
  } catch (err) {
    toastError(err);
  } finally {
    busy[id]--;
  }
}

// Pictures by path: a chat opened again shows them at once.
// ponytail: blob URLs live as long as the page; an LRU if a long-lived tab ever gets heavy.
const pictures = new Map<string, string | Promise<string>>();

/** A picture, loaded through the API (a phone app's other machine needs its token). */
export function loadPicture(path: string): string | Promise<string> {
  let url = pictures.get(path);
  if (!url) {
    url = api<Blob>('image', { query: { path }, blob: true }).then(
      (blob) => {
        const loaded = URL.createObjectURL(blob);
        pictures.set(path, loaded);
        return loaded;
      },
      (err) => {
        pictures.delete(path);
        throw err;
      },
    );
    pictures.set(path, url);
  }
  return url;
}

/** `{@attach picture(path)}` on an img. */
export const picture = (path: string) => (img: HTMLImageElement) => {
  const url = loadPicture(path);
  if (typeof url === 'string') img.src = url;
  else
    url.then(
      (src) => (img.src = src),
      () => (img.alt = 'Picture no longer there'),
    );
};

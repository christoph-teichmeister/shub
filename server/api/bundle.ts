// GET /api/bundle: what a phone app's loader (web/public/sw.js) needs to take this machine's web app:
// web/dist/bundle.json (written by the release, absent in dev builds) plus the release's SHA256SUMS and its
// signature, which list that manifest. shub never keeps those after installing, so they are fetched once from
// the GitHub release and cached in <stateDir>/release/<version>/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from './router.ts';

// Same name as bundleName() in launcher/src/releases.ts; the archive does not ship launcher/, so no import.
const bundleName = (version: string): string => `shub-${version}-${process.platform}-${process.arch}.bundle.json`;

const DOWNLOAD = 'https://github.com/christoph-teichmeister/shub/releases/download';

export interface BundleOffer {
  name: string;
  manifest: string;
  sums?: string;
  signature?: string;
}

// In-flight fetches and recent failures by file, so a public endpoint does not hit GitHub on every call.
const fetches = new Map<string, { at: number; text: Promise<string | undefined> }>();
const RETRY_MS = 60_000;

async function download(dir: string, version: string, file: string): Promise<string | undefined> {
  const res = await fetch(`${DOWNLOAD}/v${version}/${file}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res?.ok) return undefined;
  const text = await res.text();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), text);
  return text;
}

function releaseFile(stateDir: string, version: string, file: string): Promise<string | undefined> {
  const dir = join(stateDir, 'release', version);
  const cached = join(dir, file);
  if (existsSync(cached)) return Promise.resolve(readFileSync(cached, 'utf8'));
  const hit = fetches.get(cached);
  if (hit && Date.now() - hit.at < RETRY_MS) return hit.text;
  const text = download(dir, version, file);
  fetches.set(cached, { at: Date.now(), text });
  // A success is on disk now; only a failure stays remembered, for RETRY_MS.
  void text.then((t) => t !== undefined && fetches.delete(cached));
  return text;
}

export async function bundleOffer(distDir: string, stateDir: string): Promise<BundleOffer> {
  const file = join(distDir, 'bundle.json');
  if (!existsSync(file)) throw new HttpError(404, 'no bundle.json: not a release build');
  const manifest = readFileSync(file, 'utf8');
  const { version } = JSON.parse(manifest) as { version: string };
  const [sums, signature] = await Promise.all([
    releaseFile(stateDir, version, 'SHA256SUMS'),
    releaseFile(stateDir, version, 'SHA256SUMS.sig'),
  ]);
  return { name: bundleName(version), manifest, ...(sums && signature ? { sums, signature } : {}) };
}

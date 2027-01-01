import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const LIBSODIUM_VERSION = '1.0.22';
const ARCHIVE = `libsodium-${LIBSODIUM_VERSION}.tar.gz`;
const SOURCE_SHA256 = 'adbdd8f16149e81ac6078a03aca6fc03b592b89ef7b5ed83841c086191be3349';
const RELEASE_URL = 'https://download.libsodium.org/libsodium/releases/';

async function readCached(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function download(name, fetchImpl) {
  const response = await fetchImpl(new URL(name, RELEASE_URL), { redirect: 'error' });
  if (!response.ok) throw new Error(`[native] Could not download official libsodium ${name}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function readVerifiedLibsodiumSource({
  cacheDir = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'happier', 'libsodium'),
  fetchImpl = globalThis.fetch,
} = {}) {
  const archivePath = join(cacheDir, ARCHIVE);
  const cachedArchive = await readCached(archivePath);
  const bytes = cachedArchive ?? await download(ARCHIVE, fetchImpl);
  if (createHash('sha256').update(bytes).digest('hex') !== SOURCE_SHA256) {
    throw new Error(`[native] libsodium ${LIBSODIUM_VERSION} source SHA-256 mismatch (${archivePath})`);
  }
  if (!cachedArchive) {
    await mkdir(cacheDir, { recursive: true });
    const staging = await mkdtemp(join(cacheDir, '.source-'));
    try {
      await writeFile(join(staging, ARCHIVE), bytes);
      await rename(join(staging, ARCHIVE), archivePath);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  return bytes;
}

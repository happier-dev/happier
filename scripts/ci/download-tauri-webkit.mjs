import { createHash } from 'node:crypto';
import { readFileSync, createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Content-address the full build recipe, including its toolchain and dependencies.
export function webKitSdkAsset() {
  const hash = createHash('sha256');
  for (const file of ['scripts/ci/prepare-tauri-webkit.sh', 'scripts/pipeline/tauri/linux-webkit-runtime.mjs', '.github/actions/install-tauri-linux-dependencies/action.yml', '.github/workflows/build-webkit-sdk.yml']) {
    hash.update(file + '\0');
    hash.update(readFileSync(new URL('../../' + file, import.meta.url)));
  }
  return { tag: `tauri-webkit-jammy-x64-${hash.digest('hex')}`, name: 'tauri-webkit-jammy-x64.tar.xz' };
}

export async function downloadWebKitSdk({ repository, directory, fetch: fetchBoundary = fetch }) {
  const { tag, name } = webKitSdkAsset();
  const base = `https://github.com/${repository}/releases/download/${tag}/${name}`;
  const checksumResponse = await fetchBoundary(base + '.sha256');
  if (!checksumResponse.ok) throw new Error(`WebKit SDK checksum download failed: ${checksumResponse.status} (${tag})`);
  const checksum = (await checksumResponse.text()).trim();
  if (!new RegExp(`^[a-f0-9]{64}  ${name.replaceAll('.', '\\.')}$$`).test(checksum)) throw new Error('Invalid WebKit SDK checksum file');
  await mkdir(directory, { recursive: true });
  const archive = join(directory, name);
  try {
    const response = await fetchBoundary(base);
    if (!response.ok) throw new Error(`WebKit SDK download failed: ${response.status} (${tag})`);
    const hash = createHash('sha256');
    await pipeline(Readable.fromWeb(response.body), new Transform({ transform(chunk, encoding, done) { hash.update(chunk); done(null, chunk); } }), createWriteStream(archive));
    if (hash.digest('hex') !== checksum.slice(0, 64)) throw new Error(`WebKit SDK checksum mismatch (${tag})`);
    return archive;
  } catch (error) { await rm(archive, {force: true}); throw error; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv[2] === '--version') console.log(webKitSdkAsset().tag);
  else console.log(await downloadWebKitSdk({ repository: process.env.GITHUB_REPOSITORY, directory: process.env.RUNNER_TEMP }));
}

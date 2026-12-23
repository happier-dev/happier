// @ts-check

import { brotliCompress, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { chmod, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { constants as zlibConstants } from 'node:zlib';

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

// `.bundle` is the Metro output of plugin UI entries and their packaged assets.
const COMPRESSIBLE_EXTENSIONS = new Set(['.bundle', '.css', '.html', '.js', '.json', '.map', '.otf', '.svg', '.ttf', '.wasm']);
const SIDECAR_EXTENSIONS = new Set(['.br', '.gz']);
const SUPPORTED_ENCODINGS = new Set(['br', 'gzip']);

function extensionOf(path) {
  const lower = path.toLowerCase();
  const index = lower.lastIndexOf('.');
  return index >= 0 ? lower.slice(index) : '';
}

function shouldPrecompress(relativePath) {
  const lower = relativePath.toLowerCase();
  for (const sidecarExtension of SIDECAR_EXTENSIONS) {
    if (lower.endsWith(sidecarExtension)) return false;
  }
  return COMPRESSIBLE_EXTENSIONS.has(extensionOf(relativePath));
}

async function collectCompressibleFiles(rootDir, dir = rootDir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const absolutePath = join(dir, entry.name);
    const relativePath = prefix ? join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      return await collectCompressibleFiles(rootDir, absolutePath, relativePath);
    }
    if (!entry.isFile() || !shouldPrecompress(relativePath)) return [];
    const info = await stat(absolutePath).catch(() => null);
    if (!info?.isFile()) return [];
    return [{ absolutePath, relativePath, size: info.size }];
  }));
  return nested.flat();
}

async function writeBeneficialSidecar({ sidecarPath, bytes, compressedBytes }) {
  if (compressedBytes.length >= bytes.length) {
    await rm(sidecarPath, { force: true }).catch(() => {});
    return false;
  }
  await writeFile(sidecarPath, compressedBytes);
  await chmod(sidecarPath, 0o644).catch(() => {});
  return true;
}

function normalizeEncodings(encodings) {
  if (encodings == null) return ['br', 'gzip'];
  const values = [...encodings].map((encoding) => String(encoding).trim()).filter(Boolean);
  if (values.length === 0) throw new Error('[release] UI web precompression requires at least one encoding');
  for (const encoding of values) {
    if (!SUPPORTED_ENCODINGS.has(encoding)) {
      throw new Error(`[release] unsupported UI web precompression encoding: ${encoding}`);
    }
  }
  return [...new Set(values)];
}

export async function precompressUiWebAssets({ dir, encodings, sourceBuild = false } = {}) {
  const root = String(dir ?? '').trim();
  if (!root) throw new Error('[release] UI web precompression requires --dir');
  const rootInfo = await stat(root).catch(() => null);
  if (!rootInfo?.isDirectory()) {
    throw new Error(`[release] UI web precompression directory is missing: ${root}`);
  }
  const enabledEncodings = new Set(normalizeEncodings(encodings));

  const files = await collectCompressibleFiles(root);
  const enableBrotli = enabledEncodings.has('br');
  const enableGzip = enabledEncodings.has('gzip');
  // Bound concurrent native zlib work to Node's documented libuv threadpool width.
  const uvThreadpool = Number(process.env.UV_THREADPOOL_SIZE);
  const workerCount = Math.min(files.length, Math.max(1, Number.isFinite(uvThreadpool) && uvThreadpool >= 1 ? Math.trunc(uvThreadpool) : 4));
  let brotliFiles = 0;
  let gzipFiles = 0;
  let nextIndex = 0;

  const processFile = async (file) => {
    const bytes = await readFile(file.absolutePath);
    const [wroteBrotli, wroteGzip] = await Promise.all([
      enableBrotli
        ? brotliCompressAsync(bytes, {
            params: {
              // A 14.8 MB Metro chunk took 29 s at 11 versus 0.42 s at 6.
              // Keep release artifacts at maximum compression.
              [zlibConstants.BROTLI_PARAM_QUALITY]: sourceBuild ? 6 : 11,
            },
          }).then((brotliBytes) => writeBeneficialSidecar({
            sidecarPath: `${file.absolutePath}.br`,
            bytes,
            compressedBytes: brotliBytes,
          }))
        : rm(`${file.absolutePath}.br`, { force: true }).catch(() => {}).then(() => false),
      enableGzip
        ? gzipAsync(bytes, { level: sourceBuild ? 6 : 9 }).then((gzipBytes) => writeBeneficialSidecar({
            sidecarPath: `${file.absolutePath}.gz`,
            bytes,
            compressedBytes: gzipBytes,
          }))
        : rm(`${file.absolutePath}.gz`, { force: true }).catch(() => {}).then(() => false),
    ]);
    if (wroteBrotli) brotliFiles += 1;
    if (wroteGzip) gzipFiles += 1;
  };

  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < files.length) {
      const index = nextIndex;
      nextIndex += 1;
      await processFile(files[index]);
    }
  }));

  return {
    scannedFiles: files.length,
    brotliFiles,
    gzipFiles,
  };
}

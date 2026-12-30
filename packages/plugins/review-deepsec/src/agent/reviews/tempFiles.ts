import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createSecureTempDirectorySync } from '@happier-dev/plugin-sdk/fs';

import { normalizeSafeOutputPath, record } from './exportOutput.js';
import type { DeepSecTempFiles, DeepSecTempFileRequest } from './run.js';

export async function createDeepSecTempFiles(): Promise<DeepSecTempFiles> {
  // Secure temporary CLI inputs/outputs have absolute host paths; FileSystemService
  // addresses only workspace, project and durable pluginData roots.
  const temporary = createSecureTempDirectorySync({ prefix: 'deepsec' });
  const directory = temporary.path;
  return {
    async createTextFile(request: DeepSecTempFileRequest) {
      const path = join(directory, `${randomUUID()}${request.suffix}`);
      await writeFile(path, request.contents, 'utf8');
      return path;
    },
    async createScopedPathListFile(request) {
      const path = join(directory, `${randomUUID()}${request.suffix}`);
      await writeFile(path, `${request.paths.join('\n')}\n`, 'utf8');
      return { status: 'created', path, paths: request.paths };
    },
    async writeText(path, contents) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents, 'utf8');
    },
    async createPrivateHome() {
      const path = join(directory, `${randomUUID()}.home`);
      await mkdir(path, { mode: 0o700 });
      return path;
    },
    async readText(path: string) {
      return await readFile(path, 'utf8');
    },
    async cleanup() {
      temporary.cleanup();
    },
  };
}

export async function* readDeepSecFileRecords(directory: string, options?: Readonly<{
  skipPaths: ReadonlySet<string>;
}>): AsyncGenerator<{
  path: string; file: Record<string, unknown>;
}> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* readDeepSecFileRecords(path, options);
    else if (entry.isFile() && entry.name.endsWith('.json') && !options?.skipPaths.has(path)) {
      try {
        const file = record(JSON.parse(await readFile(path, 'utf8')));
        if (file) yield { path, file };
      } catch (error) {
        // DeepSec's exporter also skips malformed native records.
        if (!(error instanceof SyntaxError) && !options) throw error;
      }
    }
  }
}

export function latestDeepSecAnalysis(file: Record<string, unknown>) {
  const history = file.analysisHistory;
  return Array.isArray(history) ? history.map(record).filter(analysis => analysis && analysis.phase !== 'revalidate').at(-1) : undefined;
}

/** DeepSec stores the batch's coverage report on each analyzed file, even files with no findings. */
export async function readDeepSecCoverage(directory: string, limitedScope?: Readonly<{ folder?: string; countIncomplete?: boolean }>,
  findingPaths?: ReadonlySet<string>, collect?: (file: Record<string, unknown>) => void): Promise<{
  scannedFileHashes?: ReadonlyMap<string, string>;
  incompletePaths?: readonly string[];
  limitedCoverage?: Readonly<{ reviewed: number; total: number }>;
  candidateCount?: number;
}> {
  let total = 0;
  const analyzed = new Set<string>();
  const folder = limitedScope?.folder && normalizeSafeOutputPath(limitedScope.folder);
  const skippedPaths = new Set<string>();
  const scannedFileHashes = new Map<string, string>();
  let incomplete = false;
  for await (const { file } of readDeepSecFileRecords(directory)) {
    collect?.(file);
    const filePath = file.filePath;
    if (typeof filePath === 'string' && findingPaths?.has(filePath) && typeof file.fileHash === 'string') {
      scannedFileHashes.set(filePath, file.fileHash);
    }
    const refusal = record(latestDeepSecAnalysis(file)?.refusal);
    if (limitedScope && typeof filePath === 'string' && (!folder || filePath.startsWith(`${folder}/`))) {
      total += 1;
      if (file.status === 'analyzed'
        && !(limitedScope.countIncomplete && refusal?.refused === true && (!Array.isArray(refusal.skipped) || !refusal.skipped.length))) {
        analyzed.add(filePath);
      }
    }
    if (refusal?.refused === true) incomplete = true;
    if (!Array.isArray(refusal?.skipped)) continue;
    for (const entry of refusal.skipped) {
      const filePath = record(entry)?.filePath;
      const relative = typeof filePath === 'string' ? normalizeSafeOutputPath(filePath) : null;
      if (relative) skippedPaths.add(relative);
    }
  }
  if (limitedScope?.countIncomplete) for (const path of skippedPaths) analyzed.delete(path);
  const reviewed = analyzed.size;
  return {
    ...(incomplete || skippedPaths.size ? { incompletePaths: [...skippedPaths].sort() } : {}),
    ...(limitedScope ? { candidateCount: total } : {}),
    ...(scannedFileHashes.size ? { scannedFileHashes } : {}),
    ...(limitedScope && reviewed < total ? { limitedCoverage: { reviewed, total } } : {}),
  };
}

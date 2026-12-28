import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import { writeAtomicJsonFile, type FileSystemService } from '@happier-dev/plugin-sdk/fs';

import { normalizeSafeOutputPath, record } from './exportOutput.js';
import { readMatchingDeepSecSource } from './findings.js';
import { latestDeepSecAnalysis, readDeepSecFileRecords } from './tempFiles.js';

export function deepSecAuditStatePath(input: Readonly<{
  requesterAccountId: string; cwd: string; folder?: string; agentCli: 'claude' | 'codex'; model?: string;
}>): string {
  const model = input.model || (input.agentCli === 'claude' ? 'claude-opus-4-8' : 'gpt-5.5');
  return `audits/${computeCanonicalDomainSeparatedDigest('review-deepsec.audit.v1',
    [input.requesterAccountId, input.cwd, input.folder ?? '', input.agentCli, model])}`;
}

// Order same-scope publications so each merge sees the latest finished audit.
const pendingWrites = new Map<string, Promise<void>>();

export async function openDeepSecAuditState(
  fs: Pick<FileSystemService, 'getPluginDataDirectory'>, relativePath: string, signal?: AbortSignal,
) {
  const directory = await fs.getPluginDataDirectory({ signal });
  const path = join(directory, relativePath, 'files.json');
  async function read(readSignal = signal) {
    const contents = await readFile(path, { encoding: 'utf8', signal: readSignal }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (contents === undefined) return undefined;
    const parsed: unknown = JSON.parse(contents);
    if (!Array.isArray(parsed)) throw new Error('Invalid DeepSec audit records');
    const files = new Map<string, Record<string, unknown>>();
    for (const value of parsed) {
      const file = record(value);
      if (file && typeof file.filePath === 'string') files.set(file.filePath, file);
    }
    return files;
  }
  return {
    read,
    async save(scanned: readonly Record<string, unknown>[], skipped: ReadonlySet<string>,
      sourceFs: Pick<FileSystemService, 'readFile'>, saveSignal = signal) {
      const queued = pendingWrites.get(path) ?? Promise.resolve();
      const write = queued.catch(() => undefined).then(async () => {
        saveSignal?.throwIfAborted();
        const previous = await read(saveSignal).catch(() => undefined);
        const files = [];
        for (const file of scanned) {
          const nativePath = file.filePath;
          if (typeof nativePath !== 'string' || skipped.has(nativePath)) continue;
          const relativePath = normalizeSafeOutputPath(nativePath);
          if (!relativePath) continue;
          const unfinished = file.status === 'pending' || file.status === 'processing';
          const accepted = unfinished ? previous?.get(nativePath) : file;
          if (!accepted || !canReuseDeepSecFile(accepted) || accepted.fileHash !== file.fileHash) continue;
          // Retry can process a stale scan, and the workspace can change
          // while DeepSec reads it. Only save work proven against today's bytes.
          if (await readMatchingDeepSecSource(sourceFs, relativePath, accepted.fileHash, saveSignal) !== undefined) {
            files.push(accepted);
          }
        }
        saveSignal?.throwIfAborted();
        await writeAtomicJsonFile({ path, value: files, mode: 0o600, space: 0 });
      });
      pendingWrites.set(path, write);
      try { await write; }
      finally { if (pendingWrites.get(path) === write) pendingWrites.delete(path); }
    },
  };
}

export function canReuseDeepSecFile(file: Record<string, unknown>): boolean {
  const analysis = latestDeepSecAnalysis(file);
  const refusal = record(analysis?.refusal);
  return file.status === 'analyzed' && typeof file.fileHash === 'string'
    && /^[a-f0-9]{64}$/u.test(file.fileHash) && analysis != null
    && !(refusal?.refused === true && (!Array.isArray(refusal.skipped) || refusal.skipped.length === 0))
    && !(Array.isArray(refusal?.skipped) && refusal.skipped.some(entry => record(entry)?.filePath === file.filePath));
}

export async function selectDeepSecAuditFiles(params: Readonly<{
  directory: string;
  folder?: string;
  previous?: ReadonlyMap<string, Record<string, unknown>>;
  restore?: (path: string, file: Record<string, unknown>) => Promise<void>;
  signal?: AbortSignal;
}>): Promise<Readonly<{ candidates: number; retained: number }>> {
  let candidates = 0;
  let retained = 0;
  for await (const { path, file } of readDeepSecFileRecords(params.directory)) {
    params.signal?.throwIfAborted();
    if (typeof file.filePath !== 'string' || (params.folder && !file.filePath.startsWith(`${params.folder}/`))) continue;
    candidates += 1;
    const previous = params.previous?.get(file.filePath);
    // Compare the fresh scan's native hash with the hash of the previous
    // analysis. A fresh record still has the tool's pending status otherwise.
    if (!previous || !canReuseDeepSecFile(previous) || file.fileHash !== previous.fileHash) continue;
    retained += 1;
    if (params.restore) {
      // A completed file can share its native batch report with files skipped
      // in that run. Those skips do not describe the restored file's coverage.
      const last = latestDeepSecAnalysis(previous);
      const analysisHistory = Array.isArray(previous.analysisHistory)
        ? previous.analysisHistory.map((entry: unknown) => {
          if (entry !== last || !last) return entry;
          const { refusal: _batchCoverage, ...analysis } = last;
          return analysis;
        }) : previous.analysisHistory;
      await params.restore(path, { ...file, findings: previous.findings, analysisHistory, status: 'analyzed' });
    }
  }
  return { candidates, retained };
}

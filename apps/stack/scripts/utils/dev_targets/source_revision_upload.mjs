import { lstat, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sourceRevisionUploadFileNamePattern } from './source_revision_upload_paths.mjs';

const entry = './apps/stack/scripts/utils/dev_targets/source_revision_upload.mjs';

/** The storage audit's 60-minute orphan boundary is retention, never a worker
 * deadline. Only same-owner regular uploads with no process reference qualify. */
export async function sweepSourceRevisionUploads({ root, dryRun = false, procRoot = '/proc',
  ownerUid = process.getuid?.(), now = Date.now() }) {
  const result = { reclaimablePaths: [], reclaimedPaths: [], reclaimedBytes: 0, observationUnavailable: null };
  const cutoff = now - 60 * 60 * 1000;
  let candidates;
  try {
    if (!(await lstat(root)).isDirectory()) return result;
    const matchingNames = (await readdir(root)).filter(name => sourceRevisionUploadFileNamePattern.test(name));
    const inspected = await Promise.all(matchingNames.map(async (name) => {
      const path = join(root, name);
      const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (info?.isFile() && (ownerUid === undefined || info.uid === ownerUid) && info.mtimeMs < cutoff) return { path, info };
      return null;
    }));
    candidates = inspected.filter(Boolean);
  } catch (error) {
    if (error.code !== 'ENOENT') result.observationUnavailable = `upload directory unavailable (${error.code ?? error.name})`;
    return result;
  }
  if (!candidates.length) return result;
  if (ownerUid === undefined) {
    result.observationUnavailable = 'upload owner/process observation unavailable on this platform';
    return result;
  }
  const { observeHistoricalTempProcessReferences, isHistoricalTempPathReferenced } = await import('./historical_temp_roots.mjs');
  let references;
  try { references = await observeHistoricalTempProcessReferences(procRoot, ownerUid); }
  catch (error) {
    result.observationUnavailable = error.message;
    return result;
  }
  const outcomes = await Promise.all(candidates.map(async ({ path, info }) => {
    try {
      const current = await lstat(path);
      if (!current.isFile() || current.uid !== ownerUid || current.ino !== info.ino || current.dev !== info.dev
          || current.mtimeMs >= cutoff || isHistoricalTempPathReferenced(path, references)) return null;
      if (dryRun) return { reclaimablePath: path, reclaimedPath: null, bytes: 0, error: null };
      await rm(path);
      return { reclaimablePath: path, reclaimedPath: path, bytes: current.blocks * 512, error: null };
    } catch (error) {
      return error.code !== 'ENOENT' ? { reclaimablePath: null, reclaimedPath: null, bytes: 0, error } : null;
    }
  }));
  for (const outcome of outcomes) {
    if (!outcome) continue;
    if (outcome.error) {
      result.observationUnavailable ??= `upload cleanup unavailable (${outcome.error.code ?? outcome.error.name})`;
      continue;
    }
    if (outcome.reclaimablePath) result.reclaimablePaths.push(outcome.reclaimablePath);
    if (outcome.reclaimedPath) {
      result.reclaimedPaths.push(outcome.reclaimedPath);
      result.reclaimedBytes += outcome.bytes;
    }
  }
  return result;
}

export async function removeSourceRevisionUpload(path, logger = console) {
  try { await rm(path, { force: true }); return true; }
  catch (error) {
    logger.error?.(`[source-revision] upload file cleanup failed (${error.code ?? error.name}); orphan sweep will retry`);
    return false;
  }
}

/** The upload owns partial transfers and worker-start failures; the worker
 * also unlinks after consumption. Cleanup never replaces either result. */
export async function uploadSourceRevisionDescriptor({ target, localPath, remotePath, repoDir,
  stackBaseDir, toolingRepoDir, env, signal, logger = console }, executorDependencies, transferFile) {
  const { runDevTargetCommand } = await import('./executor.mjs');
  transferFile ??= (await import('./runtime_artifact_transfer.mjs')).transferRuntimeFile;
  const cleanup = async () => {
    try {
      // Cancellation ends consumption, not the cleanup's transport lifetime.
      const result = await runDevTargetCommand({ target, stackBaseDir, sourceDir: repoDir,
        toolingRepoDir,
        commandArgs: ['node', entry, '--remove-source-revision-upload', remotePath],
        sourceAdmission: 'skip', dependencyAdmission: 'skip', workspacePreparation: 'skip', provenance: 'skip',
        env, silent: true, onLine: ({ stream, line }) => {
          if (stream === 'stderr' && line.startsWith('[source-revision]')) logger.error?.(line);
        } }, executorDependencies);
      if (result.code !== 0) throw Object.assign(new Error('upload cleanup failed'), { code: result.code ?? result.signal });
    } catch (error) {
      logger.error?.(`[source-revision] upload cleanup failed on ${target.name} (${error.code ?? error.name}); orphan sweep will retry`);
    }
  };
  try { await transferFile({ target, direction: 'upload', localPath, remotePath, signal }); }
  catch (error) { await cleanup(); throw error; }
  return { cleanup };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const operation = process.argv[2];
  if (operation === '--remove-source-revision-upload') {
    if (!await removeSourceRevisionUpload(process.argv[3])) process.exitCode = 1;
    const sweep = await sweepSourceRevisionUploads({ root: dirname(process.argv[3]) });
    if (sweep.reclaimedPaths.length || sweep.observationUnavailable) console.error(
      `[source-revision] orphan sweep reclaimed=${sweep.reclaimedPaths.length} bytes=${sweep.reclaimedBytes}`
      + (sweep.observationUnavailable ? `; retained: ${sweep.observationUnavailable}` : ''));
  } else if (operation === '--sweep-source-revision-uploads') {
    const result = await sweepSourceRevisionUploads({ root: process.argv[3], dryRun: !process.argv.includes('--apply') });
    console.log(JSON.stringify(result));
    if (result.observationUnavailable) process.exitCode = 1;
  }
}

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { finished } from 'node:stream';
import { promisify } from 'node:util';
import { createHappierTempDir, removeHappierTempDirAsync } from '../../../../../packages/cli-common/tempDirOwnership.mjs';
import { assertControllerDiskFloor, COMMIT_GATE_DISK_LOW } from '../../../../../scripts/workspaces/commitGateDiskFloor.mjs';

const runGit = promisify(execFile);
const controlClosed = 'control pipe closed before the revision archive arrived';

/** Controller side: the revision's tracked bytes as one archive, for a host whose
 * mirror has no Git objects. Written once per base a host lacks. */
export async function writeSourceRevisionArchive({ repoDir, revision, outputPath }) {
  await mkdir(dirname(outputPath), { recursive: true });
  await runGit('git', ['-C', repoDir, 'archive', '--format=tar.gz', '-1', '-o', `${outputPath}.tmp`, revision]);
  await rename(`${outputPath}.tmp`, outputPath);
  return outputPath;
}

/** The reload and rolling producer share the existing controller archive pipe. */
export function createSourceRevisionArchiveRequests({ control, output = process.stdout }) {
  const requests = new Map();
  const answer = reply => { requests.get(reply.path)?.(reply); requests.delete(reply.path); };
  control.on('line', line => {
    if (!line.startsWith('base-archive ')) return;
    answer(JSON.parse(line.slice('base-archive '.length)));
  });
  control.on('close', () => {
    for (const path of requests.keys()) answer({ path, error: controlClosed });
  });
  return ({ revision, path }) => new Promise((resolveArchive, reject) => {
    const settle = ({ error, diskRefusal }) => {
      if (!error) { resolveArchive(); return; }
      const failure = new Error(`[source-tree] revision archive for ${revision} unavailable: ${error}`);
      if (diskRefusal?.code === COMMIT_GATE_DISK_LOW) {
        Object.assign(failure, { code: diskRefusal.code, availableBytes: diskRefusal.availableBytes, floorBytes: diskRefusal.floorBytes });
      }
      reject(failure);
    };
    if (control.closed) {
      settle({ error: controlClosed });
      return;
    }
    requests.set(path, settle);
    output.write(`HSTACK_SOURCE_TREE_BASE_ARCHIVE ${JSON.stringify({ revision, path })}\n`);
  });
}

/** One exact source archive can be sent to several hosts during an operation. */
export async function createSourceRevisionArchive({ repoDir, revision }) {
  if (!/^[a-f0-9]{40,64}$/.test(revision ?? '')) throw new Error('invalid revision archive request');
  const scratch = tmpdir();
  assertControllerDiskFloor(scratch);
  const purpose = 'hstack-source-revision-archive';
  const directory = process.platform === 'win32' ? await mkdtemp(join(scratch, `${purpose}-`))
    : createHappierTempDir({ purpose, root: scratch, lifetime: 'process' });
  const close = async () => {
    await removeHappierTempDirAsync(directory).catch(error =>
      console.error(`[source-tree] revision archive cleanup failed (${error.code ?? error.name})`));
  };
  try {
    const localPath = await writeSourceRevisionArchive({ repoDir, revision, outputPath: join(directory, 'revision.tar.gz') });
    return { localPath, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function uploadSourceRevisionArchive({ target, repoDir, request, transferFile, signal }) {
  if (typeof request?.path !== 'string') throw new Error('invalid revision archive request');
  signal.throwIfAborted();
  const { localPath, close } = await createSourceRevisionArchive({ repoDir, revision: request.revision });
  try {
    signal.throwIfAborted();
    await transferFile({ target, direction: 'upload', localPath, remotePath: request.path, signal });
  } finally { await close(); }
}

export function respondToSourceRevisionArchiveRequest({ stream, line, target, repoDir, transferFile, signal, control }) {
  if (stream !== 'stdout' || !line.startsWith('HSTACK_SOURCE_TREE_BASE_ARCHIVE ')) return false;
  if (!control?.writable) return Promise.resolve();
  const request = JSON.parse(line.slice('HSTACK_SOURCE_TREE_BASE_ARCHIVE '.length));
  const closed = new AbortController();
  const unwatch = finished(control, { readable: false }, () => {
    closed.abort(new Error(controlClosed));
  });
  const uploadSignal = signal ? AbortSignal.any([signal, closed.signal]) : closed.signal;
  const reply = { path: request.path };
  return uploadSourceRevisionArchive({ target, repoDir, request, transferFile, signal: uploadSignal })
    .catch(error => {
      reply.error = error instanceof Error ? error.message : String(error);
      if (error?.code === COMMIT_GATE_DISK_LOW) {
        const { code, availableBytes, floorBytes } = error;
        reply.diskRefusal = { code, availableBytes, floorBytes };
      }
    })
    .then(() => {
      if (control.writable) control.write(`base-archive ${JSON.stringify(reply)}\n`);
    })
    .finally(unwatch);
}

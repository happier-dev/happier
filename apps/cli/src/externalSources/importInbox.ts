import { randomUUID } from 'node:crypto';
import { fork, type ChildProcess } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { link, lstat, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateEvent, writeEvent, type PetEvent } from './eventStore';

export interface ImportResult {
  imported: number;
  rejected: number;
  nextCursor?: string;
}

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

async function canonical(root: string): Promise<string> {
  const resolved = await realpath(root).catch((error) => {
    if (missing(error)) return path.resolve(root);
    throw error;
  });
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Copy status events from an explicitly configured shared inbox; preserve unknown files. */
export async function importPinnedInbox(
  externalRoot: string,
  sourceId: string,
  destinationRoot: string,
  afterCursor?: string,
): Promise<ImportResult> {
  if (!path.isAbsolute(externalRoot) || !path.isAbsolute(destinationRoot)) {
    throw new Error('Inbox roots must be absolute');
  }
  const result: ImportResult = { imported: 0, rejected: 0 };
  if (await canonical(externalRoot) === await canonical(destinationRoot)) return result;
  const resolved = await realpath(externalRoot);
  // Walk from the filesystem root using only cwd-relative single components.
  // Each step rejects links and verifies the directory reached before descending.
  const volume = path.parse(resolved).root;
  process.chdir(volume);
  for (const part of path.relative(volume, resolved).split(path.sep).filter(Boolean)) {
    const expected = await lstat(part);
    if (!expected.isDirectory() || expected.isSymbolicLink()) throw new Error('Unsafe source directory');
    process.chdir(part);
    const reached = await lstat('.');
    if (reached.dev !== expected.dev || reached.ino !== expected.ino) {
      throw new Error('Source directory changed');
    }
  }
  const inbox = 'inbox';
  const directory = await lstat(inbox).catch((error) => {
    if (missing(error)) return undefined;
    throw error;
  });
  if (!directory) return result;
  if (!directory.isDirectory() || directory.isSymbolicLink()) return { imported: 0, rejected: 1 };
  // A child process owns this cwd. Relative operations stay on the pinned directory
  // even if any ancestor is renamed or replaced with a symbolic link.
  process.chdir(inbox);
  const pinned = await lstat('.');
  if (pinned.dev !== directory.dev || pinned.ino !== directory.ino) {
    throw new Error('Inbox changed before pinning');
  }
  const destination = await lstat(path.join(destinationRoot, 'inbox')).catch((error) => {
    if (missing(error)) return undefined;
    throw error;
  });
  if (destination?.dev === pinned.dev && destination.ino === pinned.ino) return result;
  const names = (await readdir('.')).filter((file) => file.endsWith('.json')).sort();
  // Advance past retained foreign/invalid files, then wrap on the next scan.
  const next = afterCursor === undefined ? 0 : names.findIndex((name) => name > afterCursor);
  const start = next < 0 ? 0 : next;
  const files = names.slice(start, start + 256);
  if (start + files.length < names.length) result.nextCursor = files.at(-1);
  for (const name of files) {
    const file = name;
    try {
      const stat = await lstat(file).catch((error) => {
        if (missing(error)) return undefined;
        throw error;
      });
      if (!stat) continue;
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) {
        result.rejected++;
        continue;
      }
      const handle = await open(
        file,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      ).catch((error) => {
        if (missing(error) || (error as NodeJS.ErrnoException).code === 'ELOOP') return undefined;
        throw error;
      });
      if (!handle) {
        result.rejected++;
        continue;
      }
      try {
        const opened = await handle.stat();
        if (
          !opened.isFile()
          || opened.size > 65536
          || opened.dev !== stat.dev
          || opened.ino !== stat.ino
        ) {
          result.rejected++;
          continue;
        }
        const buffer = Buffer.alloc(65537);
        let offset = 0;
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset > 65536) {
          result.rejected++;
          continue;
        }
        let event: PetEvent;
        try {
          event = validateEvent(JSON.parse(buffer.subarray(0, offset).toString('utf8')));
        } catch {
          result.rejected++;
          continue;
        }
        if (event.sourceId !== sourceId) {
          result.rejected++;
          continue;
        }
        const current = await lstat(file).catch((error) => {
          if (missing(error)) return undefined;
          throw error;
        });
        if (
          !current
          || !current.isFile()
          || current.isSymbolicLink()
          || current.dev !== opened.dev
          || current.ino !== opened.ino
          || current.size !== opened.size
          || current.mtimeMs !== opened.mtimeMs
        ) {
          result.rejected++;
          continue;
        }
        // writeEvent atomically publishes the same event ID, so a crash before unlink
        // merely replays a duplicate that CoreStore already knows how to ignore.
        try {
          await writeEvent(destinationRoot, event);
        } catch {
          throw Object.assign(new Error('Destination publication failed'), { publication: true });
        }
        result.imported++;
        const published = await lstat(file).catch((error) => {
          if (missing(error)) return undefined;
          throw error;
        });
        if (
          published?.isFile()
          && !published.isSymbolicLink()
          && published.dev === opened.dev
          && published.ino === opened.ino
          && published.size === opened.size
          && published.mtimeMs === opened.mtimeMs
        ) {
          // Atomically detach the name before deleting. A producer may replace its
          // original name at any point; that replacement must remain untouched.
          const claim = `.sourcepet-claim-${randomUUID()}.json`;
          try {
            await rename(file, claim);
            const claimed = await lstat(claim);
            if (
              claimed.isFile()
              && claimed.dev === opened.dev
              && claimed.ino === opened.ino
              && claimed.size === opened.size
              && claimed.mtimeMs === opened.mtimeMs
            ) {
              await unlink(claim);
            } else {
              result.rejected++;
              // link is no-clobber: preserve a newer original name. A retained claim
              // remains a JSON event and is recoverable by the next scan after a crash.
              try {
                await link(claim, file);
                await unlink(claim);
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
              }
            }
          } catch (error) {
            if (!missing(error)) throw error;
          }
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as { publication?: boolean }).publication) throw error;
      result.rejected++;
    }
  }
  return result;
}

export interface InboxWorker {
  kill: () => unknown;
  on: (event: string, listener: (...args: any[]) => void) => unknown;
}

type InboxWorkerMessage = Readonly<{ ok?: unknown; result?: ImportResult }>;

/** A kill request does not release a Windows cwd lock: normal completion waits for exit. */
export function waitForInboxWorker(
  worker: InboxWorker,
  options: { timeoutMs?: number; exitGraceMs?: number } = {},
): Promise<ImportResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stopping = false;
    let outcome: { error?: Error; value?: ImportResult } | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const settle = (error?: Error, value?: ImportResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (grace) clearTimeout(grace);
      if (error) reject(error);
      else resolve(value!);
    };
    const stop = (error?: Error, value?: ImportResult) => {
      if (settled || stopping) return;
      stopping = true;
      outcome = { error, value };
      clearTimeout(timeout);
      // Only the timeout escape hatch may settle without exit. A stuck worker must
      // not retain the main polling task forever, even when the OS cannot reap it.
      grace = setTimeout(
        () => settle(new Error('Source inbox timed out while stopping worker')),
        options.exitGraceMs ?? 1000,
      );
      try {
        worker.kill();
      } catch {
        /* Wait for exit/close or the bounded cleanup timeout. */
      }
    };
    const timeout = setTimeout(() => stop(new Error('Source inbox timed out')), options.timeoutMs ?? 5000);
    const exited = () => {
      if (outcome) settle(outcome.error, outcome.value);
      else settle(new Error('Source inbox worker stopped'));
    };
    worker.on('message', (message: InboxWorkerMessage) => {
      if (message?.ok) stop(undefined, message.result);
      else stop(new Error('Source inbox import failed'));
    });
    worker.on('error', () => stop(new Error('Source inbox worker unavailable')));
    worker.on('exit', exited);
    // Node emits close without exit when spawning fails. UtilityProcess uses exit.
    worker.on('close', exited);
  });
}

type ElectronUtilityProcess = {
  kill: () => unknown;
  on: (event: string, listener: (...args: any[]) => void) => unknown;
  postMessage: (message: unknown) => void;
  emit: (event: string, error: Error) => unknown;
};

type ElectronUtilityModule = {
  utilityProcess: {
    fork: (
      modulePath: string,
      args: string[],
      options: { stdio: string; serviceName: string },
    ) => ElectronUtilityProcess;
  };
};

function resolveImportInboxWorkerPath(): { file: string; execArgv: string[] } {
  const modulePath = fileURLToPath(import.meta.url);
  if (modulePath.endsWith('.ts')) {
    return {
      file: fileURLToPath(new URL('./importInboxWorker.ts', import.meta.url)),
      execArgv: ['--import', 'tsx'],
    };
  }
  const candidates = [
    fileURLToPath(new URL('./importInboxWorker.mjs', import.meta.url)),
    fileURLToPath(new URL('./externalSources/importInboxWorker.mjs', import.meta.url)),
  ];
  const workerFile = candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
  return { file: workerFile, execArgv: [] };
}

/** Every import runs outside the main process: a slow mount cannot freeze polling. */
export async function importInbox(
  externalRoot: string,
  sourceId: string,
  destinationRoot: string,
  afterCursor?: string,
): Promise<ImportResult> {
  const worker = resolveImportInboxWorkerPath();
  const request = { externalRoot, sourceId, destinationRoot, afterCursor };
  if (process.versions.electron) {
    const electronModule = 'electron';
    const { utilityProcess } = await import(electronModule) as ElectronUtilityModule;
    let utility: ElectronUtilityProcess;
    try {
      utility = utilityProcess.fork(worker.file, [], {
        stdio: 'ignore',
        serviceName: 'SourcePet inbox import',
      });
    } catch {
      throw new Error('Source inbox worker unavailable');
    }
    const result = waitForInboxWorker({
      kill: () => utility.kill(),
      on: (event, listener) => {
        if (event === 'message' || event === 'error' || event === 'exit') {
          utility.on(event, listener);
        }
      },
    });
    utility.on('spawn', () => {
      try {
        utility.postMessage(request);
      } catch {
        utility.emit('error', new Error('Source inbox worker unavailable'));
      }
    });
    return result;
  }
  let child: ChildProcess;
  try {
    child = fork(worker.file, [], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: worker.execArgv,
    });
  } catch {
    throw new Error('Source inbox worker unavailable');
  }
  const result = waitForInboxWorker(child);
  try {
    child.send(request, (error) => {
      if (error) child.emit('error', new Error('Source inbox worker unavailable'));
    });
  } catch {
    child.emit('error', new Error('Source inbox worker unavailable'));
  }
  return result;
}

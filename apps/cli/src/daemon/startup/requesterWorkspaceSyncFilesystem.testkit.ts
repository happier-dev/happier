import { AsyncLocalStorage } from 'node:async_hooks';

export const requesterWorkspaceSyncTargetInstallationFiles = new AsyncLocalStorage<Readonly<{ path: string; backingPath: string }>>();

/** Both identity and KEM seed reads use the receiver's own installation file. */
export function requesterWorkspaceSyncInstallationPath<P>(path: P) {
  const selected = requesterWorkspaceSyncTargetInstallationFiles.getStore();
  return selected && String(path) === selected.path ? selected.backingPath : path;
}

export function requesterWorkspaceSyncInstallationFilesystemBoundary(actual: typeof import('node:fs')): typeof import('node:fs') {
  return { ...actual,
    readFileSync: ((path: Parameters<typeof actual.readFileSync>[0], ...args: unknown[]) =>
      Reflect.apply(actual.readFileSync, actual, [requesterWorkspaceSyncInstallationPath(path), ...args])) as typeof actual.readFileSync,
    statSync: ((path: Parameters<typeof actual.statSync>[0], ...args: unknown[]) =>
      Reflect.apply(actual.statSync, actual, [requesterWorkspaceSyncInstallationPath(path), ...args])) as typeof actual.statSync,
  };
}

export function requesterWorkspaceSyncInstallationPromisesBoundary(
  actual: typeof import('node:fs/promises'),
  accountLookups?: ReadonlyMap<string, string>,
): typeof import('node:fs/promises') {
  return {
    ...actual,
    // Preserve the Node overloads when forwarding the original read options.
    readFile: ((path: Parameters<typeof actual.readFile>[0], ...args: unknown[]) =>
      (accountLookups && readRequesterWorkspaceSyncAccountFile(accountLookups, path, args[0]))
      ?? Reflect.apply(actual.readFile, actual, [requesterWorkspaceSyncInstallationPath(path), ...args])) as typeof actual.readFile,
  };
}

/** Project native setup can read the local account database before falling back to getent. */
export function readRequesterWorkspaceSyncAccountFile(accountLookups: ReadonlyMap<string, string>, path: unknown, encoding: unknown) {
  if ((path !== '/etc/passwd' && path !== '/etc/group') || encoding !== 'utf8' || accountLookups.size === 0) return undefined;
  const database = path.slice('/etc/'.length);
  const lookupPrefix = JSON.stringify(['--service=files', database]).slice(0, -1) + ',';
  const records = [...accountLookups].filter(([key]) => key.startsWith(lookupPrefix)).map(([, record]) => record);
  return Promise.resolve(records.join(''));
}

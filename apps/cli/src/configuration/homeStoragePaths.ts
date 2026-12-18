import { join } from 'node:path';

/** Canonical Home-local paths shared by configuration and information pages. */
export function resolveCliHomeStoragePaths(happyHomeDir: string) {
  const recordingsDir = join(happyHomeDir, '.happier', 'tmp', 'browser-recordings');
  return {
    recordingsDir,
    // Source-only recording custody is disclosed and collected through the recorder catalog.
    // The disk index can outlive individual recordings and does not carry their requester.
    privateCaptureRecordingsDir: join(recordingsDir, 'standalone'),
    logsDir: join(happyHomeDir, 'logs'),
    settingsFile: join(happyHomeDir, 'settings.json'),
    serversDir: join(happyHomeDir, 'servers'),
    // Per user, never the OS temp default: a shared /tmp/node-compile-cache created by another user
    // makes Node's cache fail for everyone else.
    compileCacheDir: join(happyHomeDir, 'cache', 'node-compile-cache'),
  };
}

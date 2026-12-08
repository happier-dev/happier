import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { verifyProtectedLocalStatePath } from '@/utils/fs/protectedLocalState';

export type TmuxSocketRuntime = Readonly<{
  platform: NodeJS.Platform;
  execPath: string;
  uid: number | undefined;
}>;

const MACOS_SOCKET_PARENT = '/tmp';

function managedSocketPrefix(uid: number): string {
  return `happier-tmux-${uid}-`;
}

export function resolveMacOSTmuxSocketRoot(
  happyHomeDir: string,
  runtime: TmuxSocketRuntime = { platform: process.platform, execPath: process.execPath, uid: process.getuid?.() },
): string | undefined {
  if (runtime.platform !== 'darwin' || runtime.uid === undefined) return undefined;

  // macOS attributes new panes to whoever started the tmux server. A CLI update
  // can change the responsible executable path while that server is still alive.
  const scope = createHash('sha256').update(happyHomeDir).update('\0').update(runtime.execPath).digest('hex').slice(0, 24);
  // Keep room for tmux's tmux-<uid>/default suffix in a Unix socket address.
  return join(MACOS_SOCKET_PARENT, `${managedSocketPrefix(runtime.uid)}${scope}`);
}

export async function prepareTmuxSocketRoot(root: string): Promise<void> {
  const uid = process.getuid?.();
  if (uid !== undefined && dirname(root) === MACOS_SOCKET_PARENT && basename(root).startsWith(managedSocketPrefix(uid))) {
    // The parent is shared. Admit an existing root only after verifying it.
    try {
      await mkdir(root, { mode: 0o700 });
    } catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'EEXIST') throw error;
    }
    await verifyProtectedLocalStatePath(root, 'directory');
    return;
  }
  await mkdir(root, { recursive: true });
}

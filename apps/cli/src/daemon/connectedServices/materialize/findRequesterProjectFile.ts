import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const exists = (path: string) => stat(path).then(() => true, () => false);

/**
 * The nearest declared settings file of the project a requester works in, up to the top of its repository.
 * Outside a repository only the opened folder counts. The computer owner's own folder and everything
 * above it never belong to a project.
 */
export async function findRequesterProjectFile(directory: string, names: readonly string[]): Promise<string | null> {
  const start = resolve(directory);
  const ownerHome = await realpath(homedir()).catch(() => homedir());
  let nearest: Readonly<{ path: string; directory: string }> | null = null;
  for (let current = start; ; current = dirname(current)) {
    const outside = dirname(current) === current || await realpath(current).catch(() => current) === ownerHome;
    if (!outside && !nearest) {
      for (const name of names) {
        if (!await exists(join(current, name))) continue;
        nearest = { path: join(current, name), directory: current };
        break;
      }
    }
    if (outside) return nearest?.directory === start ? nearest.path : null;
    if (await exists(join(current, '.git'))) return nearest?.path ?? null;
  }
}

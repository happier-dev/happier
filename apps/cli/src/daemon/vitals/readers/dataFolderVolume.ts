import { realpath } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';

/** Resolve filesystem links before matching the data folder to the reader's measured mounts. */
export async function resolveDataFolderVolumeId(input: Readonly<{
    dataPath?: string;
    platform: 'linux' | 'darwin' | 'win32';
    volumes: readonly Readonly<{ id: string; mount: string }>[];
    /** A procfs fixture's filesystem boundary; absent in the daemon. */
    root?: string;
}>): Promise<string | undefined> {
    if (!input.dataPath) return undefined;
    const paths = input.platform === 'win32' ? win32 : posix;
    let dataPath: string;
    try {
        dataPath = await realpath(input.root ? join(input.root, input.dataPath) : input.dataPath);
        if (input.root) {
            const relative = posix.relative(await realpath(input.root), dataPath);
            if (relative === '..' || relative.startsWith('../') || posix.isAbsolute(relative)) return undefined;
            dataPath = posix.join('/', relative);
        }
    } catch { return undefined; }
    let selected: (typeof input.volumes)[number] | undefined;
    for (const volume of input.volumes) {
        const relative = paths.relative(volume.mount, dataPath);
        if (relative === '..' || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)) continue;
        if (!selected || paths.normalize(volume.mount).length > paths.normalize(selected.mount).length) selected = volume;
    }
    return selected?.id;
}

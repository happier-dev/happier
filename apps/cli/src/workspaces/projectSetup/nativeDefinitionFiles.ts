import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import { ProjectNativeFilePathV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';

export type ProjectDefinitionFileRead =
    | { kind: 'read'; content: string }
    | { kind: 'absent' }
    | { kind: 'refused'; code: 'outside_root' | 'unreadable_definition' };

export type ProjectDefinitionFileBytesRead =
    | { kind: 'read'; bytes: Buffer }
    | Exclude<ProjectDefinitionFileRead, { kind: 'read' }>;

function contained(root: string, path: string): boolean {
    const pathFromRoot = relative(root, path);
    return pathFromRoot !== '..' && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot);
}

/** Readonly native-file boundary shared by builtins and admitted passive plugin detection. */
export async function readProjectDefinitionFile(
    root: string,
    file: string,
    options?: Readonly<{ actualRoot?: string; actualPath?: string }>,
): Promise<ProjectDefinitionFileRead> {
    const result = await readProjectDefinitionFileBytes(root, file, options);
    return result.kind === 'read' ? { kind: 'read', content: result.bytes.toString('utf8') } : result;
}

/** Explicit setup inputs retain their raw bytes through the same contained file owner. */
export async function readProjectDefinitionFileBytes(
    root: string,
    file: string,
    options?: Readonly<{ actualRoot?: string; actualPath?: string }>,
): Promise<ProjectDefinitionFileBytesRead> {
    if (!ProjectNativeFilePathV1Schema.safeParse(file).success || isAbsolute(file) || win32.isAbsolute(file)) return { kind: 'refused', code: 'outside_root' };
    const path = resolve(root, file.replaceAll('\\', '/'));
    if (!contained(resolve(root), path)) return { kind: 'refused', code: 'outside_root' };
    try {
        const ws = currentWorkspaceSource();
        const [actualRoot, actualPath] = options?.actualRoot !== undefined && options?.actualPath !== undefined
            ? [options.actualRoot, options.actualPath]
            : options?.actualRoot !== undefined
                ? [options.actualRoot, await ws.realpath(path)]
                : await Promise.all([ws.realpath(root), ws.realpath(path)]);
        if (!contained(actualRoot, actualPath)) return { kind: 'refused', code: 'outside_root' };
        return { kind: 'read', bytes: await ws.readFile(actualPath) };
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { kind: 'absent' };
        return { kind: 'refused', code: 'unreadable_definition' };
    }
}

import { relative, resolve } from 'node:path';
import type { ProjectNativeRefV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';

/** Native reference identity shared by passive Project discovery and native resolution. */
export function projectNativeSourceKey(root: string, source: ProjectNativeRefV1): string {
    return JSON.stringify([source.kind, source.kind === 'native' ? source.tool : [source.adapter.pluginId, source.adapter.localId],
        relative(resolve(root), resolve(root, source.file.replaceAll('\\', '/'))).replaceAll('\\', '/'), source.target]);
}

import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

/** Read the package manager's patch authority; postinstall never applies patches. */
export function readPnpmPatches(repoRootDir) {
    const workspace = parse(fs.readFileSync(path.join(repoRootDir, 'pnpm-workspace.yaml'), 'utf8'));
    return Object.entries(workspace.patchedDependencies ?? {}).map(([specifier, patchFile]) => {
        // A key is `name` or `name@version`; the scope's leading `@` is not a separator.
        const separator = specifier.lastIndexOf('@');
        return {
            packageName: separator > 0 ? specifier.slice(0, separator) : specifier,
            version: separator > 0 ? specifier.slice(separator + 1) : null,
            patchFile: path.resolve(repoRootDir, patchFile),
        };
    });
}

/** Whether pnpm applied this patch to an installed copy with the given version. */
export function pnpmPatchAppliesToVersion(patch, installedVersion) {
    // Exact versions select one copy; a name-only key or a range is checked against every copy.
    return patch.version === null || !/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(patch.version)
        || patch.version === installedVersion;
}

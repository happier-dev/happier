import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

const reactPeers = new Set(['react', 'react-dom', 'react-native']);

function packageName(specifier) {
    if (specifier.startsWith('.') || isAbsolute(specifier)) return null;
    return specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
}

export function inspectMetroInstalledDependencies(graph) {
    const manifests = new Map();
    const scopes = new Map();
    const privateDependencies = new Map();
    const packageRoots = new Map();

    function manifestAt(directory) {
        if (!manifests.has(directory)) {
            try {
                const path = realpathSync(directory);
                const data = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
                manifests.set(directory, data.name && data.version ? { directory, path, data } : null);
            } catch (error) {
                if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
                manifests.set(directory, null);
            }
        }
        return manifests.get(directory);
    }

    function containingPackage(directory) {
        if (!scopes.has(directory)) {
            const parent = dirname(directory);
            scopes.set(directory, manifestAt(directory) ?? (parent === directory ? null : containingPackage(parent)));
        }
        return scopes.get(directory);
    }

    for (const module of graph.dependencies.values()) {
        // Expo adds virtual modules whose ids are not filesystem paths.
        if (!isAbsolute(module.path)) continue;
        const owner = containingPackage(dirname(module.path));
        if (!owner) continue;
        for (const { absolutePath, data: { name: specifier } } of module.dependencies.values()) {
            const name = packageName(specifier);
            if (!name || !absolutePath || !isAbsolute(absolutePath)) continue;
            const selected = containingPackage(dirname(absolutePath));
            if (selected?.data.name !== name) continue;

            const roots = packageRoots.get(name) ?? new Map();
            roots.set(selected.path, selected.data.version);
            packageRoots.set(name, roots);

            const declared = owner.data.optionalDependencies?.[name] ?? owner.data.dependencies?.[name];
            if (!declared || reactPeers.has(name)) continue;
            // Metro owns export conditions and extensions. The installed manifest alone
            // answers which package is nearest, independent of its public entrypoint.
            for (const modules of createRequire(module.path).resolve.paths(name) ?? []) {
                const distance = relative(owner.directory, modules);
                if (distance === '..' || distance.startsWith(`..${sep}`) || isAbsolute(distance)) break;
                const expected = manifestAt(join(modules, name));
                if (expected?.data.name !== name) continue;
                const key = JSON.stringify([owner.path, name, expected.path, selected.path]);
                privateDependencies.set(key, {
                    importer: { path: owner.path, name: owner.data.name, version: owner.data.version },
                    dependency: name,
                    declared,
                    nearest: { path: expected.path, version: expected.data.version },
                    selected: { path: selected.path, version: selected.data.version },
                    specifier,
                });
                break;
            }
        }
    }

    return { privateDependencies: [...privateDependencies.values()], packageRoots };
}

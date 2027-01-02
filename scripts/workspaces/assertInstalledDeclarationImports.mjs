import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

import { readImportSpecifiers } from './readImportSpecifiers.mjs';

export function assertInstalledDeclarationImports(ts, packageRoot, manifest) {
  const options = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    resolveJsonModule: true,
  };
  const host = ts.sys;
  const cache = ts.createModuleResolutionCache(packageRoot, host.realpath, options);
  const roots = [
    manifest.types,
    ...Object.values(manifest.exports ?? {}).map((entry) => entry?.types),
  ].filter((target) => typeof target === 'string').map((target) => resolve(packageRoot, target));
  const pending = new Set(roots);
  for (const file of pending) {
    const { specifiers, referencedFiles } = readImportSpecifiers(readFileSync(file, 'utf8'), { file, require: true });
    const mode = file.endsWith('.d.cts') ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext;
    for (const specifier of specifiers) {
      // Check the installed package's own edges and workspace dependencies.
      // Host-supplied ambient modules are checked by the author fixture.
      const packageRelative = /^\.{1,2}\//u.test(specifier);
      if (!packageRelative && !specifier.startsWith('#') && !specifier.startsWith('@happier-dev/')) continue;
      const { resolvedModule } = ts.resolveModuleName(specifier, file, options, host, cache, undefined, mode);
      const target = resolvedModule?.resolvedFileName;
      if (!target || (!/\.d\.[cm]?ts$/u.test(target) && !target.endsWith('.json'))) {
        throw new Error(`Unresolved installed declaration import ${specifier} in ${relative(packageRoot, file)}`);
      }
      if (/\.d\.[cm]?ts$/u.test(target) && isOwned(target)) pending.add(target);
    }
    for (const specifier of referencedFiles) {
      const target = resolve(file, '..', specifier);
      if (!host.fileExists(target)) {
        throw new Error(`Unresolved installed declaration reference ${specifier} in ${relative(packageRoot, file)}`);
      }
      if (isOwned(target)) pending.add(target);
    }
  }

  function isOwned(file) {
    const path = relative(packageRoot, file);
    return !isAbsolute(path) && !path.split(/[\\/]/u).some((part) => part === '..' || part === 'node_modules');
  }
}

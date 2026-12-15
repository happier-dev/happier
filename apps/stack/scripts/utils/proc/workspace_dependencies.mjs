export function collectInternalWorkspaceDependencyNames(
  pkgJson,
  currentPkgName = '',
  { workspacePackageNames = null } = {},
) {
  const knownWorkspacePackageNames = workspacePackageNames
    ? new Set(workspacePackageNames)
    : null;
  const names = new Set();
  for (const source of [pkgJson?.dependencies, pkgJson?.optionalDependencies, pkgJson?.devDependencies]) {
    if (!source || typeof source !== 'object') continue;
    for (const name of Object.keys(source)) {
      const isInternalWorkspace = knownWorkspacePackageNames
        ? knownWorkspacePackageNames.has(name)
        : name.startsWith('@happier-dev/');
      if (!isInternalWorkspace || name === currentPkgName) continue;
      names.add(name);
    }
  }
  return Array.from(names);
}

/** @param {string} text */
export function extractLocalImportSpecifiersFromJs(text) {
  const source = String(text ?? '');
  const out = new Set();
  const bareImport = /^\s*import\s+["'](\.\/[^"']+|\.\.\/[^"']+)["']/gm;
  for (;;) {
    const match = bareImport.exec(source);
    if (!match) break;
    const specifier = String(match[1] ?? '').trim();
    if (specifier) out.add(specifier);
  }

  const fromImport = /^\s*(?:import|export)\b[\s\w{},*]*?\bfrom\s+["'](\.\/[^"']+|\.\.\/[^"']+)["']/gm;
  for (;;) {
    const match = fromImport.exec(source);
    if (!match) break;
    const specifier = String(match[1] ?? '').trim();
    if (specifier) out.add(specifier);
  }
  return [...out];
}

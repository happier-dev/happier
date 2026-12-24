/**
 * Public workspace exports, including producer Plugin declarations, share one
 * canonical dependency closure. esbuild includes only the imported modules.
 * @param {readonly Readonly<{packageName: string, srcDir: string}>[]} bundles
 * @returns {Readonly<Record<string, string>>}
 */
export function selectCanonicalRuntimeWorkspacePackageRoots(bundles) {
  /** @type {Record<string, string>} */
  const roots = {};
  for (const bundle of bundles) {
    if (Object.hasOwn(roots, bundle.packageName)) {
      throw new Error(`Duplicate canonical workspace package root for '${bundle.packageName}'`);
    }
    roots[bundle.packageName] = bundle.srcDir;
  }
  return Object.freeze(roots);
}

/**
 * @param {string} repoRoot
 * @param {readonly Readonly<{packageName: string, srcDir: string}>[]} bundles
 * @param {Parameters<typeof import('../../../../../scripts/workspaces/ensureWorkspacePackagesBuilt.mjs').ensureWorkspacePackagesBuiltByName>[2]} [buildOptions]
 * @param {ReadonlySet<string>} [failedPackageNames] packages this build already failed to compile
 */
export async function prepareCanonicalRuntimeWorkspacePackages(repoRoot, bundles, buildOptions = {}, failedPackageNames = new Set()) {
  const roots = selectCanonicalRuntimeWorkspacePackageRoots(bundles);
  const { ensureWorkspacePackagesBuiltByName } = await import('../../../../../scripts/workspaces/ensureWorkspacePackagesBuilt.mjs');
  // The canonical publisher alone decides freshness, including changed and
  // deleted source exports. Artifact aliases can then consume its dist output.
  await ensureWorkspacePackagesBuiltByName(repoRoot, Object.keys(roots).filter(name => !failedPackageNames.has(name)), {
    ...buildOptions,
    includeDevDependencies: false,
    publicationMode: 'artifact',
  });
  return roots;
}

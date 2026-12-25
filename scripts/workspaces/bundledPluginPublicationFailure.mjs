import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH, isPluginTestSupportPath, parseBundledPluginPublicationFailures, readBundledPluginUiArtifactsDigest } from '../../packages/cli-common/bundledPluginPublicationPolicy.mjs';
import { BuildInputDriftError, WorkspacePackageBuildError } from './buildInputConvergence.mjs';

const MAX_DIAGNOSTIC_BYTES = 2_048;
const HOST_SOURCE_ROOTS = ['apps/cli/src', 'packages/cli-common/src'];
const BUNDLED_PLUGIN_SPECIFIER = /^@happier-dev\/plugins-[^/]+/u;

function importsValue(ts, statement) {
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (!clause) return true;
    if (clause.isTypeOnly) return false;
    return Boolean(clause.name) || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)
      || clause.namedBindings.elements.some((element) => !element.isTypeOnly);
  }
  return ts.isExportDeclaration(statement) && !statement.isTypeOnly
    && (!statement.exportClause || !ts.isNamedExports(statement.exportClause)
      || statement.exportClause.elements.some((element) => !element.isTypeOnly));
}

/**
 * Bundled plugins the CLI imports while it loads: without one of them it doesn't start. A type
 * import and an `import()` inside a function don't count. Read from the source each time.
 */
export function readHostRequiredBundledPlugins(repoRoot) {
  const ts = createRequire(import.meta.url)('typescript');
  const required = new Set();
  const visit = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        if (!['__tests__', '__mocks__', 'node_modules'].includes(entry.name) && !isPluginTestSupportPath(entry.name)) visit(path);
        continue;
      }
      if (!/\.[cm]?[jt]sx?$/u.test(entry.name) || /\.(?:test|spec|d)\./u.test(entry.name) || isPluginTestSupportPath(entry.name)) continue;
      const source = readFileSync(path, 'utf8');
      if (!source.includes('@happier-dev/plugins-')) continue;
      for (const statement of ts.createSourceFile(path, source, ts.ScriptTarget.Latest).statements) {
        const specifier = statement.moduleSpecifier;
        if (!specifier || !ts.isStringLiteral(specifier) || !importsValue(ts, statement)) continue;
        const packageName = specifier.text.match(BUNDLED_PLUGIN_SPECIFIER)?.[0];
        if (packageName) required.add(packageName);
      }
    }
  };
  for (const sourceRoot of HOST_SOURCE_ROOTS) visit(resolve(repoRoot, sourceRoot));
  return required;
}

/** A development build leaves out a failed plugin unless the CLI needs it to start. A release refuses every failure. */
export function assertHostCanExcludeBundledPlugin(repoRoot, packageName, originalError) {
  if (!readHostRequiredBundledPlugins(repoRoot).has(packageName)) return;
  const detail = originalError instanceof Error ? originalError.message : String(originalError ?? '').trim();
  throw new Error(
    `Bundled plugin '${packageName}' is required by host code${detail ? `: ${detail}` : ''}`,
    originalError instanceof Error ? { cause: originalError } : undefined,
  );
}

export function resolveBundledPluginPublicationFailuresPath(repoRoot) {
  return resolve(repoRoot, 'apps', 'cli', BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH);
}

export function readBundledPluginPublicationFailures(repoRoot) {
  let raw;
  try {
    raw = readFileSync(resolveBundledPluginPublicationFailuresPath(repoRoot), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return parseBundledPluginPublicationFailures(raw);
}

export function resolveBundledPluginPublicationFailures(repoRoot, failures, evaluatedPackageNames) {
  const evaluated = evaluatedPackageNames === undefined ? null : new Set(evaluatedPackageNames);
  const byPackage = new Map((evaluated === null ? [] : readBundledPluginPublicationFailures(repoRoot)
    .filter((failure) => !evaluated.has(failure.packageName)))
    .map((failure) => [failure.packageName, failure]));
  for (const failure of failures) byPackage.set(failure.packageName, failure);
  return [...byPackage.values()].sort((a, b) => a.packageName.localeCompare(b.packageName));
}

export function writeBundledPluginPublicationFailures(repoRoot, failures, evaluatedPackageNames) {
  const path = resolveBundledPluginPublicationFailuresPath(repoRoot);
  const sorted = resolveBundledPluginPublicationFailures(repoRoot, failures, evaluatedPackageNames);
  const output = `${JSON.stringify(sorted)}\n`;
  try {
    if (readFileSync(path, 'utf8') === output) return;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.tmp.${process.pid}.${randomUUID()}`;
  writeFileSync(temporaryPath, output, 'utf8');
  renameSync(temporaryPath, path);
}

function boundedMessage(value) {
  const source = String(value ?? '').trim() || 'Bundled plugin publication failed';
  let result = '';
  let bytes = 0;
  for (const character of source) {
    const nextBytes = Buffer.byteLength(character, 'utf8');
    if (bytes + nextBytes > MAX_DIAGNOSTIC_BYTES) break;
    result += character;
    bytes += nextBytes;
  }
  return result;
}

function readPluginId(repoRoot, packageName) {
  const packageId = packageName.replace(/^@happier-dev\/plugins-/, '');
  try {
    const manifest = JSON.parse(readFileSync(resolve(
      repoRoot, 'packages', 'plugins', packageId, '.happier-plugin', 'plugin.json',
    ), 'utf8'));
    if (typeof manifest?.id === 'string' && manifest.id.trim()) return manifest.id.trim();
  } catch {
    // A failed manifest producer can leave no serialized manifest. The package
    // identity still needs a stable catalog row for its build diagnostic.
  }
  return `happier.${packageId}`;
}

export function createBundledPluginPublicationFailure({
  repoRoot,
  packageName,
  pluginId = readPluginId(repoRoot, packageName),
  code = 'plugin_package_build_failed',
  retainsPublishedArtifact = false,
  error,
}) {
  // Moving inputs are a phase failure, not optional-plugin unavailability.
  if (error instanceof BuildInputDriftError) throw error;
  try {
    // Retaining a published artifact, like UI-only unavailability, does not
    // exclude the required daemon/runtime package from the host closure.
    if (code !== 'plugin_ui_artifact_invalid' && !retainsPublishedArtifact) assertHostCanExcludeBundledPlugin(repoRoot, packageName, error);
  } catch (requiredPluginError) {
    // Keep the host policy's diagnostic while preserving the command's
    // terminal classification for the enclosing generator request.
    if (error instanceof WorkspacePackageBuildError) throw new WorkspacePackageBuildError(requiredPluginError);
    throw requiredPluginError;
  }
  return Object.freeze({
    packageName,
    pluginId,
    diagnostic: Object.freeze({
      code,
      message: boundedMessage(error instanceof Error ? error.message : error),
    }),
    ...(readHostRequiredBundledPlugins(repoRoot).has(packageName) ? { requiredByHost: true } : {}),
    // A UI record is scoped to the graph it evaluated, so readers can tell it from
    // a later publication of that package (a stale per-host record never applies).
    ...(code === 'plugin_ui_artifact_invalid' ? {
      uiArtifactsDigest: readBundledPluginUiArtifactsDigest(
        resolve(repoRoot, 'packages', 'plugins', packageName.replace(/^@happier-dev\/plugins-/, '')),
      ),
    } : {}),
  });
}

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { workspaceSourceCompilerPaths } from '../../packages/cli-common/sourceRuntimeEntries.mjs';

export const DIST_TEST_EXCLUDES = ['test', 'spec', 'testSupport', 'test-d']
  .flatMap((kind) => [`**/*.${kind}.ts`, `**/*.${kind}.tsx`, `**/${kind}/**`]);
const DIST_TEST_SOURCE_PATTERN = /(?:\.(?:test|spec|testSupport|test-d)\.tsx?$|(?:^|[\\/])(?:test|spec|testSupport|test-d)[\\/])/u;

export function createDistTypeScriptProjectConfig({ projectPath, compilerOptions = {} }) {
  const projectDir = dirname(projectPath);
  const manifestPath = resolve(projectDir, 'package.json');
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : undefined;
  // Cached emitter configs live outside the package, where TS cannot reverse
  // self-imports from dist to source. Never read output that this emitter replaces.
  const selfPaths = manifest?.name ? workspaceSourceCompilerPaths(new Map([
    [manifest.name, { root: projectDir, manifest }],
  ])) : {};
  // The retained TypeScript API owns config parsing and effective type roots.
  // Compilation and option validation use resolveTypeScriptCliInvocation.
  const config = ts.getParsedCommandLineOfConfigFile(projectPath, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  });
  const exclude = config.raw.exclude ?? [
    'node_modules', 'bower_components', 'jspm_packages',
    ...(config.options.outDir ? [config.options.outDir] : []),
  ];
  const distConfig = {
    extends: projectPath,
    // An isolated compiler tree lives outside the package. Default @types
    // lookup follows the top-level config, so anchor it to the original project.
    // Explicit roots retain the path base of the config that defines them.
    compilerOptions: {
      ...(!config.options.typeRoots ? {
        typeRoots: ts.getEffectiveTypeRoots(config.options, {
          getCurrentDirectory: () => projectDir,
        }),
      } : {}),
      ...compilerOptions,
      ...(compilerOptions.paths || Object.keys(selfPaths).length ? {
        paths: {
          ...Object.fromEntries(Object.entries(config.options.paths ?? {}).map(([key, targets]) => [key,
            targets.map(target => resolve(config.options.baseUrl ?? config.options.pathsBasePath ?? projectDir, target))])),
          ...selfPaths,
          ...compilerOptions.paths,
        },
      } : {}),
    },
    exclude: [...exclude, ...DIST_TEST_EXCLUDES].map((path) => resolve(projectDir, path)),
    // Explicit roots are not affected by exclude; preserve production roots
    // while removing test roots even when a package uses a files list.
    ...(Array.isArray(config.raw.files) ? {
      files: config.raw.files
        .filter((path) => !DIST_TEST_SOURCE_PATTERN.test(path))
        .map((path) => resolve(projectDir, path)),
    } : {}),
  };
  return distConfig;
}

import { pathToFileURL } from 'node:url';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync, spawn as spawnChildProcess, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { createTempDirSync } from '../../src/testkit/fs/tempDir';
import { collectPkgrollInputPaths, resolvePkgrollCliPath, runPkgrollBuild } from '../runPkgrollBuild.mjs';
import { resolveTypeScriptCliInvocation } from '../../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs';
import { sourceBuildNodeArgs } from '../../../stack/scripts/utils/proc/sourceBuildNodeArgs.mjs';
import { bundleWorkspacePackage } from '../../../../packages/cli-common/src/workspaces/index';

const cliPackageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function runRealPkgrollSource(source: string, format: 'esm' | 'cjs' = 'esm',
  prepareRuntimeDependencies?: (packageRoot: string) => void) {
  const fixtureParent = join(cliPackageRoot, '.project', 'tmp');
  mkdirSync(fixtureParent, { recursive: true });
  // Keep the actual CLI package-local and hoisted dependency resolution ancestry.
  const packageRoot = createTempDirSync('pkgroll-runtime-resolution-', fixtureParent);
  const packageJsonPath = join(packageRoot, 'package.json');
  const cliManifest = JSON.parse(readFileSync(join(cliPackageRoot, 'package.json'), 'utf8'));
  const outputDir = 'dist.staging.test';
  const outputFile = format === 'esm' ? 'index.mjs' : 'index.cjs';
  try {
    writeFileSync(packageJsonPath, JSON.stringify({
      ...cliManifest,
      name: '@happier-dev/pkgroll-runtime-resolution-fixture',
      main: `./dist/${outputFile}`,
      module: undefined,
      types: undefined,
      exports: { '.': `./dist/${outputFile}`, './secondary': `./dist/secondary.${format === 'esm' ? 'mjs' : 'cjs'}` },
      imports: undefined,
      bin: undefined,
    }), 'utf8');
    mkdirSync(join(packageRoot, 'src'));
    writeFileSync(join(packageRoot, 'src', 'index.ts'), source, 'utf8');
    // The real CLI has several entries in each format. Exercise any shared
    // Pkgroll chunks rather than accepting a single-entry-only repair.
    writeFileSync(join(packageRoot, 'src', 'secondary.ts'), source, 'utf8');
    prepareRuntimeDependencies?.(packageRoot);
    await runPkgrollBuild({ packageJsonPath, outputDir, pkgrollCliPath: resolvePkgrollCliPath() });
    return spawnSync(process.execPath, [join(packageRoot, outputDir, outputFile)], {
      cwd: packageRoot,
      env: { ...process.env, NODE_PATH: '' },
      encoding: 'utf8',
    });
  } finally {
    rmSync(packageRoot, { recursive: true, force: true });
  }
}

function writeIsolatedPkgrollRepo(prefix: string) {
  const repoRoot = createTempDirSync(prefix);
  const packageRoot = join(repoRoot, 'apps', 'cli');
  const packageJsonPath = join(packageRoot, 'package.json');
  const packageYamlPath = join(packageRoot, 'package.yaml');
  const pkgrollCliPath = join(packageRoot, 'pkgroll-cli.mjs');
  const outputDir = 'dist.staging.test';
  const stagingDir = join(packageRoot, outputDir);
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(join(repoRoot, 'package.json'), '{"private":true}\n', 'utf8');
  writeFileSync(join(repoRoot, 'pnpm-lock.yaml'), '# isolated wrapper fixture\n', 'utf8');
  writeFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'packages: []\n');
  writeFileSync(packageJsonPath, JSON.stringify({
    name: '@happier-dev/pkgroll-fixture',
    version: '0.0.0',
    main: './dist/index.cjs',
  }), 'utf8');
  writeFileSync(pkgrollCliPath, '#!/usr/bin/env node\nconsole.log("pkgroll");\n', 'utf8');
  return {
    repoRoot,
    packageRoot,
    packageJsonPath,
    packageYamlPath,
    pkgrollCliPath,
    outputDir,
    stagingDir,
  };
}

function waitForChildOutput(
  child: ReturnType<typeof spawnChildProcess>,
  expected: string,
  timeoutMs = 10_000,
) {
  return new Promise<void>((resolvePromise, reject) => {
    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(
      () => reject(new Error(`timed out waiting for ${JSON.stringify(expected)}; stderr=${stderr}`)),
      timeoutMs,
    );
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
      if (!stdout.includes(expected)) return;
      clearTimeout(timeout);
      resolvePromise();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      reject(new Error(
        `wrapper fixture exited before ${JSON.stringify(expected)} (code=${code}, signal=${signal}, stderr=${stderr})`,
      ));
    });
  });
}

async function runPhysicalPackageAlias(aliasKind: 'directory' | 'file') {
  const fixture = writeIsolatedPkgrollRepo(`happier-dev-cli-pkgroll-${aliasKind}-owner-`);
  const aliasRepoRoot = createTempDirSync(`happier-dev-cli-pkgroll-${aliasKind}-alias-`);
  const aliasPackageRoot = join(aliasRepoRoot, 'apps', 'cli');
  const aliasPackageJsonPath = join(aliasPackageRoot, 'package.json');
  writeFileSync(join(aliasRepoRoot, 'package.json'), '{"private":true}\n', 'utf8');
  writeFileSync(join(aliasRepoRoot, 'pnpm-lock.yaml'), '# lexical alias repository\n', 'utf8');
  writeFileSync(join(aliasRepoRoot, 'pnpm-workspace.yaml'), 'packages: []\n');
  mkdirSync(join(aliasRepoRoot, 'apps'), { recursive: true });
  if (aliasKind === 'directory') {
    symlinkSync(
      fixture.packageRoot,
      aliasPackageRoot,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  } else {
    mkdirSync(aliasPackageRoot, { recursive: true });
    symlinkSync(fixture.packageJsonPath, aliasPackageJsonPath, 'file');
  }
  expect(realpathSync.native(aliasPackageJsonPath)).toBe(realpathSync.native(fixture.packageJsonPath));

  try {
    const spawn = vi.fn((_executable, _args, options) => {
      expect(options.cwd).toBe(realpathSync.native(fixture.stagingDir));
      expect(existsSync(join(fixture.stagingDir, 'package.json'))).toBe(true);
      return { status: 0 };
    });
    await runPkgrollBuild({
      packageJsonPath: aliasPackageJsonPath,
      pkgrollCliPath: fixture.pkgrollCliPath,
      outputDir: fixture.outputDir,
      spawn,
    });
    expect(spawn).toHaveBeenCalledTimes(1);
  } finally {
    rmSync(aliasRepoRoot, { recursive: true, force: true });
    rmSync(fixture.repoRoot, { recursive: true, force: true });
  }
}

describe('runPkgrollBuild', () => {
  it('loads indirect runtime side effects without hoisting a bare import into either entry', async () => {
    const dir = createTempDirSync('happier-cli-pkgroll-entry-imports-');
    const outputDir = 'dist.staging.entry-imports';
    const dependencyDir = join(dir, 'node_modules', 'fixture-runtime');
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      mkdirSync(dependencyDir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name: 'entry-imports-fixture', version: '0.0.0', type: 'module',
        exports: { '.': './dist/index.mjs', './second': './dist/second.mjs' },
        dependencies: { 'fixture-runtime': '1.0.0' },
      }));
      writeFileSync(join(dependencyDir, 'package.json'), JSON.stringify({
        name: 'fixture-runtime', version: '1.0.0', type: 'module', exports: './index.js',
      }));
      writeFileSync(join(dependencyDir, 'index.js'),
        "Reflect.set(globalThis, 'fixtureStartup', 'ready'); export const suffix = '!';\n");
      writeFileSync(join(dir, 'src', 'shared.ts'),
        "import { suffix } from 'fixture-runtime'; export const startup = Reflect.get(globalThis, 'fixtureStartup') + suffix;\n");
      writeFileSync(join(dir, 'src', 'index.ts'), "export { startup as first } from './shared';\n");
      writeFileSync(join(dir, 'src', 'second.ts'), "export { startup as second } from './shared';\n");

      await runPkgrollBuild({ packageJsonPath: join(dir, 'package.json'), outputDir });
      for (const [entry, name] of [['index', 'first'], ['second', 'second']] as const) {
        const path = join(dir, outputDir, `${entry}.mjs`);
        const result = execFileSync(process.execPath, ['--input-type=module', '-e',
          `const built = await import(${JSON.stringify(pathToFileURL(path).href)}); process.stdout.write(built.${name});`,
        ], { encoding: 'utf8' });
        expect(result).toBe('ready!');
        expect(readFileSync(path, 'utf8')).not.toMatch(/^\s*import\s*['"]fixture-runtime['"]/m);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves the managed embeddings runtime out of the CLI bundle', async () => {
    const dir = createTempDirSync('happier-cli-pkgroll-managed-embeddings-');
    const outputDir = 'dist.staging.embeddings';
    const dependencyDir = join(dir, 'node_modules', '@huggingface', 'transformers');
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      mkdirSync(dependencyDir, { recursive: true });
      writeFileSync(join(dir, 'src', 'index.ts'), "export const load = () => import('@huggingface/transformers');\n");
      writeFileSync(join(dependencyDir, 'package.json'), JSON.stringify({
        name: '@huggingface/transformers', version: '3.8.1', type: 'module', exports: './index.js',
      }));
      writeFileSync(join(dependencyDir, 'index.js'), 'export const pipeline = () => {};\n');
      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name: 'managed-embeddings-fixture', version: '0.0.0', type: 'module', module: './dist/index.mjs',
        devDependencies: { '@huggingface/transformers': '^3.8.1' },
      }));
      await runPkgrollBuild({ packageJsonPath: join(dir, 'package.json'), outputDir });
      writeFileSync(join(dependencyDir, 'index.js'), "export const runtimeIdentity = 'installed-after-build';\n");
      const builtUrl = pathToFileURL(join(dir, outputDir, 'index.mjs')).href;
      const result = execFileSync(process.execPath, ['--input-type=module', '-e',
        `const built = await import(${JSON.stringify(builtUrl)}); process.stdout.write(String((await built.load()).runtimeIdentity));`,
      ], { encoding: 'utf8' });
      expect(result).toBe('installed-after-build');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps what a bundled package imports from others as an import in the public declarations', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-cli-pkgroll-third-party-types-');
    try {
      const write = (path: string, contents: string | object) => {
        const target = join(fixture.packageRoot, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, typeof contents === 'string' ? contents : JSON.stringify(contents));
      };
      write('package.json', { name: '@happier-dev/pkgroll-fixture', version: '0.0.0', module: './dist/index.mjs',
        types: './dist/index.d.mts', dependencies: { '@happier-dev/styles': '0.0.0' }, bundledDependencies: ['@happier-dev/styles'] });
      write('src/index.ts', 'export { sheet } from "@happier-dev/styles";\n');
      write('checked/index.d.ts', 'export { sheet } from "@happier-dev/styles";\n');
      write('node_modules/@happier-dev/styles/package.json', { name: '@happier-dev/styles', version: '0.0.0', type: 'module',
        types: './index.d.ts', main: './index.js', dependencies: { stylesheets: '1.0.0' } });
      write('node_modules/@happier-dev/styles/index.js', 'export const sheet = 1;\n');
      write('node_modules/@happier-dev/styles/index.d.ts', 'import { Sheet } from "stylesheets";\nexport declare const sheet: Sheet;\n');
      // Like postcss: valid for the compiler, but its files can't be merged into one.
      write('node_modules/stylesheets/package.json', { name: 'stylesheets', version: '1.0.0', types: './index.d.ts' });
      write('node_modules/stylesheets/index.d.ts', 'import { Options } from "./options";\nexport interface Sheet { options: Options }\n');
      write('node_modules/stylesheets/options.d.ts', 'declare namespace options { interface Options { from: string } }\ndeclare const options: string;\nexport = options;\n');
      symlinkSync(dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
        join(fixture.packageRoot, 'node_modules', 'typescript'), process.platform === 'win32' ? 'junction' : 'dir');
      await runPkgrollBuild({
        packageJsonPath: fixture.packageJsonPath,
        outputDir: fixture.outputDir,
        declarationSourceDir: join(fixture.packageRoot, 'checked'),
        env: { ...process.env, HAPPIER_WORKSPACE_BUILD_MODE: 'qa-runtime', npm_lifecycle_event: 'prepack' },
      });
      const declarations = readFileSync(join(fixture.stagingDir, 'index.d.mts'), 'utf8');
      expect(declarations).toMatch(/from ['"]stylesheets['"]/);
      expect(declarations).not.toContain('@happier-dev/styles');
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  it('bundles native-checked public declarations without reopening aliased TypeScript source', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-cli-pkgroll-public-types-');
    try {
      writeFileSync(fixture.packageJsonPath, JSON.stringify({
        name: '@happier-dev/pkgroll-fixture', version: '0.0.0',
        main: './dist/index.cjs', module: './dist/index.mjs', types: './dist/index.d.cts',
        exports: { '.': {
          require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
          import: { types: './dist/index.d.mts', default: './dist/index.mjs' },
        } },
      }));
      mkdirSync(join(fixture.packageRoot, 'src'));
      mkdirSync(join(fixture.packageRoot, 'node_modules'));
      // Pkgroll resolves its optional TypeScript API peer from this package.
      symlinkSync(dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
        join(fixture.packageRoot, 'node_modules', 'typescript'), process.platform === 'win32' ? 'junction' : 'dir');
      writeFileSync(join(fixture.packageRoot, 'src', 'index.ts'), 'export { runtime } from "@/value";\n');
      const valuePath = join(fixture.packageRoot, 'src', 'value.ts');
      writeFileSync(valuePath, 'export const runtime: { value: string } = { value: "public" };\n');
      writeFileSync(join(fixture.packageRoot, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { strict: true, types: [], skipLibCheck: true, noEmit: true,
          module: 'ESNext', moduleResolution: 'Bundler', paths: { '@/*': ['./src/*'] } },
        include: ['src/index.ts'],
      }));
      const declarationSourceDir = join(fixture.packageRoot, 'checked-declarations');
      const compiler = resolveTypeScriptCliInvocation({ processExecPath: process.execPath });
      execFileSync(compiler.command, [...compiler.argsPrefix, '-p', 'tsconfig.json',
        '--noEmit', 'false', '--emitDeclarationOnly', '--declaration',
        '--rootDir', 'src', '--outDir', declarationSourceDir, '--singleThreaded'],
      { cwd: fixture.packageRoot, stdio: 'pipe' });
      // The checked declaration input is authoritative. Reopening this source
      // would create the second semantic program that exhausted the CI heap.
      writeFileSync(valuePath, 'export const runtime: number = "unread source";\n');
      await runPkgrollBuild({
        packageJsonPath: fixture.packageJsonPath,
        outputDir: fixture.outputDir,
        declarationSourceDir,
        env: { ...process.env, HAPPIER_WORKSPACE_BUILD_MODE: 'qa-runtime', npm_lifecycle_event: 'prepack' },
      });
      for (const extension of ['cts', 'mts']) {
        expect(readFileSync(join(fixture.stagingDir, `index.d.${extension}`), 'utf8'))
          .toMatch(/runtime:\s*\{\s*value: string/);
      }
      expect(existsSync(join(fixture.stagingDir, 'index.cjs'))).toBe(true);
      expect(existsSync(join(fixture.stagingDir, 'index.mjs'))).toBe(true);
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  it('publishes strict native declarations through the real build owner and retains last green on a type error', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-cli-checked-publication-');
    const buildScript = fileURLToPath(new URL('../build.mjs', import.meta.url));
    try {
      // The real build owner admits nested compiler work through this repo's
      // executor; retain that genuine boundary in the synthetic repository.
      symlinkSync(fileURLToPath(new URL('../../../stack', import.meta.url)),
        join(fixture.repoRoot, 'apps', 'stack'), process.platform === 'win32' ? 'junction' : 'dir');
      writeFileSync(fixture.packageJsonPath, JSON.stringify({
        name: '@happier-dev/pkgroll-fixture', version: '0.0.0', type: 'module',
        main: './dist/index.cjs', module: './dist/index.mjs', types: './dist/index.d.cts',
        exports: { '.': {
          require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
          import: { types: './dist/index.d.mts', default: './dist/index.mjs' },
        } },
      }));
      mkdirSync(join(fixture.packageRoot, 'src'));
      mkdirSync(join(fixture.packageRoot, 'node_modules'));
      symlinkSync(dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
        join(fixture.packageRoot, 'node_modules', 'typescript'), process.platform === 'win32' ? 'junction' : 'dir');
      writeFileSync(join(fixture.packageRoot, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { strict: true, types: [], declaration: true, noEmit: true,
          module: 'ESNext', moduleResolution: 'Bundler', incremental: true,
          tsBuildInfoFile: './compiler.tsbuildinfo', paths: { '@/*': ['./src/*'] } },
        include: ['src/index.ts'],
      }));
      writeFileSync(join(fixture.packageRoot, 'tsconfig.build.json'), JSON.stringify({
        extends: './tsconfig.json', compilerOptions: { rootDir: 'src' },
      }));
      writeFileSync(join(fixture.packageRoot, 'src', 'index.ts'), 'export { runtime } from "@/value";\n');
      const valuePath = join(fixture.packageRoot, 'src', 'value.ts');
      writeFileSync(valuePath, 'export const runtime: { value: string } = { value: "public" };\n');
      const build = () => execFileSync(process.execPath, sourceBuildNodeArgs({ repoDir: join(cliPackageRoot, '..', '..'), scriptPath: buildScript }), {
        cwd: fixture.packageRoot, encoding: 'utf8',
        env: { ...process.env, HAPPIER_CLI_BUILD_OUTPUT_DIR: '', HAPPIER_WORKSPACE_BUILD_MODE: 'strict' },
        stdio: 'pipe',
      });
      // A second unchanged build must also populate its fresh private emission
      // directory rather than trusting an incremental no-emit result.
      build();
      build();
      const publishedTypes = readFileSync(join(fixture.packageRoot, 'dist', 'index.d.cts'), 'utf8');
      expect(publishedTypes).toMatch(/value: string/);
      for (const extension of ['cts', 'mts']) {
        const runtimeExtension = extension === 'cts' ? 'cjs' : 'mjs';
        writeFileSync(join(fixture.packageRoot, `consumer.${extension}`),
          `import { runtime } from "./dist/index.${runtimeExtension}";\nconst value: string = runtime.value;\n`);
      }
      writeFileSync(join(fixture.packageRoot, 'tsconfig.consumer.json'), JSON.stringify({
        compilerOptions: { strict: true, noEmit: true, types: [], module: 'NodeNext', moduleResolution: 'NodeNext' },
        include: ['consumer.cts', 'consumer.mts'],
      }));
      const compiler = resolveTypeScriptCliInvocation({ processExecPath: process.execPath });
      execFileSync(compiler.command, [...compiler.argsPrefix, '-p', 'tsconfig.consumer.json', '--noEmit', '--singleThreaded'],
        { cwd: fixture.packageRoot, stdio: 'pipe' });
      for (const format of ['cjs', 'mjs']) {
        const probe = format === 'cjs'
          ? 'console.log(require("./dist/index.cjs").runtime.value)'
          : 'import { runtime } from "./dist/index.mjs"; console.log(runtime.value)';
        expect(execFileSync(process.execPath, [...(format === 'mjs' ? ['--input-type=module'] : []), '-e', probe],
          { cwd: fixture.packageRoot, encoding: 'utf8' }).trim()).toBe('public');
      }
      writeFileSync(valuePath, 'export const runtime: number = "type error";\n');
      let failure: unknown;
      try { build(); } catch (error) { failure = error; }
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure instanceof Error && 'stdout' in failure ? failure.stdout : ''))
        .toContain('TS2322');
      expect(readFileSync(join(fixture.packageRoot, 'dist', 'index.d.cts'), 'utf8')).toBe(publishedTypes);
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  it('refuses source-based declaration bundling when checked declaration inputs were not supplied', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-cli-pkgroll-unchecked-public-types-');
    try {
      writeFileSync(fixture.packageJsonPath, JSON.stringify({ main: './dist/index.cjs', types: './dist/index.d.cts' }));
      const spawn = vi.fn(() => ({ status: 0 }));
      await expect(runPkgrollBuild({
        packageJsonPath: fixture.packageJsonPath, outputDir: fixture.outputDir,
        pkgrollCliPath: fixture.pkgrollCliPath, spawn,
        env: { ...process.env, HAPPIER_WORKSPACE_BUILD_MODE: 'strict' },
      })).rejects.toThrow(/native-checked declaration source directory/);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  // Artifact callers settle the canonical workspace publication before Pkgroll.
  // The composed preparation recipe runs that expensive phase once outside this
  // keeper's budget; raw linked source layouts are characterized separately.
  it('preserves the artifact-prepared SDK package-private HTTP transport through the real ESM prebundle', async () => {
    const result = await runRealPkgrollSource(`
import { connect } from '@happier-dev/sdk';
console.log(typeof connect);
`, 'esm', (packageRoot) => {
      // Production's shared-dependency owner materializes workspace packages
      // before Pkgroll. A hoisted workspace symlink is not that prepared input:
      // Pkgroll would classify the SDK's #http as the host's private import.
      bundleWorkspacePackage({
        packageName: '@happier-dev/sdk',
        srcDir: join(cliPackageRoot, '..', '..', 'packages', 'sdk'),
        destDir: join(packageRoot, 'node_modules', '@happier-dev', 'sdk'),
      });
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('function');
  });

  it('preserves executable source aliases without resolving runtime imports through declaration-only paths', async () => {
    const result = await runRealPkgrollSource(`
import { z } from 'zod/mini';
import en from 'zod/v4/locales/en.js';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
const parsed = z.string().safeParse(1, { error: en().localeError });
console.log(parsed.error?.issues[0]?.code, expandHomeDirPath('/unchanged'));
`);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('invalid_type /unchanged');
  });

  it.each(['esm', 'cjs'] as const)('preserves the password sodium public CommonJS export through the real %s prebundle', async (format) => {
    const sodiumBoundary = join(cliPackageRoot, 'src', 'auth', 'passwordSodium.cjs');
    const result = await runRealPkgrollSource(`
import sodium from ${JSON.stringify(sodiumBoundary)};
void sodium.ready.then(() => console.log(typeof sodium.crypto_pwhash));
`, format);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('function');
  });
  it('converges a directory symlink or junction alias on the physical package stage', async () => {
    await runPhysicalPackageAlias('directory');
  }, 20_000);

  it.skipIf(process.platform === 'win32')(
    'converges a file symlink alias on the physical package stage',
    async () => {
      await runPhysicalPackageAlias('file');
    },
    20_000,
  );

  it('fails on a missing physical package manifest before any build work', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-dev-cli-pkgroll-missing-manifest-');
    rmSync(fixture.packageJsonPath);
    try {
      await expect(runPkgrollBuild({
        packageJsonPath: fixture.packageJsonPath,
        pkgrollCliPath: fixture.pkgrollCliPath,
        outputDir: fixture.outputDir,
        spawn: vi.fn(() => ({ status: 0 })),
      })).rejects.toThrow(/ENOENT|no such file or directory/i);
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  it('requires an explicit relative builder-owned output directory', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-dev-cli-pkgroll-required-stage-');
    const spawn = vi.fn(() => ({ status: 0 }));
    try {
      for (const outputDir of [
        undefined,
        '/absolute/stage',
        'C:\\absolute\\stage',
        '\\\\server\\stage',
        '../escape',
        'nested/../escape',
      ]) {
        await expect(runPkgrollBuild({
          packageJsonPath: fixture.packageJsonPath,
          pkgrollCliPath: fixture.pkgrollCliPath,
          outputDir,
          spawn,
        })).rejects.toThrow(/explicit relative builder-owned output directory/);
      }
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  it('uses a transformed stage-owned manifest while preserving parent manifests', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-dev-cli-pkgroll-stage-manifest-');
    const parentYamlRaw = 'name: user-authored-parent-manifest\ncustom: preserve-exactly\n';
    writeFileSync(fixture.packageYamlPath, parentYamlRaw, 'utf8');
    const sourceManifest = {
      name: '@happier-dev/pkgroll-fixture',
      version: '0.0.0',
      main: './dist/index.cjs',
      module: './package-dist/index.mjs',
      dependencies: {
        '@happier-dev/agents': '0.0.0',
        '@happier-dev/plugin-sdk': '0.0.0',
        '@happier-dev/protocol': '0.0.0',
        zod: '4.3.6',
      },
      devDependencies: {
        vitest: '3.2.4',
      },
      bundledDependencies: ['@happier-dev/agents', '@happier-dev/plugin-sdk', '@happier-dev/protocol'],
      bin: {
        happier: './bin/happier.mjs',
      },
    };
    const sourceManifestRaw = `${JSON.stringify(sourceManifest, null, 2)}\n`;
    writeFileSync(fixture.packageJsonPath, sourceManifestRaw, 'utf8');
    let observedStageManifest: unknown = null;
    const spawn = vi.fn((_executable, _args, options) => {
      expect(options.cwd).toBe(realpathSync.native(fixture.stagingDir));
      observedStageManifest = JSON.parse(
        readFileSync(join(fixture.stagingDir, 'package.json'), 'utf8'),
      );
      expect(readFileSync(fixture.packageYamlPath, 'utf8')).toBe(parentYamlRaw);
      return { status: 0 };
    });

    try {
      await runPkgrollBuild({
        packageJsonPath: fixture.packageJsonPath,
        pkgrollCliPath: fixture.pkgrollCliPath,
        outputDir: fixture.outputDir,
        spawn,
      });

      expect(spawn.mock.calls[0]?.[1]).toEqual([
        fixture.pkgrollCliPath,
        '--packagejson=false',
        '--srcdist',
        '../src:.',
        '--input',
        'index.cjs',
        '--input',
        'index.mjs',
      ]);
      // Bundled internals are inlined, except the packages bundled plugins
      // import from the packaged closure at runtime: inlining those gives the
      // host a second module instance of the whole protocol schema graph.
      expect(observedStageManifest).toMatchObject({
        main: './index.cjs',
        module: './index.mjs',
        dependencies: {
          '@happier-dev/plugin-sdk': '0.0.0',
          '@happier-dev/protocol': '0.0.0',
          zod: '4.3.6',
        },
        devDependencies: {
          '@happier-dev/agents': '0.0.0',
          vitest: '3.2.4',
        },
      });
      expect(Object.keys((observedStageManifest as { devDependencies: object }).devDependencies))
        .not.toContain('@happier-dev/protocol');
      expect(observedStageManifest).not.toHaveProperty('bin');
      expect(readFileSync(fixture.packageJsonPath, 'utf8')).toBe(sourceManifestRaw);
      expect(readFileSync(fixture.packageYamlPath, 'utf8')).toBe(parentYamlRaw);
      expect(existsSync(join(fixture.stagingDir, 'package.json'))).toBe(false);
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  it('removes the stage manifest after failure without mutating the source package', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-dev-cli-pkgroll-stage-failure-');
    const spawn = vi.fn(() => {
      expect(existsSync(join(fixture.stagingDir, 'package.json'))).toBe(true);
      expect(existsSync(fixture.packageYamlPath)).toBe(false);
      throw new Error('simulated pkgroll failure');
    });
    try {
      await expect(runPkgrollBuild({
        packageJsonPath: fixture.packageJsonPath,
        pkgrollCliPath: fixture.pkgrollCliPath,
        outputDir: fixture.outputDir,
        spawn,
      })).rejects.toThrow(/simulated pkgroll failure/);
      expect(existsSync(join(fixture.stagingDir, 'package.json'))).toBe(false);
      expect(existsSync(fixture.packageYamlPath)).toBe(false);
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  it('leaves abrupt-termination residue only inside the builder-owned stage', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-dev-cli-pkgroll-stage-sigkill-');
    const wrapperModuleUrl = new URL('../runPkgrollBuild.mjs', import.meta.url).href;
    const childSource = `
const { runPkgrollBuild } = await import(${JSON.stringify(wrapperModuleUrl)});
await runPkgrollBuild({
  packageJsonPath: ${JSON.stringify(fixture.packageJsonPath)},
  pkgrollCliPath: ${JSON.stringify(fixture.pkgrollCliPath)},
  outputDir: ${JSON.stringify(fixture.outputDir)},
  lockTimeoutMs: 5_000,
  lockPollIntervalMs: 10,
  lockStaleAfterMs: 5_000,
  spawn: () => {
    process.stdout.write('pkgroll-boundary-ready\\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  },
});
`;
    const child = spawnChildProcess(
      process.execPath,
      ['--input-type=module', '--eval', childSource],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    try {
      await waitForChildOutput(child, 'pkgroll-boundary-ready\n');
      expect(existsSync(join(fixture.stagingDir, 'package.json'))).toBe(true);
      expect(existsSync(fixture.packageYamlPath)).toBe(false);

      const childExit = new Promise<void>((resolvePromise) => {
        child.once('exit', () => resolvePromise());
      });
      expect(child.kill('SIGKILL')).toBe(true);
      await childExit;

      expect(existsSync(join(fixture.stagingDir, 'package.json'))).toBe(true);
      expect(existsSync(fixture.packageYamlPath)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  }, 20_000);

  it('includes the deferred Voice inference runtime in the real CLI package build inputs', async () => {
    const manifest = JSON.parse(readFileSync(join(cliPackageRoot, 'package.json'), 'utf8'));

    expect(collectPkgrollInputPaths(manifest)).toContain(
      'dist/daemon/voiceInference/runtime/packagedVoiceInferenceRuntime.mjs',
    );
  });

  it('runs pkgroll with a package.json entrypoint filter without mutating the package manifest', async () => {
    const dir = createTempDirSync('happier-cli-pkgroll-manifest-');
    const packageJsonPath = join(dir, 'package.json');
    const pkgrollCliPath = join(dir, 'pkgroll-cli.mjs');
    const outputDir = 'dist.staging.filter';
    const original = {
      main: './dist/index.cjs',
      bin: {
        happier: './bin/happier.mjs',
      },
      exports: {
        '.': {
          import: {
            default: './package-dist/index.mjs',
          },
        },
      },
    };
    writeFileSync(packageJsonPath, `${JSON.stringify(original, null, 2)}\n`, 'utf8');
    writeFileSync(pkgrollCliPath, '#!/usr/bin/env node\nconsole.log("pkgroll");\n', 'utf8');

    let manifestObservedByPkgroll: any = null;
    const spawn = vi.fn(() => {
      manifestObservedByPkgroll = JSON.parse(
        readFileSync(join(dir, outputDir, 'package.json'), 'utf8'),
      );
      return { status: 0 };
    });

    await runPkgrollBuild({ cwd: dir, outputDir, pkgrollCliPath, spawn, env: {} });

    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      [
        pkgrollCliPath,
        '--packagejson=false',
        '--srcdist',
        '../src:.',
        '--input',
        'index.cjs',
        '--input',
        'index.mjs',
      ],
      expect.objectContaining({
        cwd: realpathSync.native(join(dir, outputDir)),
        stdio: ['ignore', 'inherit', 'inherit'],
      }),
    );
    expect(spawn.mock.calls[0]?.[2]).not.toHaveProperty('timeout');
    expect(manifestObservedByPkgroll).toMatchObject({
      main: './index.cjs',
      exports: {
        '.': {
          import: {
            default: './index.mjs',
          },
        },
      },
    });
    expect(manifestObservedByPkgroll).not.toHaveProperty('bin');
    expect(JSON.parse(readFileSync(packageJsonPath, 'utf8'))).toEqual(original);
    expect(existsSync(join(dir, outputDir, 'package.json'))).toBe(false);
  });

  it('fails fast with a clear error when the resolved pkgroll entrypoint is a shell shim without mutating the manifest', async () => {
    const dir = createTempDirSync('happier-cli-pkgroll-shell-shim-');
    const packageJsonPath = join(dir, 'package.json');
    const pkgrollCliPath = join(dir, 'pkgroll-shell-shim.mjs');
    const original = {
      main: './package-dist/index.cjs',
      exports: {
        '.': {
          import: {
            default: './package-dist/index.mjs',
          },
        },
      },
    };
    writeFileSync(packageJsonPath, `${JSON.stringify(original, null, 2)}\n`, 'utf8');
    writeFileSync(pkgrollCliPath, '#!/bin/sh\nexec node "$0" "$@"\n', 'utf8');

    const spawn = vi.fn(() => ({ status: 0 }));

    await expect(
      runPkgrollBuild({
        cwd: dir,
        outputDir: 'dist.staging.shell-shim',
        pkgrollCliPath,
        spawn,
      }),
    ).rejects.toThrow(/expected a JavaScript entrypoint but found a shell wrapper/i);
    expect(spawn).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(packageJsonPath, 'utf8'))).toEqual(original);
  });

  it('fails when pkgroll is terminated by a signal instead of reporting a successful build', async () => {
    const dir = createTempDirSync('happier-cli-pkgroll-signal-');
    const packageJsonPath = join(dir, 'package.json');
    const pkgrollCliPath = join(dir, 'pkgroll-cli.mjs');
    writeFileSync(packageJsonPath, `${JSON.stringify({ main: './dist/index.mjs' }, null, 2)}\n`, 'utf8');
    writeFileSync(pkgrollCliPath, '#!/usr/bin/env node\nconsole.log("pkgroll");\n', 'utf8');

    const spawn = vi.fn(() => ({ status: null, signal: 'SIGTERM' }));

    await expect(runPkgrollBuild({
      cwd: dir,
      outputDir: 'dist.staging.signal',
      pkgrollCliPath,
      spawn,
    })).rejects.toThrow(
      /terminated by signal SIGTERM/i,
    );
  });

  it.each([
    { timeoutMs: 1, env: {}, expected: 1 },
    { timeoutMs: 3_600_000, env: {}, expected: 3_600_000 },
    { env: { HAPPIER_CLI_PKGROLL_TIMEOUT_MS: '1' }, expected: 1 },
    { env: { HAPPIER_CLI_PKGROLL_TIMEOUT_MS: '3600000' }, expected: 3_600_000 },
  ])('preserves the configured operator budget $expected without clamping', async ({ timeoutMs, env, expected }) => {
    const dir = createTempDirSync('happier-cli-pkgroll-timeout-');
    const packageJsonPath = join(dir, 'package.json');
    const pkgrollCliPath = join(dir, 'pkgroll-cli.mjs');
    writeFileSync(packageJsonPath, `${JSON.stringify({ main: './package-dist/index.mjs' }, null, 2)}\n`, 'utf8');
    writeFileSync(pkgrollCliPath, '#!/usr/bin/env node\nconsole.log("pkgroll");\n', 'utf8');

    const spawn = vi.fn(() => ({ status: 0 }));

    await runPkgrollBuild({
      cwd: dir,
      outputDir: 'dist.staging.timeout',
      pkgrollCliPath,
      spawn,
      timeoutMs,
      env,
    });

    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      [
        pkgrollCliPath,
        '--packagejson=false',
        '--srcdist',
        '../src:.',
        '--input',
        'index.mjs',
      ],
      expect.objectContaining({
        timeout: expected,
      }),
    );
  });

  it('rejects an operator budget that would overflow the subprocess timer instead of shortening it', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-cli-pkgroll-timer-range-');
    const spawn = vi.fn(() => ({ status: 0 }));
    try {
      await expect(runPkgrollBuild({
        packageJsonPath: fixture.packageJsonPath,
        outputDir: fixture.outputDir,
        pkgrollCliPath: fixture.pkgrollCliPath,
        timeoutMs: 2_147_483_648,
        spawn,
      })).rejects.toThrow(/timer.*2147483647/i);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  it('reports a configured operator deadline without losing cleanup of the stage manifest', async () => {
    const fixture = writeIsolatedPkgrollRepo('happier-cli-pkgroll-operator-deadline-');
    const spawn = vi.fn(() => ({ error: Object.assign(new Error('boundary deadline'), { code: 'ETIMEDOUT' }) }));
    try {
      await expect(runPkgrollBuild({
        packageJsonPath: fixture.packageJsonPath,
        outputDir: fixture.outputDir,
        pkgrollCliPath: fixture.pkgrollCliPath,
        timeoutMs: 1,
        spawn,
      })).rejects.toThrow('pkgroll timed out after 1ms');
      expect(existsSync(join(fixture.stagingDir, 'package.json'))).toBe(false);
    } finally {
      rmSync(fixture.repoRoot, { recursive: true, force: true });
    }
  });

  it('gives pkgroll the canonical Node heap budget while preserving existing Node options', async () => {
    const dir = createTempDirSync('happier-cli-pkgroll-heap-');
    const packageJsonPath = join(dir, 'package.json');
    const pkgrollCliPath = join(dir, 'pkgroll-cli.mjs');
    writeFileSync(packageJsonPath, `${JSON.stringify({ main: './dist/index.mjs' }, null, 2)}\n`, 'utf8');
    writeFileSync(pkgrollCliPath, '#!/usr/bin/env node\nconsole.log("pkgroll");\n', 'utf8');

    const spawn = vi.fn(() => ({ status: 0 }));

    await runPkgrollBuild({
      cwd: dir,
      outputDir: 'dist.staging.heap',
      pkgrollCliPath,
      spawn,
      env: { NODE_OPTIONS: '--trace-warnings' },
    });

    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      expect.any(Array),
      expect.objectContaining({
        env: expect.objectContaining({
          NODE_OPTIONS: '--trace-warnings --max-old-space-size=12288',
        }),
      }),
    );
  });

  it('runs executable and declaration bundles in separate pkgroll processes', async () => {
    const dir = createTempDirSync('happier-cli-pkgroll-memory-boundaries-');
    const packageJsonPath = join(dir, 'package.json');
    const pkgrollCliPath = join(dir, 'pkgroll-cli.mjs');
    writeFileSync(packageJsonPath, `${JSON.stringify({
      main: './dist/index.cjs',
      module: './dist/index.mjs',
      types: './dist/index.d.cts',
      exports: {
        '.': {
          import: {
            types: './dist/index.d.mts',
            default: './dist/index.mjs',
          },
          require: {
            types: './dist/index.d.cts',
            default: './dist/index.cjs',
          },
        },
      },
    }, null, 2)}\n`, 'utf8');
    writeFileSync(pkgrollCliPath, '#!/usr/bin/env node\nconsole.log("pkgroll");\n', 'utf8');

    const spawn = vi.fn(() => ({ status: 0 }));
    const declarationSourceDir = join(dir, 'checked-declarations');
    mkdirSync(declarationSourceDir);

    await runPkgrollBuild({
      cwd: dir,
      outputDir: 'dist.staging.memory-boundaries',
      pkgrollCliPath,
      spawn,
      declarationSourceDir,
      env: { ...process.env, HAPPIER_WORKSPACE_BUILD_MODE: 'strict' },
    });

    expect(spawn).toHaveBeenCalledTimes(2);
    const invocations = spawn.mock.calls.map(([, args]) => args as string[]);
    expect(invocations).toContainEqual([
      pkgrollCliPath,
      '--packagejson=false',
      '--srcdist',
      '../src:.',
      '--input',
      'index.cjs',
      '--input',
      'index.mjs',
    ]);
    expect(invocations).toContainEqual([
      pkgrollCliPath,
      '--packagejson=false',
      '--srcdist',
      '../checked-declarations:.',
      '--tsconfig',
      join(declarationSourceDir, 'tsconfig.pkgroll.json'),
      '--input',
      'index.d.cts',
      '--input',
      'index.d.mts',
    ]);
  });

  it('copies bundled first-party static assets into dist after pkgroll succeeds', async () => {
    const dir = createTempDirSync('happier-cli-pkgroll-static-assets-');
    const packageJsonPath = join(dir, 'package.json');
    const pkgrollCliPath = join(dir, 'pkgroll-cli.mjs');
    const outputDir = 'dist.staging.assets';
    const assetRelativePath = join(
      'src',
      'plugins',
      'projection',
      'registry',
      'static-assets',
      'happier.inspector',
      'dist',
      'happier-plugin-ui',
      'hosted-web',
      'inspector-app-web',
      'index.html',
    );
    writeFileSync(packageJsonPath, `${JSON.stringify({ main: './dist/index.mjs' }, null, 2)}\n`, 'utf8');
    writeFileSync(pkgrollCliPath, '#!/usr/bin/env node\nconsole.log("pkgroll");\n', 'utf8');
    mkdirSync(join(dir, assetRelativePath, '..'), { recursive: true });
    writeFileSync(join(dir, assetRelativePath), '<!doctype html>\n', 'utf8');

    const spawn = vi.fn(() => ({ status: 0 }));

    await runPkgrollBuild({ cwd: dir, outputDir, pkgrollCliPath, spawn });

    expect(readFileSync(join(
      dir,
      outputDir,
      'plugins',
      'projection',
      'registry',
      'static-assets',
      'happier.inspector',
      'dist',
      'happier-plugin-ui',
      'hosted-web',
      'inspector-app-web',
      'index.html',
    ), 'utf8')).toBe('<!doctype html>\n');
  });

  it('stages built dist output into the stack-provided build output directory', async () => {
    const dir = createTempDirSync('happier-cli-pkgroll-output-dir-');
    const packageJsonPath = join(dir, 'package.json');
    const pkgrollCliPath = join(dir, 'pkgroll-cli.mjs');
    const outputDir = '.tmp/stack-build';
    const assetRelativePath = join(
      'src',
      'plugins',
      'projection',
      'registry',
      'static-assets',
      'happier.inspector',
      'dist',
      'happier-plugin-ui',
      'hosted-web',
      'inspector-app-web',
      'index.html',
    );
    writeFileSync(packageJsonPath, `${JSON.stringify({ main: './dist/index.mjs' }, null, 2)}\n`, 'utf8');
    writeFileSync(pkgrollCliPath, '#!/usr/bin/env node\nconsole.log("pkgroll");\n', 'utf8');
    mkdirSync(join(dir, assetRelativePath, '..'), { recursive: true });
    writeFileSync(join(dir, assetRelativePath), '<!doctype html>\n', 'utf8');

    const spawn = vi.fn(() => {
      mkdirSync(join(dir, outputDir), { recursive: true });
      writeFileSync(join(dir, outputDir, 'index.mjs'), 'export const built = true;\n', 'utf8');
      return { status: 0 };
    });

    await runPkgrollBuild({
      cwd: dir,
      outputDir,
      pkgrollCliPath,
      spawn,
    });

    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      [
        pkgrollCliPath,
        '--packagejson=false',
        '--srcdist',
        '../../src:.',
        '--input',
        'index.mjs',
      ],
      expect.any(Object),
    );
    expect(readFileSync(join(dir, outputDir, 'index.mjs'), 'utf8')).toBe('export const built = true;\n');
    expect(readFileSync(join(
      dir,
      outputDir,
      'plugins',
      'projection',
      'registry',
      'static-assets',
      'happier.inspector',
      'dist',
      'happier-plugin-ui',
      'hosted-web',
      'inspector-app-web',
      'index.html',
    ), 'utf8')).toBe('<!doctype html>\n');
  });
});

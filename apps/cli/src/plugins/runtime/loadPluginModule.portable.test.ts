import { execFile, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import * as Zod from 'zod';
import { z } from 'zod/mini';
import * as ZodCore from 'zod/v4/core';
import EnglishLocale from 'zod/v4/locales/en.js';
import { ProtocolComposerRefV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { MachineProvisionerCheckResultV1Schema } from '@happier-dev/plugin-sdk/machine-provisioners';
import { createHostingProviderOperationActions } from '@happier-dev/plugin-sdk/scm/hosting';
import { deploymentInProgressStates } from '@happier-dev/plugin-sdk/events';

import { compileUniversalPluginUiCommonJs } from '../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler';
import { loadPluginModule } from './loadPluginModule';
import { describePluginModuleFailure, readPluginModuleFailureCause } from './moduleFailure';

const execute = promisify(execFile);
const explicitBun = process.env.HAPPIER_TEST_BUN_EXECUTABLE?.trim();
const bunCommand = explicitBun || 'bun';
const hasBun = Boolean(explicitBun) || spawnSync(bunCommand, ['--version'], { encoding: 'utf8' }).status === 0;
const jitiEntry = createRequire(import.meta.url).resolve('jiti');

describe('portable CommonJS plugin host modules', () => {
    it('materializes a host namespace only when a portable artifact first requires it', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-portable-lazy-host-'));
        const locale = join(root, 'locale.cjs');
        const reads = join(root, 'locale-reads');
        const entry = join(root, 'probe.mjs');
        const owner = resolve(import.meta.dirname, 'portableCommonJs.ts');
        try {
            // A third-party export getter makes copying an unused namespace observable.
            await writeFile(locale, [
                "Object.defineProperty(exports, 'locale', { enumerable: true, get() {",
                `require('node:fs').appendFileSync(${JSON.stringify(reads)}, 'read\\n');`,
                "return 'fixture-locale';",
                '} });',
            ].join('\n'));
            await build({
                entryPoints: [owner],
                bundle: true, splitting: true, outdir: root, outExtension: { '.js': '.mjs' },
                platform: 'node', format: 'esm', conditions: ['happier-source'],
                tsconfig: resolve(import.meta.dirname, '../../../tsconfig.json'),
                banner: { js: 'import { createRequire as createPayloadRequire } from "node:module"; const require = createPayloadRequire(import.meta.url);' },
                plugins: [{
                    name: 'observe-locale-exports',
                    setup(context) {
                        context.onResolve({ filter: /^zod\/v4\/locales\/en\.js$/ }, ({ importer }) =>
                            importer === owner ? { path: locale } : undefined);
                    },
                }],
            });
            await writeFile(join(root, 'first.cjs.bundle'), "module.exports.shared = require('zod/mini');");
            await writeFile(join(root, 'second.cjs.bundle'), "module.exports.shared = require('zod/mini');");
            await writeFile(join(root, 'locale.cjs.bundle'), "module.exports.shared = require('zod/v4/locales/en.js');");
            await writeFile(entry, [
                "import assert from 'node:assert/strict';",
                "import { access, readFile } from 'node:fs/promises';",
                "import { fileURLToPath } from 'node:url';",
                "import { loadPortableCommonJsModule } from './portableCommonJs.mjs';",
                "const load = name => loadPortableCommonJsModule(fileURLToPath(new URL(name, import.meta.url)), []);",
                "const first = await load('first.cjs.bundle');",
                "const second = await load('second.cjs.bundle');",
                'assert.equal(first.shared, second.shared);',
                'assert.equal(first.shared.__esModule, true);',
                "assert.equal(typeof first.shared.string, 'function');",
                "assert(Object.prototype.propertyIsEnumerable.call(first.shared, 'string'));",
                "const reads = new URL('./locale-reads', import.meta.url);",
                "await assert.rejects(access(reads), { code: 'ENOENT' }, 'unused host exports were read');",
                "const locale = await load('locale.cjs.bundle');",
                "assert.equal(locale.shared.locale, 'fixture-locale');",
                "assert.equal(await readFile(reads, 'utf8'), 'read\\n');",
            ].join('\n'));
            await execute(process.execPath, [entry]);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('loads compiler output outside the installation with the host SDK and Zod identities', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-portable-host-'));
        const entryPath = join(root, 'entry.ts');
        const artifactPath = join(root, 'entry.cjs.bundle');
        try {
            await writeFile(entryPath, [
                "import { z } from 'zod/mini';",
                "import * as classic from 'zod';",
                "import defaultZod from 'zod';",
                "import * as core from 'zod/v4/core';",
                "import english from 'zod/v4/locales/en.js';",
                "import { ProtocolComposerRefV1Schema } from '@happier-dev/plugin-sdk/protocol';",
                "import { MachineProvisionerCheckResultV1Schema } from '@happier-dev/plugin-sdk/machine-provisioners';",
                "import { createHostingProviderOperationActions } from '@happier-dev/plugin-sdk/scm/hosting';",
                "import { deploymentInProgressStates } from '@happier-dev/plugin-sdk/events';",
                'export const read = () => ({ mini: z.string, classic: classic.string, defaultClassic: defaultZod.string, core: core.$ZodError, english, composer: ProtocolComposerRefV1Schema, machine: MachineProvisionerCheckResultV1Schema, hosting: createHostingProviderOperationActions, events: deploymentInProgressStates, parsed: z.string().safeParse(42) });',
            ].join('\n'));
            const compiled = await compileUniversalPluginUiCommonJs({
                projectRoot: root, entryPath, artifactId: 'account-runtime', requestedExports: ['read'],
            });
            await writeFile(artifactPath, compiled.bytes);
            const source = { kind: 'file_backed' as const, entryPath: artifactPath,
                committedAuthorization: { pluginId: 'acme.portable-host', immutableGenerationId: artifactPath } };
            const first = await loadPluginModule({ source });
            const second = await loadPluginModule({ source });
            expect(second).toBe(first);
            if (typeof first.read !== 'function') throw new Error('Missing authored read export');
            expect(first.read()).toEqual({ mini: z.string, classic: Zod.string, defaultClassic: Zod.string, core: ZodCore.$ZodError,
                english: EnglishLocale, composer: ProtocolComposerRefV1Schema, machine: MachineProvisionerCheckResultV1Schema,
                hosting: createHostingProviderOperationActions,
                events: deploymentInProgressStates,
                parsed: expect.objectContaining({ success: false }) });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it.each([
        ['@happier-dev/protocol/plugins/contributions/composer-reference-providers', 'PluginComposerReferenceProviderPresentationV1Schema'],
        ['@happier-dev/protocol', 'HAPPY_PROTOCOL_PACKAGE'],
    ])('uses the admitted dependency descriptor for %s', async (specifier, exported) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-portable-descriptor-'));
        const entryPath = join(root, 'entry.cjs.bundle');
        const source = { kind: 'file_backed' as const, entryPath,
            committedAuthorization: { pluginId: 'acme.portable-descriptor', immutableGenerationId: entryPath } };
        try {
            await writeFile(entryPath, `module.exports.read = require(${JSON.stringify(specifier)});`);
            const exact = { ...source, portableHostModules: [specifier] };
            const missing = { ...source, portableHostModules: [] };
            await expect(loadPluginModule({ source: exact, cacheKey: 'exact' })).resolves
                .toMatchObject({ read: expect.objectContaining({ [exported]: expect.anything() }) });
            await expect(loadPluginModule({ source: missing, cacheKey: 'missing' })).rejects
                .toMatchObject({ code: 'PLUGIN_DAEMON_MODULE_LOAD_FAILED', cause: { code: 'unknown_host_module', specifier } });
            await expect(loadPluginModule({ source, cacheKey: 'legacy' })).resolves
                .toMatchObject({ read: expect.objectContaining({ [exported]: expect.anything() }) });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('refuses a Protocol subpath the host does not provide instead of loading another copy', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-portable-missing-'));
        const artifactPath = join(root, 'entry.cjs.bundle');
        try {
            await writeFile(artifactPath, "module.exports.read = require('@happier-dev/protocol/not/provided').value;");
            await expect(loadPluginModule({ source: { kind: 'file_backed', entryPath: artifactPath,
                committedAuthorization: { pluginId: 'acme.portable-missing', immutableGenerationId: artifactPath } } }))
                .rejects.toMatchObject({ code: 'PLUGIN_DAEMON_MODULE_LOAD_FAILED',
                    cause: expect.objectContaining({ code: 'unknown_host_module', specifier: '@happier-dev/protocol/not/provided' }) });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('publishes the redacted exception from module evaluation after serialization', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-portable-failure-'));
        const artifactPath = join(root, 'entry.cjs.bundle');
        try {
            const message = `Cannot read provider catalog from "${artifactPath}" token=fixture-private-token`;
            await writeFile(artifactPath, `throw new TypeError(${JSON.stringify(message)});`);
            const source = { kind: 'file_backed' as const, entryPath: artifactPath,
                committedAuthorization: { pluginId: 'acme.portable-failure', immutableGenerationId: artifactPath } };
            const details = await loadPluginModule({ source }).then(
                () => { throw new Error('Expected module evaluation to fail'); },
                (error: unknown) => error instanceof Error && 'details' in error ? error.details : undefined,
            );
            const serialized = JSON.stringify(details);
            expect(serialized).not.toContain(artifactPath);
            expect(serialized).not.toContain('fixture-private-token');
            const packet: unknown = JSON.parse(serialized);
            expect(readPluginModuleFailureCause(packet)).toMatchObject({
                phase: 'evaluate',
                exception: { name: 'TypeError', message: expect.stringContaining('Cannot read provider catalog') },
            });
            const display = describePluginModuleFailure('Plugin load failed', packet);
            expect(display).toContain('evaluate/TypeError');
            expect(display).toContain('Cannot read provider catalog');
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('bundles the CLI host without lazily initialized Protocol modules', async () => {
        // A bundled require() edge to a Protocol subpath makes esbuild wrap it in a
        // lazy initializer. Values re-exported through the SDK were then read before
        // initialization at module evaluation (Claude: the anthropic-models parser).
        const result = await build({ entryPoints: [resolve(import.meta.dirname, 'portableCommonJs.ts')],
            // Split like the runtime bundle: unsplit output also wraps dynamic-import targets.
            bundle: true, splitting: true, write: false, outdir: join(tmpdir(), 'portable-host-bundle'),
            platform: 'node', format: 'esm', conditions: ['happier-source'],
            external: ['jiti'], logLevel: 'silent', tsconfig: resolve(import.meta.dirname, '../../../tsconfig.json') });
        const lazyProtocolModules = result.outputFiles.flatMap(file =>
            [...file.text.matchAll(/__esm\(\{\s*"([^"]*packages\/protocol\/[^"]*)"/g)].map(match => match[1]));
        expect(lazyProtocolModules).toEqual([]);
    });

    it('preserves artifact-relative native dependencies, CommonJS module identity and generation replacement', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-portable-native-'));
        const entryPath = join(root, 'entry.cjs.bundle');
        const source = { kind: 'file_backed' as const, entryPath,
            committedAuthorization: { pluginId: 'acme.portable-native', immutableGenerationId: root } };
        try {
            await writeFile(join(root, 'dependency.cjs'), 'module.exports = { value: 7 };');
            await writeFile(entryPath, 'exports.read = () => ({ value: require("./dependency.cjs").value, same: require.cache[__filename].exports === module.exports, path: require.resolve("./dependency.cjs") });');
            const first = await loadPluginModule({ source, cacheKey: 'first' });
            if (typeof first.read !== 'function') throw new Error('Missing native dependency fixture');
            expect(first.read()).toEqual({ value: 7, same: true, path: join(root, 'dependency.cjs') });
            await writeFile(entryPath, 'module.exports = { value: 8 };');
            expect(await loadPluginModule({ source, cacheKey: 'first' })).toBe(first);
            expect(await loadPluginModule({ source, cacheKey: 'second' })).toEqual({ value: 8 });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it.for(['node', 'node-source', 'bun-source', 'bun-compiled'] as const)('executes shared host bindings in the %s runtime', async (runtime, context) => {
        if (runtime.startsWith('bun') && !hasBun) return context.skip();
        const authoredSource = runtime === 'node-source';
        const repoRoot = resolve(import.meta.dirname, '../../../../..');
        const payloadRoot = await mkdtemp(join(repoRoot, '.project/tmp/cli-cjs-payload-'));
        const artifactRoot = await mkdtemp(join(tmpdir(), 'happier-portable-payload-artifact-'));
        try {
            const authorPath = join(artifactRoot, 'entry.ts');
            const artifactPath = join(artifactRoot, 'entry.cjs.bundle');
            await writeFile(authorPath, [
                "import { ProtocolComposerRefV1Schema } from '@happier-dev/plugin-sdk/protocol';",
                "import { MachineProvisionerCheckResultV1Schema } from '@happier-dev/plugin-sdk/machine-provisioners';",
                "import { z } from 'zod/mini';",
                'export const read = () => ({ schema: ProtocolComposerRefV1Schema, machine: MachineProvisionerCheckResultV1Schema, string: z.string });',
                "export const readLate = () => require('@happier-dev/protocol/plugins/contributions/composer-reference-providers');",
                "export const readSchema = () => require('@happier-dev/protocol/plugins/contributions/composer-reference-providers').PluginComposerReferenceProviderPresentationV1Schema;",
                "export const readRootSchema = () => require('@happier-dev/protocol').ConnectedServiceAuthGroupPolicyV2Schema;",
            ].join('\n'));
            const compiled = await compileUniversalPluginUiCommonJs({ projectRoot: artifactRoot,
                entryPath: authorPath, artifactId: 'account-runtime', requestedExports: ['read', 'readLate', 'readSchema', 'readRootSchema'] });
            await writeFile(artifactPath, compiled.bytes);
            const probePath = join(payloadRoot, 'probe.mts');
            await writeFile(probePath, [
                `import { loadPluginModule } from ${JSON.stringify(join(repoRoot, 'apps/cli/src/plugins/runtime/loadPluginModule.ts'))};`,
                "import { ProtocolComposerRefV1Schema } from '@happier-dev/plugin-sdk/protocol';",
                "import { MachineProvisionerCheckResultV1Schema } from '@happier-dev/plugin-sdk/machine-provisioners';",
                "import { ConnectedServiceAuthGroupPolicyV2Schema } from '@happier-dev/protocol';",
                "import { PluginComposerReferenceProviderPresentationV1Schema } from '@happier-dev/protocol/plugins/contributions/composer-reference-providers';",
                "import { z } from 'zod/mini';",
                'const entryPath = process.argv[2];',
                `const source = { kind: "file_backed", entryPath, committedAuthorization: { pluginId: "acme.portable-payload", immutableGenerationId: entryPath }, portableHostModules: ${JSON.stringify(compiled.externalSpecifiers)} };`,
                'const first = await loadPluginModule({ source }); const second = await loadPluginModule({ source });',
                'const late = first.readLate();',
                'if (late !== first.readLate()) throw new Error("Late Protocol require did not reuse the host namespace");',
                'if (first.readSchema() !== PluginComposerReferenceProviderPresentationV1Schema) throw new Error("Protocol schema did not reuse host identity");',
                'if (first.readRootSchema() !== ConnectedServiceAuthGroupPolicyV2Schema) throw new Error("Protocol root schema did not reuse host identity");',
                'const value = first.read();',
                'if (value.schema !== ProtocolComposerRefV1Schema || value.machine !== MachineProvisionerCheckResultV1Schema || value.string !== z.string || first !== second) throw new Error("Shared host identity failed");',
                'console.log("portable-host-shared:PASS");',
            ].join('\n'));
            const tsconfig = join(repoRoot, 'apps/cli/tsconfig.json');
            if (authoredSource) {
                const result = await execute(process.execPath, ['--conditions=happier-source', '--import',
                    join(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs'), probePath, artifactPath], {
                    cwd: repoRoot, env: { ...process.env, TSX_TSCONFIG_PATH: tsconfig },
                });
                expect(result.stdout.trim()).toBe('portable-host-shared:PASS');
                return;
            }
            const payloadPath = join(payloadRoot, 'probe.mjs');
            await build({ entryPoints: [probePath], outfile: payloadPath, bundle: true, platform: 'node',
                format: 'esm', conditions: ['happier-source'],
                plugins: [{ name: 'native-jiti-host', setup(builder) {
                    builder.onResolve({ filter: /^jiti$/ }, () => ({ path: jitiEntry, external: true }));
                } }],
                tsconfig,
                banner: { js: 'import { createRequire as createPayloadRequire } from "node:module"; const require = createPayloadRequire(import.meta.url);' } });
            let executable = runtime === 'node' ? process.execPath : bunCommand;
            let args = [payloadPath, artifactPath];
            if (runtime === 'bun-compiled') {
                executable = join(payloadRoot, process.platform === 'win32' ? 'probe.exe' : 'probe');
                await execute(bunCommand, ['build', payloadPath, '--compile', '--external', jitiEntry, '--outfile', executable], { cwd: repoRoot });
                args = [artifactPath];
            }
            const result = await execute(executable, args, { cwd: repoRoot });
            expect(result.stdout.trim()).toBe('portable-host-shared:PASS');
        } finally {
            await rm(payloadRoot, { recursive: true, force: true });
            await rm(artifactRoot, { recursive: true, force: true });
        }
    });
});

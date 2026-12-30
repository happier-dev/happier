import { cpSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { createSourceFile, isIdentifier, isObjectLiteralExpression, isPropertyAssignment, isVariableStatement, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { defineAccountCollection, projectPluginAccountCollectionDeclaration } from '@happier-dev/plugin-sdk/collections';
import { readBundledPluginPublicationFailures } from '../../../../scripts/workspaces/bundledPluginPublicationFailure.mjs';
import { resolveWorkspaceBundleLockPath, withWorkspaceBundleLock } from '../../../../packages/cli-common/workspaceBundleLock.mjs';
import { importPluginAuthorRuntimeModules, main, publishBundledPluginEntries, publishBundledPluginSemanticProjection, runBundledPluginGeneratorCli } from './generateBundledPluginEntries.ts';
import { parseGeneratorCliArgs } from './bundledPlugins/options.ts';
import { createPackageLayoutSandbox, writeBundledPluginSourceInputs, writeCliBundledHostPackage, writeWorkspacePackageFixture } from '../__tests__/testkit/packageLayoutSandbox.ts';
import { writeRetainedCatalogAgent } from '../__tests__/testkit/bundledPluginProjectionSandbox.ts';
import { readIndexedBundledDeclarationManifest } from '../../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { serializeCanonicalPluginManifest } from '../../src/plugins/manifest/serialize.ts';
import { renderUiBundledPluginEntriesTs } from './bundledPlugins/agentUi.ts';
import { renderBundledVoiceEntriesTs, renderBundledVoiceSelectionOptionsTs } from './bundledPlugins/voice.ts';
import type { BundledFirstPartyVoiceProjectionSource, BundledPluginPackage } from './bundledPlugins/projectionFacts.ts';
import { QWEN_UI_DESCRIPTOR } from '../../../../packages/plugins/qwen/src/ui/descriptor.ts';
import { runCanonicalBundledPluginArtifactPublisher } from '../buildSharedDeps.mjs';

// Prepare the publisher's genuine source graph outside individual scenarios,
// matching the adjacent Account declaration publication harness.
const { ingestPluginManifestV2, resolvePluginManifestSetReferencesV2 } = await importPluginAuthorRuntimeModules(async sourceImport =>
  await sourceImport(new URL('../../../../packages/protocol/src/plugins/manifest/index.ts', import.meta.url).href,
    import.meta.url) as typeof import('@happier-dev/protocol/plugins/manifest'));

function readUiMap(source: string, name: string): Record<string, unknown> {
  const start = source.indexOf(`export const ${name}:`);
  const end = source.indexOf('\n});', start);
  if (start < 0 || end < 0) throw new Error(`Missing UI map ${name}`);
  const exports: Record<string, Record<string, unknown>> = {};
  runInNewContext(transpileModule(source.slice(start, end + '\n});'.length), {
    compilerOptions: { module: ModuleKind.CommonJS },
  }).outputText, { exports });
  return exports[name]!;
}

function browserActionReference(pluginId: string) {
  return {
    browserTargets: [{ id: 'preview', title: 'Preview', url: 'https://preview.example.test/' }],
    browserActions: [{ id: 'runner', title: 'Runner', target: 'preview', action: { pluginId, localId: 'missing' } }],
  };
}

async function readPublishedVoiceRegistry(repoRoot: string, voicePath: string, optionsPath: string): Promise<{
  registry: Record<string, string>;
  runtimeProviderIds: string[];
}> {
  const uiRoot = fileURLToPath(new URL('../../../ui/sources/', import.meta.url));
  const output = join(repoRoot, 'voice-registry.cjs');
  await build({
    stdin: { contents: `
      import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
      import { BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES } from './generatedBundledVoiceRuntimeEntries';
      const registry = createDefaultVoiceProviderRegistry();
      process.stdout.write(JSON.stringify({
        registry: Object.fromEntries(registry.list().map(entry => [entry.providerId, entry.declaration?.title])),
        runtimeProviderIds: BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES.map(entry => entry.providerId),
      }));
    `, resolveDir: dirname(voicePath) },
    alias: { '@': uiRoot, '@happier-dev/protocol/voice/settings/generatedBundledVoiceSelectionOptions': optionsPath },
    plugins: [{ name: 'voice-fixture-projection', setup(builder) {
      builder.onResolve({ filter: /^\.\/generatedBundledVoiceEntries$/ }, () => ({ path: voicePath }));
      builder.onResolve({ filter: /^\.\/generatedBundledVoiceDirectSpeech$/ }, () => ({
        path: join(dirname(voicePath), 'generatedBundledVoiceDirectSpeech.ts'),
      }));
      builder.onResolve({ filter: /^\.\/(bundledConversationRuntimeEntries|bundledVoiceManifestProjection|voiceProviderPresentation)$/ }, ({ path }) => ({
        path: join(uiRoot, 'voice/registry', path + '.ts'),
      }));
    } }],
    bundle: true, outfile: output, platform: 'node', format: 'cjs', conditions: ['happier-source'],
    external: ['@happier-dev/plugins-*'],
    absWorkingDir: repoRoot, nodePaths: [join(uiRoot, '../node_modules'), join(uiRoot, '../../../node_modules')],
  });
  return JSON.parse(execFileSync(process.execPath, [output], { encoding: 'utf8' }));
}

describe('scoped bundled publication', () => {
  it('admits every embedded schema in the Triage and Channels contribution points', async () => {
    await importPluginAuthorRuntimeModules(async sourceImport => {
      const { rehydratePluginContributionPointSemanticsV1 } = await sourceImport(
        new URL('../../../../packages/protocol/src/plugins/contributions/targetedContributions.ts', import.meta.url).href,
        import.meta.url,
      ) as typeof import('@happier-dev/protocol/plugins/contributions/targeted');
      const { PLUGIN_TARGETED_CONTRIBUTION_POINT_DEFINITIONS: triage } = await sourceImport(
        new URL('../../../../packages/plugins/triage/src/targetedContributions.ts', import.meta.url).href,
        import.meta.url,
      ) as typeof import('../../../../packages/plugins/triage/src/targetedContributions.ts');
      const { PLUGIN_TARGETED_CONTRIBUTION_POINT_DEFINITIONS: channels } = await sourceImport(
        new URL('../../../../packages/plugins/channels/src/targetedContributions.ts', import.meta.url).href,
        import.meta.url,
      ) as typeof import('../../../../packages/plugins/channels/src/targetedContributions.ts');
      for (const points of [triage, channels]) {
        for (const [pointId, point] of Object.entries(points)) {
          for (const protocol of point.protocols) {
            expect(rehydratePluginContributionPointSemanticsV1(protocol), `${pointId} ${protocol.id}@${protocol.version}`).not.toBeNull();
          }
        }
      }
    });
  });

  it('reference admission scopes both incoming and outgoing edges to the changed plugin', () => {
    const parse = (id: string, contributes: unknown) => {
      const result = ingestPluginManifestV2({ schemaVersion: 2, id, version: '0.0.0', displayName: id, runtime: { apiVersion: 1 }, contributes });
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      return result.manifest;
    };
    const target = parse('happier.inspector', {});
    const foreign = parse('happier.foreign', browserActionReference('happier.other'));
    const incoming = parse('happier.incoming', browserActionReference(target.id));
    expect(resolvePluginManifestSetReferencesV2([target, foreign], new Set([target.id]))).toEqual({ ok: true });
    expect(resolvePluginManifestSetReferencesV2([target, incoming], new Set([target.id])).ok).toBe(false);
    expect(resolvePluginManifestSetReferencesV2([target, foreign]).ok).toBe(false);
    expect(resolvePluginManifestSetReferencesV2([foreign, target], new Set([foreign.id])).ok).toBe(false);
  });
  async function createScopedPublicationFixture() {
    const sandbox = createPackageLayoutSandbox('happier-scoped-publication-');
    const { repoRoot, happyCliDir } = sandbox;
    const pluginPackages: BundledPluginPackage[] = [];
    for (const id of ['inspector', 'neighbor']) {
      const packageRoot = writeWorkspacePackageFixture({ repoRoot,
        workspacePath: `packages/plugins/${id}`, packageName: `@happier-dev/plugins-${id}`,
        manifestOverrides: { files: ['dist', 'assets'] },
      });
      writeBundledPluginSourceInputs({ repoRoot, pluginId: id, writePackageJson: false });
      const manifest = { schemaVersion: 2, id: `happier.${id}`, version: '0.0.0', displayName: id, description: `${id} description`,
        runtime: { apiVersion: 1 }, contributes: { resources: [{ id: 'payload', kind: 'asset', path: 'assets/payload.txt', contentType: 'text/plain' }] } };
      writeFileSync(join(packageRoot, 'src/manifest.ts'), `export const PLUGIN_MANIFEST = ${JSON.stringify(manifest)};`);
      mkdirSync(join(packageRoot, 'dist'), { recursive: true });
      mkdirSync(join(packageRoot, 'assets'), { recursive: true });
      writeFileSync(join(packageRoot, 'dist/index.js'), 'export {};');
      writeFileSync(join(packageRoot, 'assets/payload.txt'), 'payload');
      mkdirSync(join(packageRoot, '.happier-plugin'), { recursive: true });
      writeFileSync(join(packageRoot, '.happier-plugin/plugin.json'), JSON.stringify(manifest));
      const admitted = ingestPluginManifestV2(manifest);
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      pluginPackages.push({ pluginPackageId: id, pluginId: manifest.id,
        packageName: `@happier-dev/plugins-${id}`, packageVersion: '0.0.0', manifest: admitted.manifest });
    }
    const uiPath = join(repoRoot, 'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts');
    mkdirSync(dirname(uiPath), { recursive: true });
    writeFileSync(uiPath, renderUiBundledPluginEntriesTs({ packageNames: pluginPackages.map(entry => entry.packageName), pluginPackages }));
    writeRetainedCatalogAgent(repoRoot, happyCliDir);
    writeCliBundledHostPackage({ happyCliDir, bundledDependencies: ['inspector', 'neighbor', 'fixture-acp'].map(id => `@happier-dev/plugins-${id}`) });
    await withWorkspaceBundleLock(lease => publishBundledPluginSemanticProjection(
      parseGeneratorCliArgs(['--root', repoRoot, '--mode', 'write', '--aggregate']),
      { protocol: { ingestPluginManifestV2 } }, lease,
    ), { lockPath: join(repoRoot, 'publication.lock') });
    for (const id of ['inspector', 'neighbor', 'fixture-acp']) {
      const result = ingestPluginManifestV2(readIndexedBundledDeclarationManifest(join(happyCliDir, `assets/bundled-plugin-manifests/${id}.json`)));
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      writeFileSync(join(repoRoot, `packages/plugins/${id}/.happier-plugin/plugin.json`), serializeCanonicalPluginManifest(result.manifest));
    }
    return { ...sandbox, uiPath, catalog: join(happyCliDir, 'src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts') };
  }

  it('prepares once for cold and warm parent publication and still prepares when invoked directly', async () => {
    const fixture = await createScopedPublicationFixture();
    const source = (relativePath: string) => new URL(relativePath, import.meta.url);
    const generator = join(fixture.happyCliDir, 'scripts', 'build-owned', 'generateBundledPluginEntries.ts');
    const loader = join(fixture.repoRoot, 'packages', 'cli-common', 'registerSourceRuntime.mjs');
    const lines: string[] = [];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    vi.stubEnv('HAPPIER_SOURCE_DEV_SHARED_DEPS_PROGRESS', 'json-v1');
    vi.stubEnv('HAPPIER_STACK_CANONICAL_HOME_DIR', join(fixture.repoRoot, 'stack-home'));
    try {
      mkdirSync(dirname(generator), { recursive: true });
      mkdirSync(dirname(loader), { recursive: true });
      writeFileSync(join(fixture.repoRoot, 'package.json'), JSON.stringify({
        name: 'repo', private: true, workspaces: ['apps/*', 'packages/*', 'packages/plugins/*'],
      }));
      writeFileSync(join(fixture.repoRoot, 'apps/ui/package.json'), '{"name":"@fixture/ui"}');
      const inspector = join(fixture.repoRoot, 'packages/plugins/inspector');
      const inspectorManifest = join(inspector, 'package.json');
      writeFileSync(inspectorManifest, JSON.stringify({
        ...JSON.parse(readFileSync(inspectorManifest, 'utf8')),
        scripts: { build: 'node compile-fixture.mjs' },
      }));
      writeFileSync(join(inspector, 'compile-fixture.mjs'), `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
for (const name of ['index.js', 'index.d.ts']) {
  writeFileSync(join(process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR, name), 'export {};\\n');
}
`);
      unlinkSync(join(inspector, 'dist/index.js'));
      symlinkSync(fileURLToPath(source('../../../../scripts')), join(fixture.repoRoot, 'scripts'), 'junction');
      cpSync(source('../withNodeHeapLimit.mjs'), join(fixture.happyCliDir, 'scripts', 'withNodeHeapLimit.mjs'));
      writeFileSync(loader, `import ${JSON.stringify(source('../../../../packages/cli-common/registerSourceRuntime.mjs').href)};`);
      writeFileSync(join(dirname(generator), 'package.json'), '{"type":"module"}');
      writeFileSync(generator, [
        `import { runBundledPluginGeneratorCli } from ${JSON.stringify(source('./generateBundledPluginEntries.ts').href)};`,
        'process.exitCode = await runBundledPluginGeneratorCli(process.argv.slice(2), console.log);',
      ].join('\n'));
      const publish = () => runCanonicalBundledPluginArtifactPublisher({
        repoRoot: fixture.repoRoot, workspaceNames: ['plugins-inspector'], quiet: true, progress: true,
        env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(source('../../tsconfig.runtime.json')) },
      });
      const preparations = [];
      for (const invocation of ['cold', 'warm']) {
        lines.length = 0;
        await expect(publish()).resolves.toEqual({ publishedPackageNames: ['@happier-dev/plugins-inspector'], failures: [] });
        const progress = lines.join('');
        preparations.push({
          invocation,
          parent: progress.match(/"stage":"workspace-build","event":"result","workspaceName":"plugins-inspector"/gu)?.length ?? 0,
          child: progress.match(/phase=runtime-workspaces-ready/gu)?.length ?? 0,
        });
      }

      lines.length = 0;
      await expect(main(['--root', fixture.repoRoot, '--mode', 'write', '--workspace', 'plugins-inspector', '--package-artifacts']))
        .resolves.toEqual({ publishedPackageNames: ['@happier-dev/plugins-inspector'], failures: [] });
      expect(lines.join('').match(/phase=runtime-workspaces-ready/gu)).toHaveLength(1);
      expect(preparations).toEqual([
        { invocation: 'cold', parent: 1, child: 0 },
        { invocation: 'warm', parent: 1, child: 0 },
      ]);
    } finally {
      stderr.mockRestore();
      vi.unstubAllEnvs();
      fixture.cleanup();
    }
  }, 240_000);

  it('projection check rejects a missing Account Collection before publishing it to the CLI manifest', async () => {
    const fixture = await createScopedPublicationFixture();
    try {
      // Exercise CLI declaration publication without a retained UI registry.
      unlinkSync(fixture.uiPath);
      const root = join(fixture.repoRoot, 'packages/plugins/inspector');
      const sourcePath = join(root, 'src/manifest.ts');
      const manifestPath = join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/inspector.json');
      const selector = ['--root', fixture.repoRoot, '--workspace', 'plugins-inspector'];
      const check = () => main([...selector, '--mode', 'check', '--scope', 'projections']);
      const source = readFileSync(sourcePath, 'utf8');
      const definition = defineAccountCollection({
        id: 'marks',
        schemaVersion: 1,
        rowIdField: 'id',
        serverReadable: ['id'],
        indexes: [],
        identityFields: [],
        schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      });
      const collection = projectPluginAccountCollectionDeclaration(definition.id, definition);
      writeFileSync(sourcePath, source.replace('"contributes":{',
        `"contributes":{"accountCollections":[${JSON.stringify(collection)}],`));
      const homeDeclarationsPath = join(fixture.repoRoot,
        'apps/server/sources/app/plugins/availability/generatedHomeCollectionDeclarations.ts');
      await expect(check()).rejects.toThrow(`generated output differs: ${homeDeclarationsPath}`);

      await withWorkspaceBundleLock(lease => publishBundledPluginEntries(
        parseGeneratorCliArgs([...selector, '--mode', 'write']), lease,
      ), { lockPath: join(fixture.repoRoot, 'publication.lock') });
      const published = ingestPluginManifestV2(readIndexedBundledDeclarationManifest(manifestPath));
      if (!published.ok) throw new Error(JSON.stringify(published.diagnostics));
      expect(published.manifest.contributes.accountCollections).toMatchObject([collection]);
      await check();
    } finally { fixture.cleanup(); }
  });

  it('distinguishes narrowing and optional fields at the collection version in a large approved publication baseline', async () => {
    const fixture = await createScopedPublicationFixture();
    try {
      unlinkSync(fixture.uiPath);
      const sourcePath = join(fixture.repoRoot, 'packages/plugins/inspector/src/manifest.ts');
      const assetPath = join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/inspector.json');
      const source = readFileSync(sourcePath, 'utf8');
      const options = parseGeneratorCliArgs(['--root', fixture.repoRoot, '--workspace', 'plugins-inspector', '--mode', 'write']);
      const publish = (publishedManifestBaseline?: { repositoryDir: string; revision: string }) =>
        withWorkspaceBundleLock(lease => publishBundledPluginEntries({ ...options, publishedManifestBaseline }, lease),
          { lockPath: join(fixture.repoRoot, 'publication.lock') });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.repoRoot, encoding: 'utf8' }).trim();

      async function generateVersionOne(maxLength: number, description: string, withGoal = false) {
        const definition = defineAccountCollection({
          id: 'marks', schemaVersion: 1, rowIdField: 'id', serverReadable: ['id'], indexes: [],
          identityFields: [],
          schema: {
            type: 'object', required: ['id'], additionalProperties: false,
            properties: {
              id: { type: 'string', maxLength },
              ...(withGoal ? { goal: { type: 'string', maxLength: 64 } } : {}),
            },
          },
        });
        const collection = projectPluginAccountCollectionDeclaration(definition.id, definition);
        writeFileSync(sourcePath, source
          .replace('"description":"inspector description"', () => `"description":${JSON.stringify(description)}`)
          .replace('"contributes":{', `"contributes":{"accountCollections":[${JSON.stringify(collection)}],`));
        await publish();
        return [readFileSync(sourcePath), readFileSync(assetPath)] as const;
      }

      // Reproduce a declaration whose UTF-8 bytes exceed Git's default child-process output buffer.
      const approved = await generateVersionOne(64, 'é'.repeat(550_000));
      expect(approved[1].byteLength).toBeGreaterThan(1024 * 1024);
      const narrower = await generateVersionOne(32, 'inspector description');
      const wider = await generateVersionOne(64, 'inspector description', true);
      git('init', '-q');
      const commit = (sourceBytes: Buffer, manifestBytes: Buffer, message: string) => {
        writeFileSync(sourcePath, sourceBytes);
        writeFileSync(assetPath, manifestBytes);
        git('add', '--', sourcePath, assetPath);
        git('-c', 'user.name=Publication fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
        return git('rev-parse', 'HEAD');
      };
      const revision = commit(...approved, 'approved version one');
      const baseline = { repositoryDir: fixture.repoRoot, revision };
      commit(...narrower, 'narrowed version one');
      await expect(publish(baseline))
        .rejects.toThrow(/'marks' at its published schemaVersion 1.*Bump its schemaVersion/u);

      commit(...wider, 'widened version one');
      await expect(publish(baseline)).resolves.toMatchObject({
        publishedPackageNames: ['@happier-dev/plugins-inspector'],
        failures: [],
      });
    } finally { fixture.cleanup(); }
  });

  it.each(['scoped', 'aggregate'] as const)('%s semantic publication refreshes manifest presentation and Agent declarations', async mode => {
    const fixture = await createScopedPublicationFixture();
    try {
      const before = readFileSync(fixture.uiPath, 'utf8');
      const manifestPath = join(fixture.repoRoot, 'packages/plugins/inspector/.happier-plugin/plugin.json');
      const current = ingestPluginManifestV2(readFileSync(manifestPath, 'utf8'));
      if (!current.ok) throw new Error(JSON.stringify(current.diagnostics));
      writeFileSync(manifestPath, serializeCanonicalPluginManifest({ ...current.manifest,
        displayName: { key: 'plugins.inspector.name', fallback: 'New Inspector' }, description: 'New description' }));
      const agentPath = join(fixture.repoRoot, 'packages/plugins/fixture-acp/.happier-plugin/plugin.json');
      const agent = ingestPluginManifestV2(readFileSync(agentPath, 'utf8'));
      if (!agent.ok) throw new Error(JSON.stringify(agent.diagnostics));
      const updated = ingestPluginManifestV2({ ...agent.manifest, contributes: { ...agent.manifest.contributes,
        agents: agent.manifest.contributes.agents?.map(entry => ({ ...entry,
          catalog: { ...entry.catalog, acpRegistryIds: ['new-registry-id'] } })),
      } });
      if (!updated.ok) throw new Error(JSON.stringify(updated.diagnostics));
      writeFileSync(agentPath, serializeCanonicalPluginManifest(updated.manifest));
      await withWorkspaceBundleLock(lease => publishBundledPluginSemanticProjection(
        parseGeneratorCliArgs(['--root', fixture.repoRoot, '--mode', 'write', ...(mode === 'aggregate'
          ? ['--aggregate'] : ['--workspace', 'plugins-inspector', '--workspace', 'plugins-fixture-acp'])]),
        { protocol: { ingestPluginManifestV2 } }, lease,
      ), { lockPath: join(fixture.repoRoot, 'publication.lock') });
      const after = readFileSync(fixture.uiPath, 'utf8');
      const presentation = readUiMap(after, 'BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION');
      expect.soft(presentation['happier.inspector']).toEqual({
        displayName: { key: 'plugins.inspector.name', fallback: 'New Inspector' }, description: 'New description',
      });
      expect(presentation['happier.neighbor']).toEqual(readUiMap(before, 'BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION')['happier.neighbor']);
      expect(readUiMap(after, 'BUNDLED_CANONICAL_AGENT_DECLARATIONS')['fixture-acp']).toMatchObject({ acpRegistryIds: ['new-registry-id'] });
    } finally { fixture.cleanup(); }
  });

  it.each(['scoped', 'aggregate'] as const)('%s semantic publication refreshes locale resources and detects stale copy', async mode => {
    const fixture = await createScopedPublicationFixture();
    try {
      for (const id of ['inspector', 'neighbor']) {
        const packageRoot = join(fixture.repoRoot, `packages/plugins/${id}`);
        const manifestPath = join(packageRoot, '.happier-plugin/plugin.json');
        const current = ingestPluginManifestV2(readFileSync(manifestPath, 'utf8'));
        if (!current.ok) throw new Error(JSON.stringify(current.diagnostics));
        const locales = ['en', 'fr'];
        const updated = ingestPluginManifestV2({ ...current.manifest, contributes: { ...current.manifest.contributes,
          resources: [...(current.manifest.contributes.resources ?? []), ...locales.map(locale => ({
            id: `locale-${locale}`, kind: 'asset', path: `assets/${locale}.json`, contentType: 'application/json',
          }))],
          ui: { translations: locales.map(locale => ({ locale, resourceId: `locale-${locale}` })) },
        } });
        if (!updated.ok) throw new Error(JSON.stringify(updated.diagnostics));
        writeFileSync(manifestPath, serializeCanonicalPluginManifest(updated.manifest));
        for (const locale of locales) writeFileSync(join(packageRoot, `assets/${locale}.json`),
          JSON.stringify({ [`plugins.${id}.status`]: `${id} ${locale}` }));
      }
      await withWorkspaceBundleLock(lease => publishBundledPluginSemanticProjection(
        parseGeneratorCliArgs(['--root', fixture.repoRoot, '--mode', 'write', '--aggregate']),
        { protocol: { ingestPluginManifestV2 } }, lease,
      ), { lockPath: join(fixture.repoRoot, 'publication.lock') });
      writeFileSync(join(fixture.repoRoot, 'packages/plugins/inspector/assets/fr.json'),
        JSON.stringify({ 'plugins.inspector.status': 'Ancien statut' }));
      const publish = (operation: 'write' | 'check') => withWorkspaceBundleLock(lease => publishBundledPluginSemanticProjection(
        parseGeneratorCliArgs(['--root', fixture.repoRoot, '--mode', operation, ...(mode === 'aggregate'
          ? ['--aggregate'] : ['--workspace', 'plugins-inspector'])]),
        { protocol: { ingestPluginManifestV2 } }, lease,
      ), { lockPath: join(fixture.repoRoot, 'publication.lock') });
      const textRoot = join(fixture.repoRoot, 'apps/ui/sources/text');
      const readTranslations = (file: string) => {
        const exports: Record<string, unknown> = {};
        runInNewContext(transpileModule(readFileSync(join(textRoot, file), 'utf8'), {
          compilerOptions: { module: ModuleKind.CommonJS },
        }).outputText, { exports });
        return exports.BUNDLED_PLUGIN_TRANSLATIONS;
      };
      await publish('write');
      expect(readTranslations('bundledPluginTranslations/fr.generated.ts')).toEqual({
        'plugins.inspector.status': 'Ancien statut', 'plugins.neighbor.status': 'neighbor fr',
      });
      expect(readTranslations('bundledPluginTranslations/en.generated.ts')).toEqual({
        'plugins.inspector.status': 'inspector en', 'plugins.neighbor.status': 'neighbor en',
      });
      expect(() => readFileSync(join(textRoot, 'bundledPluginTranslations.generated.ts'))).toThrow(
        expect.objectContaining({ code: 'ENOENT' }),
      );
      writeFileSync(join(fixture.repoRoot, 'packages/plugins/inspector/assets/fr.json'),
        JSON.stringify({ 'plugins.inspector.status': 'Nouveau statut' }));
      await expect(publish('check')).rejects.toThrow(/bundledPluginTranslations/);
      await publish('write');
      expect(readTranslations('bundledPluginTranslations/fr.generated.ts')).toEqual({
        'plugins.inspector.status': 'Nouveau statut', 'plugins.neighbor.status': 'neighbor fr',
      });
    } finally { fixture.cleanup(); }
  });

  it.each(['replace', 'remove', 'insert'] as const)('semantic publication updates embedded Agent manifest fields (%s)', async transition => {
    const fixture = await createScopedPublicationFixture();
    try {
      const admitted = ingestPluginManifestV2(readIndexedBundledDeclarationManifest(new URL('../../assets/bundled-plugin-manifests/qwen.json', import.meta.url)));
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      const providerAgent = ingestPluginManifestV2(readIndexedBundledDeclarationManifest(new URL('../../assets/bundled-plugin-manifests/claude.json', import.meta.url)));
      if (!providerAgent.ok) throw new Error(JSON.stringify(providerAgent.diagnostics));
      const providerRequirements = providerAgent.manifest.contributes.agents?.[0]?.providerRequirements;
      if (!providerRequirements) throw new Error('Expected real Claude Provider requirements');
      const qwen: BundledPluginPackage = { pluginPackageId: 'qwen', pluginId: admitted.manifest.id,
        packageName: '@happier-dev/plugins-qwen', packageVersion: '0.0.0', agentId: 'qwen',
        agentUiDescriptor: QWEN_UI_DESCRIPTOR,
        manifest: { ...admitted.manifest, contributes: { ...admitted.manifest.contributes,
          agents: admitted.manifest.contributes.agents?.map(agent => ({ ...agent, connectedAccounts: [] })),
        } } };
      const revise = (ownedEnvKeys: string[], permissionModeMapping: { default: string } | undefined): BundledPluginPackage => {
        const manifest = ingestPluginManifestV2({ ...qwen.manifest, contributes: { ...qwen.manifest.contributes,
          agents: qwen.manifest.contributes.agents?.map(agent => {
            if (agent.runtime.kind !== 'custom') throw new Error('Expected real Qwen custom runtime declaration');
            const { permissionModeMapping: _old, ...runtime } = agent.runtime;
            return { ...agent, providerRequirements: { ...providerRequirements,
              authIsolation: { ...providerRequirements.authIsolation, ownedEnvKeys } },
              runtime: { ...runtime, ...(permissionModeMapping ? { permissionModeMapping } : {}) } };
          }),
        } });
        if (!manifest.ok) throw new Error(JSON.stringify(manifest.diagnostics));
        return { ...qwen, manifest: manifest.manifest };
      };
      const previous = revise(['OLD_API_KEY'], transition === 'insert' ? undefined : { default: 'old' });
      const current = revise(['NEW_API_KEY'], transition === 'remove' ? undefined : { default: 'new' });
      const render = (entry: BundledPluginPackage) => renderUiBundledPluginEntriesTs({ packageNames: [], pluginPackages: [entry] });
      writeFileSync(fixture.uiPath, render(previous));
      const packageRoot = writeWorkspacePackageFixture({ repoRoot: fixture.repoRoot,
        workspacePath: 'packages/plugins/qwen', packageName: qwen.packageName });
      writeBundledPluginSourceInputs({ repoRoot: fixture.repoRoot, pluginId: 'qwen', writePackageJson: false });
      mkdirSync(join(packageRoot, '.happier-plugin'), { recursive: true });
      writeFileSync(join(packageRoot, '.happier-plugin/plugin.json'), serializeCanonicalPluginManifest(current.manifest));
      writeCliBundledHostPackage({ happyCliDir: fixture.happyCliDir,
        bundledDependencies: ['inspector', 'neighbor', 'fixture-acp', 'qwen'].map(id => `@happier-dev/plugins-${id}`) });
      await withWorkspaceBundleLock(lease => publishBundledPluginSemanticProjection(
        parseGeneratorCliArgs(['--root', fixture.repoRoot, '--mode', 'write', '--workspace', 'plugins-qwen']),
        { protocol: { ingestPluginManifestV2 } }, lease,
      ), { lockPath: join(fixture.repoRoot, 'publication.lock') });
      // Read the executable CORE literals, not only the manifest declaration map.
      // The descriptor is required: a missing CORE must fail rather than compare two empty slices.
      const coreFacts = (source: string) => {
        const parsed = createSourceFile('generated.ts', source, ScriptTarget.Latest);
        const declaration = parsed.statements.flatMap(statement => isVariableStatement(statement)
          ? [...statement.declarationList.declarations] : []).find(entry => isIdentifier(entry.name) && entry.name.text === 'QWEN_CORE');
        if (!declaration?.initializer || !isObjectLiteralExpression(declaration.initializer)) throw new Error('Missing Qwen CORE');
        const properties = declaration.initializer.properties;
        const value = (name: string): unknown => {
          const property = properties.find(entry => isPropertyAssignment(entry) && entry.name.getText(parsed) === name);
          if (!property || !isPropertyAssignment(property)) throw new Error(`Missing Qwen CORE ${name}`);
          return runInNewContext(`(${property.initializer.getText(parsed)})`);
        };
        return { providerOwnedEnvironmentKeys: value('providerOwnedEnvironmentKeys'), permissions: value('permissions') };
      };
      const actual = coreFacts(readFileSync(fixture.uiPath, 'utf8'));
      expect(actual).toEqual(coreFacts(render(current)));
      expect(actual.providerOwnedEnvironmentKeys).toEqual(['NEW_API_KEY']);
      expect(actual.permissions).toEqual({ promptProtocol: 'codexDecision',
        ...(transition === 'remove' ? {} : { permissionModeMapping: { default: 'new' } }),
      });
    } finally { fixture.cleanup(); }
  });

  it.each([false, true])('scoped write admits the target while foreign source is invalid (packageArtifacts=%s)', async (packageArtifacts) => {
    const fixture = await createScopedPublicationFixture();
    try {
      const peer = join(fixture.repoRoot, 'packages/plugins/neighbor/src/manifest.ts');
      const peerProjection = join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/neighbor.json');
      const publishedPeer = readFileSync(peerProjection, 'utf8');
      const peerArtifact = join(fixture.repoRoot, 'packages/plugins/neighbor/.happier-plugin/plugin.json');
      const publishedArtifact = readFileSync(peerArtifact, 'utf8');
      const peerPresentation = readUiMap(readFileSync(fixture.uiPath, 'utf8'), 'BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION')['happier.neighbor'];
      writeFileSync(peer, 'throw new Error("Foreign manifest is mid-edit");');
      const target = join(fixture.repoRoot, 'packages/plugins/inspector/src/manifest.ts');
      writeFileSync(target, readFileSync(target, 'utf8')
        .replace('"displayName":"inspector"', '"displayName":"New Inspector"')
        .replace('"description":"inspector description"', '"description":"New description"'));
      await main(['--root', fixture.repoRoot, '--mode', 'write', '--workspace', 'plugins-inspector', ...(packageArtifacts ? ['--package-artifacts'] : [])]);
      expect(readIndexedBundledDeclarationManifest(join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/inspector.json')).displayName).toBe('New Inspector');
      const presentation = readUiMap(readFileSync(fixture.uiPath, 'utf8'), 'BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION');
      expect(presentation['happier.inspector']).toEqual({ displayName: 'New Inspector', description: 'New description' });
      expect(presentation['happier.neighbor']).toEqual(peerPresentation);
      expect(readFileSync(peerProjection, 'utf8')).toBe(publishedPeer);
      expect(readFileSync(peerArtifact, 'utf8')).toBe(publishedArtifact);
      if (packageArtifacts) expect(JSON.parse(readFileSync(join(fixture.repoRoot, 'packages/plugins/inspector/.happier-plugin/plugin.json'), 'utf8')).displayName).toBe('New Inspector');
    } finally { fixture.cleanup(); }
  });

  it.each(['published', 'new', 'additional'] as const)('scoped Voice publication keeps the default registry coherent (%s provider)', async targetMembership => {
    const fixture = await createScopedPublicationFixture();
    try {
      const sources: BundledFirstPartyVoiceProjectionSource[] = [];
      for (const id of ['openai', 'xai'] as const) {
        const packageRoot = writeWorkspacePackageFixture({ repoRoot: fixture.repoRoot,
          workspacePath: `packages/plugins/${id}`, packageName: `@happier-dev/plugins-${id}`,
          manifestOverrides: { exports: { './happier-plugin-ui/voice-runtime': { default: './dist/ui/voice/runtime.js' } } },
        });
        writeBundledPluginSourceInputs({ repoRoot: fixture.repoRoot, pluginId: id, writePackageJson: false });
        const manifest = { schemaVersion: 2, id: `happier.voice.${id}`, version: '0.0.0', displayName: id,
          runtime: { apiVersion: 1 }, contributes: { voiceProviders: [{
            id: `realtime-${id}`, title: `Published ${id}`, kind: 'conversation',
            roles: ['realtime_conversation'], platforms: ['web'],
            capabilities: { turn: { cancelResponse: false, bargeIn: false, clearInput: true } },
            client: { artifactId: 'voice-runtime', exportName: 'activate' },
          }] } };
        const admitted = ingestPluginManifestV2(manifest);
        if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
        mkdirSync(join(packageRoot, '.happier-plugin'), { recursive: true });
        writeFileSync(join(packageRoot, '.happier-plugin/plugin.json'), serializeCanonicalPluginManifest(admitted.manifest));
        writeFileSync(join(packageRoot, 'src/manifest.ts'), `export const PLUGIN_MANIFEST = ${JSON.stringify(manifest)};`);
        mkdirSync(join(packageRoot, 'src/ui/voice'), { recursive: true });
        writeFileSync(join(packageRoot, 'src/ui/voice/entries.ts'), 'throw new Error("Voice presentation source is mid-edit");');
        sources.push({ pluginPackageId: id, pluginId: manifest.id, packageName: `@happier-dev/plugins-${id}`,
          packageVersion: '0.0.0', manifest: admitted.manifest, hasConversationProvider: true,
          conversationPlatforms: ['web'], conversationClient: { artifactId: 'voice-runtime', exportName: 'activate' },
          presentations: [{ providerId: `${manifest.id}/realtime-${id}`, settingsSectionId: `voice.${id}`,
            selectionOptions: [{ id: 'byo', modeId: 'byo', titleKey: `voice.${id}.title` }] }],
        });
      }
      writeCliBundledHostPackage({ happyCliDir: fixture.happyCliDir,
        bundledDependencies: ['inspector', 'neighbor', 'fixture-acp', ...(targetMembership !== 'new' ? ['openai'] : []), 'xai']
          .map(id => `@happier-dev/plugins-${id}`) });
      await withWorkspaceBundleLock(lease => publishBundledPluginSemanticProjection(
        parseGeneratorCliArgs(['--root', fixture.repoRoot, '--mode', 'write', '--aggregate']),
        { protocol: { ingestPluginManifestV2 } }, lease,
      ), { lockPath: join(fixture.repoRoot, 'publication.lock') });
      const voicePath = join(fixture.repoRoot, 'apps/ui/sources/voice/registry/generatedBundledVoiceEntries.ts');
      const optionsPath = join(fixture.repoRoot, 'packages/protocol/src/voice/settings/generatedBundledVoiceSelectionOptions.ts');
      mkdirSync(dirname(voicePath), { recursive: true });
      mkdirSync(dirname(optionsPath), { recursive: true });
      const publishedSources = targetMembership === 'new' ? sources.filter(source => source.pluginPackageId !== 'openai') : sources;
      const publishedVoice = renderBundledVoiceEntriesTs(publishedSources);
      const publishedOptions = renderBundledVoiceSelectionOptionsTs(publishedSources);
      writeFileSync(voicePath, publishedVoice);
      writeFileSync(optionsPath, publishedOptions);
      const peerAssetPath = join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/xai.json');
      const publishedPeerAsset = readFileSync(peerAssetPath, 'utf8');
      writeFileSync(join(fixture.repoRoot, 'packages/plugins/xai/src/manifest.ts'), 'throw new Error("Foreign Voice manifest is mid-edit");');
      const target = sources[0]!;
      const provider = { ...target.manifest.contributes.voiceProviders[0]!, title: 'Current OpenAI',
        capabilities: { turn: { cancelResponse: true, bargeIn: false } } };
      const addedProvider = { ...provider, id: 'alternate', title: 'Alternate OpenAI' };
      const updated = ingestPluginManifestV2({ ...target.manifest, contributes: { ...target.manifest.contributes,
        voiceProviders: targetMembership === 'additional' ? [provider, addedProvider] : [provider],
      } });
      if (!updated.ok) throw new Error(JSON.stringify(updated.diagnostics));
      writeFileSync(join(fixture.repoRoot, 'packages/plugins/openai/src/manifest.ts'),
        `export const PLUGIN_MANIFEST = ${JSON.stringify(updated.manifest)};`);
      writeCliBundledHostPackage({ happyCliDir: fixture.happyCliDir,
        bundledDependencies: ['inspector', 'neighbor', 'fixture-acp', 'openai', 'xai'].map(id => `@happier-dev/plugins-${id}`) });

      // Exercise the canonical publication operation under this sandbox's lease.
      await withWorkspaceBundleLock(lease => publishBundledPluginEntries(
        parseGeneratorCliArgs(['--root', fixture.repoRoot, '--mode', 'write', '--workspace', 'plugins-openai']), lease,
      ), { lockPath: join(fixture.repoRoot, 'publication.lock') });

      const currentVoice = readFileSync(voicePath, 'utf8');
      const { registry, runtimeProviderIds } = await readPublishedVoiceRegistry(fixture.repoRoot, voicePath, optionsPath);
      expect(runtimeProviderIds).toEqual([
        ...(targetMembership === 'new' ? [] : ['happier.voice.openai/realtime-openai']),
        'happier.voice.xai/realtime-xai',
      ]);
      expect(registry['happier.voice.xai/realtime-xai']).toBe('Published xai');
      expect(registry['happier.voice.openai/realtime-openai'])
        .toBe(targetMembership === 'new' ? undefined : 'Current OpenAI');
      expect(registry['happier.voice.openai/alternate']).toBeUndefined();
      const indexedTarget = readIndexedBundledDeclarationManifest(join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/openai.json'));
      expect(indexedTarget).toMatchObject({ contributes: { voiceProviders: updated.manifest.contributes.voiceProviders } });
      const presentationStart = 'export const BUNDLED_FIRST_PARTY_VOICE_PRESENTATIONS';
      expect(currentVoice.slice(currentVoice.indexOf(presentationStart)))
        .toBe(publishedVoice.slice(publishedVoice.indexOf(presentationStart)));
      expect(readFileSync(optionsPath, 'utf8')).toBe(publishedOptions);
      expect(readFileSync(peerAssetPath, 'utf8')).toBe(publishedPeerAsset);
    } finally { fixture.cleanup(); }
  });

  it('respects the publication lease of the output checkout', async () => {
    const fixture = await createScopedPublicationFixture();
    const lockPath = resolveWorkspaceBundleLockPath(fixture.repoRoot);
    try {
      await withWorkspaceBundleLock(async () => {
        vi.stubEnv('HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED', '0');
        await expect(main(['--root', fixture.repoRoot, '--mode', 'write', '--workspace', 'plugins-inspector']))
          .rejects.toThrow(`Workspace publication lease is busy: ${lockPath}`);
      }, { lockPath });
    } finally {
      vi.unstubAllEnvs();
      fixture.cleanup();
    }
  });

  it.each([false, true])('scoped write reports an invalid target without replacing its publication (packageArtifacts=%s)', async (packageArtifacts) => {
    const fixture = await createScopedPublicationFixture();
    try {
      const published = readFileSync(fixture.catalog, 'utf8');
      const assetPath = join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/inspector.json');
      const artifactPath = join(fixture.repoRoot, 'packages/plugins/inspector/.happier-plugin/plugin.json');
      const asset = readFileSync(assetPath, 'utf8');
      const artifact = readFileSync(artifactPath, 'utf8');
      writeFileSync(join(fixture.repoRoot, 'packages/plugins/inspector/src/manifest.ts'), 'throw new Error("Target manifest is mid-edit");');
      const args = ['--root', fixture.repoRoot, '--mode', 'write', '--workspace', 'plugins-inspector'];
      let result: unknown;
      if (packageArtifacts) {
        result = await main([...args, '--package-artifacts']);
      } else {
        const output: string[] = [];
        vi.stubEnv('HAPPIER_WORKSPACE_BUNDLE_PUBLICATION_MODE', 'artifact');
        try {
          await expect(runBundledPluginGeneratorCli(args, line => output.push(line))).resolves.toBe(1);
        } finally {
          vi.unstubAllEnvs();
        }
        expect(output).toHaveLength(1);
        result = JSON.parse(output[0]!);
      }
      expect(result).toEqual({ publishedPackageNames: [], failures: [expect.objectContaining({
        packageName: '@happier-dev/plugins-inspector', diagnostic: expect.objectContaining({
          code: 'plugin_manifest_invalid', message: expect.stringContaining('Target manifest is mid-edit'),
        }),
      })] });
      expect(readFileSync(fixture.catalog, 'utf8')).toBe(published);
      expect(readFileSync(assetPath, 'utf8')).toBe(asset);
      expect(readFileSync(artifactPath, 'utf8')).toBe(artifact);
      await expect(main(['--root', fixture.repoRoot, '--mode', 'check', '--workspace', 'plugins-inspector']))
        .rejects.toThrow(/Target manifest is mid-edit/u);
    } finally { fixture.cleanup(); }
  });

  it('refuses a packaged registry declaration whose authored catalog is omitted from the published inventory', async () => {
    const fixture = await createScopedPublicationFixture();
    try {
      const root = join(fixture.repoRoot, 'packages/plugins/inspector');
      const manifestPath = join(root, 'src/manifest.ts');
      const manifest = { schemaVersion: 2, id: 'happier.inspector', version: '0.0.0', displayName: 'Inspector',
        runtime: { apiVersion: 1 }, contributes: { registrySources: [{ id: 'apps', title: 'Apps', format: 'happier-catalog',
          kinds: ['app'], packageContent: { path: 'resources/registry/apps.json' } }] } };
      writeFileSync(manifestPath, `export const PLUGIN_MANIFEST = ${JSON.stringify(manifest)};`);
      const catalogPath = join(root, 'resources/registry/apps.json');
      mkdirSync(dirname(catalogPath), { recursive: true });
      const catalog = JSON.stringify({ schemaVersion: 1, apps: [] });
      writeFileSync(catalogPath, catalog);
      // The real package-content reader can only read files shipped by this
      // same publisher; an authored file outside package.json#files is not one.
      const publish = () => main(['--root', fixture.repoRoot, '--mode', 'write', '--workspace', 'plugins-inspector', '--package-artifacts']);
      // Development publication keeps optional declarations with a diagnostic;
      // artifact publication must refuse the same missing package bytes.
      vi.stubEnv('HAPPIER_WORKSPACE_BUNDLE_PUBLICATION_MODE', 'development');
      await publish();
      expect(readBundledPluginPublicationFailures(fixture.repoRoot)).toEqual([expect.objectContaining({
        packageName: '@happier-dev/plugins-inspector', pluginId: 'happier.inspector',
        diagnostic: expect.objectContaining({ message: expect.stringContaining('resources/registry/apps.json') }),
      })]);
      vi.stubEnv('HAPPIER_WORKSPACE_BUNDLE_PUBLICATION_MODE', 'artifact');
      const installedManifest = join(root, '.happier-plugin/plugin.json');
      const before = readFileSync(installedManifest, 'utf8');
      const result = await publish();
      expect(result).toEqual({ publishedPackageNames: [], failures: [expect.objectContaining({
        packageName: '@happier-dev/plugins-inspector', diagnostic: expect.objectContaining({
          code: 'plugin_package_build_failed', message: expect.stringContaining('resources/registry/apps.json'),
        }),
      })] });
      expect(readFileSync(installedManifest, 'utf8')).toBe(before);
      const retained = ingestPluginManifestV2(readIndexedBundledDeclarationManifest(join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/inspector.json')));
      if (!retained.ok) throw new Error(JSON.stringify(retained.diagnostics));
      expect(retained.manifest.contributes.registrySources).toEqual([]);
      const packagePath = join(root, 'package.json');
      const packageJson = JSON.parse(readFileSync(packagePath, 'utf8')) as { files: string[] };
      writeFileSync(packagePath, JSON.stringify({ ...packageJson, files: [...packageJson.files, 'resources'] }));
      await publish();
      expect(readBundledPluginPublicationFailures(fixture.repoRoot)).toEqual([]);
      const published = ingestPluginManifestV2(readIndexedBundledDeclarationManifest(join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/inspector.json')));
      if (!published.ok) throw new Error(JSON.stringify(published.diagnostics));
      expect(published.manifest.contributes.registrySources).toEqual(manifest.contributes.registrySources);
      expect(readFileSync(catalogPath, 'utf8')).toBe(catalog);
    } finally { vi.unstubAllEnvs(); fixture.cleanup(); }
  });

  it('scoped write rejects a target id conflicting with a published peer', async () => {
    const fixture = await createScopedPublicationFixture();
    try {
      const published = readFileSync(fixture.catalog, 'utf8');
      const target = join(fixture.repoRoot, 'packages/plugins/inspector/src/manifest.ts');
      writeFileSync(target, readFileSync(target, 'utf8').replace('happier.inspector', 'happier.neighbor'));
      await expect(main(['--root', fixture.repoRoot, '--mode', 'write', '--workspace', 'plugins-inspector'])).rejects.toThrow(/Duplicate bundled plugin id/u);
      expect(readFileSync(fixture.catalog, 'utf8')).toBe(published);
    } finally { fixture.cleanup(); }
  });

  it.each([['write', []], ['check', ['--workspace', 'plugins-inspector']]] as const)('%s reports invalid foreign source without publishing it', async (mode, selector) => {
    const fixture = await createScopedPublicationFixture();
    try {
      const published = readFileSync(fixture.catalog, 'utf8');
      const assetPath = join(fixture.happyCliDir, 'assets/bundled-plugin-manifests/neighbor.json');
      const artifactPath = join(fixture.repoRoot, 'packages/plugins/neighbor/.happier-plugin/plugin.json');
      const asset = readFileSync(assetPath, 'utf8');
      const artifact = readFileSync(artifactPath, 'utf8');
      writeFileSync(join(fixture.repoRoot, 'packages/plugins/neighbor/src/manifest.ts'), 'throw new Error("Foreign manifest is mid-edit");');
      if (mode === 'check') {
        await expect(main(['--root', fixture.repoRoot, '--mode', mode, ...selector])).rejects.toThrow(/Foreign manifest is mid-edit/u);
      } else {
        const result = await main(['--root', fixture.repoRoot, '--mode', mode, ...selector]);
        expect(result).toMatchObject({ failures: [expect.objectContaining({
          packageName: '@happier-dev/plugins-neighbor', diagnostic: expect.objectContaining({
            code: 'plugin_manifest_invalid', message: expect.stringContaining('Foreign manifest is mid-edit'),
          }),
        })] });
        if (!result) throw new Error('Expected publication result');
        expect(result.publishedPackageNames).not.toContain('@happier-dev/plugins-neighbor');
      }
      expect(readFileSync(fixture.catalog, 'utf8')).toBe(published);
      expect(readFileSync(assetPath, 'utf8')).toBe(asset);
      expect(readFileSync(artifactPath, 'utf8')).toBe(artifact);
    } finally { fixture.cleanup(); }
  });

  it.each([
    ['reference', browserActionReference('happier.neighbor'), /references missing actions/u],
    ['targeted contributor', { targetedPluginContributions: [{ id: 'extension', target: { pluginId: 'happier.neighbor', pointId: 'missing' }, protocol: { id: 'acme.protocol/extensions', version: 1 }, descriptor: { title: 'Extension' }, operations: {} }] }, /point_absent|target_absent/u],
  ] as const)('scoped write resolves a target %s against published peers', async (_kind, contributes, diagnostic) => {
    const fixture = await createScopedPublicationFixture();
    try {
      writeFileSync(join(fixture.repoRoot, 'packages/plugins/inspector/src/manifest.ts'), `export const PLUGIN_MANIFEST = ${JSON.stringify({ schemaVersion: 2, id: 'happier.inspector', version: '0.0.0', displayName: 'Inspector', runtime: { apiVersion: 1 }, contributes })};`);
      await expect(main(['--root', fixture.repoRoot, '--mode', 'write', '--workspace', 'plugins-inspector'])).rejects.toThrow(diagnostic);
    } finally { fixture.cleanup(); }
  });

});



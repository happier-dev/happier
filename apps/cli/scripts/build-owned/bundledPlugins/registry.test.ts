import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createSourceFile, isArrayLiteralExpression, isIdentifier, isObjectLiteralExpression, isPropertyAssignment,
  isStringLiteral, isVariableStatement, ModuleKind, ScriptTarget, transpileModule,
} from 'typescript';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { writeSandboxTextFile } from '../../__tests__/testkit/cliBinPreflightSandbox';
import { createPackageLayoutSandbox, writeWorkspacePackageFixture } from '../../__tests__/testkit/packageLayoutSandbox';
import { readPublishedBundledPluginPackages, readSerializedBundledPluginPackages } from '../generateBundledPluginEntries';
import { renderUiBundledPluginEntriesTs } from './agentUi';
import { renderRetainedUiBundledPluginEntriesTs } from './retainedUi';
import { renderCliBundledActionCliHelpAssets, renderCliBundledPluginManifestAssets, renderCliBundledPluginManifestEntriesTs } from './registry';
import type { BundledPluginPackage } from './projectionFacts';
import { projectActionCliHelpDeclaration } from '../../../src/cli/actions/commandHelp';
import { actionCliCommandPattern, listCompiledActionCliCommands } from '../../../src/cli/actions/compiledCommands';
import { loadActionCliPresentation } from '../../../src/cli/actions/commandPresentation';
import type { CliAgentHelpRow } from '../../../src/cli/helpDeclarationFacts';
import { PLUGIN_MANIFEST as CLAUDE_MANIFEST } from '../../../../../packages/plugins/claude/src/manifest';
import { CLAUDE_UI_DESCRIPTOR } from '../../../../../packages/plugins/claude/src/ui/descriptor';
import { PLUGIN_MANIFEST as FLY_MANIFEST } from '../../../../../packages/plugins/machine-fly/src/manifest';
import { AGENT_DEFINITION as OH_MY_PI_DEFINITION } from '../../../../../packages/plugins/ohmypi/src/agent/definition';
import { PLUGIN_MANIFEST as OH_MY_PI_MANIFEST } from '../../../../../packages/plugins/ohmypi/src/manifest';
import { OH_MY_PI_UI_DESCRIPTOR } from '../../../../../packages/plugins/ohmypi/src/ui/descriptor';

describe('bundled manifest locator publication', () => {
  it('renders the same locator publication with and without authored Agent facts', () => {
    const declaredAgent = OH_MY_PI_MANIFEST.contributes.agents?.[0];
    expect(declaredAgent?.id).toBe('ohmypi');
    expect(OH_MY_PI_DEFINITION.id).toBe('ohMyPi');
    const plugin = {
      pluginId: OH_MY_PI_MANIFEST.id,
      pluginPackageId: 'ohmypi',
      packageName: '@happier-dev/plugins-ohmypi',
      packageVersion: '0.0.0',
      manifest: OH_MY_PI_MANIFEST,
    };

    const fullScope = { pluginPackages: [{ ...plugin, agentId: OH_MY_PI_DEFINITION.id }] };
    const daemonScope = { pluginPackages: [plugin] };
    const published = renderCliBundledPluginManifestEntriesTs(fullScope);
    const checked = renderCliBundledPluginManifestEntriesTs(daemonScope);

    expect(published === checked, 'bundled command metadata must agree across scopes').toBe(true);
    const publishedHelp = renderCliBundledActionCliHelpAssets(fullScope);
    const checkedHelp = renderCliBundledActionCliHelpAssets(daemonScope);
    expect(JSON.stringify(publishedHelp) === JSON.stringify(checkedHelp), 'bundled CLI help assets must agree across scopes').toBe(true);
  });

  it('publishes byte-identical UI declarations and CLI Help from authored and retained manifests', async ({ onTestFinished }) => {
    const authoredPackages: readonly BundledPluginPackage[] = [
      {
        pluginId: CLAUDE_MANIFEST.id, pluginPackageId: 'claude', packageName: '@happier-dev/plugins-claude',
        packageVersion: CLAUDE_MANIFEST.version, manifest: CLAUDE_MANIFEST,
        agentId: 'claude', agentUiDescriptor: CLAUDE_UI_DESCRIPTOR,
      },
      {
        pluginId: FLY_MANIFEST.id, pluginPackageId: 'machine-fly', packageName: '@happier-dev/plugins-machine-fly',
        packageVersion: FLY_MANIFEST.version, manifest: FLY_MANIFEST,
        homeRunnableProvisionerIds: ['fly'],
      },
      {
        pluginId: OH_MY_PI_MANIFEST.id, pluginPackageId: 'ohmypi', packageName: '@happier-dev/plugins-ohmypi',
        packageVersion: OH_MY_PI_MANIFEST.version, manifest: OH_MY_PI_MANIFEST,
        agentId: OH_MY_PI_DEFINITION.id, agentUiDescriptor: OH_MY_PI_UI_DESCRIPTOR,
      },
    ];
    const pluginPackages = authoredPackages.map((entry) => {
      const admitted = ingestPluginManifestV2(entry.manifest);
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      return { ...entry, manifest: admitted.manifest };
    });
    const sandbox = createPackageLayoutSandbox('happier-bundled-renderer-');
    onTestFinished(sandbox.cleanup);
    writeSandboxTextFile(join(sandbox.happyCliDir, 'src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts'),
      renderCliBundledPluginManifestEntriesTs({ pluginPackages }));
    for (const asset of renderCliBundledPluginManifestAssets({ pluginPackages })) {
      writeSandboxTextFile(join(sandbox.happyCliDir, asset.relativePath), asset.out);
    }
    for (const entry of pluginPackages) {
      writeWorkspacePackageFixture({
        repoRoot: sandbox.repoRoot,
        workspacePath: `packages/plugins/${entry.pluginPackageId}`,
        packageName: entry.packageName,
        manifestOverrides: {
          version: entry.packageVersion,
          ...(entry.homeRunnableProvisionerIds ? { happier: { hostedMachineProvisioners:
            Object.fromEntries(entry.homeRunnableProvisionerIds.map(id => [id, {}])) } } : {}),
        },
      });
    }
    const packageNames = pluginPackages.map(entry => entry.packageName);
    const retainedPackages = await readPublishedBundledPluginPackages(sandbox.repoRoot, new Set(), packageNames);
    expect.soft(retainedPackages.map(entry => entry.agentId), 'retained peers use published routing IDs').toEqual(
      pluginPackages.map(entry => entry.agentId));

    const ohMyPi = pluginPackages.find(entry => entry.pluginId === OH_MY_PI_MANIFEST.id)!;
    const packageRoot = join(sandbox.repoRoot, 'packages/plugins', ohMyPi.pluginPackageId);
    writeSandboxTextFile(join(packageRoot, '.happier-plugin/plugin.json'), JSON.stringify(ohMyPi.manifest));
    const aggregate = await readSerializedBundledPluginPackages(sandbox.repoRoot, [ohMyPi.packageName], { protocol: { ingestPluginManifestV2 } });
    expect.soft(aggregate.failures).toEqual([]);
    expect.soft(aggregate.pluginPackages[0]?.agentId, 'aggregate packages use published routing IDs').toBe(ohMyPi.agentId);
    const renderHelp = (packages: readonly BundledPluginPackage[]) => renderCliBundledActionCliHelpAssets({ pluginPackages: packages })
      .find((asset) => asset.relativePath.endsWith('generatedBundledCliHelpFacts.ts'))!.out;
    const freshHelp = renderHelp(pluginPackages);
    const exports: { BUNDLED_CLI_HELP_FACTS?: { agents: readonly CliAgentHelpRow[] } } = {};
    new Function('exports', transpileModule(freshHelp, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText)(exports);
    const manualInstall = CLAUDE_MANIFEST.contributes.agents[0]?.cli?.install.manual;
    if (!manualInstall || manualInstall.kind === 'none' || !manualInstall.recipes?.win32) {
      throw new Error('Expected Claude to have an authored Windows install recipe');
    }
    const claude = exports.BUNDLED_CLI_HELP_FACTS?.agents.find(agent => agent.pluginId === CLAUDE_MANIFEST.id);
    expect(claude?.runtimeSpec?.manualInstallRecipes?.win32).toEqual(manualInstall.recipes.win32);
    expect.soft(renderHelp(retainedPackages) === freshHelp, 'CLI Help bytes must agree across publication modes').toBe(true);
    const freshUi = renderUiBundledPluginEntriesTs({ packageNames, pluginPackages });
    const retainedUi = renderRetainedUiBundledPluginEntriesTs(freshUi, retainedPackages, 'generatedBundledPluginEntries.ts');
    expect.soft(retainedUi === freshUi, 'UI declaration bytes must agree across publication modes').toBe(true);

    const projection = createSourceFile('generatedBundledPluginEntries.ts', freshUi, ScriptTarget.Latest);
    const ohMyPiCore = projection.statements.filter(isVariableStatement)
      .flatMap(statement => [...statement.declarationList.declarations])
      .find(declaration => isIdentifier(declaration.name) && declaration.name.text === 'OH_MY_PI_CORE')?.initializer;
    if (!ohMyPiCore || !isObjectLiteralExpression(ohMyPiCore)) throw new Error('Missing Oh My Pi core projection');
    const environmentKeys = ohMyPiCore.properties.filter(isPropertyAssignment)
      .find(property => isIdentifier(property.name) && property.name.text === 'providerOwnedEnvironmentKeys')?.initializer;
    if (!environmentKeys || !isArrayLiteralExpression(environmentKeys)) throw new Error('Missing Oh My Pi environment keys');
    const ownedKeys = OH_MY_PI_MANIFEST.contributes.agents[0]?.providerRequirements?.authIsolation?.ownedEnvKeys;
    expect(ownedKeys?.length).toBeGreaterThan(0);
    expect(environmentKeys.elements.map(element => isStringLiteral(element) ? element.text : null)).toEqual(ownedKeys);
  });

  it('publishes demand-only help from the same canonical compiled models', async () => {
    const assets = renderCliBundledActionCliHelpAssets({ pluginPackages: [] });
    const help = assets.find((asset) => asset.relativePath.endsWith('generatedBundledActionCliHelp.ts'))!;
    const exports: Record<string, unknown> = {};
    new Function('exports', transpileModule(help.out, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText)(exports);
    const expected = await Promise.all(listCompiledActionCliCommands().map(async (command) => (
      projectActionCliHelpDeclaration(command, (await loadActionCliPresentation(command.actionId))?.envelopeKind?.(command))
    )));
    expect(JSON.stringify(exports.BUNDLED_ACTION_CLI_HELP)).toBe(JSON.stringify(expected));
    expect((exports.BUNDLED_ACTION_CLI_HELP as readonly { path: readonly string[]; envelopeKind?: string }[])
      .find((command) => command.path.length === 1 && command.path[0] === 'list')?.envelopeKind).toBe('session_list');
    expect(assets.some((asset) => asset.relativePath.endsWith('generatedBundledCliHelpFacts.ts'))).toBe(true);
  });
  it('keeps Action path declarations out of the startup locator projection', () => {
    const params = { pluginPackages: [] };
    const locator = renderCliBundledPluginManifestEntriesTs(params);
    expect(locator).not.toContain('BUNDLED_ACTION_CLI_COMMAND_PATHS');
    const paths = renderCliBundledActionCliHelpAssets(params)
      .find((asset) => asset.relativePath.endsWith('generatedBundledActionCliCommandPaths.ts'));
    expect(paths?.out).toContain('BUNDLED_ACTION_CLI_COMMAND_PATHS');
  });

  it('keeps declarations out of the imported locator module', () => {
    const output = renderCliBundledPluginManifestEntriesTs({ pluginPackages: [{
      pluginId: 'happier.fixture', pluginPackageId: 'fixture', packageName: '@happier-dev/plugins-fixture',
      packageVersion: '0.0.0', manifest: { schemaVersion: 2, id: 'happier.fixture', version: '0.0.0',
        runtime: { apiVersion: 1 }, contributes: {
          actions: [{ id: 'echo', title: 'Echo fixture', scopes: ['global'], surfaces: ['cli'], execution: { target: 'daemon' }, dangerLevel: 'safe', inputSchema: { type: 'object' }, cli: { path: ['fixture-notes', 'echo'] } }],
        } },
    }] });
    const exports: Record<string, unknown> = {};
    const emitted = transpileModule(output, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
    new Function('exports', emitted)(exports);
    const locators = exports.BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS as readonly Record<string, unknown>[];
    expect(locators).toHaveLength(1);
    expect(locators[0]).not.toHaveProperty('manifest');
    expect(locators[0]).toMatchObject({ pluginId: 'happier.fixture',
      manifestRelativePath: 'assets/bundled-plugin-manifests/fixture.json' });
    const commands = listCompiledActionCliCommands();
    expect(commands.some((command) => command.positionalsBeforeLastSegment.length > 0)).toBe(true);
    const paths = renderCliBundledActionCliHelpAssets({ pluginPackages: [] })
      .find((asset) => asset.relativePath.endsWith('generatedBundledActionCliCommandPaths.ts'))!;
    const pathExports: Record<string, unknown> = {};
    new Function('exports', transpileModule(paths.out, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText)(pathExports);
    expect(pathExports.BUNDLED_ACTION_CLI_COMMAND_PATHS).toEqual(commands.map((command) => ({
      actionId: command.actionId,
      path: command.path,
      visibility: command.visibility,
      pattern: actionCliCommandPattern(command),
    })));
    expect(exports.BUNDLED_FIRST_PARTY_PLUGIN_COMMAND_METADATA).toEqual([{
      pluginId: 'happier.fixture',
      agents: [],
      actions: [expect.objectContaining({
        pluginId: 'happier.fixture',
        definition: expect.objectContaining({ id: 'echo' }),
        admittedTarget: { declaration: expect.objectContaining({ cli: { path: ['fixture-notes', 'echo'] } }) },
        availability: { outcome: 'visible', code: 'plugin_contribution_available' },
      })],
    }]);
  });
});

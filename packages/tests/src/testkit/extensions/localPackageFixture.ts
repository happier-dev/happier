import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { PluginContributesV2 } from '@happier-dev/protocol';

import {
    createPluginSdkV1Manifest,
    type PluginSdkV1Manifest,
    writePluginSdkV1Fixture,
} from '../plugins/pluginSdkV1Fixture';

type LocalExtensionContribution = Readonly<Record<string, unknown>>;
type LocalExtensionContributionMap = Readonly<Record<string, readonly LocalExtensionContribution[] | undefined>>;
const SUPPORTED_CONTRIBUTION_FAMILIES = new Set<string>([
    'actions',
    'agents',
    'connectedAccountDescriptors',
    'events',
    'executionRunProfiles',
    'hooks',
    'managedDependencies',
    'mcp',
    'notificationChannels',
    'notifications',
    'promptAssets',
    'providers',
    'resources',
    'scmBackends',
    'scmHostingProviders',
    'sessionHeaderActions',
    'settings',
    'systemTools',
    'ui',
    'modelPacks',
    'voiceProviders',
] satisfies readonly (keyof PluginContributesV2)[]);

export type LocalExtensionPackageManifest = PluginSdkV1Manifest;

export type LocalExtensionPackageFixture = Readonly<{
    pluginId: string;
    pluginRoot: string;
    manifest: LocalExtensionPackageManifest;
}>;

export function createLocalExtensionPackageManifest(params: Readonly<{
    pluginId: string;
    version?: string;
    displayName?: string;
    description?: string;
    daemonEntry?: string;
    contributes?: LocalExtensionContributionMap;
}>): LocalExtensionPackageManifest {
    const contributes = params.contributes ?? {};
    assertSupportedContributionFamilies(contributes);
    return createPluginSdkV1Manifest({
        pluginId: params.pluginId,
        version: params.version,
        displayName: params.displayName,
        description: params.description,
        entrypoints: { daemon: params.daemonEntry },
        contributes,
    });
}

function assertSupportedContributionFamilies(contributes: LocalExtensionContributionMap): void {
    const unsupported = Object.keys(contributes)
        .filter((family) => !SUPPORTED_CONTRIBUTION_FAMILIES.has(family))
        .sort();
    if (unsupported.length > 0) {
        throw new Error(`Unsupported plugin contribution families: ${unsupported.join(', ')}`);
    }
}

export async function writeLocalExtensionPackageFixture(params: Readonly<{
    pluginRoot: string;
    daemonModuleContents: string;
    manifest: LocalExtensionPackageManifest;
}>): Promise<void> {
    await writePluginSdkV1Fixture(params);
}

export async function writeEnabledLocalExtensionPackageState(params: Readonly<{
    happyHomeDir: string;
    pluginRoot: string;
    pluginId: string;
    manifestVersion?: string;
}>): Promise<void> {
    const { writeEnabledPluginSdkV1State } = await import('../plugins/pluginSdkV1Fixture');
    await writeEnabledPluginSdkV1State({
        happyHomeDir: params.happyHomeDir,
        pluginRoot: params.pluginRoot,
        pluginId: params.pluginId,
        manifestVersion: params.manifestVersion,
        devWatch: true,
    });
}

export function createActivationRuntimeDaemonModule(params: Readonly<{
    activationBody: string;
}>): string {
    return [
        'export async function activate(api) {',
        params.activationBody,
        '}',
        '',
    ].join('\n');
}

export function createPluginActionContribution(params: Readonly<{
    actionId: string;
    title?: string;
    description?: string;
}>): LocalExtensionContribution {
    return {
        id: params.actionId,
        title: params.title ?? 'Plugin Fixture Action',
        description: params.description,
        scopes: ['global'],
        surfaces: ['cli', 'agent'],
        execution: { target: 'daemon' },
        placementBindings: ['commandPalette'],
        inputSchema: {
            type: 'object',
            additionalProperties: true,
        },
        dangerLevel: 'safe',
    };
}

export async function writeActivatedActionExecutionPluginFixture(params: Readonly<{
    pluginRoot: string;
    pluginId: string;
    actionId: string;
    markerPath: string;
    resultValue?: string;
}>): Promise<LocalExtensionPackageFixture> {
    const manifest = createLocalExtensionPackageManifest({
        pluginId: params.pluginId,
        displayName: 'Activated Action Execution Fixture',
        description: 'Registers a daemon-executed action during activation for core e2e validation',
        contributes: {
            actions: [
                createPluginActionContribution({
                    actionId: params.actionId,
                    title: 'Fixture Activated Action',
                    description: 'Executes through the runtime activation registry',
                }),
            ],
        },
    });
    const resultValue = params.resultValue ?? 'plugin-action-fired';
    await writeLocalExtensionPackageFixture({
        pluginRoot: params.pluginRoot,
        manifest,
        daemonModuleContents: [
            'import { writeFile } from "node:fs/promises";',
            '',
            'export async function activate(api) {',
            `  api.actions.register(${JSON.stringify(params.actionId)}, async (input) => {`,
            `    await writeFile(${JSON.stringify(params.markerPath)}, ${JSON.stringify(`${resultValue}\n`)}, "utf8");`,
            `    return { value: ${JSON.stringify(resultValue)}, input };`,
            '  });',
            '}',
            '',
        ].join('\n'),
    });
    return {
        pluginId: params.pluginId,
        pluginRoot: params.pluginRoot,
        manifest,
    };
}

export async function writeRuntimeProjectionPluginFixture(params: Readonly<{
    pluginRoot: string;
    pluginId: string;
    actionId?: string;
    resourceId?: string;
    settingsId?: string;
}>): Promise<LocalExtensionPackageFixture> {
    const actionId = params.actionId ?? 'refresh';
    const resourceId = params.resourceId ?? 'prompt';
    const settingsId = params.settingsId ?? 'preferences';
    const manifest = createLocalExtensionPackageManifest({
        pluginId: params.pluginId,
        displayName: 'Runtime Projection Fixture',
        description: 'Registers runtime actions, resources, and typed settings for projection validation',
        contributes: {
            actions: [
                createPluginActionContribution({
                    actionId,
                    title: 'Fixture Refresh',
                    description: 'Runtime action visible in plugin details',
                }),
            ],
            resources: [
                {
                    id: resourceId,
                    kind: 'prompt',
                    path: './resources/prompt.md',
                    contentType: 'text/markdown',
                },
            ],
            settings: [
                {
                    id: settingsId,
                    title: 'Plugin preferences',
                    target: { kind: 'plugin' },
                    scope: 'daemon',
                    fields: [
                        {
                            id: 'enabled',
                            title: 'Enabled',
                            description: 'Example host-rendered plugin preference.',
                            schema: { type: 'boolean' },
                            default: true,
                        },
                    ],
                },
            ],
        },
    });

    await mkdir(join(params.pluginRoot, 'resources'), { recursive: true });
    await writeFile(join(params.pluginRoot, 'resources', 'prompt.md'), '# Fixture Prompt\n', 'utf8');
    await writeLocalExtensionPackageFixture({
        pluginRoot: params.pluginRoot,
        manifest,
        daemonModuleContents: [
            'export async function activate(api) {',
            `  api.actions.register(${JSON.stringify(actionId)}, async () => ({ source: "fixture" }));`,
            '}',
            '',
        ].join('\n'),
    });
    return {
        pluginId: params.pluginId,
        pluginRoot: params.pluginRoot,
        manifest,
    };
}

export async function writeReloadableActivationPluginFixture(params: Readonly<{
    pluginRoot: string;
    pluginId: string;
    actionId: string;
    generation: string;
    activationMarkerPath: string;
    disposeMarkerPath: string;
}>): Promise<LocalExtensionPackageFixture> {
    const manifest = createLocalExtensionPackageManifest({
        pluginId: params.pluginId,
        displayName: 'Reloadable Activation Fixture',
        description: 'Exercises activation, disposal, and reload for core e2e validation',
        contributes: {
            actions: [
                createPluginActionContribution({
                    actionId: params.actionId,
                    title: `Reload Fixture ${params.generation}`,
                }),
            ],
        },
    });
    await writeLocalExtensionPackageFixture({
        pluginRoot: params.pluginRoot,
        manifest,
        daemonModuleContents: [
            'import { appendFile } from "node:fs/promises";',
            '',
            'export async function activate(api) {',
            `  await appendFile(${JSON.stringify(params.activationMarkerPath)}, ${JSON.stringify(`activate:${params.generation}\n`)}, "utf8");`,
            `  api.actions.register(${JSON.stringify(params.actionId)}, async () => ({ generation: ${JSON.stringify(params.generation)} }));`,
            '  return { async dispose() {',
            `    await appendFile(${JSON.stringify(params.disposeMarkerPath)}, ${JSON.stringify(`dispose:${params.generation}\n`)}, "utf8");`,
            '  } };',
            '}',
            '',
        ].join('\n'),
    });
    return {
        pluginId: params.pluginId,
        pluginRoot: params.pluginRoot,
        manifest,
    };
}

export async function writeBrokenActivationPluginFixture(params: Readonly<{
    pluginRoot: string;
    pluginId: string;
    failureMessage?: string;
}>): Promise<LocalExtensionPackageFixture> {
    const manifest = createLocalExtensionPackageManifest({
        pluginId: params.pluginId,
        displayName: 'Broken Activation Fixture',
        description: 'Exercises last-known-good reload failure behavior',
        contributes: {},
    });
    await writeLocalExtensionPackageFixture({
        pluginRoot: params.pluginRoot,
        manifest,
        daemonModuleContents: [
            'export async function activate() {',
            `  throw new Error(${JSON.stringify(params.failureMessage ?? 'activation failed after edit')});`,
            '}',
            '',
        ].join('\n'),
    });
    return {
        pluginId: params.pluginId,
        pluginRoot: params.pluginRoot,
        manifest,
    };
}

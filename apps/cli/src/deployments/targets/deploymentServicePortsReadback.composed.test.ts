import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { OwnServerDeploymentInputBasisV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
    DeploymentTargetRoleInputProtocolSchemasV1,
    DeploymentTargetRoleResultV1ProtocolSchema,
    deploymentTargetRoleWithNativeSelectorV1,
    type DeploymentTargetDeployInputV1,
    type JsonValue,
    type PluginInvocationContext,
} from '@happier-dev/plugin-sdk';
import {
    createExactSourceDeployAction,
    reviewExactDeploymentSource,
    runBackupDestinationProbe,
    runDeploymentRuntimeProbe,
} from '../../../../../packages/plugin-sdk/examples/public-authoring/daemon.js';
import { reloadConfiguration } from '@/configuration';
import * as installationStore from '@/daemon/identity/store';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { sealMachineSecretGrant } from '@/deployments/secrets/machineSecretGrant';
import {
    machineSecretGrantTestIssuer,
    machineSecretGrantTestKeys,
    readMachineSecretGrantTestSeedForIdentity,
} from '@/deployments/secrets/machineSecretGrant.testkit';
import { createDeploymentTelemetryHost } from '@/deployments/telemetry/collectorHost';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import type { ResolvedActionContribution } from '@/plugins/projection/registry/types';
import { buildTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/buildTargetActionRegistry';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import {
    createTargetActionHostBindingResolver,
    createTargetActionHostPolicyResolver,
} from '@/plugins/runtime/hostAccess/resolve';
import {
    createPluginInvocationServiceBinding,
    createPluginInvocationServicesFactory,
} from '@/plugins/runtime/invocation/services/factory';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { normalizeStoredComposeDefinitionInput } from '@/workspaces/projectSetup/nativeComposeSource';
import { createDeploymentDatabasesServiceForHost } from './createDeploymentDatabasesServiceForHost';
import { createDeploymentTargetRoleAdmissionHost } from './createDeploymentTargetRoleAdmissionHost';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';

const deploymentRoleSelector = {
    type: 'object',
    properties: {
        kind: { type: 'string', const: 'preview' },
        gitBranch: { type: 'string' },
    },
    required: ['kind', 'gitBranch'],
    additionalProperties: false,
} as const;

describe('documented deployment service ports separate readback', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('proves separate readback through deploymentSource and deploymentExecEnv with committed exact source and cross-role isolation', async () => {
        await withTempDir('deployment-service-ports-source-', async homeDir => {
            const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
            envScope.patch({ HAPPIER_HOME_DIR: homeDir });
            reloadConfiguration();
            try {
                await seedTestServerProfile({ id: 'home', homeId: 'srv_ports_readback_home', serverUrl: 'https://home.test' });
                const mounted = await createAdmittedPluginRuntimeFixture({
                    happyHomeDir: homeDir,
                    controller: pluginReloadController,
                    runtimeOptions: { pluginIds: [] },
                });
                const storedDeploy = createDeploymentTargetRoleAdmissionFixture('deploy');
                const storedObserve = createDeploymentTargetRoleAdmissionFixture('observe');
                const definition = await normalizeStoredComposeDefinitionInput({
                    from: 'image',
                    image: 'nginx:alpine',
                    port: 8080,
                });
                storedDeploy.state.environment.content.definition = definition;
                storedDeploy.state.receipt.content.sourceIntent = definition;
                storedObserve.state.environment.content.definition = definition;
                storedObserve.state.receipt.content.sourceIntent = definition;

                const keys = nacl.sign.keyPair();
                const link = storedDeploy.state.environment.targetLinks[0]!.targetLink;
                link.machineId = 'runtime';
                link.installationId = 'runtime-installation';
                const host = {
                    ...storedDeploy.host,
                    machineId: 'runtime',
                    installationId: 'runtime-installation',
                    credentials: {
                        ...storedDeploy.host.credentials,
                        token: `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`,
                    },
                };
                const secretValue = 'd25-opaque-runtime-secret-value';
                const resourceId = 'd25-runtime-secret-resource';
                storedDeploy.state.environment.content.bindings = [{
                    purpose: 'variable',
                    phase: 'runtime',
                    name: 'ROLE_SECRET',
                    source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision: 1 },
                }];
                const grant = await sealMachineSecretGrant({
                    issuer: machineSecretGrantTestIssuer,
                    subject: {
                        v: 1,
                        kind: 'secret',
                        environmentId: storedDeploy.input.environmentId,
                        machineId: host.machineId,
                        installationId: host.installationId,
                        resourceId,
                        resourceRevision: 1,
                    },
                    installationXWingPublicKey: (await machineSecretGrantTestKeys(keys.secretKey)).xWingPublicKey,
                    content: { kind: 'secret', value: secretValue },
                });

                const installation = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
                    version: 1,
                    installationId: host.installationId,
                    createdAt: 1,
                    publicKey: encodeBase64(keys.publicKey, 'base64url'),
                    privateKey: encodeBase64(keys.secretKey, 'base64url'),
                });
                vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
                const launchAdmissionRequests: unknown[] = [];
                const http = vi.spyOn(axios, 'request').mockImplementation(async config => {
                    if (!config.url?.endsWith('/secret-launch-admission')) throw new Error(`Unexpected Home request: ${config.url}`);
                    launchAdmissionRequests.push(config.data);
                    return { status: 200, data: { ok: true, grants: [grant] } };
                });

                const accountAccess = {
                    id: 'action-account',
                    capability: 'connectedAccounts' as const,
                    reason: 'Use the selected Action account',
                    scope: {
                        serviceRefs: ['account'],
                        operations: ['select' as const, 'use' as const],
                    },
                };
                const pluginManifest = normalizePluginManifestV2(createPluginManifestV2Fixture({
                    id: 'acme.alpha',
                    version: '1.2.3',
                    hostAccess: { required: [accountAccess], optional: [] },
                    contributes: {
                        connectedAccountDescriptors: [{
                            id: 'account',
                            title: 'Account',
                            authentication: {
                                defaultModeId: 'manual',
                                modes: [{
                                    id: 'manual',
                                    kind: 'manual',
                                    outcomeReconciliation: 'none',
                                    fields: [{
                                        id: 'token',
                                        title: 'Token',
                                        schema: { type: 'string' },
                                        secret: true,
                                    }],
                                }],
                            },
                        }],
                        actions: (['inspect', 'link', 'deploy', 'observe'] as const).map(role => ({
                            id: role,
                            title: role,
                            description: role,
                            scopes: ['global'],
                            surfaces: ['plugin'],
                            dangerLevel: role === 'inspect' || role === 'observe' ? 'safe' : 'writesLocal',
                            readOnly: role === 'inspect' || role === 'observe',
                            execution: { target: 'daemon' },
                            hostAccess: [accountAccess.id],
                            connectedAccountPurposeBindings: [{
                                path: 'credentialRef',
                                purpose: accountAccess.id,
                            }],
                            inputSchema: deploymentTargetRoleWithNativeSelectorV1(
                                DeploymentTargetRoleInputProtocolSchemasV1[role].jsonSchema,
                                deploymentRoleSelector,
                            ),
                            resultSchema: DeploymentTargetRoleResultV1ProtocolSchema.jsonSchema,
                        })),
                        deploymentTargets: [{
                            id: 'platform',
                            title: 'External runtime',
                            icon: 'server-outline',
                            targetKind: 'platform',
                            role: 'runtime',
                            nativeSelectorSchema: deploymentRoleSelector,
                            targetSchema: { type: 'object', additionalProperties: false },
                            linkSchema: { type: 'object', additionalProperties: false },
                            actions: { inspect: 'inspect', link: 'link', deploy: 'deploy', observe: 'observe' },
                        }],
                    },
                }));

                const accountOwner = createConnectedAccountPurposeBindingOwner({
                    credentialOwnerAccountId: 'custody-account',
                    store: {
                        read: async () => ({ v: 1, bindings: [] }),
                        update: async () => { throw new Error('No selection write'); },
                        subscribe: () => ({ dispose() {} }),
                    },
                    selectTarget: async () => { throw new Error('No interactive selection'); },
                    resolveTarget: async () => ({ displayName: 'Selected Account', account: storedDeploy.input.credentialRef }),
                    materializeAccount: async () => { throw new Error('No provider credential requested'); },
                    projectTargetAccounts: async () => [],
                    assertTargetAccountMaterializable: async () => undefined,
                });

                const markerPath = join(homeDir, 'd25-committed-root-marker.txt');
                const deployExample = createExactSourceDeployAction({
                    executable: { kind: 'systemTool', id: 'fixture.node' },
                    args: [
                        '-e',
                        [
                            'const fs = require("node:fs");',
                            'const compose = fs.readFileSync("compose.yaml", "utf8");',
                            'if (!compose.includes("nginx:alpine")) process.exit(2);',
                            `if ((process.env.ROLE_SECRET || "").length !== ${secretValue.length}) process.exit(3);`,
                            `fs.writeFileSync(${JSON.stringify(markerPath)}, process.cwd(), "utf8");`,
                            'process.stdout.write(process.env.ROLE_SECRET + " runtime-ok");',
                        ].join(' '),
                    ],
                });

                let observedStdout = '';
                let observePortStates: { deploymentSource: string; deploymentExecEnv: string } | undefined;

                const activation = {
                    provenance: 'external' as const,
                    source: { kind: 'path' as const },
                    pluginId: pluginManifest.id,
                    manifestPath: '/tmp/plugin.json',
                    daemonEntryPath: '/tmp/plugin.js',
                    sourceSpec: {
                        kind: 'path' as const,
                        locator: '/tmp',
                        trustPolicy: 'local_trusted' as const,
                        installPolicy: 'link' as const,
                    },
                    manifest: pluginManifest,
                };
                const loadedPlugin: LoadedPlugin = {
                    pluginId: activation.pluginId,
                    pluginRootPath: '/tmp',
                    manifestPath: activation.manifestPath,
                    daemonEntryPath: activation.daemonEntryPath,
                    devDaemonEntryPath: null,
                    sourceSpec: activation.sourceSpec,
                    manifest: pluginManifest,
                };
                const normalized = buildPluginContributionRegistry({ loadedPlugins: [loadedPlugin] });
                const resolvedActions: readonly ResolvedActionContribution[] = normalized.actions.map(action => ({
                    provenance: 'external',
                    source: { kind: 'path' },
                    ...action,
                }));
                const contributes = createResolvedContributionRegistry({
                    actions: resolvedActions,
                    occurrenceIdsByPluginId: { [pluginManifest.id]: 'occ-1' as PluginRuntimeOccurrenceId },
                    materializationIdsByPluginId: { [pluginManifest.id]: 'materialization-alpha-current' },
                    activationTargets: [activation],
                });
                const target = buildTargetActionInvocationRegistry({
                    contributes,
                    readMachineLocalDatabaseAgentLevel: async () => undefined,
                    actionFormConnectedAccounts: accountOwner,
                    resolveAuthorizationFacts: () => Object.freeze({
                        generation: Object.freeze({
                            targetGeneration: 'occ-1',
                            desiredGeneration: 'occ-1',
                            appliedGeneration: 'occ-1',
                        }),
                        resourceSelections: Object.freeze([]),
                        scopedGrants: Object.freeze([]),
                        operatingSystemAuthorization: Object.freeze([]),
                    }),
                    readCurrentPluginOccurrenceId: () => 'occ-1' as PluginRuntimeOccurrenceId,
                    readCurrentPluginSourceCustody: () => ({
                        kind: 'managed',
                        immutableGenerationId: 'imm-1',
                        installSource: 'archive',
                    }),
                    targetRegistrations: [
                        {
                            pluginId: 'acme.alpha',
                            occurrenceId: 'occ-1',
                            registration: {
                                family: 'actions',
                                localId: 'deploy',
                                value: async (input: JsonValue, context: PluginInvocationContext) => {
                                    expect(context.services.availability('deploymentSource')).toMatchObject({ status: 'available' });
                                    expect(context.services.availability('deploymentExecEnv')).toMatchObject({ status: 'available' });

                                    // Verify negative boundaries and stdout secret redaction on the admitted ports.
                                    const probeSource = await context.services.deploymentSource.materialize(
                                        {
                                            environmentId: storedDeploy.input.environmentId,
                                            deploymentId: storedDeploy.state.receipt.deployment.id,
                                        },
                                        { signal: context.signal },
                                    );
                                    try {
                                        expect(probeSource.manifestFingerprint).toMatch(/^sha256:/u);
                                        await expect(context.services.deploymentExecEnv.prepare({ source: probeSource, phase: 'build' }))
                                            .rejects.toMatchObject({ data: { code: 'unavailable' } });
                                        await expect(context.services.deploymentExecEnv.prepare({ source: { ...probeSource }, phase: 'runtime' }))
                                            .rejects.toMatchObject({ data: { code: 'unavailable' } });
                                        const probeResult = await runDeploymentRuntimeProbe({
                                            source: probeSource,
                                            execEnv: context.services.deploymentExecEnv,
                                            exec: context.services.exec,
                                            executable: { kind: 'systemTool', id: 'fixture.node' },
                                            args: [
                                                '-e',
                                                'const s = process.env.ROLE_SECRET || ""; process.stdout.write(s + " runtime-ok len=" + s.length);',
                                            ],
                                            signal: context.signal,
                                            logger: context.services.logger,
                                        });
                                        expect(probeResult.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
                                        observedStdout = new TextDecoder().decode(probeResult.stdout);
                                    } finally {
                                        await probeSource.abort();
                                    }

                                    // Execute the exact published public-authoring deploy Action example directly.
                                    return await deployExample.run(input as DeploymentTargetDeployInputV1, context);
                                },
                            },
                        },
                        {
                            pluginId: 'acme.alpha',
                            occurrenceId: 'occ-1',
                            registration: {
                                family: 'actions',
                                localId: 'observe',
                                value: async (_input: JsonValue, context: PluginInvocationContext) => {
                                    observePortStates = {
                                        deploymentSource: context.services.availability('deploymentSource').status,
                                        deploymentExecEnv: context.services.availability('deploymentExecEnv').status,
                                    };
                                    return { v: 1, state: 'succeeded', observedAtMs: 2000 };
                                },
                            },
                        },
                    ],
                    targetActivationFacts: [{
                        pluginId: 'acme.alpha',
                        pluginVersion: '1.2.3',
                        source: 'localPath',
                        occurrenceId: 'occ-1',
                        host: 'daemon',
                        platform: 'linux',
                        occurredAtMs: 1,
                        status: 'active',
                        required: [
                            { family: 'actions', localId: 'deploy' },
                            { family: 'actions', localId: 'observe' },
                        ],
                        bound: [
                            { family: 'actions', localId: 'deploy' },
                            { family: 'actions', localId: 'observe' },
                        ],
                        diagnostics: [],
                    }],
                    readDeploymentTargetRoleAdmissionHost: async () => host,
                    createServices: createPluginInvocationServicesFactory({
                        loggerSink: { write() {} },
                        exec: {
                            async resolveExecutable() { return { command: process.execPath }; },
                            async resolvePath() { throw new Error('No filesystem path selector'); },
                        },
                    }),
                    resolveHostPolicy: createTargetActionHostPolicyResolver(),
                    resolveHostBinding: createTargetActionHostBindingResolver({
                        createServiceBinding: (generation, id) => createPluginInvocationServiceBinding(generation, id),
                    }),
                });

                try {
                    const deployResult = await target.invoke({
                        pluginId: 'acme.alpha',
                        localId: 'deploy',
                        input: { ...storedDeploy.input, sourceIntent: definition },
                        surface: 'plugin',
                        approvalContext: storedDeploy.request.context,
                        operationAcceptance: storedDeploy.request.context.operationAcceptance,
                        caller: {
                            kind: 'plugin',
                            pluginId: 'acme.alpha',
                            occurrenceId: 'occ-1',
                            contribution: { id: 'deploy', qualifiedId: 'acme.alpha/actions/deploy' },
                            sourceCustody: { kind: 'managed', immutableGenerationId: 'imm-1', installSource: 'archive' },
                        },
                    });
                    expect(deployResult.status, JSON.stringify(deployResult)).toBe('executed');
                    if (deployResult.status !== 'executed') throw new Error('Expected deploy execution');
                    expect(deployResult.value).toMatchObject({
                        v: 1,
                        state: 'succeeded',
                        providerDeploymentId: storedDeploy.state.receipt.deployment.id,
                        steps: [{ id: 'activate', label: 'Activate release', state: 'succeeded' }],
                    });

                    // Separate readback: committed exact source survives invocation settlement; secret was delivered then redacted.
                    const committedRootPath = (await readFile(markerPath, 'utf8')).trim();
                    expect(committedRootPath).toBeTruthy();
                    expect(await readFile(join(committedRootPath, 'compose.yaml'), 'utf8')).toContain('nginx:alpine');
                    expect(observedStdout).toContain(`runtime-ok len=${secretValue.length}`);
                    expect(observedStdout).not.toContain(secretValue);
                    expect(launchAdmissionRequests).toHaveLength(2);

                    // Separate readback: observe role cannot access deploymentSource or deploymentExecEnv.
                    const observeResult = await target.invoke({
                        pluginId: 'acme.alpha',
                        localId: 'observe',
                        input: storedObserve.input,
                        surface: 'plugin',
                        approvalContext: storedObserve.request.context,
                        operationAcceptance: storedObserve.request.context.operationAcceptance,
                        caller: {
                            kind: 'plugin',
                            pluginId: 'acme.alpha',
                            occurrenceId: 'occ-1',
                            contribution: { id: 'observe', qualifiedId: 'acme.alpha/actions/observe' },
                            sourceCustody: { kind: 'managed', immutableGenerationId: 'imm-1', installSource: 'archive' },
                        },
                    });
                    expect(observeResult.status, JSON.stringify(observeResult)).toBe('executed');
                    expect(observePortStates).toEqual({
                        deploymentSource: 'unavailable',
                        deploymentExecEnv: 'unavailable',
                    });
                } finally {
                    target.dispose();
                    http.mockRestore();
                    installation.mockRestore();
                    await mounted.dispose();
                }
            } finally {
                envScope.restore();
                reloadConfiguration();
            }
        });
    });

    it('preserves the primary activation failure from createExactSourceDeployAction when deploymentEnv.dispose and source.abort reject', async () => {
        const storedDeploy = createDeploymentTargetRoleAdmissionFixture('deploy');
        const warnings: Array<{ message: string; fields?: Readonly<Record<string, JsonValue>> }> = [];
        let commitCalls = 0;
        let abortCalls = 0;
        let disposeCalls = 0;

        const deployExample = createExactSourceDeployAction({
            executable: { kind: 'systemTool', id: 'fixture.node' },
            args: ['-e', 'process.exit(1)'],
        });
        const mockSource = {
            environmentId: storedDeploy.input.environmentId,
            environmentInstanceId: 'inst-d25',
            deploymentId: storedDeploy.state.receipt.deployment.id,
            machineId: 'runtime',
            installationId: 'runtime-installation',
            rootPath: '/tmp/d25-uncommitted-staging',
            manifestFingerprint: `sha256:${'c'.repeat(64)}`,
            async assertCurrent() {},
            async commit() { commitCalls += 1; },
            async abort() {
                abortCalls += 1;
                throw new Error('staging_abort_failed');
            },
        };
        const mockAttachment = {
            async dispose() {
                disposeCalls += 1;
                throw new Error('exec_env_dispose_failed');
            },
        };
        const context = {
            signal: new AbortController().signal,
            services: {
                deploymentSource: {
                    async materialize() { return mockSource; },
                },
                deploymentExecEnv: {
                    async prepare() { return mockAttachment; },
                },
                exec: {
                    async run() {
                        return {
                            termination: { observed: { kind: 'exit', exitCode: 1 } },
                            stdout: new Uint8Array(),
                            stderr: new Uint8Array(),
                        };
                    },
                },
                logger: {
                    warn(message: string, fields?: Readonly<Record<string, JsonValue>>) {
                        warnings.push({ message, fields });
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        const result = await deployExample.run(storedDeploy.input as DeploymentTargetDeployInputV1, context);
        expect(result).toMatchObject({
            v: 1,
            state: 'failed',
            steps: [{ id: 'activate', label: 'Activate release', state: 'failed' }],
        });
        expect(commitCalls).toBe(0);
        expect(disposeCalls).toBe(1);
        expect(abortCalls).toBe(1);
        expect(warnings).toEqual([
            {
                message: 'Deployment cleanup failed after settlement',
                fields: { step: 'deploymentEnv.dispose', error: 'exec_env_dispose_failed' },
            },
            {
                message: 'Deployment cleanup failed after settlement',
                fields: { step: 'source.abort', error: 'staging_abort_failed' },
            },
        ]);
    });

    it('preserves settled results and logs cleanup failures in reviewExactDeploymentSource, runDeploymentRuntimeProbe, and runBackupDestinationProbe', async () => {
        const controller = new AbortController();
        const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = [];
        const logger = {
            warn(message: string, fields?: Record<string, unknown>) {
                warnings.push({ message, fields });
            },
        };

        const reviewed = await reviewExactDeploymentSource({
            sourcePort: {
                async materialize() {
                    return {
                        deploymentId: 'dep-review',
                        environmentId: 'env-review',
                        rootPath: '/tmp/review-source',
                        manifestFingerprint: 'sha256:review-fingerprint',
                        async assertCurrent() {},
                        async commit() {},
                        async abort() {
                            throw new Error('review_abort_failed');
                        },
                    };
                },
            },
            selection: { environmentId: 'env-review', deploymentId: 'dep-review' },
            signal: controller.signal,
            logger,
        });
        expect(reviewed).toEqual({ manifestFingerprint: 'sha256:review-fingerprint' });

        const runtimeProbe = await runDeploymentRuntimeProbe({
            source: {
                deploymentId: 'dep-probe',
                environmentId: 'env-probe',
                rootPath: '/tmp/probe-source',
                manifestFingerprint: 'sha256:probe-fingerprint',
                async assertCurrent() {},
                async commit() {},
                async abort() {},
            },
            execEnv: {
                async prepare() {
                    return {
                        kind: 'deploymentExecEnv',
                        handleId: 'handle-runtime-probe',
                        async dispose() {
                            throw new Error('runtime_probe_dispose_failed');
                        },
                    } as never;
                },
            },
            exec: {
                async run() {
                    return {
                        exitCode: 0,
                        signal: null,
                        stdout: 'probe-ok',
                        stderr: '',
                        durationMs: 1,
                        timedOut: false,
                        stdoutTruncated: false,
                        stderrTruncated: false,
                    };
                },
            } as never,
            executable: { kind: 'systemTool', id: 'fixture.node' },
            args: ['-e', 'process.stdout.write("probe-ok")'],
            signal: controller.signal,
            logger,
        });
        expect(runtimeProbe.exitCode).toBe(0);
        expect(runtimeProbe.stdout).toBe('probe-ok');

        const backupProbe = await runBackupDestinationProbe({
            execEnv: {
                async prepare() {
                    return {
                        kind: 'deploymentExecEnv',
                        handleId: 'handle-backup-probe',
                        async dispose() {
                            throw new Error('backup_probe_dispose_failed');
                        },
                    } as never;
                },
            },
            exec: {
                async run() {
                    return {
                        exitCode: 0,
                        signal: null,
                        stdout: 'backup-ok',
                        stderr: '',
                        durationMs: 1,
                        timedOut: false,
                        stdoutTruncated: false,
                        stderrTruncated: false,
                    };
                },
            } as never,
            executable: { kind: 'systemTool', id: 'fixture.node' },
            args: ['-e', 'process.stdout.write("backup-ok")'],
            signal: controller.signal,
            logger,
        });
        expect(backupProbe.exitCode).toBe(0);
        expect(backupProbe.stdout).toBe('backup-ok');

        expect(warnings).toEqual([
            {
                message: 'Deployment cleanup failed after settlement',
                fields: { step: 'source.abort', error: 'review_abort_failed' },
            },
            {
                message: 'Deployment cleanup failed after settlement',
                fields: { step: 'deploymentEnv.dispose', error: 'runtime_probe_dispose_failed' },
            },
            {
                message: 'Deployment cleanup failed after settlement',
                fields: { step: 'deploymentEnv.dispose', error: 'backup_probe_dispose_failed' },
            },
        ]);
    });

    it('proves separate readback through deploymentTelemetry assignments, change subscription, endpoint publication, and unavailable boundary', async () => {
        const machineId = 'machine-collector-d25';
        const tokenHash = 'a'.repeat(64);
        let assignmentRequests = 0;
        let machineChangeListener: ((changedMachineId: string | null) => void) | undefined;

        const app = fastify();
        app.post('/v1/deployments/machines/:machineId/telemetry-assignments', async request => {
            assignmentRequests += 1;
            const params = request.params as { machineId: string };
            expect(params.machineId).toBe(machineId);
            return {
                ok: true,
                assignments: [{
                    environmentId: 'env-telemetry-d25',
                    tokenHash,
                    capabilities: { metrics: true, exceptions: true },
                }],
            };
        });
        const restore = installAxiosFastifyAdapter({ app, origin: 'https://telemetry-d25.test' });
        const telemetryHost = createDeploymentTelemetryHost({
            serverBaseUrl: 'https://telemetry-d25.test',
            token: 'collector-token',
            machineId,
            subscribeMachineChanges(listener) {
                machineChangeListener = listener;
                return () => { machineChangeListener = undefined; };
            },
            createPublisherHeader: async () => 'signed-publisher-proof',
            onRefreshError(error) { throw error; },
        });
        const ownersWithTelemetry = createProductionPluginInvocationServiceOwners({
            loggerSink: { write() {} },
            deploymentTelemetry: telemetryHost,
        });
        const ownersWithoutTelemetry = createProductionPluginInvocationServiceOwners({
            loggerSink: { write() {} },
        });

        try {
            const controller = new AbortController();
            const services = ownersWithTelemetry.createServices(
                {
                    plugin: { id: 'acme.collector', version: '1.0.0' },
                    contribution: { id: 'collector-read', qualifiedId: 'acme.collector/actions/collector-read' },
                    occurrenceId: 'occ-telemetry',
                    correlationId: 'corr-telemetry',
                    surface: 'plugin',
                    signal: controller.signal,
                    isOccurrenceCurrent: () => true,
                },
                createPluginInvocationServiceBinding('occ-telemetry', 'acme.collector'),
            );

            expect(services.availability('deploymentTelemetry')).toMatchObject({ status: 'available' });
            const assignments = await services.deploymentTelemetry.readAssignments({ signal: controller.signal });
            expect(assignments).toEqual([{
                environmentId: 'env-telemetry-d25',
                tokenHash,
                capabilities: { metrics: true, exceptions: true },
            }]);
            expect(assignmentRequests).toBe(1);

            let refreshCalls = 0;
            const unsubscribe = services.deploymentTelemetry.subscribeAssignmentsChanged(async () => {
                refreshCalls += 1;
            });
            machineChangeListener?.('other-machine');
            expect(refreshCalls).toBe(0);
            machineChangeListener?.(machineId);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(refreshCalls).toBe(1);
            unsubscribe();
            machineChangeListener?.(machineId);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(refreshCalls).toBe(1);

            const unexpose = services.deploymentTelemetry.exposeEndpoint(() => 'http://127.0.0.1:4318');
            expect(telemetryHost.readEndpoint()).toBe('http://127.0.0.1:4318');
            expect(assignmentRequests).toBe(1);
            unexpose();
            expect(telemetryHost.readEndpoint()).toBeNull();

            // Separate invocation without telemetry binding refuses readAssignments cleanly.
            const unboundServices = ownersWithoutTelemetry.createServices(
                {
                    plugin: { id: 'acme.collector', version: '1.0.0' },
                    contribution: { id: 'collector-read', qualifiedId: 'acme.collector/actions/collector-read' },
                    occurrenceId: 'occ-unbound',
                    correlationId: 'corr-unbound',
                    surface: 'plugin',
                    signal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                },
                createPluginInvocationServiceBinding('occ-unbound', 'acme.collector'),
            );
            expect(unboundServices.availability('deploymentTelemetry')).toMatchObject({ status: 'unavailable' });
            await expect(async () => unboundServices.deploymentTelemetry.readAssignments())
                .rejects.toMatchObject({ code: 'plugin_service_unavailable' });
        } finally {
            await ownersWithTelemetry.dispose();
            await ownersWithoutTelemetry.dispose();
            restore();
            await app.close();
        }
    });

    it('proves separate readback through deploymentDatabases discovery, admission, and target-mismatch refusal', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
        const header = {
            ...stored.state.environment.environment,
            controllerMachineId: 'controller',
            dataEditorMode: 'chosen' as const,
            capabilities: {
                ...stored.state.environment.environment.capabilities,
                read: true,
                editData: false,
                manage: false,
                deploy: false,
            },
        };
        const runtimeLink = stored.state.environment.targetLinks[0]!;
        runtimeLink.targetLink.role = 'runtime';
        runtimeLink.targetLink.targetKind = 'ownServer';
        runtimeLink.targetLink.source = { kind: 'host', id: 'own-server' };
        runtimeLink.targetLink.activeDeploymentId = 'deployment-d25';
        runtimeLink.targetLink.machines = ['controller'];
        runtimeLink.targetLink.members = [{
            machineId: 'controller',
            installationId: 'installation-controller',
            state: 'active',
        }];
        header.runtimeTargetLinkId = runtimeLink.targetLink.id;

        const secretValue = 'd25-env-secret-must-not-leak';
        const envContent = {
            ...stored.state.environment.content,
            name: 'D25 Database Env',
            template: {
                templateRef: {
                    sourceId: 'catalog',
                    itemId: 'postgres',
                    version: '1',
                    ref: { kind: 'version' as const, version: '1' },
                },
                definition: {
                    kind: 'stored' as const,
                    contentRevision: 1,
                    composeDigest: `sha256:${'b'.repeat(64)}`,
                },
                services: ['db'],
                data: [{ engine: 'postgres' as const, service: 'db', version: '17', variables: { database: 'DB_NAME' } }],
            },
            bindings: [
                { purpose: 'variable' as const, name: 'DB_NAME', phase: 'runtime' as const, source: { kind: 'value' as const, value: 'deployed_db' } },
                { purpose: 'variable' as const, name: 'INTERNAL_SECRET', phase: 'runtime' as const, source: { kind: 'value' as const, value: secretValue } },
            ],
        };
        const receiptFixture = createDeploymentReceiptDetailV1();
        const basis = OwnServerDeploymentInputBasisV1Schema.parse({
            v: 1,
            environmentId: header.id,
            environmentRevision: header.revision,
            targetLinkId: runtimeLink.targetLink.id,
            targetLinkRevision: runtimeLink.targetLink.revision,
            sourceIntent: receiptFixture.content.sourceIntent,
            manifestFingerprint: 'manifest-d25',
            configInputDigests: [],
            physicalProjectName: 'native-d25',
            toolVersion: '2.40.1',
            services: ['db'],
            profiles: [],
            bindings: [{ purpose: 'variable' as const, name: 'DB_NAME', phase: 'runtime' as const, source: { kind: 'value' as const, value: 'deployed_db' } }],
            images: receiptFixture.content.images,
            ownServer: envContent.ownServer,
            members: [{ machineId: 'controller', installationId: 'installation-controller' }],
        });
        const receiptHeader = {
            ...receiptFixture.deployment,
            id: 'deployment-d25',
            environmentId: header.id,
            targetLinkId: runtimeLink.targetLink.id,
            contentArtifactId: 'receipt-d25-artifact',
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        };
        const receiptContent = {
            ...receiptFixture.content,
            ownServer: { ...receiptFixture.content.ownServer!, approvedInputBasis: basis },
        };

        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
        const app = fastify();
        registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
        const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
        artifacts.seed(
            header.contentArtifactId,
            encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
            encodePlainArtifactStoredContent({ body: JSON.stringify(envContent) }),
        );
        artifacts.seed(
            runtimeLink.targetLink.contentArtifactId,
            encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Runtime Link' }),
            encodePlainArtifactStoredContent({ body: JSON.stringify(runtimeLink.content) }),
        );
        artifacts.seed(
            receiptHeader.contentArtifactId,
            encodePlainArtifactStoredContent({ kind: 'deployment-receipt.v1', title: 'Receipt' }),
            encodePlainArtifactStoredContent({ body: JSON.stringify(receiptContent) }),
        );
        app.get('/v1/deployments/environments/:environmentId', async () => ({
            ok: true,
            environment: header,
            targetLinks: [runtimeLink.targetLink],
        }));
        app.get('/v1/deployments/receipts/:deploymentId', async () => ({
            ok: true,
            deployment: receiptHeader,
            cancellable: false,
        }));

        const restore = installAxiosFastifyAdapter({ app, origin: 'https://databases-d25.test' });
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
        try {
            const environmentRef = { serverId: 'home', projectSourceId: header.projectSourceId, environmentId: header.id };
            const listAction = parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1)!;
            const statementAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;

            const host = await createDeploymentTargetRoleAdmissionHost({}, {
                resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
                readCurrentMachineId: () => 'controller',
                accountExecution: {
                    credentials: { token, encryption: null },
                    serverUrl: 'https://databases-d25.test',
                    serverIdentityId: 'home',
                    isCurrent: async () => true,
                },
            });
            if (!host) throw new Error('Expected captured Account admission host');

            const listSeed = {
                plugin: { id: listAction.pluginId, version: '0.0.0' },
                contribution: { id: listAction.localId, qualifiedId: DATABASE_TARGETS_LIST_ACTION_ID_V1 },
                occurrenceId: 'occ-db-list',
                correlationId: 'corr-db-list',
                surface: 'cli' as const,
                signal: new AbortController().signal,
                approvalContext: { authority: 'present_user' as const },
                isOccurrenceCurrent: () => true,
            };
            const listPort = createDeploymentDatabasesServiceForHost({
                seed: listSeed,
                contributes: { deploymentTargets: [], activationTargets: [] },
                targetRegistrations: [],
                readHost: async () => ({ ...host, installationId: 'installation-controller' }),
                createServices: owners.createServices,
                resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
            });
            const listServices = owners.createServices(
                { ...listSeed, deploymentDatabases: listPort },
                createPluginInvocationServiceBinding(listSeed.occurrenceId, listSeed.plugin.id),
            );
            expect(listServices.availability('deploymentDatabases')).toMatchObject({ status: 'available' });

            const listed = await listServices.deploymentDatabases!.listTargets({
                scope: { kind: 'environment', environment: environmentRef },
            });
            expect(listed.completeness).toEqual({ complete: true });
            expect(listed.targets).toHaveLength(1);
            expect(listed.targets[0]).toMatchObject({
                target: {
                    kind: 'deployment_service',
                    environment: environmentRef,
                    deploymentId: 'deployment-d25',
                    targetLinkId: runtimeLink.targetLink.id,
                    serviceId: 'db',
                    database: 'deployed_db',
                },
                engine: 'postgresql',
                access: { canRead: true, canWrite: false },
            });
            expect(JSON.stringify(listed)).not.toContain(secretValue);

            // Separate readback: admit read access and refuse mismatched target on resolve.
            const statementTarget = {
                kind: 'deployment_service' as const,
                environment: environmentRef,
                deploymentId: 'deployment-d25',
                targetLinkId: runtimeLink.targetLink.id,
                serviceId: 'db',
                database: 'deployed_db',
            };
            const statementInput = {
                operation: 'statement.run' as const,
                mode: 'read' as const,
                target: statementTarget,
                statement: { sql: 'SELECT 1', parameters: [] },
            };
            const signedAuth = ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1,
                token: 'admitted-by-home',
                binding: {
                    serverIdentityId: 'home',
                    accountId: 'custody-account',
                    authentication: { kind: 'account', tokenEpoch: 0 },
                    machineId: 'controller',
                    installationId: 'installation-controller',
                    custodianAccountId: 'custody-account',
                    admittedMachineRole: 'use',
                    actionId: ACTION_INVOKE_ACTION_ID_V1,
                    requestId: 'd25-db-admit',
                    requestEnvelopeDigest: 'a'.repeat(43),
                    target: { kind: 'machine', machineId: 'controller' },
                    deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, {
                        action: statementAction,
                        input: statementInput,
                    }),
                    deploymentDatabaseAccess: {
                        agentLevel: 'read',
                        policyEnvironmentId: header.id,
                        policyRevision: header.revision,
                        summary: { canRead: true, canWrite: false, reason: 'database_editing_off' },
                    },
                },
            });
            const admitContext: ActionExecutorContext = {
                authority: 'present_user',
                externalActionExecutionAuthorization: signedAuth,
            };
            const admitSeed = {
                plugin: { id: statementAction.pluginId, version: '0.0.0' },
                contribution: { id: statementAction.localId, qualifiedId: DATABASE_STATEMENT_RUN_ACTION_ID_V1 },
                occurrenceId: 'occ-db-admit',
                correlationId: 'corr-db-admit',
                surface: 'cli' as const,
                signal: new AbortController().signal,
                approvalContext: admitContext,
                isOccurrenceCurrent: () => true,
            };
            const admitPort = createDeploymentDatabasesServiceForHost({
                seed: admitSeed,
                contributes: { deploymentTargets: [], activationTargets: [] },
                targetRegistrations: [],
                readHost: async () => ({ ...host, installationId: 'installation-controller' }),
                createServices: owners.createServices,
                resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
            });
            const admitServices = owners.createServices(
                { ...admitSeed, deploymentDatabases: admitPort },
                createPluginInvocationServiceBinding(admitSeed.occurrenceId, admitSeed.plugin.id),
            );
            const admitted = await admitServices.deploymentDatabases!.admit(statementInput, 'read');
            expect(admitted).toMatchObject({
                access: { canRead: true, canWrite: false, reason: 'database_editing_off' },
                environment: { serverId: 'home', environmentId: header.id, revision: header.revision },
            });
            await expect(admitServices.deploymentDatabases!.resolve(
                { ...statementInput, target: { ...statementTarget, database: 'other_db' } },
                'read',
            )).rejects.toMatchObject({ code: 'target_mismatch' });

            // Unbound invocation reports deploymentDatabases unavailable.
            const unboundServices = owners.createServices(
                { ...admitSeed },
                createPluginInvocationServiceBinding(admitSeed.occurrenceId, admitSeed.plugin.id),
            );
            expect(unboundServices.availability('deploymentDatabases')).toMatchObject({ status: 'unavailable' });
            expect(unboundServices.deploymentDatabases).toBeUndefined();
        } finally {
            await owners.dispose();
            restore();
            await app.close();
        }
    });
});

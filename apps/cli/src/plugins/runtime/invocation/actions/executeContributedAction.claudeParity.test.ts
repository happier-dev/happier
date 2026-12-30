import fastify from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { enqueuePendingMessageByAuthenticatedMachine } from '../../../../../../server/sources/app/session/pending/pendingMessageService';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createClaudeNativeRuntime } from '../../../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createClaudeAgentSdkTurnOperations } from '../../../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';
import { createSdkExecFixture, createPluginContextFixture, createTerminalHostFixture, createEventsFixture } from '../../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, createActionExecutor, deriveSessionCreationTagV1, FeaturesResponseSchema, formatQualifiedPluginActionId, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { SessionPendingEnqueueByMachineResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-claude/manifest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { admitPluginContributionGraph } from '@/plugins/projection/registry/normalize/admission';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker, createCommittedContributedActionSchemaReader } from './createCommittedContributedActionDeps';
import { executeContributedAction } from './executeContributedAction';

// Account credentials and HTTP/Machine transport are system boundaries. The
// bundled declaration, activation, dispatcher and Session-send owners stay real.
const credentials = vi.hoisted(() => ({ token: 'claude-parity-fixture', encryption: null }));
vi.mock('@/persistence', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readStoredCredentials: async () => credentials,
}));

// Source tests consume the current source through the workspace resolver;
// repository dependency publication is not part of Action admission.
vi.mock('@/subprocess/sourceDevSharedDepsPreflight', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/subprocess/sourceDevSharedDepsPreflight')>(),
    prepareSourceDevSharedDepsForBundledPluginRuntimeLoad: async () => ({
        type: 'ready' as const, checked: false, reason: 'not-source-dev' as const,
    }),
}));

const pluginId = 'happier.agent.claude';

afterEach(() => vi.unstubAllEnvs());

describe('Claude native team Action surface parity', () => {
    it.each(['cli', 'mcp'] as const)('discovers and invokes both existing Session launch handlers on %s', async (surface) => {
        vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
        vi.stubEnv('HAPPIER_ACTIONS_SETTINGS_V1', '');
        const storage = await createProtectedFirstInputHomeHarness();
        const pending = await storage.createSession('', { enqueueImmediately: false, pairedTerminal: true });
        const { sessionId, machineId, accountId } = pending;
        const home = fastify();
        const session = createSessionRecordFixture({
            id: sessionId, active: true, activeAt: Date.now(), encryptionMode: 'plain',
            metadata: JSON.stringify({ sessionCreationCorrespondenceV1: {
                v: 1,
                sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'claude-parity' }),
                recipe: {
                    execution: { machineId, directory: { kind: 'path', path: '/workspace' } },
                    organization: { folderId: null, tagIds: [] },
                    agentTarget: { kind: 'agent', identity: { pluginId, localId: 'claude' } },
                    modelSelection: null, profileId: null, requestedPermissionMode: null,
                    agentModeId: null, configuration: null, connectedServices: null,
                    capabilitySelection: null, transcriptStorage: null, terminal: null,
                    agentSessionStartupInstructionsMarkerV1: null, checkout: null,
                },
            } }),
        });
        home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        home.get(`/v2/sessions/${sessionId}`, async () => ({ session }));
        home.get(`/v1/machines/${machineId}`, async () => ({ machine: MachinePublishedRowV1Schema.parse({
            id: machineId, managedMachineRef: null, metadata: null, metadataVersion: 0,
            daemonState: null, daemonStateVersion: 0, storageMode: 'plain',
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, active: true,
            revokedAt: null, replacedByMachineId: null,
        }) }));
        const features = FeaturesResponseSchema.parse({ features: {}, capabilities: {
            serverIdentity: { serverIdentityId: 'claude-parity-home' },
            session: { pendingInput: { protocolVersion: 5 } },
        } });
        home.get('/v1/features', async () => features);
        home.get('/v1/features/authenticated', async () => features);
        const origin = await home.listen({ host: '127.0.0.1', port: 0 });
        const restoreHttp = installAxiosFastifyAdapter({ app: home, origin });
        const admissions: unknown[] = [];
        const pendingResults: Awaited<ReturnType<typeof enqueuePendingMessageByAuthenticatedMachine>>[] = [];
        let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        try {
            const bundled = loadCurrentBundledPluginLocatorResult();
            // Source admission consumes the authored manifest through the real
            // normalizer. Bundled projection drift has its own canonical gate.
            // Unrelated app-preseed UI artifacts are outside this Action seam.
            const loadedPlugins = bundled.loadedPlugins.filter(plugin => plugin.pluginId === pluginId)
                .map(plugin => ({ ...plugin, manifest: normalizePluginManifestV2(PLUGIN_MANIFEST) }));
            const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: { loadedPlugins, diagnosticsByPluginId: {} },
                admittedGraph: admitPluginContributionGraph({ loadedPlugins, referenceGraph: bundled.admittedGraph }),
                provenance: 'first_party',
            }));
            fixture = await runWithServerHttpBaseUrl(origin, () => createAdmittedPluginRuntimeFixture({
                runtimeOptions: {
                    contributes,
                    scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider({
                        getAccountSettings: () => AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, actions: {},
                            approvalWaivedSurfaces: { 'session.message.send': ['plugin'] } } }),
                        allowEnvironmentOverride: false,
                    }) },
                    pluginIds: [pluginId], resolveCurrentMachineId: () => machineId,
                    machineAdmissionTransport: async (request) => {
                        admissions.push(request);
                        if (request.v !== 1) throw new Error('Expected authenticated Machine input');
                        const result = await enqueuePendingMessageByAuthenticatedMachine({
                            ...request, accountId, sourceMachineId: machineId, sourceInstallationId: `inst-${machineId}`,
                            driveReach: { callerMachineId: machineId },
                        });
                        pendingResults.push(result);
                        return SessionPendingEnqueueByMachineResponseV1Schema.parse({ v: 1, result }).result;
                    },
                },
            }));
            const runtime = fixture;
            const list = createCommittedContributedActionDefinitionLister({
                tryAcquireRuntimeRegistryLease: () => tryAcquireAuthoritativePluginRuntimeRegistryLease({ controller: runtime.controller }),
            });
            const executor = createActionExecutor({
                ...createUnavailableActionTransportDeps(), listContributedActionDefinitions: list,
                readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
                invokeContributedAction: createCommittedContributedActionInvoker({
                    acquireRuntimeRegistryLease: () => runtime.controller.acquireRuntimeRegistry(),
                }),
            });
            const cases = [{ localId: 'subagent-team-launch', input: { teamId: 'parity', description: 'Parity fixture' } }, {
                localId: 'subagent-member-launch', input: { teamId: 'parity', memberLabel: 'reader', instructions: 'Inspect the fixture' },
            }];
            const launchAdmissions: unknown[] = [];
            for (const { localId, input } of cases) {
                const invoke = (artifactId: string) => runWithServerHttpBaseUrl(origin, () =>
                    runtime.registry.targetActionInvocations.invoke({
                        pluginId, localId, input, sessionId, surface,
                        requireCurrentIntent: true,
                        requestCurrentIntent: async ({ fingerprint }) => ({ status: 'approved', fingerprint, artifactId }),
                    }));
                pendingResults.length = 0;
                const before = (await pending.readPending()).length;
                await invoke(`first-${localId}`);
                launchAdmissions.push(admissions.at(-1));
                expect(pendingResults).toMatchObject([{ status: 'accepted' }]);
                await invoke(`second-${localId}`);
                expect((await pending.readPending()).length - before,
                    'A new launch with the same names must enqueue another input').toBe(2);
                const second = pendingResults.at(-1);
                expect(second).toMatchObject({ status: 'accepted' });
                await invoke(`second-${localId}`);
                expect(pendingResults.at(-1)).toMatchObject({
                    status: 'alreadyAccepted', localId: second && 'localId' in second ? second.localId : undefined,
                });
                expect(await pending.readPending()).toHaveLength(before + 2);
            }
            const wideName = '隊'.repeat(80);
            await runWithServerHttpBaseUrl(origin, () => executor.execute('action.invoke', {
                action: { pluginId, localId: 'subagent-member-launch' },
                input: { teamId: wideName, memberLabel: wideName, instructions: 'Inspect the fixture' },
            }, { surface, defaultSessionId: sessionId }));
            expect(await pending.readPending()).toHaveLength(5);
            for (const { localId } of cases) {
                const id = formatQualifiedPluginActionId({ pluginId, localId });
                expect(await executor.execute('action.spec.search', { query: id }, { surface }))
                    .toMatchObject({ ok: true, result: { actionSpecs: expect.arrayContaining([expect.objectContaining({ id })]) } });
                expect(await executor.execute('action.spec.get', { id }, { surface }))
                    .toMatchObject({ ok: true, result: { actionSpec: { id, surfaces: expect.objectContaining({ cli: true, mcp: true, agent: true, ui: true }) } } });
            }
            expect(admissions).toHaveLength(7);
            const labels = ['Create team parity', 'Launch teammate reader · parity'];
            const prompts = [
                'Create team parity\n\nParity fixture',
                'Launch teammate reader · parity\n\nRun in background: yes\n\nInspect the fixture',
            ];
            const admittedInput = z.object({
                sessionId: z.string(),
                targetMachineId: z.string(),
                localId: z.string(),
                content: z.object({ t: z.literal('plain'), v: z.object({
                    content: z.object({ type: z.literal('text'), text: z.string() }),
                    meta: z.object({ displayText: z.string() }),
                }) }),
            });
            for (const [index, rawAdmission] of launchAdmissions.entries()) {
                const admission = admittedInput.parse(rawAdmission);
                expect(admission).toMatchObject({ sessionId, targetMachineId: machineId,
                    content: { v: { meta: { displayText: labels[index] } } },
                });
                const directory = await mkdtemp(join(tmpdir(), 'happier-claude-team-'));
                const exec = createSdkExecFixture();
                const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
                const operations = createClaudeAgentSdkTurnOperations({ ctx, directory, launchEnv: {}, permissionMode: 'default', happierSessionId: sessionId });
                const claude = createClaudeNativeRuntime({ openSession: async () => operations,
                    resolveSupportsEffort: async () => false, resolveSupportsSystemPromptSnapshotOff: async () => false });
                const sessionContext = { session: { services: {
                    activeInput: { bind: () => ({ dispose() {} }), publishStatus() {} },
                    models: { bind: () => ({ dispose() {} }) },
                } } } as unknown as AgentSessionRuntimeContext;
                try {
                    const session = await claude.sessions.open({ kind: 'create', sessionId, cwd: directory }, sessionContext);
                    try {
                        await expect(session.send({ inputIds: [admission.localId], delivery: { kind: 'newTurn', turnId: admission.localId },
                            input: { text: admission.content.v.content.text },
                        })).resolves.toMatchObject({ status: 'admitted' });
                        expect.soft(exec.written).toContainEqual(expect.objectContaining({
                            type: 'user', message: expect.objectContaining({ content: prompts[index] }),
                        }));
                    } finally { await session.dispose(); }
                } finally { await rm(directory, { recursive: true, force: true }); }
            }
            // Another plugin may start the team too: the manifest declares its plugin surface.
            expect(await executeContributedAction({ runtimeRegistry: runtime.registry,
                actionId: `${pluginId}/subagent-team-launch`, input: { teamId: 'from-plugin' },
                context: { surface: 'cli', invocationSurface: 'plugin', defaultSessionId: sessionId },
            })).toMatchObject({ matched: true, result: { ok: true } });
            expect(await executor.execute('action.invoke', {
                action: { pluginId, localId: 'subagent-team-launch' }, input: { teamId: 'unbound' },
            }, { surface })).toMatchObject({ ok: false, errorCode: 'plugin_action_session_required' });
            expect(admissions).toHaveLength(8);
        } finally {
            await fixture?.dispose();
            restoreHttp();
            await home.close();
            await pending.close();
            await storage.close();
        }
    }, 60_000);
});

import { expect, it, vi } from 'vitest';
import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { createCursorAgentRuntime } from '../../../../../../../packages/plugins/cursor/src/agent/runtime/engine';
import { PLUGIN_MANIFEST as CURSOR } from '../../../../../../../packages/plugins/cursor/src/manifest';
import { createKiloAgentRuntime } from '../../../../../../../packages/plugins/kilo/src/agent/runtime/factory';
import { PLUGIN_MANIFEST as KILO } from '../../../../../../../packages/plugins/kilo/src/manifest';
import { createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture,
    createSessionHostServiceOwners } from './nativeAgentSession.composed.testkit';

const cases = [
    { agentId: 'cursor', manifest: CURSOR, create: createCursorAgentRuntime,
        vendorSessionId: 'bc-00000000-0000-0000-0000-000000000022', vendorTurnId: 'run-retained' },
    { agentId: 'kilo', manifest: KILO, create: createKiloAgentRuntime,
        vendorSessionId: 'workspace_b2c0f838-68cf-4e31-b89c-38ad469e8201', vendorTurnId: 'msg_000000000001abcdefghijklmn' },
] as const;

it.each(cases)('recovers the exact accepted $agentId reply after the publishing runtime exits', async ({ agentId, manifest, create, vendorSessionId, vendorTurnId }) => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('', { enqueueImmediately: false });
        try {
            const turnId = 'accepted-before-publisher-exit';
            const localId = 'ordinary-message';
            const reply = 'The accepted turn replied after the publisher exited.';
            let submissions = 0;
            let originalRetired = false;
            const exactReads: string[] = [];
            const services = createUnavailablePluginServices();
            const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
            const http = { ...services.http,
                async request(request: Parameters<typeof services.http.request>[0]) {
                    const path = new URL(request.url).pathname;
                    const run = { agentId: vendorSessionId, id: vendorTurnId, status: 'CREATING' };
                    let data: unknown;
                    if (request.method === 'POST' && path === `/v1/agents/${vendorSessionId}/runs`) {
                        submissions++;
                        data = { run };
                    } else if (request.method === 'GET' && path === `/v1/agents/${vendorSessionId}/runs/${vendorTurnId}`) {
                        expect(originalRetired).toBe(true);
                        exactReads.push(vendorTurnId);
                        data = { ...run, status: 'FINISHED', result: reply };
                    } else {
                        throw new Error(`Unexpected Cursor Cloud request ${request.method} ${path}`);
                    }
                    return { status: 200, finalUrl: request.url, headers: {}, body: encode(data) };
                },
                async requestStream(_request: Parameters<typeof services.http.requestStream>[0], options?: { signal?: AbortSignal }) {
                    const signal = options?.signal;
                    if (!signal) throw new Error('Expected the original publisher signal');
                    if (!signal.aborted) {
                        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
                    }
                    throw signal.reason;
                },
            };
            const exec = { ...services.exec, systemTools: { ...services.exec.systemTools,
                async resolve() {
                    return { executable: { kind: 'systemTool' as const, id: { pluginId: 'happier.agent.kilo', localId: 'kilo-cli' } },
                        executablePath: '/fixture/kilo' };
                },
            }, async run(request: Parameters<typeof services.exec.run>[0]) {
                const receipt = { cloudAgentSessionId: vendorSessionId, messageId: vendorTurnId };
                let data: unknown;
                if (request.args[2] === 'send') {
                    submissions++;
                    data = { ...receipt, status: 'started' };
                } else {
                    expect(originalRetired).toBe(true);
                    expect(request.args).toEqual(['--pure', 'cloud', 'result', '--session-id', vendorSessionId, '--message-id', vendorTurnId]);
                    exactReads.push(vendorTurnId);
                    data = { ...receipt, status: 'completed', assistant: { messageId: 'msg_000000000002abcdefghijklmn', text: reply } };
                }
                return { stdout: encode(data), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
                    termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } } };
            } };
            const registered = ingestPluginManifestV2(manifest);
            if (!registered.ok) throw new Error('Expected the shipped Cloud declaration');
            const { id: pluginId, version: pluginVersion } = registered.manifest;
            const definition = registered.manifest.contributes.agents?.find(agent => agent.id === agentId);
            if (!definition) throw new Error('Expected the admitted Agent contribution');
            const { agent, backend } = createExternalContributionFixtures(agentId);
            async function open() {
                const client = fixture.client;
                const runtime = await create({ agent: { id: agentId }, plugin: { id: pluginId, version: pluginVersion },
                    signal: new AbortController().signal });
                const runtimeDescriptorV1 = await runtime.sessions?.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: vendorSessionId });
                if (!runtimeDescriptorV1) throw new Error('Expected the shipped retained Session descriptor');
                const directory = fixture.metadata.path;
                const credentials = { token: fixture.token, encryption: null };
                const permissionMode = 'yolo' as const;
                const binding = buildPluginSessionBindingInput({ credentials, directory, permissionMode, resume: vendorSessionId });
                const plan = await createNativeAgentRuntimeSessionPlanFixture({
                    agent: { ...agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
                        richDefinition: { provenance: 'first_party', definition } },
                    backend: { ...backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId },
                    lease: { ...createLease(agentId), pluginId, pluginVersion }, runtime, createSessionHostServiceOwners,
                    // Signed in with the Agent's own program: no Connected Account is bound.
                    createInvocationServices: async () => ({ ...services, http, exec,
                        connectedAccounts: { ...services.connectedAccounts, resolveSelection: async () => ({ credentialSource: 'machineLogin' as const }) } }),
                    sessionInput: { ...binding, bootstrap: { ...binding.bootstrap, runtimeDescriptorV1 } },
                });
                return await plan.config.createSessionRuntime({
                    directory, metadata: { ...client.getMetadataSnapshot(), runtimeDescriptorV1 }, machineId: fixture.machineId,
                    session: client, transcriptSession: client, messageBuffer: new MessageBuffer(), mcpServers: {},
                    permissionHandler: new ProviderEnforcedPermissionHandler(client, { logPrefix: '[Cloud recovery fixture]' }),
                    getPermissionMode: () => permissionMode, setThinking() {}, memoryRecallGuidanceEnabled: false,
                } as never);
            }

            const original = await open();
            const lifecycle = createSessionTurnLifecycle({ session: fixture.client, agentId });
            const unsubscribe = original.operations.subscribeRuntimeEvents(event => lifecycle.observeRuntimeEvent(event));
            const submitted = original.operations.sendTurnPrompt('Give me the delayed reply.', { turnId, localId });
            void submitted.catch(() => undefined);
            try {
                // Wait on the same Home receipt that lets the original runtime use
                // the admitted Turn. Reopen then reads the actual persisted projection.
                await fixture.client.awaitTurnPublication(turnId, AbortSignal.timeout(30_000));
                expect(await fixture.client.readSessionTurnsProjection()).toMatchObject({
                    turns: [{ turnId, agentTurnId: vendorTurnId, status: 'in_progress' }],
                });
                expect(submissions).toBe(1);
            } finally {
                unsubscribe();
                lifecycle.dispose();
                await original.operations.resetOrDisposeRuntime('runtime_recovery');
                await submitted.catch(() => undefined);
            }
            originalRetired = true;
            await fixture.restartPublisher({ retireBeforeDispatch: true });

            const reopened = await open();
            try {
                const observe = reopened.nativeRuntime?.observeCloudTranscript;
                if (!observe) throw new Error('Expected observation through the rebound Cloud runtime');
                await expect(observe()).resolves.toEqual({ status: 'observed' });
                expect(exactReads).toEqual([vendorTurnId]);
                expect(submissions).toBe(1);
                await vi.waitFor(async () => {
                    const transcript = await fixture.readTranscript();
                    const assistantText = transcript.filter(row => row.messageRole === 'agent').map(row => JSON.stringify(row.content));
                    expect(assistantText.join('\n')).toContain(reply);
                }, { timeout: 30_000 });
            } finally {
                await reopened.operations.resetOrDisposeRuntime('runtime_recovery');
            }
        } finally {
            await fixture.close();
        }
    } finally {
        await home.close();
    }
});

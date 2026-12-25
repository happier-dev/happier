import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { configuration } from '@/configuration';
import type { AgentSessionOpenRequest, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import {
    HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY, serializeProviderBindingLaunchHandoffForEnv,
} from '@/plugins/runtime/providerBindings/handoff';
import type { ResolvedAgentContribution } from '@/plugins/projection/registry/types';
import { PLUGIN_MANIFEST as CLAUDE_MANIFEST } from '../../../../../../../packages/plugins/claude/src/manifest';
import { PLUGIN_MANIFEST as GROK_MANIFEST } from '../../../../../../../packages/plugins/grok/src/manifest';
import {
    createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture,
    createNativeSessionClientTestPort, createSessionHostServiceOwners,
} from './nativeAgentSession.composed.testkit';

const agentId = 'acme-terminal-own-key';
const agentTargetKey = `backend:${agentId}`;
const providerConnectionId = ProviderConnectionIdSchema.parse('pc_gateway');

/** A Provider kept in files: the Agent reads them for as long as it runs, and they go when it ends. */
async function createProviderFiles() {
    const base = join(configuration.happyHomeDir, 'providers', 'materialized');
    await mkdir(base, { recursive: true, mode: 0o700 });
    const rootPath = await mkdtemp(join(base, 'provider-binding-'));
    await writeFile(join(rootPath, 'provider.json'), '{}');
    return { v: 1 as const, kind: 'configFile' as const, rootPath, relativePaths: ['provider.json'] };
}

/** A Session started in the person's terminal on a Provider, then on the own default, then on the Provider again. */
it.each([
    ['gives Grok the key again and the files of its Provider anew', GROK_MANIFEST, 'XAI_API_KEY', [], 'configFile'],
    ['gives Grok the key exported in the terminal again', GROK_MANIFEST, 'XAI_API_KEY', []],
    ['gives Claude the key exported in the terminal again', CLAUDE_MANIFEST, 'ANTHROPIC_API_KEY', []],
    ["keeps the terminal's key from Claude when its Preset names that key", CLAUDE_MANIFEST, 'ANTHROPIC_API_KEY', ['ANTHROPIC_API_KEY']],
    ["keeps the terminal's key from Claude when its Preset names another sign-in", CLAUDE_MANIFEST, 'ANTHROPIC_API_KEY', ['ANTHROPIC_AUTH_TOKEN']],
    ["keeps the terminal's key from Claude when its Preset names only the address", CLAUDE_MANIFEST, 'ANTHROPIC_API_KEY', ['ANTHROPIC_BASE_URL']],
    ['gives Claude the exported key beside a Preset name that is no sign-in', CLAUDE_MANIFEST, 'ANTHROPIC_API_KEY', ['EXTRA_SETTING']],
] as const)(
    '%s once the Session leaves its Provider', async (_name, manifest, key, presetEnvironmentVariableNames, kind = 'spawnEnv') => {
        const returns = !presetEnvironmentVariableNames.some(name => name.startsWith('ANTHROPIC_'));
        vi.stubEnv(key, 'own-key');
        const requirements = manifest.contributes.agents[0]!.providerRequirements;
        if (!requirements) throw new Error('Expected the Agent to accept Providers');
        const metadata = SessionProviderBindingMetadataV1Schema.parse({
            v: 1, connectionId: providerConnectionId, connectionRevision: 1, contributionKey: null, protocol: 'openai-chat',
            materialization: kind, model: { id: 'gateway-model', name: 'gateway-model' },
            compatibilityFingerprint: 'fixture-compatibility', bindingSecurityFingerprint: 'fixture-security',
            displaySnapshot: { providerName: 'Gateway', connectionName: 'Gateway', connectionRole: 'named', connectionDisplayNameMode: 'automatic' },
            runtimeBindingBasis: { v: 1, agentTargetKey, connectionId: providerConnectionId, contributionKey: null,
                deployment: { kind: 'external' }, runtimeCredentialTransport: null, adapterVersion: 1, prepared: { v: 1, materialization: kind },
                endpoint: { endpointTemplateId: 'api', normalizedUrl: 'https://gateway.example/v1', protocol: 'openai-chat', publicHeaders: {} },
                credentialAuthorization: { connectionSecurityFingerprint: 'fixture-security', grantFingerprint: 'fixture-grant',
                    selectedSecretBindingId: null, selectedSecretRecordFingerprint: null },
                agentSupport: { acceptsProtocols: ['openai-chat'], required: {},
                    credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] }, authIsolation: requirements.authIsolation,
                    materialization: kind, applyPolicy: 'restart_session', supportsFreeformModelIds: true } },
        });
        const createHandoff = async () => ({ v: 1 as const, sessionBindingMetadata: metadata,
            materialization: kind === 'configFile' ? await createProviderFiles() : { v: 1 as const, kind } });
        const handoff = await createHandoff();
        const readable: boolean[] = [];
        const contributions = createExternalContributionFixtures(agentId);
        const agent: ResolvedAgentContribution = { ...contributions.agent,
            definition: { ...contributions.agent.definition, providerRequirements: requirements } as ResolvedAgentContribution['definition'] };
        const requests: AgentSessionOpenRequest[] = [];
        const nativeSession: AgentSessionRuntime = { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => undefined };
        const onProvider = { agentTargetKey, providerConnectionId, modelId: 'gateway-model' };
        const plan = await createNativeAgentRuntimeSessionPlanFixture({
            backend: contributions.backend, agent, lease: createLease(agentId),
            createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
            // The daemon prepares a Provider again for a Session that already runs.
            prepareProviderBindingReplacement: async () => {
                const prepared = await createHandoff();
                return { handoff: prepared, environmentOverlay: [], additionalRedactionValues: [], cleanup: async () => {
                    if (prepared.materialization.kind === 'configFile') await rm(prepared.materialization.rootPath, { recursive: true, force: true });
                } };
            },
            runtime: { sessions: { open: async request => {
                requests.push(request);
                const files = request.providerBinding?.materialization;
                if (files?.kind === 'configFile') readable.push(existsSync(join(files.rootPath, 'provider.json')));
                return nativeSession;
            } } },
            sessionInput: buildPluginSessionBindingInput({
                credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) } },
                directory: '/tmp/terminal-own-key', backendTarget: { kind: 'backend', backendId: agentId }, startedBy: 'terminal',
                modelSelection: { v: 1, updatedAt: 1, ref: onProvider },
                // What the daemon answers a start in a terminal that chose a Provider.
                resolveLateEnvironment: async () => ({ environmentVariables: { GATEWAY_KEY: 'synthetic-gateway-key',
                    [HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY]: serializeProviderBindingLaunchHandoffForEnv(handoff) },
                unsetEnvironmentVariables: [key], sensitiveEnvironmentVariableNames: [], presetEnvironmentVariableNames }),
            }),
        });
        const session = createNativeSessionClientTestPort('terminal-own-key');
        const created = await plan.config.createSessionRuntime({
            directory: '/tmp/terminal-own-key', metadata: {}, machineId: 'machine', session, transcriptSession: {}, messageBuffer: {},
            mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default', setThinking: () => undefined, memoryRecallGuidanceEnabled: false,
        } as never);
        let chosen: SessionModelSelection = { v: 1, updatedAt: 1, ref: onProvider };
        created.operations.setRuntimeReplacementLifecycle?.({ beforeReplacement: async () => undefined,
            readPersonalModelSelection: () => chosen, onSuccessorBound: () => undefined, onSuccessorUsable: async () => undefined });
        try {
            for (const ref of [{ agentTargetKey, providerConnectionId: null, modelId: 'default' }, onProvider]) {
                chosen = { v: 1, updatedAt: chosen.updatedAt + 1, ref };
                await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
            }
        } finally { await created.operations.resetOrDisposeRuntime(); vi.unstubAllEnvs(); }
        expect(readable).toEqual(kind === 'configFile' ? [true, true] : []);
        expect(requests.map(request => request.providerBinding?.connectionId ?? null)).toEqual([providerConnectionId, null, providerConnectionId]);
        expect(requests.map(request => request.launchEnvironment?.values[key])).toEqual([undefined, returns ? 'own-key' : undefined, undefined]);
        expect(requests.map(request => request.launchEnvironment?.unset.includes(key))).toEqual([true, !returns, true]);
    });

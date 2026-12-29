import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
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
import { AGENT_STATE_SHARING_DESCRIPTOR, CLAUDE_PROVIDER_BINDING_ADAPTER_V1 } from '@happier-dev/plugins-claude/agent';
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

it.each([
    { kind: 'ordinary', home: 'owner', retainsStandIn: false },
    { kind: 'connected account', home: 'connected', retainsStandIn: true },
    { kind: 'Preset', home: 'preset', retainsStandIn: true },
    { kind: 'guest', home: 'guest', retainsStandIn: true },
    { kind: 'old daemon response', home: 'owner', retainsStandIn: true },
])('launches terminal and live replacement children from the $kind home', async ({ kind, home, retainsStandIn }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-terminal-claude-home-'));
    const ordinaryHome = join(directory, 'owner');
    const effectiveHome = join(directory, home);
    const admittedHome = kind === 'guest' || kind === 'old daemon response' ? undefined : ordinaryHome;
    const requirements = CLAUDE_MANIFEST.contributes.agents[0]!.providerRequirements!;
    const prepared = CLAUDE_PROVIDER_BINDING_ADAPTER_V1.prepare();
    const model = { id: 'gateway-model', name: 'Gateway model' };
    const endpoint = { endpointTemplateId: 'anthropic-messages', normalizedUrl: 'https://gateway.example', protocol: 'anthropic', publicHeaders: {} } as const;
    const raw = await CLAUDE_PROVIDER_BINDING_ADAPTER_V1.materialize({ v: 1, prepared, credential: { kind: 'none' },
        binding: { v: 1, agentTargetKey, selection: { connectionId: providerConnectionId, model }, contributionKey: null,
            endpoint, runtimeCredentialTransport: null, compatibilityFingerprint: 'fixture-compatibility' } });
    if (raw.kind !== 'spawnEnv') throw new Error('Expected Claude environment material');
    const handoff = { v: 1 as const, materialization: { v: 1 as const, kind: 'spawnEnv' as const,
        ...(raw.nativeSignInStandInEnvKeys ? { nativeSignInStandInEnvKeys: raw.nativeSignInStandInEnvKeys } : {}) },
    sessionBindingMetadata: SessionProviderBindingMetadataV1Schema.parse({
        v: 1, connectionId: providerConnectionId, connectionRevision: 1, contributionKey: null, protocol: 'anthropic',
        materialization: 'spawnEnv', model, compatibilityFingerprint: 'fixture-compatibility', bindingSecurityFingerprint: 'fixture-security',
        displaySnapshot: { providerName: 'Gateway', connectionName: 'Gateway', connectionRole: 'named', connectionDisplayNameMode: 'automatic' },
        runtimeBindingBasis: { v: 1, agentTargetKey, connectionId: providerConnectionId, contributionKey: null,
            deployment: { kind: 'external' }, runtimeCredentialTransport: null, adapterVersion: CLAUDE_PROVIDER_BINDING_ADAPTER_V1.adapterVersion,
            prepared, endpoint, credentialAuthorization: { connectionSecurityFingerprint: 'fixture-security', grantFingerprint: 'fixture-grant',
                selectedSecretBindingId: null, selectedSecretRecordFingerprint: null }, agentSupport: requirements },
    }) };
    const environment = Object.fromEntries(raw.env.flatMap(({ name, value }) => value === null ? [] : [[name, value]]));
    const unset = raw.env.flatMap(({ name, value }) => value === null ? [name] : []);
    const nativeSession: AgentSessionRuntime = { send: async () => ({ status: 'admitted' }),
        watch: () => ({ dispose() {} }), dispose: async () => undefined };
    const onProvider = { agentTargetKey, providerConnectionId, modelId: model.id };
    try {
        await mkdir(effectiveHome);
        await writeFile(join(effectiveHome, '.credentials.json'), JSON.stringify({ fixture: home }));
        // A terminal can already be in the Preset or connected home before it asks the daemon to start.
        vi.stubEnv('CLAUDE_CONFIG_DIR', effectiveHome);
        for (const live of [false, true]) {
            const children: unknown[] = [];
            const contributions = createExternalContributionFixtures(agentId);
            const agent: ResolvedAgentContribution = { ...contributions.agent,
                definition: { ...contributions.agent.definition, providerRequirements: requirements } as ResolvedAgentContribution['definition'],
                catalogEntry: { ...contributions.agent.catalogEntry,
                    getConnectedServiceStateSharingDescriptor: async () => AGENT_STATE_SHARING_DESCRIPTOR } as ResolvedAgentContribution['catalogEntry'] };
            const plan = await createNativeAgentRuntimeSessionPlanFixture({
                backend: contributions.backend, agent, lease: createLease(agentId),
                createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
                prepareProviderBindingReplacement: async () => ({ handoff, environmentOverlay: [...raw.env],
                    ordinaryNativeHome: admittedHome, additionalRedactionValues: [], cleanup: async () => undefined }),
                runtime: { sessions: { open: async request => {
                    const env = request.launchEnvironment?.values;
                    const observation = execFileSync(process.execPath, ['-e', `
                        const { readFileSync } = require('node:fs');
                        const { join } = require('node:path');
                        const home = process.env.CLAUDE_CONFIG_DIR;
                        const token = process.env.ANTHROPIC_AUTH_TOKEN;
                        console.log(JSON.stringify({ home, token: token ?? null,
                            address: process.env.ANTHROPIC_BASE_URL ?? null,
                            file: token || !home ? null : JSON.parse(readFileSync(join(home, '.credentials.json'))).fixture }));
                    `], { env, encoding: 'utf8' });
                    children.push(JSON.parse(observation));
                    return nativeSession;
                } } },
                sessionInput: buildPluginSessionBindingInput({
                    credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) } },
                    directory, backendTarget: { kind: 'backend', backendId: agentId }, startedBy: 'terminal',
                    ...(live ? {} : { modelSelection: { v: 1, updatedAt: 1, ref: onProvider } }),
                    resolveLateEnvironment: async () => ({ environmentVariables: { CLAUDE_CONFIG_DIR: effectiveHome,
                        ...(live ? {} : { ...environment,
                            [HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY]: serializeProviderBindingLaunchHandoffForEnv(handoff) }) },
                        unsetEnvironmentVariables: live ? [] : unset,
                        sensitiveEnvironmentVariableNames: [], ...(live ? {} : { ordinaryNativeHome: admittedHome }) }),
                }),
            });
            const created = await plan.config.createSessionRuntime({
                directory, metadata: {}, machineId: 'machine', session: createNativeSessionClientTestPort('child-home'),
                transcriptSession: {}, messageBuffer: {}, mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default',
                setThinking: () => undefined, memoryRecallGuidanceEnabled: false,
            } as never);
            try {
                if (live) {
                    created.operations.setRuntimeReplacementLifecycle?.({ beforeReplacement: async () => undefined,
                        readPersonalModelSelection: () => ({ v: 1, updatedAt: 2, ref: onProvider }),
                        onSuccessorBound: () => undefined, onSuccessorUsable: async () => undefined });
                    await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
                }
                expect(children.at(-1), live ? 'live replacement' : 'terminal start').toEqual({
                    home: effectiveHome, token: retainsStandIn ? 'no-key-required' : null,
                    address: 'https://gateway.example/', file: retainsStandIn ? null : home,
                });
            } finally { await created.operations.resetOrDisposeRuntime(); }
        }
    } finally { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); }
});

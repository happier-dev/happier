import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    AccountSettingsSchema,
    deriveExternalSessionsAutoLinkSourcePolicyIdV1,
    FeaturesResponseSchema,
    resolveExternalSessionsSourceKey,
    resolveExternalSessionsSourceKeysForPersistedTagLookup,
} from '@happier-dev/protocol';
import { BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH } from '@happier-dev/cli-common/bundledPluginPublicationPolicy';
import { SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { codexExternalSessionsContribution } from '@happier-dev/plugins-codex';
import type {
    AgentExternalSessionsManagedEndpointRead,
    AgentExternalSessionsRipgrep,
} from '@happier-dev/plugin-sdk/sessions/external';

import {
    resolveExternalSessionTagLookupCandidates,
} from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { configuration } from '@/configuration';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { buildExternalSessionMetadata, resolveExternalSessionIndexedTagLookup } from '@/api/session/external/linking/ensureExternalSessionLink';
import { resolveExternalSessionSourceKeyOwner } from '@/session/actions/externalSessions/providerOpsResolution';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createExternalSessionObservationProjection } from '@/api/session/external/leases/createExternalSessionObservationProjection';
import { createExternalSessionObservationReconciler } from '@/api/session/external/leases/createExternalSessionObservationReconciler';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';

const {
    readCredentialsMock,
    readStoredCredentialsMock,
} = vi.hoisted(() => ({
    readCredentialsMock: vi.fn(),
    readStoredCredentialsMock: vi.fn(),
}));

vi.mock('@/persistence', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readCredentials: readCredentialsMock,
    readStoredCredentials: readStoredCredentialsMock,
}));

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return {
        ...actual,
        // Keep module loading real even when the checkout's generated publication excludes Claude.
        readFileSync: (...args: Parameters<typeof actual.readFileSync>) => (
            String(args[0]).replaceAll('\\', '/').endsWith(`/${BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH}`)
                ? '[]'
                : actual.readFileSync(...args)
        ),
    };
});

import {
    createQualifiedExternalSessionHookDaemonIngress,
    resolveDurableCurrentLink,
} from './qualifiedExternalSessionHookDaemonIngress';

let codexHome = '';
let priorCodexHome: string | undefined;
const unavailableManagedEndpointRead: AgentExternalSessionsManagedEndpointRead =
    async () => {
        throw new Error('Managed endpoint read is unavailable in this file-backed fixture');
    };
const unavailableInvocationExec = createUnavailablePluginServices().exec;
const unavailableRipgrep: AgentExternalSessionsRipgrep = {
    run: async () => { throw new Error('Ripgrep is unavailable in this exact file-backed identity fixture'); },
};
const source = () => ({
    kind: 'codexHome' as const,
    home: 'user' as const,
    homePath: codexHome,
});
const qualifiedIdentity = {
    v: 1 as const,
    agent: {
        pluginId: 'happier.agent.codex',
        localId: 'codex',
    },
    source: {
        kind: 'codexHome',
        contractVersion: 1 as const,
    },
};

describe('qualified External Session hook durable lookup composition', () => {
    let runtimeFixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | null = null;

    beforeAll(async () => {
        codexHome = await mkdtemp(join(tmpdir(), 'hook-tag-lookup-codex-'));
        const sessionsDir = join(codexHome, 'sessions', '2026', '07', '25');
        await mkdir(sessionsDir, { recursive: true });
        await writeFile(
            join(
                sessionsDir,
                'rollout-2026-07-25T12-00-00-thread-1.jsonl',
            ),
            JSON.stringify({
                type: 'session_meta',
                payload: { id: 'thread-1' },
            }),
            'utf8',
        );
        priorCodexHome = process.env.CODEX_HOME;
        process.env.CODEX_HOME = codexHome;
        const pluginIds = ['happier.agent.claude', 'happier.agent.codex'];
        runtimeFixture = await createAdmittedPluginRuntimeFixture({
            happyHomeDir: configuration.happyHomeDir,
            controller: pluginReloadController,
            runtimeOptions: {
                contributes: createResolvedContributionRegistry(resolveBuiltInContributions({ pluginIds })),
                pluginIds,
                scopedActionRuntime: {
                    credentials: { token: 'installer-account-token', encryption: null },
                    actionsSettingsProvider: createActionSettingsProvider({ scopeKey: 'installer-account' }),
                },
            },
        });
    });

    afterAll(async () => {
        await runtimeFixture?.dispose();
        runtimeFixture = null;
        await pluginReloadController.shutdown({ timeoutMs: 5_000 });
        if (priorCodexHome === undefined) {
            delete process.env.CODEX_HOME;
        } else {
            process.env.CODEX_HOME = priorCodexHome;
        }
        await rm(codexHome, { recursive: true, force: true });
    });

    beforeEach(() => {
        vi.restoreAllMocks();
        readCredentialsMock.mockReset().mockResolvedValue(null);
        readStoredCredentialsMock.mockReset().mockResolvedValue({
            token: 'token-1',
            encryption: null,
        });
    });

    it('auto-links a Claude Stop under Browse source consent even when the linked identity adds a project', async () => {
        const configDir = await mkdtemp(join(tmpdir(), 'happier-hook-claude-'));
        const machineId = 'machine-1';
        const agent = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const claudeIdentity = {
            v: 1 as const,
            agent,
            source: { kind: 'claudeConfig', contractVersion: 1 as const },
        };
        const projectId = 'project-one';
        const remoteSessionId = 'claude-native-session';
        const transcript = join(configDir, 'projects', projectId, `${remoteSessionId}.jsonl`);
        vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '');

        const projection = createExternalSessionObservationProjection({
            reconciler: createExternalSessionObservationReconciler({
                acquireObserver: async () => { throw new Error('No observer demand in this fixture'); },
                requestTranscriptRefresh: async () => { throw new Error('No transcript demand in this fixture'); },
            }),
            publishField: async () => {},
        });
        const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
        try {
            await mkdir(join(configDir, 'projects', projectId), { recursive: true });
            await writeFile(transcript, JSON.stringify({
                type: 'user',
                sessionId: remoteSessionId,
                uuid: 'message-1',
                cwd: configDir,
                timestamp: new Date().toISOString(),
                message: { role: 'user', content: 'fixture' },
            }) + '\n');
            const browseSource = { kind: 'claudeConfig', configDir };
            const browseOwner = await resolveExternalSessionSourceKeyOwner('claude', browseSource);
            if (!browseOwner) throw new Error('Claude Browse source is unavailable');
            const sourcePolicyId = deriveExternalSessionsAutoLinkSourcePolicyIdV1({
                machineId, qualifiedIdentity: claudeIdentity, canonicalResolvedSourceKey: browseOwner.sourceKey,
            });
            const selectAccount = (scopeKey: string, allow: boolean) => {
                readStoredCredentialsMock.mockResolvedValue({ token: `${scopeKey}-token`, encryption: null });
                setActiveAccountSettingsSnapshot({
                    scopeKey,
                    source: 'network',
                    settings: AccountSettingsSchema.parse({
                        externalSessionsSettingsV1: {
                            v: 1,
                            keepPassivelyFollowingAfterRestart: false,
                            autoLinkSourcePolicies: allow ? [{
                                machineId, qualifiedIdentity: claudeIdentity, sourcePolicyId, enabledAtMs: 1,
                            }] : [],
                        },
                    }),
                    loadedAtMs: Date.now(),
                    settingsVersion: 1,
                    settingsSecretsReadKeys: [],
                });
            };
            const home: { session?: ReturnType<typeof createSessionRecordFixture> } = {};
            vi.spyOn(axios, 'get').mockImplementation(async (url) => {
                if (url.endsWith('/v1/account/encryption/currentness')) {
                    return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
                }
                if (home.session && new URL(url).pathname === '/v2/sessions/happier-session-1') {
                    return { status: 200, data: { session: home.session } };
                }
                if (new URL(url).pathname.startsWith('/v1/kv/external-session-identity-backfill')) {
                    return { status: 404, data: { error: 'Key not found' } };
                }
                throw new Error('Unexpected Home GET');
            });
            vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, options) => {
                if (url.endsWith('/v2/sessions/lookup-by-tags')) {
                    return { status: 200, data: { sessions: [], externalIdentities: [] } };
                }
                if (url.endsWith('/v1/sessions')) {
                    expect(options?.headers?.Authorization).toBe('Bearer requester-account-token');
                    expect(body).toMatchObject({ currentStorageState: 'machine_only', encryptionMode: 'plain' });
                    const create = body as { sharedMetadata: { ciphertext: string }; ownerMetadata: unknown };
                    home.session = createSessionRecordFixture({
                        id: 'happier-session-1', encryptionMode: 'plain',
                        metadata: create.sharedMetadata.ciphertext, metadataLayoutVersion: 1,
                        ownerMetadata: SessionOwnerMetadataEnvelopeV1Schema.parse(create.ownerMetadata),
                        currentStorageState: 'machine_only', share: null,
                    });
                    return { status: 200, data: { created: true, session: home.session } };
                }
                throw new Error('Unexpected Home POST');
            });
            vi.spyOn(axios, 'patch').mockResolvedValue({ status: 200, data: { externalIdentity: 'claimed' } });
            vi.stubGlobal('fetch', async (url: string) => {
                if (!url.endsWith('/v1/features')) throw new Error('Unexpected Home request');
                return Response.json(FeaturesResponseSchema.parse({
                    features: {},
                    capabilities: { encryption: {
                        storagePolicy: 'optional', defaultAccountMode: 'plain', allowAccountOptOut: true,
                    } },
                }));
            });
            const runtime = lease.registry.agentRuntimesByAgentId.get('claude');
            const variant = runtime?.externalSessionHooks?.installationVariants[0];
            const stop = variant?.events.find((event) => event.nativeEventName === 'Stop');
            if (!runtime?.retirementSignal || !variant || !stop) throw new Error('Claude Stop is unavailable');
            const ingress = createQualifiedExternalSessionHookDaemonIngress({
                machineId, projection, isFeatureEnabled: () => true,
            });
            const principal = ingress.createPrincipal({
                installationIdentity: 'claude-installation-1',
                machineId,
                agentId: 'claude',
                qualifiedContributionId: agent,
                variantId: variant.variantId,
                eventId: stop.eventId,
                pluginOccurrenceId: runtime.occurrenceId,
                retirementSignal: runtime.retirementSignal,
            });
            ingress.enable(principal.principalRef);
            const deliverStop = () => {
                const now = Date.now();
                return ingress.handleAuthenticatedEvent({
                    token: principal.token,
                    eventId: stop.eventId,
                    forwardingStartedAtMs: now,
                    observedAtMs: now,
                    nativePayload: {
                        hook_event_name: 'Stop',
                        session_id: remoteSessionId,
                        stop_hook_active: false,
                        transcript_path: transcript,
                    },
                    signal: new AbortController().signal,
                });
            };
            // Exercise the hook against an idle clock and deterministic HTTP replies. Vitest's
            // cold source imports can otherwise consume the native callback's deadline.
            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            selectAccount('foreign-account', false);
            await expect(deliverStop()).resolves.toEqual({ state: 'ignored' });
            expect(home.session).toBeUndefined();

            selectAccount('requester-account', true);
            const outcome = await deliverStop();
            expect(home.session, JSON.stringify(outcome)).toMatchObject({
                currentStorageState: 'machine_only',
                ownerMetadata: { t: 'plain', v: { nativeSession: {
                    externalSessionV1: { remoteSessionId, source: { ...browseSource, projectId } },
                } } },
            });
            expect(outcome).toEqual({ state: 'admitted', facts: 1 });
        } finally {
            vi.useRealTimers();
            await lease.release();
            await projection.dispose();
            resetActiveAccountSettingsSnapshotForTests();
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
            await rm(configDir, { recursive: true, force: true });
        }
    });

    it('uses the real tag, plaintext metadata, current Agent identity, and observation owners', async () => {
        const resolvedSource = source();
        const signal = new AbortController().signal;
        const linkedIdentity =
            await codexExternalSessionsContribution.resolveLinkIdentity({
                source: resolvedSource,
                remoteSessionId: 'thread-1',
                signal,
                deadlineAtMs: Date.now() + 500,
                maxSerializedBytes: 262_144,
                managedEndpointRead: unavailableManagedEndpointRead,
                exec: unavailableInvocationExec,
                ripgrep: unavailableRipgrep,
            });
        if (!linkedIdentity.ok) {
            throw new Error('Expected the real Codex linked identity');
        }
        const tagCandidates = resolveExternalSessionTagLookupCandidates({
            machineId: 'machine-1',
            agentId: 'codex',
            remoteSessionId: 'thread-1',
            source: linkedIdentity.value.source,
            releasedPersistedSource: linkedIdentity.value.source,
            sourceKey: resolveExternalSessionsSourceKey(
                linkedIdentity.value.source,
            ),
            releasedSourceKeys:
                resolveExternalSessionsSourceKeysForPersistedTagLookup(
                    linkedIdentity.value.source,
                ),
        });
        const tag = tagCandidates[0].tag;
        const metadata = buildExternalSessionMetadata({
            tag, directoryHint: '/tmp/project', agentId: 'codex', machineId: 'machine-1',
            remoteSessionId: 'thread-1', source: linkedIdentity.value.source, nowMs: 123, qualifiedIdentity,
            externalSessionMetadata: { linkData: linkedIdentity.value.linkData },
        });
        const rawSession = createSessionRecordFixture({
            id: 'session-1',
            encryptionMode: 'plain',
            metadata: JSON.stringify(metadata),
            currentStorageState: 'machine_only',
            metadataVersion: 1,
            agentStateVersion: 0,
        });
        const currentnessRequest = vi.spyOn(axios, 'get').mockResolvedValue({
            status: 200,
            data: createAccountEncryptionCurrentnessFixture(),
        });
        vi.spyOn(axios, 'post').mockResolvedValue({
            status: 200,
            data: { sessions: [rawSession] },
        } as any);
        const startedAtMs = Date.now();
        // Source-mode lazy imports can outlast the native hook budget on a cold Vitest worker.
        const deadlineAtMs = startedAtMs + 30_000;
        const resolved = await resolveDurableCurrentLink({
            machineId: 'machine-1',
            agentId: 'codex',
            identity: {
                qualifiedIdentity,
                source: linkedIdentity.value.source,
                remoteSessionId: 'thread-1',
                linkData: linkedIdentity.value.linkData,
            },
            signal,
            deadlineAtMs,
        });
        const finishedAtMs = Date.now();
        expect(currentnessRequest).toHaveBeenCalledWith(
            expect.stringContaining('/v1/account/encryption/currentness'),
            expect.objectContaining({
                headers: expect.objectContaining({ Authorization: 'Bearer token-1' }),
                signal: expect.any(AbortSignal),
            }),
        );
        expect(axios.post).toHaveBeenCalledOnce();
        expect(readStoredCredentialsMock).toHaveBeenCalledOnce();
        expect(readCredentialsMock).not.toHaveBeenCalled();
        expect(axios.post).toHaveBeenCalledWith(
            expect.stringContaining('/v2/sessions/lookup-by-tags'),
            expect.objectContaining({ tags: [tag] }),
            expect.objectContaining({ signal }),
        );
        const sourceKeyOwner = await resolveExternalSessionSourceKeyOwner('codex', linkedIdentity.value.source);
        if (!sourceKeyOwner) throw new Error('Expected a current source-key owner');
        expect(await resolveExternalSessionIndexedTagLookup({
            credentials: { token: 'token-1', encryption: null }, accountEncryptionMode: 'plain',
            machineId: 'machine-1', agentId: 'codex', remoteSessionId: 'thread-1', source: linkedIdentity.value.source,
            tagCandidates, resolveSourceKey: sourceKeyOwner.resolveSourceKey,
            proof: { state: 'available', tags: [tag], sessions: [rawSession] },
        })).toMatchObject({ state: 'available', existing: { kind: 'external_link' } });
        expect(resolved, JSON.stringify({ elapsedMs: finishedAtMs - startedAtMs, deadlineExpired: finishedAtMs >= deadlineAtMs })).toMatchObject({
            link: {
                sessionId: 'session-1',
                linkGeneration: '123',
                linkedSource: {
                    source: linkedIdentity.value.source,
                    remoteSessionId: 'thread-1',
                },
            },
            target: {
                qualifiedLinkIdentity: qualifiedIdentity,
                linkGeneration: '123',
            },
        });
    });
});

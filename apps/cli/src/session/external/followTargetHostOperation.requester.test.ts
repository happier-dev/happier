import { describe, expect, it } from 'vitest';
import { accountSettingsParse, ingestPluginManifestV2 } from '@happier-dev/protocol';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-opencode/manifest';

import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import { configuration } from '@/configuration';
import { createAccountPluginSettingsRecordStorage } from '@/plugins/runtime/context/accountPluginSettingsRecordStorage';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import {
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

import { createExternalSessionFollowTargetHostOperation } from './followTargetHostOperation';
import type { ExternalSessionFollowProviderOps } from './providerOps';

describe('External Sessions follow-target Account custody', () => {
    it('uses the requesting Session Account endpoint without admitting the installed Account endpoint', async () => {
        const ingested = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!ingested.ok) throw new Error('OpenCode manifest unavailable');
        const definition = ingested.manifest.contributes.agents.find(agent => agent.id === 'opencode');
        const externalSession = definition?.surfaces?.externalSession;
        if (!definition || !externalSession) throw new Error('OpenCode external source unavailable');
        const agentContribution = {
            id: 'opencode', identity: { pluginId: PLUGIN_MANIFEST.id, localId: 'opencode' },
            richDefinition: { provenance: 'first_party' as const, definition: {
                ...definition, surfaces: { externalSession: { ...externalSession, sources: externalSession.sources.map(source => ({
                    ...source,
                    // The fixture provides a deterministic native follow boundary.
                    terminalFollow: { userRowClassification: 'explicitV1' as const },
                })) } },
            } },
        };
        const serverId = configuration.activeServerId;
        const requestedEndpoint = 'http://127.0.0.1:41011';
        const installedEndpoint = 'http://127.0.0.1:41012';
        const settingsReads: string[] = [];
        const endpoints: Readonly<Record<string, string>> = {
            'installed-token': installedEndpoint, 'requester-token': requestedEndpoint,
        };
        const createRecordSource = (token: string) => {
            const credentials = { token, encryption: null };
            return {
                credentials,
                recordAdapter: createAccountPluginSettingsRecordStorage({
                    readCredentials: async () => credentials,
                    isCurrentAccount: () => true,
                    resolveBaseUrl: () => 'https://follow-settings.test',
                    http: {
                        get: async (url: string, options) => {
                            const { headers } = options;
                            if (!headers || typeof headers !== 'object' || !('Authorization' in headers)
                                || headers.Authorization !== `Bearer ${token}`) throw new Error('Incorrect Account bearer');
                            if (url.endsWith('/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                            settingsReads.push(token);
                            return { status: 200, data: { status: 'present', revision: 1,
                                content: { t: 'plain', v: { v: 1, values: {
                                    opencodeServerBaseUrlByServerIdV1: { [serverId]: endpoints[token] },
                                } } } } };
                        },
                        post: async () => { throw new Error('Follow must only read Settings'); },
                    },
                }),
                readReleasedAccountSettings: () => null,
            };
        };
        const installed = createRecordSource('installed-token');
        const requester = createRecordSource('requester-token');
        const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: {
            pluginIds: [PLUGIN_MANIFEST.id], accountSettingsRecordAdapter: installed.recordAdapter,
        } });
        setActiveAccountSettingsSnapshot({
            scopeKey: resolveAccountSettingsScopeKey(installed.credentials), source: 'network',
            rawSettings: {}, settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [],
        });
        try {
            await activateAgentRuntimeContributionOnDemand(runtime.registry, 'opencode');
            const occurrence = runtime.registry.agentRuntimesByAgentId.get('opencode');
            if (!occurrence) throw new Error('Expected the admitted OpenCode occurrence');
            const endpointProbes: unknown[] = [];
            const providerOps: ExternalSessionFollowProviderOps = {
                validateSource: async ({ source }) => {
                    endpointProbes.push(source.baseUrl);
                    return { ok: true, source };
                },
                resolveLinkIdentity: async ({ source, remoteSessionId }) => ({ source, remoteSessionId, linkData: {} }),
                pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
                readAfterTranscript: async () => ({ outcome: 'already_current' }),
            };
            const operation = createExternalSessionFollowTargetHostOperation({ machineId: 'machine-1' });
            const request = {
                pluginId: PLUGIN_MANIFEST.id, contributionId: agentContribution.id, occurrenceId: occurrence.occurrenceId,
                sessionId: 'requester-session', machineId: 'machine-1', accountRevision: 'admitted-account',
                remoteSessionId: 'provider-session', isCurrent: () => true, providerOps, agentContribution,
            };
            const installedSettings = runtime.registry.createPluginSettingsService?.({
                pluginId: PLUGIN_MANIFEST.id, scope: { kind: 'account' },
            });
            expect((await installedSettings?.snapshot())?.values.opencodeServerBaseUrlByServerIdV1)
                .toEqual({ [serverId]: installedEndpoint });
            const requesterStart = settingsReads.length;
            const requesterResult = await operation.execute({ ...request, accountContext: {
                credentials: requester.credentials, serverId, activeServerDir: configuration.activeServerDir,
                pluginSettingsSource: requester,
            } });
            expect(requesterResult).toMatchObject({ status: 'resolved', source: { baseUrl: `${requestedEndpoint}/` } });
            expect(settingsReads.slice(requesterStart)).toContain('requester-token');
            expect(settingsReads.slice(requesterStart)).not.toContain('installed-token');
            expect(endpointProbes).toContain(`${requestedEndpoint}/`);
            expect(endpointProbes).not.toContain(`${installedEndpoint}/`);
        } finally {
            resetActiveAccountSettingsSnapshotForTests();
            await runtime.dispose();
        }
    });
});

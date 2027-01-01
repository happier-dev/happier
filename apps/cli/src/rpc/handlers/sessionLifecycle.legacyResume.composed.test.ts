import axios from 'axios';
import * as fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import type { RpcHandler } from '@/api/rpc/types';
import { buildInactiveSessionResumeSpawnOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { createDaemonPluginRuntimeOwner } from '@/plugins/daemon/runtimeOwner';
import { createBundledPluginPublicationFsFixture } from '@/plugins/projection/registry/builtIn/locators.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { buildMachineResumeRequest } from '@/session/services/requestInactiveSessionResume';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { readRequestedIntentPluginIds } from '@/testkit/http/accountPluginAvailability';

import { registerPrivateSpawnSessionRpcHandlers } from './sessionLifecycle';
import { PRIVATE_SPAWN_SESSION_RPC_METHODS, SpawnDaemonSessionRequestSchema } from './spawnSessionOptionsContract';

it('opens a released Claude Session after the Account plugin census failed at daemon startup', async () => {
    const sessionId = 'released-claude-session';
    const options = buildInactiveSessionResumeSpawnOptions({
        sessionId, rawSession: {},
        metadata: { machineId: 'machine-1', path: '/workspace/project', flavor: 'claude',
            claudeSessionId: 'native-session', startedBy: 'daemon', permissionMode: 'default', permissionModeUpdatedAt: 0 },
        incomingOptions: { sessionEncryptionMode: 'plain' },
    });
    if (!options) throw new Error('Expected the released Session recipe');
    const request = buildMachineResumeRequest(options, sessionId);
    expect(request.backendTarget).toEqual({ kind: 'backend', sourceKind: 'built_in', backendId: 'claude' });
    expect(request.agentTarget).toBeUndefined();

    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-legacy-resume-'));
    const publication = createBundledPluginPublicationFsFixture({ ...fs });
    const credentials = { token: 'legacy-resume-account', encryption: null };
    let homeAvailable = false;
    let censusRequests = 0;
    let owner: ReturnType<typeof createDaemonPluginRuntimeOwner> | undefined;
    try {
        vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => (
            String(args[0]).replaceAll('\\', '/').endsWith('/dist/happier-plugin-ui/ui-artifacts.json')
                ? JSON.stringify({ version: 2, entries: [] })
                : publication.readFileSync(...args)
        )) as typeof fs.readFileSync);
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (!String(url).endsWith('/intents/list')) throw new Error(`Unexpected HTTP endpoint: ${url}`);
            censusRequests++;
            if (!homeAvailable) throw new axios.AxiosError('Home is starting', 'ECONNREFUSED');
            const pluginIds = readRequestedIntentPluginIds(body);
            return { data: { availabilityCursor: 1, pluginIds, failedPluginIds: [], intentReads: pluginIds.map(pluginId => ({
                pluginId, response: { availabilityCursor: 1, hostingCapability: { enabled: false }, release: null,
                    uiArtifacts: [], packageAssets: [], intent: null },
            })) } };
        });
        const unused = async (): Promise<never> => { throw new Error('Unexpected Account operation'); };
        owner = createDaemonPluginRuntimeOwner({
            happyHomeDir, staleCandidateCleanup: 'disabled', reloadController: pluginReloadController,
            connectedAccounts: { getBinding: unused, requestSelection: unused, materialize: unused,
                listAccounts: unused, materializeListedAccount: unused,
                watch: () => { throw new Error('Unexpected Connected Account watch'); } },
            accountStorageDependencies: {
                readCredentials: async () => credentials,
                isCurrentAccount: () => true,
                resolveAccountScopeKey: () => resolveAccountSettingsScopeKey(credentials),
                resolveBaseUrl: () => 'https://legacy-resume.example.test',
                resolveAccountEncryptionCurrentness: async () => ({
                    mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
                }),
                http: {
                    get: unused,
                    post: async (url, body) => {
                        if (!url.includes('/collection-writers/claim')) throw new Error(`Unexpected HTTP endpoint: ${url}`);
                        const claim = JSON.parse(body);
                        if (!url.endsWith('/claim-batch')) {
                            return claim.manifest ? { status: 200, data: {} }
                                : { status: 404, data: { error: 'plugin_declaration_not_found' } };
                        }
                        return { status: 200, data: { results: claim.claims.map(
                            (entry: { manifest?: { id: string }; pluginId?: string }) => ({
                                pluginId: entry.manifest?.id ?? entry.pluginId,
                                ...(entry.manifest ? {} : { error: 'plugin_declaration_not_found' }),
                            }),
                        ) } };
                    },
                },
            },
        });
        await owner.initialize();
        const initialCensusRequests = censusRequests;
        const registry = pluginReloadController.getState().activeRegistry?.contributes;
        expect(registry?.pluginEnablementById?.['happier.agent.claude']).toMatchObject({
            enabled: false, unavailableCode: 'plugin_account_census_failed',
        });
        expect(registry?.agentDefinitionsById.has('claude')).toBe(false);

        expect(SpawnDaemonSessionRequestSchema.safeParse(request)).toMatchObject({
            success: false, error: { issues: [{ path: ['backendTarget'], message: 'Unknown backend target' }] },
        });

        const handlers = new Map<string, RpcHandler>();
        const spawnLifecycleHandler = vi.fn(async (_input: unknown) => ({ type: 'success', sessionId }));
        registerPrivateSpawnSessionRpcHandlers({
            rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
            spawnLifecycleHandler,
        });
        const resume = handlers.get(PRIVATE_SPAWN_SESSION_RPC_METHODS.primary);
        const resumeProviderSafe = handlers.get(PRIVATE_SPAWN_SESSION_RPC_METHODS.providerSafe);
        if (!resume || !resumeProviderSafe) throw new Error('Expected the private spawn RPCs');
        const context = { signal: new AbortController().signal };

        await expect(resumeProviderSafe(request, context)).resolves.toMatchObject({
            type: 'error', errorDetail: { code: 'plugin_account_census_failed', failureCause: {
                retryable: true, actionCause: { phase: 'plugins.account_census', errorCode: 'ECONNREFUSED' },
            } },
        });
        expect(spawnLifecycleHandler).not.toHaveBeenCalled();
        expect(censusRequests).toBe(initialCensusRequests + 1);

        homeAvailable = true;
        for (const backendId of ['missing-agent', 'constructor']) {
            await expect(resume({ ...request, backendTarget: { ...request.backendTarget, backendId } }, context))
                .resolves.toMatchObject({ type: 'error', errorCode: 'INVALID_REQUEST' });
        }
        expect(pluginReloadController.getState().activeRegistry?.contributes.agentDefinitionsById.has('claude')).toBe(false);

        expect(censusRequests).toBe(initialCensusRequests + 1);
        await expect(resume(request, context)).resolves.toEqual({ type: 'success', sessionId });
        expect(censusRequests).toBe(initialCensusRequests + 2);
        expect(spawnLifecycleHandler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            type: 'resume-session', sessionId, directory: '/workspace/project', backendTarget: request.backendTarget,
        }), context);
    } finally {
        try {
            await owner?.changeService.shutdown();
            await pluginReloadController.shutdown();
        } finally {
            vi.restoreAllMocks();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }
}, 120_000);

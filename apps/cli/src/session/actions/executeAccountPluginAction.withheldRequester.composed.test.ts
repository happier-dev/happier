import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { StoredCredentials } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { manifest as sessionSourceManifest, sourceManifest as sessionProviderManifest } from './accountSessionMachineSource.testkit';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { executeAccountPluginAction } from './executeAccountPluginAction';
import { registerAccountHomeHttp } from './widgetApproval.testkit';

const requesterAccountId = 'grantee-account';
const custodianAccountId = 'grantor-account';
const serverIdentityId = 'withheld-requester-home';
const serverHttpBaseUrl = 'http://withheld-requester.test';
const sessionId = 'selected-session';
const machineId = 'grantor-machine';
const tokenFor = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); resetActiveAccountSettingsSnapshotForTests(); });

// A grantee's Settings are never readable on the grantor's Machine. The real requester admission withholds
// them, so the executor must apply the withheld policy instead of treating the missing Settings as "no restrictions".
async function setup() {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'withheld-requester-'));
    const app = fastify();
    const secret = new Uint8Array(32).fill(23);
    const requesterCredentials: StoredCredentials = { token: tokenFor(requesterAccountId), credentialProvenance: 'stored_session',
        encryption: { type: 'legacy', secret } };
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials({ token: requesterCredentials.token,
        secret: encodeBase64(secret, 'base64url') });
    // The grantor's runtime reads a plain Account; only the grantee's requester admission sees the E2EE mode it was signed under.
    app.addHook('preHandler', async (request, reply) => {
        const path = request.url.split('?')[0];
        if (request.headers.authorization !== `Bearer ${requesterCredentials.token}`) return;
        if (path === '/v1/account/encryption') return reply.send({ mode: 'e2ee', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return reply.send({ mode: 'e2ee', version: 1, signingKeyFingerprint: null,
            contentKeyFingerprint: currentness.contentKeyFingerprint ?? null, updatedAt: 1, settingsVersion: 1 });
    });
    registerAccountHomeHttp(app, { accountId: requesterAccountId, serverId: serverIdentityId, encryptionMode: 'plain',
        ...(currentness.contentKeyFingerprint ? { contentKeyFingerprint: currentness.contentKeyFingerprint } : {}) });
    const authored = await registerAuthoredAccountActionRelease(app, requesterAccountId, { primary: {
        manifest: sessionSourceManifest, projectRoot: resolve(import.meta.dirname, '../../..'),
        entryPath: resolve(import.meta.dirname, 'accountSessionMachineSource.testkit.ts'),
    } });
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: { id: sessionId, seq: 1, createdAt: 1, updatedAt: 1,
        active: false, activeAt: 1, encryptionMode: 'plain', metadata: JSON.stringify({ machineId }), metadataVersion: 1,
        dataEncryptionKey: null, agentState: null, agentStateVersion: 0, responsibleAccountId: null, responsibleAccount: null,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    } }));
    const targetManifest = ingestPluginManifestV2(sessionSourceManifest);
    const providerManifest = ingestPluginManifestV2(sessionProviderManifest);
    if (!targetManifest.ok || !providerManifest.ok) throw new Error('Invalid fixture manifest');
    const dispatched: string[] = [];
    // Only Machine RPC and Home HTTP are replaced; the Account runtime and requester custody owners stay real.
    const transport = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) return {
            status: 'sourceDeclarations', pluginId: authored.pluginId, sourceDeclarations: [{
                manifest: { id: authored.pluginId, contributes: { actions: targetManifest.manifest.contributes.actions,
                    pluginContributionPoints: targetManifest.manifest.contributes.pluginContributionPoints,
                    targetedPluginContributions: targetManifest.manifest.contributes.targetedPluginContributions
                        .filter(entry => entry.target.pluginId === authored.pluginId), ui: { renderers: [] } } },
                occurrenceId: 'source-current', sourceCustody: { kind: 'development', registeredRootId: 'source-root' },
            }, {
                manifest: { id: sessionProviderManifest.id, contributes: { actions: providerManifest.manifest.contributes.actions,
                    pluginContributionPoints: [], targetedPluginContributions: providerManifest.manifest.contributes.targetedPluginContributions,
                    ui: { renderers: [] } } },
                occurrenceId: 'provider-current', sourceCustody: { kind: 'development', registeredRootId: 'provider-root' },
            }],
        };
        dispatched.push(request.machineId);
        return { ok: true, result: { value: `from-${request.machineId}` } };
    });
    // Requester currentness is pushed over the Home socket; the harness redirects only that network endpoint.
    const channel = await createRequesterCurrentnessSocketHarness();
    cleanups.push(() => channel.close());
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    cleanups.push(async () => {
        transport.mockRestore(); restore(); await app.close(); await rm(happyHomeDir, { recursive: true, force: true });
    });
    const installedToken = tokenFor(custodianAccountId);
    const installed: StoredCredentials = { token: installedToken, encryption: null, credentialProvenance: 'stored_session' };
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => authored.publishArtifacts({ ...installed, token: tokenFor(requesterAccountId) }));
    const host = { token: installedToken, credentials: installed, happyHomeDir, sessionId,
        mode: 'plain' as const, ctx: null, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl };
    const { deps } = createCliActionExecutorHarness(host);

    // The grantee's own device decided this call; its decision travels beside the signed root.
    async function admit(actionId: 'action.invoke' | 'action.spec.search') {
        const requestId = `withheld-${actionId}`;
        const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'grantee-request', binding: {
            serverIdentityId, accountId: requesterAccountId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 1 },
            accountEncryptionMode: 'e2ee', machineId, installationId: 'grantor-installation', actionId,
            requestId, requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId },
        }, invocationTransportKey: { kind: 'installation_sealed_v1', installationId: 'grantor-installation', ciphertext: 'sealed' } });
        const requesterPolicy = { actionId, requestId, approvalRequired: false, settingsVersion: 1 } as const;
        const admitted = await admitRequesterAccountActionContext({ authorization: root, purpose: { kind: 'external_action' },
            invocation: { requesterPolicy } as never, credentials: requesterCredentials, serverId: serverIdentityId,
            serverIdentityId, serverHttpBaseUrl, isCurrent: async () => true });
        if (!admitted) throw new Error('Expected admitted requester custody');
        cleanups.push(() => admitted.dispose());
        // The real producer withheld the grantee's Settings.
        expect(admitted.accountSettingsContext).toBeNull();
        return { root, requesterPolicy, authorization: admitted.authorization };
    }
    const run = (actionId: string, input: object, context: object, detachedAgent?: true) => executeAccountPluginAction({ host, deps,
        ...(detachedAgent ? { detachedAgent } : {}), actionId, input, context: { surface: 'agent' as const, authority: 'account_automation' as const,
            runtimeAccountId: requesterAccountId, expectedAccountId: requesterAccountId, serverId: serverIdentityId, serverIdentityId,
            // The Machine's approval signer is the system boundary; the request id is the one the Home signed.
            actionRequestId: `withheld-${actionId}`, externalActionTarget: { kind: 'machine' as const, machineId },
            signExternalActionApprovalInput: async () => ({ v: 1 as const, machineId, installationId: 'grantor-installation', signature: 'fixture' }) as never,
            defaultSessionId: sessionId, defaultSessionMachineId: machineId,
            actionCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 }, ...context } as never });
    const invoke = { action: { pluginId: authored.pluginId, localId: 'exact-entry' }, input: { key: 'issue56', machineId } };
    return { admit, run, invoke, dispatched };
}

it('refuses an Agent call the grantee\'s device did not decide instead of running it unrestricted', async () => {
    const { admit, run, invoke, dispatched } = await setup();
    const { authorization } = await admit('action.invoke');
    expect(await run('action.invoke', invoke, { externalActionExecutionAuthorization: authorization,
        refuseOnApprovalRequired: true }))
        .toMatchObject({ matched: true, result: { ok: false, errorCode: 'action_disabled' } });
    expect(dispatched).toEqual([]);
});

it('still runs a safe read-only Action for the withheld requester', async () => {
    const { admit, run } = await setup();
    const { authorization } = await admit('action.spec.search');
    expect(await run('action.spec.search', { query: 'exact-entry' }, { externalActionExecutionAuthorization: authorization,
        refuseOnApprovalRequired: true }))
        .toMatchObject({ matched: true, result: { ok: true } });
});

it('grants nothing from the signed root without requester custody', async () => {
    const { admit, run, invoke, dispatched } = await setup();
    const { root, requesterPolicy } = await admit('action.invoke');
    expect(await run('action.invoke', invoke, { externalActionExecutionAuthorization: root, externalRequesterPolicy: requesterPolicy }))
        .toMatchObject({ matched: true, result: { ok: false, errorCode: 'authorityChanged' } });
    expect(dispatched).toEqual([]);
});

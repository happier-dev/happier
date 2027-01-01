import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import fastify from 'fastify';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design';
import { projectSessionAccessCapabilitiesV1, type ActionExecutorContext } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema,
    PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { projectRequesterActionChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { StoredCredentials } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { rememberRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { DesignWorkV1Schema } from '../../../../../packages/plugins/design/src/artifacts/designWorkV1';
import { copyDesignWorkToRepo } from '../../../../../packages/plugins/design/src/actions/designRepoWork';
import { prepareSourceCliPluginUiArtifacts } from '../../../scripts/prepareSourcePluginUiArtifacts.mjs';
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
// Discovery reads the bundled Design plugin's Account artifact once, so the real source compiler makes it first.
beforeAll(async () => {
    expect(await prepareSourceCliPluginUiArtifacts({ repoRoot: resolve(import.meta.dirname, '../../../../..'),
        workspaceNames: ['plugins-design'] })).toMatchObject({ pluginFailures: [] });
}, 180_000);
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
        const requesterPolicy = { actionId, requestId, approvalRequired: false } as const;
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

it.each(['ui', 'cli'] as const)('runs a withheld requester\'s step on the shared Machine they manage (%s)', async surface => {
    const role = 'manage' as const;
    const root = await mkdtemp(join(tmpdir(), 'withheld-requester-design-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const workspaceId = 'selected-checkout';
    const selected = join(root, 'selected');
    await mkdir(selected);
    await promisify(execFile)('git', ['init', '--quiet', selected]);
    const checkout = await openLocalWorktreeCheckout({ rootPath: selected, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
    if (!checkout) throw new Error('Temporary checkout unavailable');
    const ref = { kind: 'repo', machineId, workspaceId, path: '.happier/designs/launch/work.json' } as const;
    await copyDesignWorkToRepo(checkout, { ref, title: 'Shared launch', work: DesignWorkV1Schema.parse({
        v: 1, kind: 'design_work.v1', roots: ['frame'], nodes: { frame: { kind: 'frame', title: 'Launch', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '',
            layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'Before' } } } } },
        viewports: [], themeModes: [], assets: [],
    }) });

    const app = fastify();
    // Both people here have encrypted Accounts. The bearer names the person.
    app.addHook('preHandler', async (request, reply) => {
        if (request.url.split('?')[0] !== '/v1/account/profile') return;
        const bearer = String(request.headers.authorization).replace('Bearer ', '');
        return reply.send({ id: JSON.parse(Buffer.from(bearer.split('.')[1]!, 'base64url').toString('utf8')).sub });
    });
    const features = registerAccountHomeHttp(app, { accountId: requesterAccountId, serverId: serverIdentityId, encryptionMode: 'e2ee' });
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', async () => features);
    app.get(`/v1/account/plugin-storage/${encodeURIComponent(DESIGN_PLUGIN_ID)}`, async () => ({ status: 'absent' }));
    const bundled = PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 1,
        hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [] });
    app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async () => bundled);
    app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], async request => {
        const input = PluginAvailabilityIntentsListActionInputV1Schema.parse(request.body);
        const ids = input.pluginIds ?? input.knownPluginIds ?? [DESIGN_PLUGIN_ID];
        return PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1,
            pluginIds: [], intentReads: ids.map(pluginId => ({ pluginId, response: bundled })), failedPluginIds: [] });
    });
    // Home shares the Machine with the requester and delivers its key to the requester's own devices.
    app.get(`/v1/machines/${machineId}`, async () => ({ machine: { id: machineId, kind: 'persistent', active: true,
        installationId: 'grantor-installation', revokedAt: null, replacedByMachineId: null, dataEncryptionKey: 'c2VhbGVkLWZvci10aGUtcmVxdWVzdGVy',
        access: { custodian: { accountId: custodianAccountId, displayName: 'Grantor' }, role, resourceMode: 'e2ee', accessState: 'ready' },
    } }));
    const channel = await createRequesterCurrentnessSocketHarness();
    cleanups.push(() => channel.close());
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    cleanups.push(async () => { restore(); await app.close(); });

    const installed: StoredCredentials = { token: tokenFor(custodianAccountId), encryption: null, credentialProvenance: 'stored_session' };
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const openedRoots: string[] = [];
        const daemon = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: {
            pluginIds: [DESIGN_PLUGIN_ID], resolveCurrentMachineId: () => machineId,
            scopedActionRuntime: { credentials: installed, actionsSettingsProvider: createActionSettingsProvider() },
            openWorktreeCheckout: ({ rootPath, signal }) => {
                openedRoots.push(rootPath);
                return openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
            },
        } });
        cleanups.push(() => daemon.dispose());
        const host = { token: installed.token, credentials: installed, happyHomeDir: join(root, 'home'), sessionId: 'cli-global',
            mode: 'plain' as const, ctx: null, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl,
            runtimeActionMachineId: machineId };
        const { deps } = createCliActionExecutorHarness(host);
        const target = { kind: 'machine', machineId } as const;
        const privateKey = installationKeyPairFixture(new Uint8Array(32).fill(59)).secretKey;
        const list = async (accountId: string, workspaceRefs: readonly object[]) => {
            const requestId = `list-${accountId}`;
            // An encrypted person's own device sends their Off and Ask choices with the request; this person saved none.
            const actionChoices = projectRequesterActionChoicesV1({ v: 1, actions: {} }, 1);
            rememberRequesterActionChoices(accountId, actionChoices);
            const requesterPolicy = { actionId: 'action.invoke', requestId, approvalRequired: false, actionChoices, projectRows: { workspaceRefs } } as const;
            const admitted = await admitRequesterAccountActionContext({ authorization: ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: `signed-${accountId}`, binding: { serverIdentityId, accountId, custodianAccountId,
                    authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee', machineId,
                    installationId: 'grantor-installation', actionId: 'action.invoke', requestId, admittedMachineRole: role,
                    requestEnvelopeDigest: 'A'.repeat(43), target },
            }), purpose: { kind: 'external_action' }, invocation: { requesterPolicy } as never,
            // The requester's sign-in arrives without their Account key.
            credentials: { token: tokenFor(accountId), encryption: null, credentialProvenance: 'stored_session' },
            serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl, isCurrent: async () => true });
            if (!admitted) throw new Error('Expected admitted requester custody');
            cleanups.push(() => admitted.dispose());
            const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted.authorization, target,
                serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl, installationId: 'grantor-installation',
                privateKey, rootAdmitted: true });
            if (!authorization) throw new Error('Requester HTTP custody did not project');
            const input = { action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.listRepo }, input: { machineId, workspaceId } };
            const context = { surface, authority: surface === 'ui' ? 'present_user' : 'account_automation', actionCaller: { kind: 'host' },
                    runtimeAccountId: accountId, expectedAccountId: accountId, serverId: serverIdentityId, serverIdentityId,
                    actionRequestId: requestId, externalActionTarget: target, defaultSessionMachineId: machineId,
                    externalActionExecutionAuthorization: authorization, externalRequesterPolicy: requesterPolicy,
                    machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId,
                        installationId: 'grantor-installation', role, encryptionMode: 'e2ee' },
                    signExternalActionApprovalInput: ({ actionId, input, target: approvalTarget }: Parameters<NonNullable<
                        ActionExecutorContext['signExternalActionApprovalInput']>>[0]) => signExternalActionApprovalInputV1({
                        authorizationToken: authorization.token, actionId, input, target: approvalTarget, privateKey }),
                } as never as ActionExecutorContext;
            // The App sends the person's own confirmation with their request.
            return await executeAccountPluginAction({ host, deps, actionId: 'action.invoke', input,
                context: surface === 'ui' ? bindPresentUserActionConfirmationV1('action.invoke', input, context) : context });
        };
        const listed = await list(requesterAccountId, [{ id: workspaceId, serverId: serverIdentityId, machineId, rootPath: selected, createdAtMs: 1 }]);
        expect(listed, JSON.stringify(listed)).toMatchObject({ matched: true, result: { ok: true,
            result: { works: [expect.objectContaining({ ref, title: 'Shared launch' })] } } });
        expect(openedRoots).toEqual([selected]);
        // Someone without this Project gets nothing from the Machine owner's or the first requester's rows.
        const unrelated = await list('unrelated-person', []);
        expect(unrelated, JSON.stringify(unrelated)).toMatchObject({ matched: true, result: { ok: false, errorCode: 'source_unavailable' } });
        expect(openedRoots).toEqual([selected]);
    });
}, 180_000);

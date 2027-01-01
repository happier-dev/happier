import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { applyAccountSettingsSavedSecretMutation } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { KLIPY_MEDIA_SOURCE_PATHS_V1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fastify from 'fastify';
import * as undici from 'undici';
import { beforeAll, afterEach, expect, it, vi } from 'vitest';
import { prepareSourceCliPluginUiArtifacts } from '../../../scripts/prepareSourcePluginUiArtifacts.mjs';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { decodeReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_REVIEWED_CHILD_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { executeAccountPluginAction } from './executeAccountPluginAction';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { compileActionCliCommands } from '@/cli/actions/compiledCommands';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { createCliActionExecutor } from './createCliActionExecutor';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { reloadConfiguration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { ensureCliActionPolicySettings } from './ensureCliActionPolicySettings';
import { REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN, startRequesterAccountMcpSession } from '@/agent/runtime/session/loop/requesterAccountMcpSession.composed.testkit';
import { manifest } from '../../../../../packages/plugins/klipy/src/manifest';

// Only Home HTTP and vendor HTTP are substituted; CLI admission, Account custody,
// Settings bootstrap, portable activation, and the installed KLIPY handler stay real.
vi.mock('undici', async importOriginal => ({ ...await importOriginal<typeof import('undici')>(), fetch: vi.fn() }));
afterEach(() => { vi.mocked(undici.fetch).mockReset(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); process.exitCode = 0; });

beforeAll(async () => {
    const prepared = await prepareSourceCliPluginUiArtifacts({
        repoRoot: resolve(import.meta.dirname, '../../../../..'),
        workspaceNames: ['plugins-klipy'],
    });
    expect(prepared?.pluginFailures).toEqual([]);
});

it.each([
    { ask: true, ingress: 'cli' }, { ask: false, ingress: 'cli' },
    { ask: true, ingress: 'session' }, { ask: false, ingress: 'session' },
    { ask: false, ingress: 'signed child' },
])('requester GIF preference survives $ingress ingress (Ask=$ask)', async ({ ask, ingress }) => {
    const session = ingress === 'session';
    const signedChild = ingress === 'signed child';
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'cli-media-custody-'));
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
    const app = fastify();
    const serverHttpBaseUrl = 'http://cli-media-custody.test';
    const serverId = 'media-local-profile';
    const homeServerIdentityId = 'cli-media-home';
    const accountId = 'signed-in-requester';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const custodianToken = `e30.${Buffer.from(JSON.stringify({ sub: 'machine-custodian' })).toString('base64url')}.signature`;
    const custodianCredentials = { ...credentials, token: custodianToken };
    const projectRoot = resolve(import.meta.dirname, '../../../../../packages/plugins/klipy');
    const release = await registerAuthoredAccountActionRelease(app, accountId, { primary: {
        manifest, projectRoot, entryPath: join(projectRoot, 'src/manifest.ts'),
    } });
    if (signedChild) release.setBundledFallback();
    const resourceId = 'klipy-app-key';
    const ref = formatSharedSavedSecretRefV1(resourceId);
    const personalSetting = { pluginId: manifest.id, localId: 'app-key' };
    const key = 'synthetic-personal-key';
    const legacyValue = 'synthetic-legacy-key';
    const binding = applyAccountSettingsSavedSecretMutation({}, {
        kind: 'bindPluginSecret', target: personalSetting, secretId: ref, expectedSecretId: null, expectedSecretUpdatedAt: null,
    }).settings;
    app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, settingsVersion: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async request => {
        const bearer = request.headers.authorization;
        expect([`Bearer ${token}`, `Bearer ${custodianToken}`]).toContain(bearer);
        const requester = bearer === `Bearer ${token}`;
        return { content: { t: 'plain', v: { ...(requester && !signedChild ? binding : {}),
            askBeforeLoadingExternalGifs: requester ? ask : !ask } }, version: 1 };
    });
    let serveLegacyValue = false;
    app.get('/v1/account/plugin-settings/happier.klipy', async () => ({ status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, values: serveLegacyValue ? { 'app-key': legacyValue } : {} } } }));
    app.get('/v1/account/saved-secrets/resources/materials', async request => {
        expect(request.headers.authorization).toBe(`Bearer ${token}`);
        return { resources: [{
            resourceId, encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'KLIPY', kind: 'token', value: key } },
            entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'KLIPY', kind: 'token',
                revision: 1, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        }] };
    });
    let homeMediaRequests = 0;
    let requireChildPurpose = false;
    app.post(KLIPY_MEDIA_SOURCE_PATHS_V1.search, async (request, reply) => {
        homeMediaRequests++;
        if (requireChildPurpose) {
            const decoded = decodeExternalActionHttpBodyV1(request.body);
            const headers = { ...request.headers, ...decoded?.headers };
            const effect = formatQualifiedPluginActionId({ pluginId: manifest.id, localId: 'search' });
            const encodedProof = headers[EXTERNAL_ACTION_REVIEWED_CHILD_HEADER];
            const proof = typeof encodedProof === 'string' ? decodeReviewedActionChildHttpProofV1(encodedProof) : null;
            if (headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] !== effect || proof?.actionId !== effect || proof.role !== 'actions.execute'
                || headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== 'admitted-parent-root'
                || typeof headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] !== 'string' || headers.authorization !== undefined) {
                return reply.code(403).send({ error: 'wrong_signed_child_purpose' });
            }
        }
        return { kind: 'results', items: [{ itemRef: 'hello', label: 'Hello' }] };
    });
    app.post(KLIPY_MEDIA_SOURCE_PATHS_V1.acquire, async () => {
        homeMediaRequests++;
        return { kind: 'link', url: 'https://static.klipy.com/home.gif', rights: { label: 'KLIPY API Terms' }, credit: null };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const providerRequests: string[] = [];
    vi.mocked(undici.fetch).mockImplementation(async url => {
        providerRequests.push(new URL(String(url)).pathname);
        return new undici.Response(JSON.stringify({ result: true, data: { data: [{ type: 'gif', slug: 'hello', title: 'Hello',
            file: { sm: { gif: { url: 'https://static.klipy.com/hello.gif' } } } }], current_page: 1, has_next: false } }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: {
        happierCloud: { builtInContentServices: { enabled: true } },
    }, capabilities: { mediaSources: { klipyConfigured: true } } })));
    let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    let parent: Awaited<ReturnType<typeof startRequesterAccountMcpSession>> | undefined;
    try {
        env.patch({ HAPPIER_HOME_DIR: happyHomeDir, HAPPIER_ACTIVE_SERVER_ID: serverId, HAPPIER_SERVER_URL: serverHttpBaseUrl });
        reloadConfiguration();
        const cli = createCliActionExecutor({ token, credentials, happyHomeDir, sessionId: 'cli-global', mode: 'plain', ctx: null,
            serverId, serverIdentityId: homeServerIdentityId, serverHttpBaseUrl });
        if (ingress === 'cli' && !ask) {
            const settings = { pluginId: manifest.id, scope: { kind: 'account' }, target: { kind: 'account' } };
            const list = await cli.execute('plugins.settings.list', settings, { surface: 'ui' });
            expect.soft(list).toMatchObject({ ok: true, result: { data: {
                fields: [expect.objectContaining({ localId: personalSetting.localId, secret: true })],
            } } });
            serveLegacyValue = true;
            const legacyList = await cli.execute('plugins.settings.list', settings, { surface: 'ui' });
            const get = await cli.execute('plugins.settings.get', { ...settings, localId: personalSetting.localId }, { surface: 'ui' });
            const output = JSON.stringify({ list, legacyList, get });
            expect.soft([key, legacyValue].some(value => output.includes(value))).toBe(false);
            expect.soft(get).toMatchObject({ ok: false, errorCode: 'plugin_settings_unknown_key' });
        }
        const invoke = (surface: 'ui' | 'cli') => cli.execute('action.invoke', {
            action: { pluginId: manifest.id, localId: 'search' }, input: { kind: 'gif', query: 'hello' },
        }, { surface });
        // Owner-positive control traverses the same real admission and installed handler.
        const control = await invoke('ui');
        expect(control, JSON.stringify(control)).toMatchObject({ ok: true, result: { kind: 'results', items: [{ itemRef: 'hello' }] } });
        const acquire = await cli.execute('action.invoke', {
            action: { pluginId: manifest.id, localId: 'acquire' }, input: { itemRef: 'hello' },
        }, { surface: 'ui' });
        expect(acquire).toMatchObject({ ok: true, result: { kind: 'link',
            url: signedChild ? 'https://static.klipy.com/home.gif' : 'https://static.klipy.com/hello.gif' } });
        const usedPersonalKey = providerRequests.every(path => path.startsWith(`/api/v1/${key}/gifs/`));
        expect(usedPersonalKey).toBe(true);
        expect(providerRequests).toHaveLength(signedChild ? 0 : 2);
        expect(homeMediaRequests).toBe(signedChild ? 2 : 0);
        providerRequests.length = 0;
        homeMediaRequests = 0;
        if (session) {
            runtime = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir, controller: pluginReloadController,
                plugins: [REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN], coldStart: true });
            // Establish the Machine custodian's opposing preference before
            // requester Session admission; switching afterward retires the Session.
            await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => ensureCliActionPolicySettings(custodianCredentials, serverHttpBaseUrl));
            expect(getActiveAccountSettingsSnapshot()?.settings.askBeforeLoadingExternalGifs).toBe(!ask);
            await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => ensureCliActionPolicySettings(credentials, serverHttpBaseUrl));
            const snapshot = getActiveAccountSettingsSnapshot();
            if (!snapshot) throw new Error('Requester policy was not admitted');
            parent = await startRequesterAccountMcpSession({ credentials, snapshot, serverId, homeServerIdentityId, serverHttpBaseUrl,
                accountId, custodianAccountId: 'machine-custodian', machineId: 'shared-machine', installationId: 'shared-installation',
                sessionId: 'requester-gif-session', happyHomeDir, pluginRuntimeRegistryLease: runtime.lease });
            expect(getActiveAccountSettingsSnapshot()?.settings.askBeforeLoadingExternalGifs).toBe(ask);
        }
        let result: unknown;
        if (parent) {
            result = await parent.executeSourceReadAction({ pluginId: manifest.id, localId: 'search' }, { kind: 'gif', query: 'hello' });
        } else if (signedChild) {
            await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => ensureCliActionPolicySettings(credentials, serverHttpBaseUrl));
            const snapshot = getActiveAccountSettingsSnapshot();
            if (!snapshot) throw new Error('Requester policy was not admitted');
            const target = { kind: 'machine' as const, machineId: 'shared-machine' };
            const parentInput = { action: { pluginId: 'com.example.parent', localId: 'read' }, input: {} };
            const child = { action: { pluginId: manifest.id, localId: 'search' }, role: 'actions.execute', input: { kind: 'gif', query: 'hello' } };
            const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-parent-root', binding: {
                serverIdentityId: homeServerIdentityId, accountId, custodianAccountId: 'machine-custodian',
                authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
                machineId: target.machineId, installationId: 'shared-installation', actionId: 'action.invoke', requestId: 'parent-gif',
                requestEnvelopeDigest: 'A'.repeat(43), target,
            } });
            const isCurrent = async () => true;
            const projected = await projectRequesterAccountActionAuthorization({ authorization: signed, serverIdentityId: homeServerIdentityId,
                bootstrap: { credentials, serverHttpBaseUrl, isCurrent, attribution: { serverId, accountId,
                    machineId: target.machineId, installationId: 'shared-installation' } } });
            if (!projected) throw new Error('Requester Account projection was not admitted');
            const admitted = rebindRequesterAccountActionContext(projected, projected, { authorization: projected, credentials,
                serverHttpBaseUrl, isCurrent, savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
                    credentials, snapshot, serverHttpBaseUrl, isCurrent }),
                accountSettingsContext: { ...snapshot, whenRefreshed: null },
                accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
                resolveEncryption: async () => null, refreshAccountSettings: isCurrent, subscribeEnvironmentAccess: () => () => undefined,
                retain: () => async () => undefined, dispose: async () => undefined });
            const machineSigningKey = installationKeyPairFixture().secretKey;
            const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted, serverId,
                serverIdentityId: homeServerIdentityId, serverHttpBaseUrl, target, installationId: 'shared-installation',
                privateKey: machineSigningKey, rootAdmitted: true, isCurrent });
            if (!authorization) throw new Error('Signed requester transport was not admitted');
            const installed = createCliActionExecutor({ token: custodianToken, credentials: custodianCredentials, happyHomeDir,
                sessionId: 'cli-global', mode: 'plain', ctx: null, serverId, serverIdentityId: homeServerIdentityId, serverHttpBaseUrl });
            requireChildPurpose = true;
            // The real issuer wraps the admitted parent's HTTP port. The child
            // must spend its own reviewed KLIPY purpose, not the parent's root.
            const port = createHostReviewedChildPortV1({ actionId: 'action.invoke', input: parentInput,
                context: {
                    surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId,
                    serverId, serverIdentityId: homeServerIdentityId, actionRequestId: authorization.binding.requestId,
                    externalActionTarget: target, externalActionExecutionAuthorization: authorization,
                    signExternalActionApprovalInput: ({ actionId, input, target, requesterConfirmation, sessionTargetsV1 }) =>
                        signExternalActionApprovalInputV1({ authorizationToken: authorization.token, actionId, input, target,
                            requesterConfirmation, sessionTargetsV1, privateKey: machineSigningKey }),
                },
                reviewAdmitted: true, plan: { children: [child] }, execute: (input, context, actionId) => installed.execute(actionId, input, context) });
            result = await port.invoke(child);
        } else {
            const [command] = compileActionCliCommands([{ spec: getActionSpec('action.invoke'),
                binding: { path: ['actions', 'invoke'], visibility: 'canonical' } }]);
            if (!command) throw new Error('Missing compiled Action invocation');
            const output = captureConsoleJsonOutput();
            try {
                // The real compiled CLI path reaches executeCommandRuntime,
                // which chooses the surface and admits the Account invocation.
                await runCompiledActionCliCommand({ command, argv: ['actions', 'invoke', '--json', '--input-json',
                    JSON.stringify({ action: { pluginId: manifest.id, localId: 'search' }, input: { kind: 'gif', query: 'hello' } })],
                    deps: { readCredentialsFn: async () => credentials, hasSessionMcpContextFn: () => false,
                        createExecutorFn: options => createCliActionExecutorFromCredentials({ ...options, happyHomeDir,
                            serverId, serverIdentityId: homeServerIdentityId, serverApiUrl: serverHttpBaseUrl }) } });
                const envelope = output.json<{ ok: boolean; data?: unknown }>();
                result = envelope.ok ? { ok: true, result: envelope.data } : envelope;
            } finally { output.restore(); }
        }
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: ask
            ? { kind: 'refused', code: 'consent_required' }
            : { kind: 'results', items: [{ itemRef: 'hello' }] } });
        expect(providerRequests).toHaveLength(ask || signedChild ? 0 : 1);
        expect(homeMediaRequests).toBe(signedChild ? 1 : 0);
        if (ingress === 'cli' && !ask) {
            providerRequests.length = 0;
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'foreign-request', binding: {
                serverIdentityId: homeServerIdentityId, accountId: 'different-person', custodianAccountId: accountId,
                authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
                machineId: 'shared-machine', installationId: 'shared-installation', actionId: 'action.invoke', requestId: 'foreign-gif',
                requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'shared-machine' },
            } });
            const host = { token, credentials, happyHomeDir, sessionId: 'cli-global', mode: 'plain' as const, ctx: null,
                serverId, serverIdentityId: homeServerIdentityId, serverHttpBaseUrl };
            const { deps } = createCliActionExecutorHarness(host);
            // A signed foreign requester without its admitted private holder
            // cannot fall back to this installed Account's allowed preference.
            expect(await executeAccountPluginAction({ host, deps, actionId: 'action.invoke',
                input: { action: { pluginId: manifest.id, localId: 'search' }, input: { kind: 'gif', query: 'hello' } },
                context: { surface: 'agent', externalActionExecutionAuthorization: authorization } }))
                .toMatchObject({ matched: true, result: { ok: false, errorCode: 'authorityChanged' } });
            expect(providerRequests).toEqual([]);
            expect(homeMediaRequests).toBe(0);
        }
    } finally {
        try { await parent?.stop(); await runtime?.dispose(); }
        finally { env.restore(); reloadConfiguration(); restore(); await app.close(); await rm(happyHomeDir, { recursive: true, force: true }); }
    }
}, 60_000);

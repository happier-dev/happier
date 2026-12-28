import { PluginError } from '@happier-dev/plugin-sdk';
import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { decodeReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_REVIEWED_CHILD_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { invokeHostReviewedChildV1, readHostAdmittedReviewedChildHttpProofV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { KLIPY_MEDIA_SOURCE_PATHS_V1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { expect, it } from 'vitest';
import * as klipy from '../../../../../../../packages/plugins/klipy/src/manifest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import type { PluginInvocationServicesSeed } from './types';
import { bindHomeMedia } from './homeMedia';

const { manifest } = klipy;

// Supplemental transport proof: the bundled ingress still has its own composed test.
it('preserves the real reviewed KLIPY child purpose through Home media HTTP without requester Bearer substitution', async () => {
    const app = fastify();
    const serverHttpBaseUrl = 'http://signed-media-transport.test';
    const accountId = 'media-requester';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const isCurrent = async () => true;
    const requesterAccount = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl, isCurrent,
        snapshot: { source: 'network', settings: AccountSettingsSchema.parse({ askBeforeLoadingExternalGifs: false }),
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(token) } });
    const target = { kind: 'machine' as const, machineId: 'custodian-machine' };
    const parentInput = { action: { pluginId: 'com.example.parent', localId: 'read' }, input: {} };
    const source = manifest.contributes.mediaSource![0]!;
    const action = { pluginId: manifest.id, localId: source.search };
    const effect = formatQualifiedPluginActionId(action);
    const input = { kind: 'gif' as const, query: 'hello' };
    const child = { action, role: 'actions.execute', input };
    const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-media-parent', binding: {
        serverIdentityId: 'requester-home', accountId, custodianAccountId: 'different-machine-custodian',
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        machineId: target.machineId, installationId: 'custodian-installation', actionId: 'action.invoke', requestId: 'media-child',
        requestEnvelopeDigest: 'A'.repeat(43), target,
    } });
    let requireSignedChild = false;
    let requireSignedRoot = false;
    let rootRequests = 0;
    let expectedProof: ReturnType<typeof readHostAdmittedReviewedChildHttpProofV1>;
    let ordinaryRequests = 0;
    let signedRequests = 0;
    type SafeProofFacts = { bearer: boolean; effect: unknown; actionId: string | null; role: string | null;
        signature: boolean; selectedAuthorization: boolean; input: boolean };
    let signedFacts: SafeProofFacts | undefined;
    let rootFacts: SafeProofFacts | undefined;
    let ordinaryAccountMatched = false;
    app.post(KLIPY_MEDIA_SOURCE_PATHS_V1.search, async (request, reply) => {
        // credentialAxios frames signed proofs in the body. Use the same
        // canonical decoder as Home before inspecting its logical request.
        const decoded = decodeExternalActionHttpBodyV1(request.body);
        const headers = { ...request.headers, ...decoded?.headers };
        const encoded = headers[EXTERNAL_ACTION_REVIEWED_CHILD_HEADER];
        const proof = typeof encoded === 'string' ? decodeReviewedActionChildHttpProofV1(encoded) : null;
        const facts: SafeProofFacts = { bearer: headers.authorization !== undefined,
            effect: headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] ?? null, actionId: proof?.actionId ?? null,
            role: proof?.role ?? null, signature: typeof headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] === 'string',
            selectedAuthorization: headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === signed.token,
            input: sameStrictJsonValue(decoded?.body ?? request.body, input) };
        if (requireSignedRoot) {
            rootFacts = facts;
            rootRequests++;
        } else if (!requireSignedChild) {
            ordinaryAccountMatched = headers.authorization === `Bearer ${token}`;
            ordinaryRequests++;
        } else {
            signedRequests++;
            signedFacts = facts;
            if (facts.bearer || facts.effect !== effect || !facts.signature || !facts.selectedAuthorization || !facts.input
                || !proof || !expectedProof || proof.actionId !== expectedProof.actionId
                || proof.role !== expectedProof.role || proof.inputDigest !== expectedProof.inputDigest) {
                return reply.code(401).send({ error: 'wrong_signed_child_purpose' });
            }
        }
        return { kind: 'results', items: [{ itemRef: 'hello', label: 'Hello' }] };
    });
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, settingsVersion: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const seed: PluginInvocationServicesSeed = { plugin: { id: manifest.id, version: manifest.version },
        contribution: { id: source.id, qualifiedId: `${manifest.id}/mediaSource/${source.id}` },
        occurrenceId: 'signed-media-transport', correlationId: 'signed-media-transport', surface: 'agent',
        signal: new AbortController().signal, isOccurrenceCurrent: () => true, requesterAccount,
        sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: '@happier-dev/plugins-klipy' } },
        homeMediaReadFeatures: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
            features: { happierCloud: { builtInContentServices: { enabled: true } } }, capabilities: { mediaSources: { klipyConfigured: true } },
        }) }) };
    let vendorRequests = 0;
    const kits: Awaited<ReturnType<typeof createPluginTestkit>>[] = [];
    const invoke = async (binding: PluginInvocationServicesSeed) => {
        const unused = (): never => { throw new Error('Unexpected plugin secret operation'); };
        const kit = await createPluginTestkit({ manifest, module: klipy, services: {
            homeMedia: bindHomeMedia(binding),
            http: createPluginHttpFixture({ request: async () => { vendorRequests++; throw new Error('Unexpected personal vendor HTTP'); } }),
            secrets: { async get() { throw new PluginError({ code: 'plugin_secret_missing' }); },
                status: unused, set: unused, delete: unused, saveShared: unused, readSavedSecret: unused },
        } });
        kits.push(kit);
        return kit.invokeAction(source.search, input, { surface: 'agent', accountScope: { serverId: 'requester-home', accountId } });
    };
    try {
        const requester = await projectRequesterAccountActionAuthorization({ authorization: signed, serverIdentityId: 'requester-home',
            bootstrap: { credentials, serverHttpBaseUrl, isCurrent, attribution: { serverId: 'requester-home', accountId,
                machineId: target.machineId, installationId: signed.binding.installationId } } });
        if (!requester) throw new Error('Requester Account transport was not admitted');
        const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: requester, target,
            serverId: 'requester-home', serverIdentityId: 'requester-home', serverHttpBaseUrl,
            installationId: signed.binding.installationId, privateKey: nacl.sign.keyPair().secretKey, rootAdmitted: true, isCurrent });
        if (!authorization) throw new Error('Signed requester HTTP transport was not admitted');
        const ordinary = await invoke(seed);
        expect(ordinary, JSON.stringify(ordinary)).toMatchObject({ kind: 'results', items: [{ itemRef: 'hello' }] });
        expect(ordinaryRequests).toBe(1);
        expect(ordinaryAccountMatched).toBe(true);
        const externalActionContext: NonNullable<PluginInvocationServicesSeed['externalActionContext']> = {
            authority: 'account_automation', serverId: 'requester-home', serverIdentityId: 'requester-home',
            actionRequestId: signed.binding.requestId, externalActionExecutionAuthorization: authorization, externalActionTarget: target,
        };
        // A root with an auth-less approval context still uses its existing
        // selected external transport. The child below retains its own issuer context.
        requireSignedRoot = true;
        const root = await invoke({ ...seed, approvalContext: { surface: 'agent' }, externalActionContext });
        expect(root, JSON.stringify(root)).toMatchObject({ kind: 'results', items: [{ itemRef: 'hello' }] });
        expect(rootRequests).toBe(1);
        expect(rootFacts, JSON.stringify(rootFacts)).toEqual({ bearer: false, effect: signed.binding.actionId,
            actionId: null, role: null, signature: true, selectedAuthorization: true, input: true });
        requireSignedRoot = false;
        requireSignedChild = true;
        const result = await invokeHostReviewedChildV1({ parent: { actionId: 'action.invoke', input: parentInput }, child,
            context: { surface: 'agent', runtimeAccountId: accountId, externalActionTarget: target, externalActionExecutionAuthorization: authorization },
            reviewAdmitted: true, async execute(_input, context) {
                expectedProof = readHostAdmittedReviewedChildHttpProofV1(context);
                expect(expectedProof).toMatchObject({ actionId: effect, role: child.role });
                return { ok: true, result: await invoke({ ...seed, approvalContext: context, externalActionContext }) };
            } }).catch((error: unknown) => ({ ok: false, errorCode: error instanceof Error && 'code' in error ? error.code : 'untyped_failure' }));
        expect(signedRequests).toBe(1);
        expect(signedFacts, JSON.stringify(signedFacts)).toEqual({ bearer: false, effect, actionId: effect, role: child.role, signature: true,
            selectedAuthorization: true, input: true });
        expect(result).toMatchObject({ ok: true, result: { kind: 'results', items: [{ itemRef: 'hello' }] } });
        expect(signedRequests).toBe(1);
        expect(ordinaryRequests).toBe(1);
        expect(vendorRequests).toBe(0);
    } finally { for (const kit of kits) await kit.dispose(); restore(); await app.close(); }
});

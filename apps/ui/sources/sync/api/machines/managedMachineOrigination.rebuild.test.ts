import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignInForTests, createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { describe, expect, it, onTestFinished } from 'vitest';

import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachineActionInputSchemasV1, ManagedRebuildInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema, ExternalActionRequestEnvelopeV1Schema,
    ExternalActionResponseEnvelopeV1Schema, EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_REVIEWED_CHILD_HEADER,
    projectExternalActionDeploymentPreparationEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openExternalActionInvocationTransportKeyV1, openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertServerProfile, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serializeRequesterAccountCredentials } from '@/sync/ops/actions/requesterSessionSpawnPreparation';

installApprovalCommonModuleMocks();
// Install the shared presentation boundaries before loading the real Account transport.
const { executeManagedMachineNativeAction, isManagedMachineRetainedControlAction } = await import('./managedMachineOrigination');

it.each([
    ['machines.managed.power.set', { when: 'now' }, true],
    ['machines.managed.power.set', { when: 'after-idle' }, true],
    ['machines.managed.delete', { when: 'now' }, true],
    ['machines.managed.delete', { when: 'after-idle' }, true],
    ['machines.managed.inspect', {}, true],
    ['machines.managed.bootstrap.retry', {}, true],
    ['machines.managed.controller.update', {}, false],
] as const)('classifies UI retained invocation %s %j before selecting a controller', (actionId, input, retained) => {
    expect(isManagedMachineRetainedControlAction(actionId, input)).toBe(retained);
});

describe('managed Machine rebuild origination', () => {
    it.each((['machines.managed.rebuild', 'machines.managed.controller.update'] as const).flatMap(actionId =>
        (['plain', 'e2ee'] as const).map(accountMode => ({ accountMode, actionId }))))(
        'keeps foreign native requester custody private through exact installation sealing ($actionId, $accountMode)', async ({ accountMode, actionId }) => {
        const moving = actionId === 'machines.managed.controller.update';
        const homeId = `srv_foreign_${moving ? 'move' : 'rebuild'}_${accountMode}`;
        const serverUrl = `https://foreign-${moving ? 'move' : 'rebuild'}-${accountMode}.example.test`;
        const accountId = 'bob';
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64')}.signature`;
        await upsertServerProfile({ serverUrl, name: 'Requester Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        const credentials = accountMode === 'e2ee' ? { token, secret: encodeBase64(new Uint8Array(32).fill(29), 'base64url') } : { token };
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, credentials)).toBe(true);
        const encryption = accountMode === 'e2ee' ? await createEncryptionFromAuthCredentials(credentials) : undefined;
        // Only Bob's public key travels, so Alice's Machine can seal his Ask to it.
        const ownAccountXWingPublicKey = await encryption?.readOwnAccountXWingPublicKey();
        if (encryption && !ownAccountXWingPublicKey) throw new Error('Expected Bob\'s own Account X-Wing key');
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
        const selectedController = { machineId: moving ? 'alice-destination' : 'alice-controller',
            installationId: moving ? 'alice-destination-installation' : 'alice-installation' };
        const input = moving ? { homeId, managedId: 'alice-child', expectedIntentRevision: 4,
            controller: selectedController, reviewedPendingEffects: true as const }
            : ManagedRebuildInputV1Schema.parse({ homeId, managedMachineId: 'alice-child', kind: 'rebuild',
                expectedRevision: 4, reviewedEffectDigest: 'a'.repeat(64) });
        const machine = ManagedMachineV1Schema.parse({ id: 'alice-child', homeId, custodianAccountId: 'alice',
            controller: { machineId: 'alice-controller', installationId: 'alice-installation' },
            launch: { provider: { pluginId: 'acme.devcontainer', localId: 'child' }, schemaVersion: 1, name: 'Child', choices: {} },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 4,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            resource: { contributionRef: { pluginId: 'acme.devcontainer', localId: 'child' }, schemaVersion: 1, value: {} } });
        const approval = { kind: 'approval_request_created' as const, artifactId: 'bob-native-ask', actionId };
        const binding = { serverIdentityId: homeId, accountId, authentication: { kind: 'account' as const, tokenEpoch: 1 },
            actionId, requestId: 'bob-original-rebuild',
            target: { kind: 'machine' as const, machineId: selectedController.machineId } };
        const effects: unknown[] = [];
        // A throw inside this Home boundary reaches the caller only as outcome_unknown; keep its cause.
        const boundaryFailures: string[] = [];
        let mintedEnvelope: unknown;
        setRuntimeFetch(async (url, init) => { try { return await answerHome(url, init); } catch (error) {
            boundaryFailures.push(`${new URL(String(url)).pathname}: ${error instanceof Error ? error.message : String(error)}`); throw error;
        } });
        async function answerHome(url: Parameters<typeof fetch>[0], init: RequestInit | undefined) {
            const path = new URL(String(url)).pathname;
            expect(new URL(String(url)).origin).toBe(serverUrl);
            // Home features are a public read, made before any Account credential is attached.
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
            // The captured Account's mode read uses the real reachability owner first.
            if (path === '/v1/auth/ping') return Response.json({});
            // The person's saved Action policy travels with the one-request key.
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            if (path === '/v1/machines/managed/actions/get') return Response.json(machine);
            // The Action Machine is read by id through the Machine rows reader (a532f4a1e0).
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, id => (
                id === selectedController.machineId ? { ...createPlainMachineRowFixture({ id, accountId: 'alice' }),
                installationId: selectedController.installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') } : null));
            const otherComputerSignIn = answerOtherComputerSignInForTests(url, init, accountId);
            if (otherComputerSignIn) return otherComputerSignIn;
            if (path === `/v1/actions/${actionId}/execution-authorization`) {
                const request = body as Readonly<{ envelope: unknown; machineId: string }>;
                const envelope = ExternalActionRequestEnvelopeSchema.parse(request.envelope);
                expect(request.machineId).toBe(selectedController.machineId);
                mintedEnvelope = envelope;
                return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-root', installationRecipient: installationRecipientAnswerFixture(installation, selectedController.installationId), binding: {
                    accountId, authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: homeId,
                    machineId: selectedController.machineId, installationId: selectedController.installationId,
                    custodianAccountId: 'alice', accountEncryptionMode: accountMode, actionId: approval.actionId,
                    requestId: envelope.requestId, target: envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                } }));
            }
            expect(path).toBe(`/v1/actions/${actionId}`);
            expect(body).toMatchObject({ v: 1, machineId: selectedController.machineId, envelope: mintedEnvelope,
                executionAuthorization: { token: 'home-signed-root', requesterAccountContext: { kind: 'installation_sealed_v1', installationId: selectedController.installationId } } });
            expect(JSON.stringify(body)).not.toContain(token);
            expect(JSON.stringify(body)).not.toContain('sessionId');
            const carried = body as Readonly<{ executionAuthorization: unknown; envelope: unknown }>;
            expect(openExternalActionRequesterAccountContextV1({ authorization: carried.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId: selectedController.machineId,
                installationId: selectedController.installationId, serverIdentityId: homeId,
                installationXWing: installationXWingFixture(installation.secretKey) })).toEqual(serializeRequesterAccountCredentials(
                { token: createOtherComputerSignInTokenForTests(accountId, selectedController.machineId) }, ownAccountXWingPublicKey));
            effects.push(body);
            const envelope = ExternalActionRequestEnvelopeSchema.parse(carried.envelope);
            const material = openExternalActionInvocationTransportKeyV1({ authorization: ExternalActionExecutionAuthorizationV1Schema.parse(carried.executionAuthorization),
                machineId: selectedController.machineId, installationId: selectedController.installationId, serverIdentityId: homeId,
                installationXWing: installationXWingFixture(installation.secretKey) });
            expect(Boolean(material)).toBe(envelope.v === 2);
            if (envelope.v === 2 && material) expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                envelope, binding, material })?.input).toEqual(input);
            if (envelope.v === 2 && material) return Response.json(prepareExternalActionResponseV2({ binding, request: envelope,
                material, randomBytes: getRandomBytes, executedMachineId: selectedController.machineId,
                execution: { ok: true, result: approval } }).response);
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: approval.actionId,
                requestId: 'bob-original-rebuild', execution: { ok: true, result: approval } }));
        }
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        const result = await executeManagedMachineNativeAction({ account, actionId, input,
            context: { surface: 'ui', authority: 'present_user', actionRequestId: 'bob-original-rebuild' } });
        expect(boundaryFailures).toEqual([]);
        expect(result).toEqual({ ok: true, result: approval });
        expect(effects).toHaveLength(1);
    });

    it.each([{ actionId: 'machines.managed.rebuild', revoked: false }, { actionId: 'machines.setup.apply', revoked: false },
        { actionId: 'machines.setup.apply', revoked: true }] as const)(
        'routes only the current reviewed exact machine ($actionId, revoked=$revoked)', async ({ actionId, revoked }) => {
        const applyingEnvironment = actionId === 'machines.setup.apply';
        const homeId = applyingEnvironment ? `srv_environment_origination_home_${revoked}` : 'srv_rebuild_origination_home';
        const serverUrl = applyingEnvironment ? `https://environment-origination-${revoked}.example.test` : 'https://rebuild-origination.example.test';
        const accountId = 'rebuild-owner';
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64')}.signature`;
        await upsertServerProfile({ serverUrl, name: 'Rebuild Home' });
        const profile = await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(profile).not.toBeNull();
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token })).toBe(true);
        const rebuildInput = ManagedRebuildInputV1Schema.parse({ homeId, managedMachineId: 'retained-child', kind: 'rebuild',
            expectedRevision: 4, reviewedEffectDigest: 'a'.repeat(64) });
        const input = applyingEnvironment ? { homeId, machineId: 'ordinary-child',
            targets: [{ homeId, machineId: 'ordinary-child', desiredRevision: 0,
                sources: [{ kind: 'direct', setup: {} }], recipePlans: [], exclusions: [] }] } : rebuildInput;
        const machine = ManagedMachineV1Schema.parse({ id: rebuildInput.managedMachineId, homeId, custodianAccountId: accountId,
            controller: { machineId: 'physical-controller', installationId: 'physical-installation' },
            launch: { provider: { pluginId: 'acme.devcontainer', localId: 'child' }, schemaVersion: 1,
                name: 'Child', choices: {} }, allocation: 'bound', creationState: 'active',
            desired: 'start', desiredWhen: 'now', intentRevision: rebuildInput.expectedRevision,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, enrolledMachineId: 'ordinary-child',
            resource: { contributionRef: { pluginId: 'acme.devcontainer', localId: 'child' }, schemaVersion: 1, value: {} },
        });
        const nativeController = machine.controller;
        if (!nativeController) throw new Error('The native fixture requires its installed controller.');
        const approval = { kind: 'approval_request_created' as const, artifactId: 'rebuild-approval', actionId };
        // Only Home HTTP is substituted. Scope, credential storage, token parsing,
        // row validation, target selection and public envelope owners remain real.
        setRuntimeFetch(async (url, init) => {
            const parsedUrl = new URL(String(url));
            expect(parsedUrl.origin).toBe(serverUrl);
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
            if (parsedUrl.pathname === '/v1/auth/ping') return Response.json({});
            if (parsedUrl.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (parsedUrl.pathname === '/v1/machines/managed/actions/get') {
                expect(applyingEnvironment).toBe(false);
                expect(body).toEqual({ homeId, managedId: rebuildInput.managedMachineId });
                return new Response(JSON.stringify(machine), { status: 200 });
            }
            if (parsedUrl.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, id => (
                id === 'ordinary-child' ? { ...createPlainMachineRowFixture({ id, accountId }),
                installationId: 'joined-installation', revokedAt: revoked ? 5 : null } : null));
            if (parsedUrl.pathname === `/v1/actions/${actionId}`) {
                expect(revoked).toBe(false);
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
                expect(envelope.target).toEqual({ kind: 'machine', machineId: applyingEnvironment ? 'ordinary-child' : nativeController.machineId });
                expect(envelope.input).toEqual(input);
                return new Response(JSON.stringify(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1,
                    actionId: approval.actionId, requestId: envelope.requestId, execution: { ok: true, result: approval } })), { status: 200 });
            }
            throw new Error(`Unexpected rebuild Home request: ${parsedUrl.pathname}`);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        const result = await executeManagedMachineNativeAction({ account, actionId, input,
            context: { surface: 'ui', authority: 'present_user', actionRequestId: 'reviewed-rebuild-invocation' } });
        // A refusal before dispatch says so (the transport's pre-effect admission owner).
        // The refusal also carries a private symbol for the transport; its public fields are compared.
        expect(Object.fromEntries(Object.entries(result))).toEqual(revoked ? { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable', effectAttempted: false }
            : { ok: true, result: approval });
    });
});

it.each(['admitted', 'voice-admitted', 'unreviewed', 'authored'] as const)(
    'carries ordinary Machine confirmation only for an admitted exact host child (%s)', async mode => {
        const homeId = `srv_reviewed_setup_${mode}`;
        const serverUrl = `https://reviewed-setup-${mode}.example.test`;
        const accountId = 'template-author';
        const machineId = 'author-machine';
        const requestId = `reviewed-setup-${mode}`;
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64')}.signature`;
        await upsertServerProfile({ serverUrl, name: 'Template Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token })).toBe(true);
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
        const input = ManagedMachineActionInputSchemasV1['machines.setup.apply'].parse({ homeId, machineId,
            targets: [{ homeId, machineId, desiredRevision: 0,
                sources: [{ kind: 'direct', setup: {} }], recipePlans: [], exclusions: [] }] });
        const parent = { actionId: 'template.updates.apply' as const, input: { requestKey: 'reviewed-software' } };
        const context: ActionExecutorContext = { surface: mode === 'voice-admitted' ? 'voice' : 'ui',
            authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: homeId, serverIdentityId: homeId, runtimeAccountId: accountId, actionRequestId: requestId,
            ...(mode === 'admitted' || mode === 'voice-admitted'
                ? { externalActionTarget: { kind: 'session' as const, sessionId: 'reviewed-template-session' } } : {}),
            // The parent's marker must never be mistaken for a child confirmation.
            presentUserConfirmation: { actionId: parent.actionId },
            ...(mode === 'authored' ? { hostReviewedChild: { parent,
                invoke: async () => { throw new Error('An authored parent marker carries no child invocation'); } } } : {}) };
        const receipt = { operationId: 'setup-operation' };
        const pending = { kind: 'approval_request_created' as const, artifactId: 'setup-card', actionId: 'machines.setup.apply' as const };
        let invocationConfirmation: unknown;
        let executions = 0;
        const requestPaths: string[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            requestPaths.push(path);
            const headers = new Headers(init?.headers);
            expect(headers.get('Authorization')).toBe(`Bearer ${token}`);
            expect(headers.get(EXTERNAL_ACTION_EFFECT_ACTION_HEADER)).toBeNull();
            expect(headers.get(EXTERNAL_ACTION_REVIEWED_CHILD_HEADER)).toBeNull();
            if (path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machineId
                ? { ...createPlainMachineRowFixture({ id, accountId }), installationId: 'author-installation',
                    installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') } : null);
            if (path === '/v1/actions/machines.setup.apply/execution-authorization') {
                const body = JSON.parse(String(init?.body));
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body.envelope);
                return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-ordinary-account',
                    installationRecipient: installationRecipientAnswerFixture(installation, 'author-installation'), binding: { serverIdentityId: homeId, accountId, authentication: { kind: 'account', tokenEpoch: 1 },
                        actionId: 'machines.setup.apply', requestId, target: { kind: 'machine', machineId },
                        machineId, installationId: 'author-installation', custodianAccountId: accountId,
                        deploymentPreparationAdmission: projectExternalActionDeploymentPreparationEnvelopeAdmissionV1({
                            actionId: 'machines.setup.apply', envelope,
                        }),
                        accountEncryptionMode: 'plain', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } }));
            }
            expect(path).toBe('/v1/actions/machines.setup.apply');
            executions++;
            const body = JSON.parse(String(init?.body));
            const opened = openExternalActionRequesterAccountContextV1({ authorization: body.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId, installationId: 'author-installation',
                serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true });
            invocationConfirmation = opened?.invocation?.presentUserConfirmation;
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body.envelope ?? body);
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1,
                actionId: 'machines.setup.apply', requestId: envelope.requestId,
                execution: { ok: true, result: invocationConfirmation ? receipt : pending } }));
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        expect(account.credentialAuthorityKind).toBe('account');
        const execute = (childContext: ActionExecutorContext) => executeManagedMachineNativeAction({
            account, actionId: 'machines.setup.apply', input, context: childContext });
        const result = mode === 'authored' ? await execute(context) : await invokeHostReviewedChildV1({
            parent, context, child: { action: 'machines.setup.apply', role: 'template_setup_apply', input: normalizeStrictJsonValue(input) },
            ...(mode === 'admitted' || mode === 'voice-admitted'
                ? { admittedReview: { action: 'machines.setup.apply', role: 'template_setup_apply', surface: context.surface! } } : {}),
            execute: async (_input, childContext) => await execute(childContext),
        });
        expect(executions, JSON.stringify({ result, requestPaths })).toBe(1);
        if (mode === 'admitted' || mode === 'voice-admitted') {
            expect(result).toEqual({ ok: true, result: receipt });
            expect(invocationConfirmation).toMatchObject({ actionId: 'machines.setup.apply', accountId, requestId,
                target: { kind: 'machine', machineId } });
        } else {
            expect(result).toEqual({ ok: true, result: pending });
            expect(invocationConfirmation).toBeUndefined();
        }
    });

it.each(['ui', 'voice'] as const)(
    'replays %s software preparation through the captured Account while keeping Apply closed', async surface => {
        const homeId = `srv_replayed_setup_${surface}`;
        const serverUrl = `https://replayed-setup-${surface}.example.test`;
        const machineId = 'reviewed-machine';
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'reviewer', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64')}.signature`;
        await upsertServerProfile({ serverUrl, name: 'Reviewed Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token })).toBe(true);
        const requests: string[] = [];
        const plan = { desiredRevision: 0, exclusions: [], support: [], sources: [{ kind: 'direct', setup: {} }] };
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            if (path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machineId
                ? createPlainMachineRowFixture({ id, accountId: 'reviewer' }) : null);
            expect(path).toBe('/v1/actions/machines.setup.plan');
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
            requests.push(path);
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1,
                actionId: 'machines.setup.plan', requestId: envelope.requestId,
                execution: { ok: true, result: plan } }));
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        const context: ActionExecutorContext = { surface, authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: homeId, serverIdentityId: homeId, runtimeAccountId: 'reviewer',
            actionRequestId: 'approved-template-replay', bypassApprovals: true };
        expect(await executeManagedMachineNativeAction({ account, actionId: 'machines.setup.plan',
            input: { homeId, machineId }, context })).toEqual({ ok: true, result: plan });
        expect(await executeManagedMachineNativeAction({ account, actionId: 'machines.setup.apply',
            input: { homeId, machineId, targets: [] }, context })).toEqual({
                ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' });
        expect(requests).toEqual(['/v1/actions/machines.setup.plan']);
    });

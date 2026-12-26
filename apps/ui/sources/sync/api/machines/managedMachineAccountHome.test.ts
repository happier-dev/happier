import { installationRecipientAnswerFixture, installationXWingFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { describe, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import { ManagedAcquireInputV1Schema, ManagedAdmissionOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineV1Schema, ManagedMachineFullV1Schema, ManagedOpaquePresetMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createManagedMachinePresetResizeOverrideV1, openManagedMachinePresetRecipientProjectionWithDataKeyV1, projectManagedMachinePresetForRecipientV1,
    sealManagedMachinePresetContentV1, withManagedMachinePresetRecipientDataKeyV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { AcquireResultV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { prepareManagedOpaquePresetAcquireV1 } from '@happier-dev/cli-common/machines/managed';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { MachineProvisionerContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { admitUiManagedAccountHome, createUiManagedAccountHome } from './managedMachineAccountHome';

// Load the Account transport with the suite so source transformation time is outside the action assertions.
await import('../externalActionAccountTransport');

const launch = {
    provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1,
    name: 'private preset launch', choices: { image: 'linux' },
};
const enrollmentIdentity = { kind: 'guestProcess' as const, role: 'sandbox' as const };
const machine = ManagedMachineFullV1Schema.parse({
    id: 'managed', homeId: 'home', custodianAccountId: 'account', enrollmentAccountId: 'account', launch,
    allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
});
const provisioner = MachineProvisionerContributionV1Schema.parse({
    id: 'lima', title: 'Lima', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
    enrollmentRole: 'sandbox', launchSchema: { type: 'object', properties: {}, additionalProperties: false },
    resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], prerequisites: [],
    billing: { location: 'cloud', stoppedBilling: 'billed' }, retention: { supportedIntents: ['delete'] },
    actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
});
const presetInput = ManagedAcquireInputV1Schema.parse({
    selection: { kind: 'preset', homeId: 'home', id: 'preset', revision: 7 },
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    presetContentOverride: { content: { t: 'plain', v: { v: 1, name: 'private override', launch, enrollmentIdentity } } },
});
if (presetInput.selection.kind !== 'preset' || !('presetContentOverride' in presetInput)
    || presetInput.presetContentOverride === undefined) throw new Error('Expected a preset acquire input with its override');
const presetContentOverride = presetInput.presetContentOverride;

function accountResponding(body: unknown): Pick<LazyActionAccountContext, 'request'> {
    return { request: async () => Response.json(body) };
}

describe('Account managed admission boundary', () => {
    it('reseals a private native report through the rotated recipient without a classical Account key', async () => {
        const { hydrateUiManagedOpaquePreset } = await import('./managedMachineAccountAcquire');
        const accountId = machine.custodianAccountId;
        const presetId = 'preset';
        // The active writer seals only to a signed current recipient; this Account has no classical key at the Home.
        const recoverySecret = new Uint8Array(32).fill(71);
        const signed = await makeSignedAccountResourceRecipient({ homeId: 'srv_managed_home', accountId, recoverySecret });
        const recipient = await createXWingDraft11Recipient(signed.xWingSeed);
        const kem = await loadXWingDraft11();
        const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
        const classicalPublicKey = deriveBoxPublicKeyFromSeed(recoverySecret);
        const { content, recipients } = await sealManagedMachinePresetContentV1({
            mode: 'e2ee', presetId, randomBytes, homeId: 'srv_managed_home', actor: null,
            content: { v: 1, name: 'Private preset', launch },
            recipientCensus: [{ account: { kind: 'account', accountId, name: 'Owner', firstName: 'Owner',
                lastName: null, username: null, avatarUrl: null },
            readiness: { status: 'available', contentPublicKey: encodeBase64(classicalPublicKey),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(classicalPublicKey) }, envelopeStatus: 'missing',
            ...signed.projection }],
        });
        const openCurrentDataKey = async (envelope: string) => openEncryptedDataKeyEnvelopeV1({
            envelope: decodeBase64(envelope), recipient, kem, purpose: 'machine-preset',
        });
        const open = (stored: unknown) => openManagedMachinePresetRecipientProjectionWithDataKeyV1({
            presetId, projection: projectManagedMachinePresetForRecipientV1({ content: stored, recipients, recipientAccountId: accountId }),
            openDataKey: openCurrentDataKey,
        });
        await expect(open(content)).resolves.toMatchObject({ launch });
        const { launch: _privateLaunch, ...structural } = machine;
        const opaque = ManagedOpaquePresetMachineV1Schema.parse({ ...structural,
            preset: { id: presetId, revision: 7, contentEncryptionMode: 'e2ee' } });
        const account: Pick<LazyActionAccountContext, 'accountId' | 'assertCurrent'> = { accountId, assertCurrent: () => {} };
        const hydration = await hydrateUiManagedOpaquePreset({
            account: account as LazyActionAccountContext,
            carrier: { machine: opaque, presetContent: { content, recipients } },
            preparation: {
                custody: { mode: 'e2ee', accountId, open: ({ projection }) =>
                    openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, projection, openDataKey: openCurrentDataKey }),
                openDataKey: openCurrentDataKey, openCurrentDataKey,
                readXWingPublicKey: async () => recipient.publicKey,
                sealOwnDataKey: async () => { throw new Error('Unexpected self-seal in rotated recipient fixture'); },
                withAccountKey: () => null, dispose: () => {} },
                provisioner, open,
                prepare: async () => {
                    const prepared = await prepareManagedOpaquePresetAcquireV1({ content, provisioner, open });
                    if (!prepared) throw new Error('Expected the current recipient to open the admitted snapshot');
                    return prepared;
                },
            },
        });
        try {
            const result = AcquireResultV1Schema.parse({ kind: 'pending', nativeOperationRef: { contributionRef: launch.provider, schemaVersion: 1,
                value: { privateOperation: 'provider-operation' } } });
            const report = await hydration.normalizer.prepareHomeRequest?.('report', {
                homeId: opaque.homeId, managedId: opaque.id, expectedIntentRevision: opaque.intentRevision, requestId: 'request', result,
            });
            expect(report).toMatchObject({ result: { kind: 'pending' }, presetContent: { t: 'encrypted' } });
            expect(JSON.stringify(report)).not.toContain('provider-operation');
            if (!report || typeof report !== 'object' || !('presetContent' in report)) throw new Error('Expected the sealed report');
            await expect(open(report.presetContent)).resolves.toMatchObject({ nativeResult: result });
            const projection = projectManagedMachinePresetForRecipientV1({ content: report.presetContent, recipients, recipientAccountId: accountId });
            const size = { cpuCores: 4, memoryBytes: 8_589_934_592 };
            const resize = await withManagedMachinePresetRecipientDataKeyV1({ projection, openDataKey: openCurrentDataKey },
                dataKey => createManagedMachinePresetResizeOverrideV1({ presetId, mode: 'e2ee', projection, size, dataKey, randomBytes }));
            await expect(hydration.prepareResize(resize)).resolves.toMatchObject({ size });
        } finally {
            hydration.dispose();
            recipient.secretKey.fill(0);
        }
    });

    it('refuses a schema-valid one-off downgrade for a signed preset selection', async () => {
        const fullWire = {
            machine: {
                id: 'managed', homeId: 'home', custodianAccountId: 'account', enrollmentAccountId: 'account',
                launch,
                allocation: 'unsubmitted' as const, creationState: 'active' as const,
                desired: 'start' as const, desiredWhen: 'now' as const, intentRevision: 0,
                retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false,
            },
            replayed: false,
        };
        // A Home cannot replace the signed preset with a schema-valid one-off
        // row: the Account client must only accept the opaque exact snapshot.
        expect(ManagedAdmissionOutputV1Schema.parse(fullWire)).toEqual(fullWire);

        await expect(admitUiManagedAccountHome({
            account: accountResponding(fullWire), requestId: 'request',
        }, presetInput, 'a'.repeat(43))).rejects.toMatchObject({ code: 'managed_response_invalid' });
    });

    it.each([
        ['insufficient_credits', 'session.startFailure.cause.insufficient_credits'],
        ['provider_unavailable', 'session.startFailure.cause.provider_unavailable'],
        ['spend_limit_reached', 'session.startFailure.cause.spend_limit_reached'],
        ['acquisition_disabled', 'session.startFailure.cause.acquisition_disabled'],
    ] as const)('says why the Home starts no computer: %s', async (code, sentence) => {
        const refused = await admitUiManagedAccountHome({
            account: { request: async () => Response.json({ code }, { status: 409 }) }, requestId: 'request',
        }, presetInput, 'a'.repeat(43)).catch((error: unknown) => error);
        expect(resolveActionExecutionErrorMessage(refused, 'fallback')).toBe(t(sentence));
    });

    it('refuses an opaque snapshot whose revision differs from the signed selection', async () => {
        const wrongRevision = {
            machine: {
                id: 'managed', homeId: 'home', custodianAccountId: 'account', enrollmentAccountId: 'account',
                preset: { id: 'preset', revision: 8, contentEncryptionMode: 'plain' as const },
                allocation: 'unsubmitted' as const, creationState: 'active' as const,
                desired: 'start' as const, desiredWhen: 'now' as const, intentRevision: 0,
                retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false,
            },
            presetContent: { content: presetContentOverride.content, recipients: [] },
            replayed: false,
        };
        expect(ManagedAdmissionOutputV1Schema.parse(wrongRevision)).toEqual(wrongRevision);

        await expect(admitUiManagedAccountHome({
            account: accountResponding(wrongRevision), requestId: 'request',
        }, presetInput, 'a'.repeat(43))).rejects.toMatchObject({ code: 'managed_response_invalid' });
    });

    it('refuses a submitted opaque row when its local opener is absent', async () => {
        const { launch: _launch, ...structural } = machine;
        const opaque = ManagedMachineV1Schema.parse({ ...structural,
            preset: { id: 'preset', revision: 7, contentEncryptionMode: 'plain' } });
        const { home } = createUiManagedAccountHome({
            account: accountResponding({ machine: opaque, submitted: false }) as LazyActionAccountContext,
            requestId: 'request', provisioner,
        });

        await expect(home.submit(machine)).rejects.toMatchObject({ code: 'content_unavailable' });
    });

    it('fails closed when the local opaque normalizer refuses a submitted or structural row', async () => {
        const normalizer = { normalize: () => null, structural: () => null };
        const { home, structural } = createUiManagedAccountHome({
            account: accountResponding({ machine, submitted: false }) as LazyActionAccountContext,
            requestId: 'request', provisioner, normalizer,
        });

        await expect(home.submit(machine)).rejects.toMatchObject({ code: 'content_unavailable' });
        expect(() => structural(machine)).toThrow(expect.objectContaining({ code: 'content_unavailable' }));
    });
});


it.each([enrollmentIdentity, { kind: 'existingUser' as const, role: 'adopted' as const }])('returns an enrolled guest without a follow-up effect when there is no Agent start', async identity => {
    const { completeUiManagedAccountGuest } = await import('./managedMachineAccountGuest');
    const enrolled = { ...machine, enrollmentIdentity: identity, enrolledMachineId: 'joined' };
    await expect(completeUiManagedAccountGuest({
        account: accountResponding({ machine: enrolled, requestId: 'creation' }) as LazyActionAccountContext,
        input: {}, machine: enrolled, requestId: 'creation', context: { surface: 'ui' },
    })).resolves.toEqual(enrolled);
});

it.each([false, true])('uses the original admitted continuation to configure a dedicated guest (Retry = %s)', async resumeCreation => {
    const { completeUiManagedAccountGuest } = await import('./managedMachineAccountGuest');
    const enrolled = ManagedMachineFullV1Schema.parse({ ...machine, enrolledMachineId: 'joined', enrollmentIdentity: {
        kind: 'dedicatedDaemonUser', role: 'server', username: 'happier', serviceMode: 'user', adminAccessAtCreation: 'preauthorized',
    } });
    const installationId = 'installed-guest';
    const installationKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9)).publicKey;
    const enrollmentInstallation = { machineId: 'joined', ...installationRecipientAnswerFixture({ publicKey: installationKey }, installationId) };
    const continuation = { managedId: enrolled.id, creationRequestId: 'original-creation', expectedIntentRevision: enrolled.intentRevision };
    const policies: string[] = [];
    const request: LazyActionAccountContext['request'] = async (path, init) => {
        if (path.endsWith('/controller/context')) {
            expect(JSON.parse(String(init?.body))).toEqual({ homeId: enrolled.homeId, managedId: enrolled.id,
                expectedIntentRevision: enrolled.intentRevision, requestId: 'original-creation', includeEnrollmentInstallation: true });
            return Response.json({ machine: enrolled, requestId: 'original-creation', enrollmentInstallation });
        }
        const [, actionId, mint] = /^\/v1\/actions\/([^/]+)(\/execution-authorization)?$/u.exec(path) ?? [];
        const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
        expect(body.envelope).toMatchObject({ v: 1, requestId: 'original-creation', target: { kind: 'machine', machineId: 'joined' } });
        if (mint) {
            expect(body.managedContinuation).toEqual(continuation);
            return Response.json({ v: 1, token: 'guest-creation-proof', installationRecipient: installationRecipientAnswerFixture({ publicKey: installationKey }, installationId), binding: { actionId, requestId: body.envelope.requestId,
                serverIdentityId: enrolled.homeId, accountId: enrolled.custodianAccountId,
                authentication: { kind: 'account', tokenEpoch: 0 }, target: body.envelope.target,
                machineId: 'joined', installationId, custodianAccountId: enrolled.custodianAccountId, accountEncryptionMode: 'plain',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope),
                managedContinuation: { ...continuation, acquireRequestEnvelopeDigest: 'a'.repeat(43) },
            } });
        }
        expect(body.executionAuthorization?.binding.managedContinuation).toMatchObject(continuation);
        if (!actionId || body.envelope.v !== 1) throw new Error('Expected the plain guest policy action');
        policies.push(actionId);
        expect(body.envelope.input).toMatchObject({ serverId: enrolled.homeId, machineId: 'joined' });
        const adminAccess = { version: 1, mode: 'preauthorized' };
        if (actionId === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1) {
            expect(body.envelope.input).toMatchObject({ adminAccess, expectedAdminAccess: { version: 1, mode: 'none' },
                comparison: resumeCreation ? 'initial' : 'field' });
        } else {
            expect(body.envelope.input).toMatchObject({ enabled: true, memberProvisioning: 'linuxUsersV1' });
        }
        const result = actionId === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1
            ? { status: 'applied', policy: adminAccess, metadataVersion: 1 }
            : actionId.endsWith('.preview')
                ? { kind: 'ready', metadataVersion: 1, policy: { enabled: false }, status: { kind: 'disabled' },
                    plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: false, planDigest: 'review' } }
                : { kind: 'accepted', operationId: 'isolation', metadataVersion: 2, status: { kind: 'disabled' } };
        return Response.json({ v: 1, actionId, requestId: body.envelope.requestId, execution: { ok: true, result } });
    };
    const account: Pick<LazyActionAccountContext, 'accountId' | 'serverIdentityId' | 'credentialAuthorityKind' | 'credentials'
        | 'assertCurrent' | 'resolveAccountMode' | 'resolveAccountEncryption' | 'request' | 'requestEffectReceipt'> = {
        accountId: enrolled.custodianAccountId, serverIdentityId: enrolled.homeId, credentialAuthorityKind: 'account',
        credentials: { token: createAccountTokenForTests(enrolled.custodianAccountId, { currentAccount: true }) },
        assertCurrent: () => {}, resolveAccountMode: async () => 'plain' as const,
        resolveAccountEncryption: async () => ({ accountMode: 'plain' as const, encryption: null }),
        request, requestEffectReceipt: async (path, init, options, open) => open(await request(path, init, options)),
    };
    await expect(completeUiManagedAccountGuest({ account: account as LazyActionAccountContext, context: { surface: 'ui' },
        input: {}, machine: enrolled, requestId: 'original-creation', resumeCreation })).resolves.toEqual(enrolled);
    expect(policies).toEqual([MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1, 'machines.agentIsolation.preview', 'machines.agentIsolation.set']);
});

it('forwards the reviewed managed creation parent on guest enrollment policy dispatches', async () => {
    const { openExternalActionRequesterAccountContextV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
    const { completeUiManagedAccountGuest } = await import('./managedMachineAccountGuest');
    const enrolled = ManagedMachineFullV1Schema.parse({ ...machine, enrolledMachineId: 'joined', enrollmentIdentity: {
        kind: 'dedicatedDaemonUser', role: 'server', username: 'happier', serviceMode: 'user', adminAccessAtCreation: 'preauthorized',
    } });
    const installationId = 'installed-guest';
    const installationKeyPair = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
    const enrollmentInstallation = { machineId: 'joined', ...installationRecipientAnswerFixture(installationKeyPair, installationId) };
    const continuation = { managedId: enrolled.id, creationRequestId: 'original-creation', expectedIntentRevision: enrolled.intentRevision };
    const reviewedParent = { actionId: 'machines.managed.acquire' as const, input: { homeId: enrolled.homeId, managedId: enrolled.id } };
    const observedInvocations: Array<Readonly<{ actionId: string; reviewedParent: unknown }>> = [];
    const request: LazyActionAccountContext['request'] = async (path, init) => {
        if (path.endsWith('/controller/context')) {
            return Response.json({ machine: enrolled, requestId: 'original-creation', enrollmentInstallation });
        }
        const [, actionId, mint] = /^\/v1\/actions\/([^/]+)(\/execution-authorization)?$/u.exec(path) ?? [];
        const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
        if (mint) {
            return Response.json({ v: 1, token: 'guest-creation-proof', installationRecipient: installationRecipientAnswerFixture(installationKeyPair, installationId), binding: { actionId, requestId: body.envelope.requestId,
                serverIdentityId: enrolled.homeId, accountId: enrolled.custodianAccountId,
                authentication: { kind: 'account', tokenEpoch: 0 }, target: body.envelope.target,
                machineId: 'joined', installationId, custodianAccountId: enrolled.custodianAccountId, accountEncryptionMode: 'plain',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope),
                managedContinuation: { ...continuation, acquireRequestEnvelopeDigest: 'a'.repeat(43) },
            } });
        }
        if (!actionId || body.envelope.v !== 1) throw new Error('Expected the plain guest policy action');
        const opened = body.executionAuthorization
            ? openExternalActionRequesterAccountContextV1({
                authorization: body.executionAuthorization,
                purpose: { kind: 'external_action' },
                machineId: 'joined',
                installationId,
                serverIdentityId: enrolled.homeId,
                installationXWing: installationXWingFixture(installationKeyPair.secretKey),
                includeInvocation: true,
            })
            : null;
        observedInvocations.push({ actionId, reviewedParent: opened?.invocation?.reviewedParent });
        const result = actionId === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1
            ? { status: 'applied', policy: { version: 1, mode: 'preauthorized' }, metadataVersion: 1 }
            : actionId.endsWith('.preview')
                ? { kind: 'ready', metadataVersion: 1, policy: { enabled: false }, status: { kind: 'disabled' },
                    plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: false, planDigest: 'review' } }
                : { kind: 'accepted', operationId: 'isolation', metadataVersion: 2, status: { kind: 'disabled' } };
        return Response.json({ v: 1, actionId, requestId: body.envelope.requestId, execution: { ok: true, result } });
    };
    const account: Pick<LazyActionAccountContext, 'accountId' | 'serverIdentityId' | 'credentialAuthorityKind' | 'credentials'
        | 'accountLifetime' | 'assertCurrent' | 'resolveAccountMode' | 'resolveAccountEncryption' | 'request' | 'requestEffectReceipt'> = {
        accountId: enrolled.custodianAccountId, serverIdentityId: enrolled.homeId, credentialAuthorityKind: 'account',
        credentials: { token: createAccountTokenForTests(enrolled.custodianAccountId, { currentAccount: true }) },
        accountLifetime: {
            scope: { serverId: enrolled.homeId, accountId: enrolled.custodianAccountId },
            onRetire: () => ({ dispose: () => {} }),
        } as unknown as LazyActionAccountContext['accountLifetime'],
        assertCurrent: () => {}, resolveAccountMode: async () => 'plain' as const,
        resolveAccountEncryption: async () => ({ accountMode: 'plain' as const, encryption: null }),
        request, requestEffectReceipt: async (path, init, options, open) => open(await request(path, init, options)),
    };
    await expect(completeUiManagedAccountGuest({
        account: account as LazyActionAccountContext,
        context: {
            surface: 'ui',
            authority: 'present_user',
            actionCaller: { kind: 'host' },
            hostReviewedChild: { parent: reviewedParent, invoke: async () => ({ ok: true, result: {} }) },
        },
        input: {}, machine: enrolled, requestId: 'original-creation', resumeCreation: false,
    })).resolves.toEqual(enrolled);
    expect(observedInvocations).toEqual([
        { actionId: MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1, reviewedParent },
        { actionId: 'machines.agentIsolation.preview', reviewedParent },
        { actionId: 'machines.agentIsolation.set', reviewedParent },
    ]);
});

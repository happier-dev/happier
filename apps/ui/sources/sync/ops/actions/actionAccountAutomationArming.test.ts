import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { ArmedWorkflowRunMaterialV1Schema, projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { createHostedChannelsArmingSigningInputV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import type { DeploymentBrokerEnrollmentPackageV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import {
    attestTeamControllerArmingKeyV1, verifyRestrictedArmingDelegationV1,
    type TeamControllerArmingScopeV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';

import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, socialActionId } from '../../../../../../packages/plugins/social/src/actionIds';
import { signScopedAutomationArmingDelegation } from './actionAccountAutomationArming';

const entropy = vi.hoisted(() => vi.fn<typeof import('@/platform/cryptoRandom').getRandomBytes>(length => new Uint8Array(length).fill(91)));
vi.mock('@/platform/cryptoRandom', () => ({ getRandomBytes: entropy }));

const harness = createHomeGovernanceHarness();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installHomeGovernanceBoundaries(harness);

const { captureLazyActionAccountContext } = await import('./actionAccountContext');

afterEach(async () => {
    standardCleanup();
    await harness.reset();
});

const homeId = 'srv_arm-test';
const accountId = 'author';
const recoverySecret = new Uint8Array(32).fill(23);
const randomBytes = (length: number) => new Uint8Array(length).fill(41);

async function enrolledBinding(accountId: string, recoverySecret: Uint8Array) {
    const ed25519Pk = encodeBase64(deriveEd25519KeyPair(recoverySecret).publicKey, 'base64url');
    const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
    let requesterBinding: AccountPqEnrollmentV1 | undefined;
    await enrollAccountFromRecoverySecretV1({
        homeId, accountId, recoverySecret, randomBytes, credentialIsCurrent: async () => true,
        mutate: async request => {
            if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
            const { operation: _operation, mlDsa65Pk, xWingDraft11Pk, ...proofs } = request;
            requesterBinding = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, ...proofs };
            return { status: 'enrolled', enrollment: requesterBinding };
        },
    });
    if (!requesterBinding) throw new Error('Expected the Account enrollment fixture to produce a signed binding');
    return requesterBinding;
}

async function fixture() {
    const requesterBinding = await enrolledBinding(accountId, recoverySecret);
    const authority = { homeId, accountId, isCurrent: () => true,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(recoverySecret, 'base64url') } };
    const expectedScope = {
        homeId, accountId, automationId: 'auto_00000000000000000000000000', templateVersion: 4,
        armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae', presetId: 'preset',
    };
    const selector = { kind: 'teamController', accountId, machineId: 'machine', installationId: 'installation' } as const;
    const controller = installationKeyPairFixture(new Uint8Array(32).fill(24));
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const installation = { homeId, accountId, machineId: selector.machineId, installationId: selector.installationId };
    const unsignedScope = { ...expectedScope, v: 1, resources: [], capability: 'restrictedEnrollmentAndFirstRun',
        sealedContentDigest: 'a'.repeat(64), delegate: selector } satisfies TeamControllerArmingScopeV1;
    const expected = { scope: expectedScope, resources: unsignedScope.resources, requesterBinding, installation };
    return { authority, expected, unsignedScope, controller, contentRoot };
}

describe('scoped Account Automation arming signer', () => {
    it('refuses another arm before signing even when the expected computer named its key', async () => {
        const { authority, expected, unsignedScope, controller, contentRoot } = await fixture();
        const other = await attestTeamControllerArmingKeyV1({ scope: { ...unsignedScope, templateVersion: 5 }, installationSecretKey: controller.secretKey, contentRoot });
        entropy.mockClear();
        await expect(signScopedAutomationArmingDelegation(authority, expected, other.scope, other.accountKeyProof)).resolves.toBeNull();
        expect(entropy).not.toHaveBeenCalled();
    });

    it('asks to pair the computer again when it proves the key with another content root, before signing', async () => {
        const { authority, expected, unsignedScope, controller, contentRoot } = await fixture();
        const other = await attestTeamControllerArmingKeyV1({ scope: unsignedScope, installationSecretKey: controller.secretKey,
            contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(25)) });
        entropy.mockClear();
        await expect(signScopedAutomationArmingDelegation(authority, expected, other.scope, other.accountKeyProof))
            .rejects.toMatchObject({ code: PAIRING_CONTENT_RELINK_REQUIRED });
        expect(entropy).not.toHaveBeenCalled();

        const admitted = await attestTeamControllerArmingKeyV1({ scope: unsignedScope, installationSecretKey: controller.secretKey, contentRoot });
        const delegation = await signScopedAutomationArmingDelegation(authority, expected, admitted.scope, admitted.accountKeyProof);
        expect(delegation).toMatchObject(admitted.scope);
        await expect(verifyRestrictedArmingDelegationV1({ delegation,
            accountMlDsa65Pk: expected.requesterBinding.binding.mlDsa65Pk })).resolves.toBe(true);
    });
});

async function capturedArm(scenario = 'hosted') {
    const { authority, expected } = await fixture();
    const { requesterBinding } = expected;
    const verified = projectVerifiedOtherResourceRecipientV1(requesterBinding.binding);
    const serverUrl = `https://${scenario}.scoped-arm.example`;
    const credentials = authority.credentials;
    const serverId = await harness.addHome({ name: 'Arming Home', serverUrl, accountId, serverIdentityId: homeId,
        currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
    if (!currentness.contentKeyFingerprint) throw new Error('Expected the Account content fingerprint');
    let proof: AccountPqEnrollmentV1 | undefined = requesterBinding;
    harness.answer(serverId, '/v1/account/encryption/currentness', { select: () => ({ body: { ...currentness,
        signedXWingRecipient: proof, recipientEd25519Pk: proof?.binding.ed25519Pk } }) });
    const account = await captureLazyActionAccountContext(serverId);
    const authoring = {
        resources: [],
        material: {
            v: 1 as const, scope: expected.scope,
            definition: ArmedWorkflowRunMaterialV1Schema.shape.definition.parse({ workspace: { directory: '/test' },
                executionTarget: { kind: 'session' }, inlineDefinition: { version: 1, blocks: [{ kind: 'wait', id: 'wait',
                    document: { text: 'Wait', references: [], attachments: [] } }] } }),
            launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
            runKeySeed: encodeBase64(new Uint8Array(32).fill(42)),
            runKeyCensus: { ownerAccountId: accountId, ownerAccountCurrentness: { mode: 'e2ee' as const,
                version: currentness.version, contentKeyFingerprint: currentness.contentKeyFingerprint },
                ownerWriteRecipient: { kind: 'other' as const, publicKey: encodeBase64(verified.publicKey),
                    bindingFingerprint: verified.bindingFingerprint } },
        },
    };
    return { account, authoring, credentials, requesterBinding, serverUrl,
        publishProof: (binding: AccountPqEnrollmentV1 | undefined) => { proof = binding; } };
}

describe('scoped Account Automation arm preparation', () => {
    it('signs the chosen Home Channels delivery and rejects a different Home before disclosure', async () => {
        const { account, requesterBinding } = await capturedArm('hosted-channels');
        const input = {
            kind: 'hosted-channels' as const,
            scope: { homeId, automationId: 'schedule', templateVersion: 1,
                armingGrantId: '39a83d13-855f-48ae-be88-d67404f2f47d' },
            resources: [{ kind: 'savedSecret' as const, ownerAccountId: accountId, resourceId: 'credential', resourceRevision: 3 }],
            delivery: { dataViewId: 'view', dataViewRevision: 5, connectionId: 'connection', connectionRevision: 3,
                destinationDigest: 'a'.repeat(64) },
            material: { kind: 'scheduled-digest' },
        };
        try {
            await expect(account.prepareAutomationArmingGrant({ ...input, scope: { ...input.scope, homeId: 'srv_other' } })).resolves.toBeNull();
            const prepared = await account.prepareAutomationArmingGrant(input);
            const grant = prepared?.grant;
            if (!grant || !('hostedDelivery' in grant) || !grant.hostedDelivery || !grant.accountSignature) {
                throw new Error('Expected the chosen Home delivery to be signed by the installed Account');
            }
            const key = decodeCanonicalBase64UrlFixedLength(requesterBinding.binding.mlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
            const signature = decodeCanonicalBase64UrlFixedLength(grant.accountSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
            if (!key || !signature) throw new Error('Expected canonical Account signing bytes');
            await expect(verifyAccountMlDsa65(createHostedChannelsArmingSigningInputV1(accountId, grant), signature, key)).resolves.toBe(true);
            const changed = { ...grant, hostedDelivery: { ...grant.hostedDelivery, destinationDigest: 'b'.repeat(64) } };
            await expect(verifyAccountMlDsa65(createHostedChannelsArmingSigningInputV1(accountId, changed), signature, key)).resolves.toBe(false);
        } finally { account.dispose(); }
    });

    it('uses the captured Account proof and refuses a Home-selected key in its place', async () => {
        const { account, authoring, requesterBinding, publishProof } = await capturedArm();
        const input = {
            ...authoring, kind: 'hosted-workflow' as const,
            material: { ...authoring.material, scopedPreset: { homeId, id: authoring.material.scope.presetId,
                revision: 3, setupRevision: 1, copyDataKey: encodeBase64(randomBytes(32)),
                content: { v: 1 as const, name: 'Hosted job preset', setup: { scripts: [] } } } },
        };
        try {
            const prepared = await account.prepareAutomationArmingGrant(input);
            expect(prepared?.kind).toBe('hosted-workflow');
            const grant = prepared?.grant;
            expect(grant?.armingDelegation?.delegate).toMatchObject({ kind: 'home' });
            await expect(verifyRestrictedArmingDelegationV1({ delegation: grant?.armingDelegation,
                accountMlDsa65Pk: requesterBinding.binding.mlDsa65Pk })).resolves.toBe(true);
            publishProof(await enrolledBinding(accountId, new Uint8Array(32).fill(54)));
            await expect(account.prepareAutomationArmingGrant(input)).resolves.toBeNull();
        } finally { account.dispose(); }
    });

    it.each(['personal-device', 'team-device'] as const)(
        'arms a Team Workflow only on the person’s own verified daemon: %s', async kind => {
        const { account, authoring, credentials, requesterBinding, serverUrl } = await capturedArm(kind);
        const ownerAccountId = kind === 'personal-device' ? accountId : 'controller';
        const ownerSecret = kind === 'personal-device' ? recoverySecret : new Uint8Array(32).fill(54);
        const ownerProof = kind === 'personal-device' ? requesterBinding : await enrolledBinding(ownerAccountId, ownerSecret);
        const signer = installationKeyPairFixture(new Uint8Array(32).fill(49));
        const opener = await createXWingDraft11Recipient(new Uint8Array(32).fill(50));
        opener.secretKey.fill(0);
        const controller = { machineId: 'machine', installationId: 'installation' };
        const installation = await signMachineInstallationBindingV1({
            payload: { v: 1, homeId, accountId: ownerAccountId, ...controller,
                installationMlDsa65Pk: encodeBase64(signer.publicKey, 'base64url'),
                installationXWingPk: encodeBase64(opener.publicKey, 'base64url') },
            recoverySecret: ownerSecret, accountMlDsa65Pk: ownerProof.binding.mlDsa65Pk, randomBytes,
        });
        expect(installation).toBeTruthy();
        const attestedScopes: TeamControllerArmingScopeV1[] = [];
        let contentRoot = deriveAccountContentRootV2(ownerSecret);
        const socket = installDisconnectedServerSocketBoundary(peer => {
            configureConnectedServerSocketBoundary(peer);
            peer.emitWithAck = vi.fn<typeof peer.emitWithAck>(async (event, packet) => {
                if (event !== SOCKET_RPC_EVENTS.CALL) return {};
                expect(packet).toMatchObject({ method: `${controller.machineId}:${RPC_METHODS.CAPABILITIES_INVOKE}`,
                    params: { id: 'tool.systemTasks' } });
                const request = (packet as { params: { method: string; params: TeamControllerArmingScopeV1 } }).params;
                expect(JSON.stringify(request)).not.toContain(credentials.secret);
                if (request.method === 'readAutomationArmingInstallation') {
                    expect(request.params).toMatchObject({ homeId, accountId, ...controller });
                    return { ok: true, result: { ok: true, result: {
                        installation, signedXWingRecipient: ownerProof, recipientEd25519Pk: ownerProof.binding.ed25519Pk,
                    } } };
                }
                expect(request.method).toBe('attestAutomationArmingKey');
                attestedScopes.push(request.params);
                return { ok: true, result: { ok: true, result: { installation,
                    ...await attestTeamControllerArmingKeyV1({ scope: request.params, installationSecretKey: signer.secretKey, contentRoot }) } } };
            });
        }, { serverUrl, token: credentials.token });
        try {
            const input = { ...authoring, kind: 'device' as const, controller };
            if (kind === 'team-device') {
                await expect(account.prepareAutomationArmingGrant(input)).rejects.toMatchObject({ code: 'placement_preset_managed_by_other_member' });
                expect(attestedScopes).toEqual([]);
                return;
            }
            const prepared = await account.prepareAutomationArmingGrant(input);
            expect(prepared).toMatchObject({ kind,
                grant: { armingDelegation: { delegate: { kind: 'teamController', accountId: ownerAccountId, ...controller } } },
            });
            const grant = prepared?.grant;
            expect(attestedScopes).toEqual([expect.objectContaining({ ...authoring.material.scope,
                sealedContentDigest: expect.stringMatching(/^[a-f0-9]{64}$/) })]);
            await expect(verifyRestrictedArmingDelegationV1({ delegation: grant?.armingDelegation,
                accountMlDsa65Pk: requesterBinding.binding.mlDsa65Pk })).resolves.toBe(true);
            // The computer still holds the root from before the Account's key was replaced.
            contentRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(51));
            await expect(account.prepareAutomationArmingGrant(input)).rejects.toMatchObject({ code: PAIRING_CONTENT_RELINK_REQUIRED });
        } finally { socket.dispose(); account.dispose(); }
    });
});


describe('reviewed private Vercel inspection signer', () => {
    it('signs the enrolled Source and operator lifetime, and refuses a substituted Source', async () => {
        const { authority, expected } = await fixture();
        const { preparePrivateBrokerOperation } = await import('./actionAccountAutomationArming');
        const { createBrokerOperationSigningInputV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        const { verifyAccountMlDsa65 } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
        const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const source = { projectSourceId: 'source', sourceRevision: 4,
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' } } as const;
        const enrollment = {
            v: 1 as const, binding: { homeId, accountId, brokerId: 'broker', tenantId: 'tenant', projectId: 'project',
                resourceId: 'broker:vercel', resourceRevision: 1 },
            target: { ...source, providerAccountId: 'team_exact', providerProjectId: 'prj_exact',
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } } },
            accountSigningPublicKey: expected.requesterBinding.binding.mlDsa65Pk,
            wrappingKey: { keyId: 'test-wrap', publicKey: expected.requesterBinding.binding.xWingDraft11Pk },
            proofLifetimeMs: 1_234,
        };
        expect(await preparePrivateBrokerOperation(authority, enrollment, { ...source, sourceRevision: 5 }, { operation: 'vercel.inspect' })).toBeNull();
        expect(await preparePrivateBrokerOperation({ ...authority, isCurrent: () => false }, enrollment, source,
            { operation: 'vercel.inspect' })).toBeNull();
        const proof = await preparePrivateBrokerOperation(authority, enrollment, source, { operation: 'vercel.inspect' });
        expect(proof?.request).toMatchObject({ operation: 'vercel.inspect', resourceId: 'broker:vercel', sourceRevision: 4 });
        if (!proof) throw new Error('Expected the locally reviewed inspection to sign');
        expect(proof.request.expiresAt - proof.request.issuedAt).toBe(enrollment.proofLifetimeMs);
        expect(await verifyAccountMlDsa65(createBrokerOperationSigningInputV1(proof.request),
            decodeBase64(proof.signature, 'base64url'), decodeBase64(enrollment.accountSigningPublicKey, 'base64url'))).toBe(true);

        const renamedSource = { ...source, sourceRevision: 5 };
        const withdrawal = await preparePrivateBrokerOperation(authority, enrollment, renamedSource, { operation: 'withdraw' });
        expect(withdrawal?.request).toMatchObject({ operation: 'withdraw', projectSourceId: source.projectSourceId,
            sourceRevision: 4, resourceId: 'broker:vercel', resourceRevision: 2 });
        expect(await preparePrivateBrokerOperation(authority, enrollment, { ...renamedSource, projectSourceId: 'other' },
            { operation: 'withdraw' })).toBeNull();
    });

    it('binds the reviewed deploy source and target Link to the installed Account signature', async () => {
        const { authority, expected } = await fixture();
        const { preparePrivateBrokerDeploymentEffect } = await import('./actionAccountAutomationArming');
        const { createBrokerEffectSigningInputV1 } = await import('@happier-dev/protocol/deployments/deploymentBrokerEffectV1');
        const { verifyAccountMlDsa65 } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
        const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const source = { projectSourceId: 'source', sourceRevision: 4,
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' } } as const;
        const enrollment = {
            v: 1 as const, binding: { homeId, accountId, brokerId: 'broker', tenantId: 'tenant', projectId: 'project',
                resourceId: 'broker:vercel', resourceRevision: 1 },
            target: { ...source, providerAccountId: 'team_exact', providerProjectId: 'prj_exact',
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } } },
            accountSigningPublicKey: expected.requesterBinding.binding.mlDsa65Pk,
            wrappingKey: { keyId: 'test-wrap', publicKey: expected.requesterBinding.binding.xWingDraft11Pk }, proofLifetimeMs: 1_234,
        } satisfies DeploymentBrokerEnrollmentPackageV1;
        const intent = { operation: 'vercel.deploy', environmentId: 'environment', targetLinkId: 'target',
            expectedTargetLinkRevision: 1, branch: 'reviewed-branch' } as const;
        const operationId = 'cee8fa9f-abc1-4ad0-9c4a-0f65a3da5ff9';
        const reviewed = { ...enrollment.target, providerProjectId: 'prj_linked' };
        expect(await preparePrivateBrokerDeploymentEffect(authority, enrollment, { ...reviewed, sourceRevision: 5 }, intent, operationId)).toBeNull();
        const proof = await preparePrivateBrokerDeploymentEffect(authority, enrollment, reviewed, intent, operationId);
        expect(proof?.request).toMatchObject({ providerAccountId: 'team_exact', providerProjectId: 'prj_linked' });
        expect(proof?.request).toMatchObject({ ...intent, operationId, projectSourceId: source.projectSourceId });
        if (!proof || proof.request.operation !== 'vercel.deploy') throw new Error('Expected the reviewed deploy to sign');
        const verify = (request: typeof proof.request) => verifyAccountMlDsa65(createBrokerEffectSigningInputV1(request),
            decodeBase64(proof.signature, 'base64url'), decodeBase64(enrollment.accountSigningPublicKey, 'base64url'));
        await expect(verify(proof.request)).resolves.toBe(true);
        await expect(verify({ ...proof.request, branch: 'substituted-branch' })).resolves.toBe(false);
        await expect(verify({ ...proof.request, targetLinkId: 'other-target' })).resolves.toBe(false);
    });
});

describe('confirmed deployment target', () => {
    const subject = {
        environmentId: 'environment', targetLinkId: 'link', target: 'happier.deploy.vercel/vercel', targetLocalId: 'runtime',
        provider: {
            providerIdentity: { providerAccountId: 'team', providerResourceId: 'project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            repositoryAccess: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' } },
            preparedNative: { projectName: 'app', gitBranch: 'main', gitSource: { type: 'github', repoId: '123' } },
        },
    } as const;

    it('is recognized on every device with the Account key and only for the same link and target', async () => {
        const { authority } = await fixture();
        const { signInstalledDeploymentTargetClaim, verifyInstalledDeploymentTargetClaim } = await import('./actionAccountAutomationArming');
        const claim = await signInstalledDeploymentTargetClaim(authority, subject);
        if (!claim) throw new Error('Expected the installed Account to sign its target');
        const secondDevice = { ...authority, credentials: { ...authority.credentials,
            token: createAccountTokenForTests(accountId, { currentAccount: true }) } };
        await expect(verifyInstalledDeploymentTargetClaim(secondDevice, subject, claim)).resolves.toBe(true);
        const { provider } = subject;
        const changes = {
            home: verifyInstalledDeploymentTargetClaim({ ...authority, homeId: 'srv_other' }, subject, claim),
            key: verifyInstalledDeploymentTargetClaim({ ...authority, credentials: { ...authority.credentials,
                secret: encodeBase64(new Uint8Array(32).fill(24), 'base64url') } }, subject, claim),
            ...Object.fromEntries(Object.entries({
                environment: { ...subject, environmentId: 'other' },
                link: { ...subject, targetLinkId: 'other' },
                target: { ...subject, target: 'happier.deploy.vercel/other' },
                contribution: { ...subject, targetLocalId: 'other' },
                team: { ...subject, provider: { ...provider, providerIdentity: { ...provider.providerIdentity, providerAccountId: 'other' } } },
                selection: { ...subject, provider: { ...provider, providerEnvironment: { kind: 'native' as const, selection: { kind: 'preview' } } } },
                repository: { ...subject, provider: { ...provider, repositoryAccess: { ...provider.repositoryAccess,
                    repository: { ...provider.repositoryAccess.repository, repository: 'example/other' } } } },
            }).map(([name, changed]) => [name, verifyInstalledDeploymentTargetClaim(authority, changed, claim)])),
            unsigned: verifyInstalledDeploymentTargetClaim(authority, subject, undefined),
        };
        for (const [name, answer] of Object.entries(changes)) await expect(answer, name).resolves.toBe(false);
    });
});

describe('installed plaintext Broker device custody', () => {
    it('can sign from the enrolled device after the same Account is refused on another device', async () => {
        const { Platform } = await import('react-native');
        const { prepareInstalledBrokerEntry, prepareInstalledBrokerPress } = await import('./actionAccountAutomationArming');
        const { createBrokerPressSigningInputV1, verifyBrokerOwnerSignatureV1 }
            = await import('@happier-dev/protocol/broker/brokerJobV1');
        const realRandom = await vi.importActual<typeof import('@/platform/cryptoRandom')>('@/platform/cryptoRandom');

        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { value: 'web' });
        const firstDevice = createDesktopSecureStorageBoundary();
        vi.stubGlobal('location', new URL('http://tauri.localhost/'));
        vi.stubGlobal('__TAURI_INTERNALS__', firstDevice);
        try {
            await entropy.withImplementation(realRandom.getRandomBytes, async () => {
                const authority = {
                    homeId, accountId, encryptionMode: 'plain' as const, isCurrent: () => true,
                    credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
                };
                const brokerId = 'private-broker';
                const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(42));
                const entry = await prepareInstalledBrokerEntry(authority, {
                    brokerId, wrappingKey: { keyId: 'installed-broker-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
                    entry: { entryId: 'a57eb631-7faa-40ec-92ba-75937e0dcaef', entryVersion: 1,
                        ref: { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'posting-account' },
                        authenticationModeId: 'oauth', destination: null, settings: {} },
                    secret: { credentialValues: { token: 'provider-token' }, configurationValues: {} },
                });
                if (!entry) throw new Error('Expected the first device to enroll the credential');
                const pressInput = {
                    brokerId, proofLifetimeMs: 55_000, entries: [entry], actionId: socialActionId(SOCIAL_ACTIONS.publish),
                    input: { parts: [{ text: 'Post from this device' }] },
                };
                const firstPress = await prepareInstalledBrokerPress(authority, pressInput);
                expect(firstPress?.press.request.entries).toEqual([{ entryDigest: entry.entryDigest }]);

                const secondDevice = createDesktopSecureStorageBoundary();
                vi.stubGlobal('__TAURI_INTERNALS__', secondDevice);
                try {
                    await expect(prepareInstalledBrokerPress(authority, pressInput)).resolves.toBeNull();
                    expect(secondDevice.values.size).toBe(0);
                } finally {
                    vi.stubGlobal('__TAURI_INTERNALS__', firstDevice);
                }

                const resumed = await prepareInstalledBrokerPress(authority, pressInput);
                if (!resumed) throw new Error('Expected the enrolled device to sign again');
                const { request, signature } = resumed.press;
                await expect(verifyBrokerOwnerSignatureV1(entry.signedEntry.entry.ownerSigningPublicKey, signature,
                    createBrokerPressSigningInputV1(request))).resolves.toBe(true);

                const browser = installLocalStorageMock();
                try {
                    vi.stubGlobal('__TAURI_INTERNALS__', undefined);
                    for (const [key, value] of firstDevice.values) browser.store.set(key, value);
                    await expect(prepareInstalledBrokerPress(authority, pressInput)).resolves.toBeNull();
                } finally {
                    browser.restore();
                }
            });
        } finally {
            vi.unstubAllGlobals();
            Object.defineProperty(Platform, 'OS', { value: originalPlatform });
        }
    });
});

it('signs the reviewed repeating computer permission with the renter key and exact interval anchor', async () => {
    const { prepareInstalledBrokerEntry } = await import('./actionAccountAutomationArming');
    const { prepareInstalledBrokerPermission } = await import('./actionBrokerSchedulePermission');
    const { MANAGED_ACQUIRE_ACTION_ID_V1 } = await import('@happier-dev/protocol/machines/managed/actionIdsV1');
    const { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
    const { createBrokerPermissionSigningInputV1 } = await import('@happier-dev/protocol/broker/brokerPermissionV1');
    const { verifyBrokerOwnerSignatureV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { authority, expected: { requesterBinding } } = await fixture();
    const operator = { ...authority, accountId: 'operator', credentials: {
        token: createAccountTokenForTests('operator', { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(42), 'base64url'),
    } };
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(13));
    const wrappingKey = { keyId: 'installed-broker-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') };
    const brokerId = 'private-broker';
    const entry = await prepareInstalledBrokerEntry(operator, { brokerId, wrappingKey,
        entry: { entryId: 'd2a3d8e1-f208-4c7a-b32b-d924d08f8e9a', entryVersion: 1,
            ref: { service: { pluginId: 'happier.machine.boat', localId: 'boat-account' }, accountId: 'operator-boat' },
            authenticationModeId: 'token', destination: null, settings: {} },
        secret: { credentialValues: { token: 'operator-token' }, configurationValues: {} },
    });
    if (!entry) throw new Error('Expected the operator to sign an entry');
    const permissionId = '70111ae5-2285-4afe-b100-1521de365aae';
    const startsAt = Date.now() + 60_000;
    const withdrawalPublicKey = (await enrolledBinding('withdraw', new Uint8Array(32).fill(55))).binding.mlDsa65Pk;
    const request = { brokerId, wrappingKey, entries: [entry], actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
        input: { kind: 'rental-start' }, endsAt: Number.MAX_SAFE_INTEGER,
        subject: { kind: 'schedule', automationId: 'auto_00000000000000000000000000', triggerId: AutomationTriggerIdSchema.parse('trigger-1'),
            triggerRevision: AutomationTriggerRevisionSchema.parse(3),
            schedule: { kind: 'interval', everyMs: 60_000, timezone: null, scheduleExpr: null } },
        computer: { permissionId, startsAt, withdrawalPublicKey },
    } as const;
    const saved = await prepareInstalledBrokerPermission(authority, request);
    expect(saved).toMatchObject({ ref: { permissionId }, enrollment: { permission: { startsAt, withdrawalPublicKey,
        subject: request.subject, computer: { renterSigningPublicKey: requesterBinding.binding.mlDsa65Pk },
    } } });
    if (!saved) throw new Error('Expected a signed computer permission');
    const { permission, signature } = saved.enrollment;
    await expect(verifyBrokerOwnerSignatureV1(requesterBinding.binding.mlDsa65Pk, signature,
        createBrokerPermissionSigningInputV1(permission))).resolves.toBe(true);
});

it('saves an installed App schedule with the renter’s scoped Workflow delegate sealed to the Broker', async () => {
    const { account, authoring, credentials, requesterBinding, serverUrl } = await capturedArm('broker-rental');
    const { prepareInstalledBrokerEntry } = await import('./actionAccountAutomationArming');
    const { prepareBrokerRentalSchedule } = await import('./actionBrokerRentalSchedule');
    const { bindUiBrokerAccountCustody } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
    const { BrokerPermissionEnrollmentV1Schema, computeBrokerPermissionDigestV1, HOME_BROKER_PERMISSIONS_PATH_V1 }
        = await import('@happier-dev/protocol/broker/brokerPermissionV1');
    const { BrokerRentalScheduledOperandV1Schema } = await import('@happier-dev/protocol/broker/brokerRentalScheduledDeliveryV1');
    const { BrokerRentalStartV1Schema, brokerRentalOperandContext } = await import('@happier-dev/protocol/broker/brokerRentalStartV1');
    const { HomeConnectionDescriptorV1Schema } = await import('@happier-dev/protocol/auth/homeConnectionDescriptorV1');
    const { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
    const { AutomationScheduleTriggerInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
    const { openXWingBoxV1WithPortableKem } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
    const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(13));
    const wrappingKey = { keyId: 'schedule-broker-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') };
    const brokerId = 'private-broker';
    const operator = { homeId, accountId: 'operator', isCurrent: () => true, credentials: {
        token: createAccountTokenForTests('operator', { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(52), 'base64url'),
    } };
    const { scope } = authoring.material;
    const preset = { homeId, id: scope.presetId, revision: 3, setupRevision: 1,
        copyDataKey: encodeBase64(new Uint8Array(32).fill(62)), content: {
            v: 1 as const, name: 'Broker preset', setup: { scripts: [] }, funding: { kind: 'home' as const, size: 'small' as const },
        },
    };
    try {
        const entry = await prepareInstalledBrokerEntry(operator, { brokerId, wrappingKey,
            entry: { entryId: 'd2a3d8e1-f208-4c7a-b32b-d924d08f8e9a', entryVersion: 1,
                ref: { service: { pluginId: 'happier.machine.boat', localId: 'boat-account' }, accountId: 'operator-boat' },
                authenticationModeId: 'token', destination: null, settings: { rental: { authority: 'operator',
                    provider: { id: 'boat', state: 'active', provider: { pluginId: 'happier.machine.boat', localId: 'boat' },
                        allowedSizes: ['small'] }, maxRunMs: 7_200_000 } } },
            secret: { credentialValues: { token: 'operator-token' }, configurationValues: {} },
        });
        if (!entry) throw new Error('Expected the operator to sign an entry');
        const bound = bindUiBrokerAccountCustody(account, undefined, {
            v: 1, homeId, homeOrigin: serverUrl, brokerId, wrappingKey, rentalReceiptPublicKey: requesterBinding.binding.mlDsa65Pk,
        });
        if (!bound) throw new Error('Expected App and installed pin to name the same Home');
        const home = HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl,
            revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] });
        const reviewed = {
            triggerId: AutomationTriggerIdSchema.parse('trigger-1'),
            triggerRevision: AutomationTriggerRevisionSchema.parse(3),
            trigger: AutomationScheduleTriggerInputSchema.parse({ kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 60_000,
                timezone: null, scheduleExpr: null } }),
            withdrawalPublicKey: (await enrolledBinding('withdraw', new Uint8Array(32).fill(55))).binding.mlDsa65Pk,
        };
        const signIn = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'workflow-sign-in' };
        const credential = await prepareInstalledBrokerEntry({ homeId, accountId, credentials, isCurrent: () => true }, {
            brokerId, wrappingKey,
            entry: { entryId: 'fb446c98-5aeb-4bc4-a351-16293cffc8dc', entryVersion: 1, ref: signIn,
                authenticationModeId: 'native-import', destination: null, settings: {} },
            secret: { credentialValues: { accessToken: 'approved-access-token', refreshToken: 'private-refresh-token' }, configurationValues: {} },
        });
        if (!credential) throw new Error('Expected the App to sign the renewable account entry');
        const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
        const content = await bound.persistence.content.seal('credential', undefined,
            { v: 1, entryDigest: credential.entryDigest, signedEntry: credential.signedEntry });
        harness.answer(account.serverId, '/v4/connect/qualified/credential', { body: {
            ref: signIn, authenticationModeId: 'native-import', revisionSemantics: 'revisioned', credentialRevision,
            configurationRevision: null, content, metadata: { kind: 'oauth', scopes: [], secretLocation: 'broker' },
        } });
        const enrollments: ReturnType<typeof BrokerPermissionEnrollmentV1Schema.parse>[] = [];
        harness.answer(account.serverId, `POST ${HOME_BROKER_PERMISSIONS_PATH_V1}`, { select: (input) => {
            const enrollment = BrokerPermissionEnrollmentV1Schema.parse(input);
            enrollments.push(enrollment);
            return { body: { ok: true, permissionId: enrollment.permission.permissionId,
                permissionDigest: computeBrokerPermissionDigestV1(enrollment.permission) } };
        } });
        const prepared = await account.prepareAutomationArmingGrant({ ...authoring, kind: 'hosted-workflow',
            material: { ...authoring.material, scopedPreset: preset },
            resources: [{ kind: 'connectedService', ownerAccountId: accountId, ref: signIn }],
            brokerRental: prepareBrokerRentalSchedule(bound, home, reviewed,
                [{ providerId: 'boat', sizes: ['small'], entryDigest: entry.entryDigest, signedTerms: entry.signedEntry }]) });
        expect(prepared).toMatchObject({ kind: 'hosted-workflow', grant: { issuerMode: 'private_provision_broker',
            brokerRental: { brokerId, triggerId: reviewed.triggerId, triggerRevision: reviewed.triggerRevision,
                permission: { permissionId: scope.armingGrantId } } } });
        expect(enrollments).toHaveLength(1);
        const [{ permission }] = enrollments;
        expect(permission).toMatchObject({ ownerAccountId: accountId, computer: { renterSigningPublicKey: requesterBinding.binding.mlDsa65Pk },
            subject: { kind: 'schedule', automationId: scope.automationId, triggerRevision: reviewed.triggerRevision } });
        const grant = prepared?.grant;
        if (grant?.issuerMode !== 'private_provision_broker' || !grant.brokerRental) throw new Error('Expected the signed Broker rental arm');
        const request = BrokerRentalStartV1Schema.parse(grant.brokerRental.input);
        const { computeActionInputApprovalDigestV1 } = await import('@happier-dev/protocol/actions/actionInputApprovalDigestV1');
        const { MANAGED_ACQUIRE_ACTION_ID_V1 } = await import('@happier-dev/protocol/machines/managed/acquireActionIdV1');
        if (!('actions' in permission)) throw new Error('Expected the signed schedule permission');
        expect(permission.actions).toEqual([{ actionId: MANAGED_ACQUIRE_ACTION_ID_V1, rule: { kind: 'exact',
            inputDigest: computeActionInputApprovalDigestV1(MANAGED_ACQUIRE_ACTION_ID_V1, request) } }]);
        expect(request).toMatchObject({ entries: [{ providerId: 'boat', entryDigest: entry.entryDigest }],
            funding: { kind: 'home', size: 'small' }, retention: { kind: 'scheduled-run', durationMs: 7_200_000 } });
        expect(JSON.stringify(prepared)).not.toContain(preset.copyDataKey);
        expect(JSON.stringify(enrollments)).not.toContain(credentials.secret);
        const plaintext = await openXWingBoxV1WithPortableKem({
            envelope: decodeBase64(request.sealedOperand.ciphertext, 'base64url'), recipient, purpose: 'private-deployment-broker',
            context: brokerRentalOperandContext(scope.armingGrantId, wrappingKey.keyId),
        });
        if (!plaintext) throw new Error('Expected the Broker to open the saved Workflow operand');
        try {
            const opened = BrokerRentalScheduledOperandV1Schema.parse(JSON.parse(new TextDecoder().decode(plaintext)));
            expect(opened.material).toMatchObject({ scope, scopedPreset: preset });
            const expectedResource = { kind: 'connectedService', ownerAccountId: accountId, ref: signIn,
                brokerPin: { entryDigest: credential.entryDigest, credentialRevision } };
            expect(grant.resources).toEqual([expectedResource]);
            expect(opened.armingDelegation).toMatchObject({ ...scope, resources: [expectedResource],
                delegate: { kind: 'home', keyId: scope.armingGrantId } });
            await expect(verifyRestrictedArmingDelegationV1({ delegation: opened.armingDelegation,
                accountMlDsa65Pk: requesterBinding.binding.mlDsa65Pk })).resolves.toBe(true);
        } finally { plaintext.fill(0); }
    } finally { recipient.secretKey.fill(0); account.dispose(); }
});

describe('installed Broker provider sign-in', () => {
    it('authenticates the exact provider link and connected identity before returning either', async () => {
        const { prepareInstalledBrokerOAuthEntry } = await import('./actionAccountAutomationArming');
        const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(42));
        const callbackUrl = 'https://broker.example.test/v1/broker/oauth/callback';
        const authorizeOrigin = 'https://provider.example.test';
        const appCallbackUrl = 'https://app.example.test/oauth/connected-account/callback';
        const keyId = 'installed-broker-key';
        const attempt = await prepareInstalledBrokerOAuthEntry({
            homeId, accountId, isCurrent: () => true,
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: encodeBase64(recoverySecret, 'base64url') },
        }, {
            brokerId: 'private-broker', wrappingKey: { keyId, publicKey: encodeBase64(recipient.publicKey, 'base64url') },
            callbackUrl, authorizeOrigin, appCallbackUrl,
            entry: { entryId: 'd2a3d8e1-f208-4c7a-b32b-d924d08f8e9a', entryVersion: 1,
                ref: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'posting-account' },
                authenticationModeId: 'oauth', destination: null, settings: { clientId: 'reviewed-client' } },
            configurationValues: { clientSecret: 'provider-client-secret' },
        });
        expect(attempt).not.toBeNull();
        if (!attempt) throw new Error('Expected App to prepare the installed Broker sign-in');
        try {
            const { readBrokerEntryHeaderV1, createBrokerEntrySealContextV1 }
                = await import('@happier-dev/protocol/broker/brokerJobV1');
            const { BROKER_OAUTH_STATE_PLACEHOLDER_V1, sealBrokerOAuthAnswerV1, computeBrokerOAuthStateDigestV1, formatBrokerOAuthAppReturnV1 }
                = await import('@happier-dev/protocol/broker/brokerOAuthV1');
            const { openXWingBoxV1WithPortableKem } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
            const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
            const { entry } = attempt.signedEntry;
            expect.soft(entry).not.toHaveProperty('sealedSecret');
            expect.soft(entry).toHaveProperty('sealedSecretDigest');
            const sealed = await openXWingBoxV1WithPortableKem({
                envelope: decodeBase64(attempt.enrollment.sealedSecret.ciphertext, 'base64url'),
                recipient, purpose: 'private-deployment-broker', context: createBrokerEntrySealContextV1(readBrokerEntryHeaderV1(entry), keyId),
            });
            if (!sealed) throw new Error('Expected Broker to open the pending sealed input');
            const { answerKey, configurationValues } = JSON.parse(new TextDecoder().decode(sealed));
            sealed.fill(0);
            expect(configurationValues).toEqual({ clientSecret: 'provider-client-secret' });
            expect(JSON.stringify(entry)).not.toContain('provider-client-secret');
            const key = decodeBase64(answerKey, 'base64url');
            try {
                const authorizationUrl = new URL('/authorize', authorizeOrigin);
                authorizationUrl.search = new URLSearchParams({
                    client_id: 'reviewed-client', redirect_uri: callbackUrl, state: BROKER_OAUTH_STATE_PLACEHOLDER_V1,
                }).toString();
                const sealStart = (url: URL) => sealBrokerOAuthAnswerV1(key, attempt.entryDigest,
                    { status: 'awaitingOAuth', authorizationUrl: url.href }, (size) => new Uint8Array(size).fill(11));
                const start = sealStart(authorizationUrl);
                const tampered = new URL(authorizationUrl);
                tampered.searchParams.append('redirect_uri', 'https://home.example.test/intercept');
                expect(await attempt.openUrl({ ...start, sealedAnswer: 'invalid' })).toBeNull();
                expect(await attempt.openUrl(sealStart(tampered))).toBeNull();
                const badOrigin = new URL(authorizationUrl.pathname + authorizationUrl.search, 'https://different-provider.example.test');
                expect(await attempt.openUrl(sealStart(badOrigin))).toBeNull();
                const openUrl = await attempt.openUrl(start);
                if (!openUrl) throw new Error('Expected App to accept the authentic provider link');
                const state = new URL(openUrl).searchParams.get('state');
                if (!state) throw new Error('Expected App to supply its provider state');
                expect(state).not.toBe(BROKER_OAUTH_STATE_PLACEHOLDER_V1);
                expect(entry.completion).toEqual({ callbackUrl, stateDigest: computeBrokerOAuthStateDigestV1(state) });
                expect(JSON.stringify(entry)).not.toContain(state);
                const returnValue = encodeBase64(new Uint8Array(32).fill(91), 'base64url');
                const returnUrl = formatBrokerOAuthAppReturnV1(appCallbackUrl, attempt.entryDigest, returnValue);
                expect(attempt.prepareActivation(returnUrl.replace('app.example.test', 'wrong.example.test'))).toBeNull();
                expect(attempt.prepareActivation(returnUrl)).toEqual({ ...attempt.signedEntry, returnValue });
                const completion = sealBrokerOAuthAnswerV1(key, attempt.entryDigest, {
                    status: 'connected', providerAccountId: 'provider-account-id', displayName: 'Connected Account',
                }, (size) => new Uint8Array(size).fill(12));
                expect(await attempt.readCompletion({ ...completion, sealedAnswer: 'invalid' })).toBeNull();
                expect(await attempt.readCompletion(completion))
                    .toEqual({ accountId: 'provider-account-id', displayName: 'Connected Account' });
                expect(await attempt.readCompletion(completion)).toBeNull();
            } finally {
                key.fill(0);
            }
        } finally {
            attempt.close();
            recipient.secretKey.fill(0);
        }
    });
});

import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';
import { useTemporaryComputerLaunch } from '@/components/sessions/new/hooks/useTemporaryComputerLaunch';
import { ephemeralRunnerActivationPathV1, ephemeralRunnerMaterializationPathV1 } from '@happier-dev/protocol/ephemeralRunner/routes';
import type { RunnerActivationProjectionV1 } from '@happier-dev/protocol/ephemeralRunner/projection';
import { RunnerMaterializationRequestV1Schema, type RunnerMaterializationRequestV1 } from '@happier-dev/protocol/ephemeralRunner/materialization';
import tweetnacl from 'tweetnacl';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    computeRunnerAuthoringCommitmentV1,
    type RunnerPreparedAuthoringV1,
} from '@happier-dev/protocol/ephemeralRunner/launchManifest';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { signRunnerClaimV1, signRunnerEndpointFactsV1 } from '@happier-dev/protocol/ephemeralRunner/endpoint';
import { signRunnerConsentV1 } from '@happier-dev/protocol/ephemeralRunner/consent';
import { signRunnerReadinessV1 } from '@happier-dev/protocol/ephemeralRunner/readiness';
import { signRunnerBrokerReadinessRequestV1 } from '@happier-dev/protocol/teams';
import { openRunnerPacketV1 } from '@happier-dev/protocol/ephemeralRunner/sealedPacketV1';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { computeRunnerMachineContentKeyFingerprintV1, openRunnerMachineContentKeyVerifierFactV1, verifyRunnerMachineContentKeyBindingV1 } from '@happier-dev/protocol/ephemeralRunner/machineContentKeyBinding';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodePlainMachineStoredContent} from '@happier-dev/protocol/machines/machineStoredContent';
import { sealBoxBundle} from '@happier-dev/protocol/crypto/boxBundle';
import { PREPARE_INITIAL_SESSION_GRANT_RECIPIENT_PATH_V1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { signAccountContentKeyBindingV1} from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { computeContentPublicKeyFingerprint} from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { computeSessionKeyDigestV1, openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionDisplayProjectionV1Schema, openSessionOwnerDisplayEnvelopeV1, openSessionSharedDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions';
import type { RunnerActivationBindingV1, RunnerEndpointFactsRecipientV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import { RunnerRuntimeBootstrapV1Schema } from '@happier-dev/protocol/ephemeralRunner/bootstrap';
import { Encryption } from '@/sync/encryption/encryption';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { acceptRunnerCreatorActivationBinding, getOrCreateRunnerMaterializationRequest, readAcceptedRunnerCreatorActivationBinding, RunnerCreatorLaunchCustodyUnavailableError, writePreparedRunnerCreatorLaunchCustody, writeReviewedRunnerCreatorLaunchCustody } from './runnerCreatorLaunchCustody';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { removeRunnerCreatorCustodyForActivation } from './runnerCreatorDraftRemoval';
import { createRunnerActivationClient, RunnerActivationClientError } from '@/sync/api/ephemeralRunner/runnerActivationClient';
import {
    createRunnerActivationKeyCustody,
    openRunnerActivationKeyCustody,
    RunnerActivationKeyUnavailableError,
    readRunnerActivationSigningKey,
} from './runnerActivationKeyCustody';
import {
    loadRunnerCreatorMachineContentKeyTrust,
    resetRunnerCreatorMachineContentKeyTrustProjectionForTests,
} from './runnerCreatorMachineContentKeyTrust';
import {
    buildRunnerMaterializationRequestV1,
    prepareRunnerActivationReviewV1,
    prepareAndStoreRunnerActivationReviewV1,
    RunnerMaterializationPreparationError,
    type RunnerReviewCustodyV1,
} from './runnerMaterialization';

const preparedAuthoring: RunnerPreparedAuthoringV1 = {
    v: 1,
    actionsSettings: { v: 1, actions: {} },
    mcpMaterial: null,
    authoring: {
        targetType: 'new_session',
        executionTarget: { kind: 'temporary_computer', serverId: 'srv_runner', artifactTarget: 'linux-x64', workspace: { kind: 'choose_on_endpoint' } },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.codex', localId: 'codex' } },
        permissionMode: 'default', modelSelection: { v: 1, ref: { agentTargetKey: 'agent:happier.codex/codex', providerConnectionId: null, modelId: 'gpt-5' }, updatedAt: 1 },
        transcriptStorage: 'persisted', profileId: null, environmentVariables: null,
        capabilitySelection: { mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: [] } },
        connectedServices: null, acpSessionModeId: null, sessionConfigOptionOverrides: null,
        checkoutCreationDraft: null, resumeSessionId: null, terminal: null,
        windowsRemoteSessionLaunchMode: null, windowsRemoteSessionConsole: null, windowsTerminalWindowName: null,
        access: null, primaryTeamId: null,
        organizationPlacement: { folderId: null, tagIds: [] },
    },
    agentPluginDistribution: null,
    composer: { text: 'Inspect the project', references: [], attachments: [] },
    files: [],
    attachmentDestination: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/uploads', vcsIgnoreStrategy: 'git_info_exclude', vcsIgnoreWritesEnabled: true },
};

const credentialSelectionBinding = {
    v: 1 as const,
    resourceId: 'resource-a',
    brokerMachineId: 'broker-a',
    revision: 1,
    application: {
        agentTargetKey: 'agent:happier.codex/codex',
        implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
        endpointTemplateId: 'responses',
        protocol: 'openai-responses' as const,
    },
    sourceRevision: 'source-revision-1',
};
const reviewedProviderModel = {
    selection: { kind: 'team_credential_provider_model' as const, resourceId: 'resource-a', teamId: 'team-a', expectedResourceRevision: 1, deliveryMode: 'brokered' as const, agentTargetKey: 'agent:happier.codex/codex', modelId: 'gpt-5' },
    descriptor: { id: 'gpt-5', name: 'GPT-5' },
    application: credentialSelectionBinding.application,
    sourceRevision: credentialSelectionBinding.sourceRevision,
    availability: 'available' as const,
};
const displayFacts = {
    v: 1 as const,
    homeId: 'srv_runner',
    homeName: 'Acme Home',
    requesterId: 'creator',
    requesterName: 'Alice Example',
    credentialScope: { kind: 'team' as const, teamId: 'team-a', teamName: 'Platform 🌍' },
};

const runnerXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(69));

const endpointFactsContent = {
    v: 1 as const,
    directory: '/work/project',
    machine: {
        host: 'runner.example.test',
        platform: 'linux' as const,
        happyCliVersion: '0.3.0',
        happyHomeDir: '/runner/home',
        homeDir: '/runner/home',
    },
};

function claimedFixture(
    recipient: RunnerEndpointFactsRecipientV1 = { mode: 'plain', creatorAccountId: 'creator' },
    creatorActivation?: Readonly<{ activationId: string; key: tweetnacl.SignKeyPair }>,
    encryptedContent: unknown = endpointFactsContent,
    sealFacts?: (binding: RunnerActivationBindingV1) => string,
    submittedAuthoring = preparedAuthoring,
) {
    const activationKey = creatorActivation?.key ?? tweetnacl.sign.keyPair();
    const installationKey = tweetnacl.sign.keyPair();
    const binding = {
        activationId: creatorActivation?.activationId ?? '00000000-0000-4000-8000-000000000007',
        homeServerIdentityId: 'srv_runner',
        creatorAccountId: 'creator', creatorTokenEpoch: 1, activationExpiresAt: null, workspace: { kind: 'choose_on_endpoint' as const },
        sessionId: 'session-a', machineId: 'machine-a',
        activationSigningPublicKey: encodeBase64(activationKey.publicKey, 'base64url'),
        authoringCommitment: computeRunnerAuthoringCommitmentV1(submittedAuthoring),
        artifact: { product: 'happier-runner' as const, version: '0.3.0', target: 'linux-x64' as const, sha256: 'a'.repeat(64) },
        endpointFactsRecipient: recipient,
    };
    const claim = signRunnerClaimV1({
        payload: {
            v: 1, purpose: 'happier.ephemeral-session-runner.claim', binding,
            installation: {
                installationId: 'runner-installation', publicKey: encodeBase64(installationKey.publicKey, 'base64url'),
                installationXWingPublicKey: encodeBase64(runnerXWing.publicKey, 'base64url'),
                proof: signMachineInstallationProof({ payload: { version: 1, installationId: 'runner-installation', machineId: binding.machineId, accountId: binding.creatorAccountId, installationXWingPublicKey: encodeBase64(runnerXWing.publicKey, 'base64url') }, privateKey: installationKey.secretKey }),
            }, protocolEpoch: 1,
        }, activationSecretKey: activationKey.secretKey,
    });
    const facts = signRunnerEndpointFactsV1({
        payload: { v: 1, purpose: 'happier.ephemeral-session-runner.endpoint-facts', claim: claim.payload, content: recipient.mode === 'plain'
            ? { t: 'plain', v: endpointFactsContent }
            : { t: 'encrypted', c: sealFacts?.(binding) ?? encodeBase64(sealBoxBundle({ plaintext: new TextEncoder().encode(JSON.stringify(encryptedContent)), recipientPublicKey: decodeBase64(recipient.contentPublicKey, 'base64url'), randomBytes: tweetnacl.randomBytes }), 'base64url') } },
        activationSecretKey: activationKey.secretKey, installationSecretKey: installationKey.secretKey,
    });
    return { activationKey, installationKey, binding, claim, projection: {
        ...binding, draftId: 'draft-a', state: 'claimed' as const, closeReason: null, progressPhase: null,
        claim, endpointFacts: { status: 'available' as const, facts }, review: null, consent: null, readiness: null, materialization: null,
    } };
}

function brokerReadinessRequest(
    fixture: ReturnType<typeof claimedFixture>,
    review: Readonly<{ launchManifestCommitment: string; agentTargetKey: string;
        credentialSelectionBinding: Readonly<{ resourceId: string; brokerMachineId: string }> }>,
    modelId: string,
) {
    return signRunnerBrokerReadinessRequestV1({
        facts: {
            v: 1,
            kind: 'provider_broker_readiness',
            homeServerIdentityId: fixture.binding.homeServerIdentityId,
            activationId: fixture.binding.activationId,
            launchManifestCommitment: review.launchManifestCommitment,
            resourceId: review.credentialSelectionBinding.resourceId,
            agentTargetKey: review.agentTargetKey,
            modelId,
            protocol: 'openai-responses',
            initiator: {
                installationId: fixture.claim.payload.installation.installationId,
                endpointId: 'a'.repeat(64),
            },
            target: {
                machineId: review.credentialSelectionBinding.brokerMachineId,
                endpointId: 'b'.repeat(64),
            },
        },
        claim: fixture.claim,
        activationSecretKey: fixture.activationKey.secretKey,
        installationSecretKey: fixture.installationKey.secretKey,
    });
}

const creatorScope = { serverId: 'srv_runner', accountId: 'creator' } as const;

/**
 * Creates the exact device-local activation custody a creator holds after
 * package creation, then returns the same identity the published activation
 * binding names. The Machine-content-key proof is signed with it, so no
 * Account signing key is involved for any credential kind.
 */
async function claimedFixtureWithCreatorCustody(
    recipient: RunnerEndpointFactsRecipientV1,
    encryptedContent: unknown = endpointFactsContent,
) {
    const custody = await createRunnerActivationKeyCustody(creatorScope);
    const secretKey = decodeBase64(await readRunnerActivationSigningKey(creatorScope, custody), 'base64url');
    return claimedFixture(recipient, {
        activationId: custody.activationId,
        key: tweetnacl.sign.keyPair.fromSecretKey(secretKey),
    }, encryptedContent);
}

async function signCurrentRecipient(fixture: ReturnType<typeof claimedFixture>, signing: tweetnacl.SignKeyPair, xWingPublicKey: Uint8Array) {
    const mlDsaSeed = new Uint8Array(32).fill(95);
    const recipientEd25519Pk = encodeBase64(signing.publicKey, 'base64url');
    const binding = {
        v: 1 as const, homeId: fixture.binding.homeServerIdentityId, accountId: fixture.binding.creatorAccountId,
        ed25519Pk: recipientEd25519Pk, predecessorInstallations: [],
        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(mlDsaSeed), 'base64url'),
        xWingDraft11Pk: encodeBase64(xWingPublicKey, 'base64url'),
    };
    return { recipientEd25519Pk, signedXWingRecipient: { binding,
        incumbentSignature: encodeBase64(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), signing.secretKey), 'base64url'),
        possessionSignature: encodeBase64(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), mlDsaSeed, tweetnacl.randomBytes), 'base64url'),
    } };
}

const noRecipientRequest = async () => {
    throw new Error('Unexpected initial recipient request');
};

describe('creator Runner review and materialization', () => {
    let storedValues: Map<string, string>;
    const testPlatform = Platform.OS;
    beforeEach(() => {
        storedValues = new Map();
        resetRunnerCreatorMachineContentKeyTrustProjectionForTests();
        vi.stubGlobal('window', { localStorage: {
            getItem: (key: string) => storedValues.get(key) ?? null,
            setItem: (key: string, value: string) => { storedValues.set(key, value); },
            removeItem: (key: string) => { storedValues.delete(key); },
        } });
    });
    afterEach(() => {
        Reflect.set(Platform, 'OS', testPlatform);
        resetRunnerCreatorMachineContentKeyTrustProjectionForTests();
        vi.unstubAllGlobals();
    });
    it('projects retired encrypted endpoint content only after authenticating the untouched ciphertext', async () => {
        const accountSecret = new Uint8Array(32).fill(73);
        const encryption = await Encryption.create(accountSecret);
        const signing = tweetnacl.sign.keyPair.fromSeed(accountSecret);
        const fixture = await claimedFixtureWithCreatorCustody({
            mode: 'e2ee', creatorAccountId: 'creator',
            accountSigningPublicKey: encodeBase64(signing.publicKey, 'base64url'),
            contentPublicKey: encodeBase64(encryption.contentDataKey, 'base64url'),
            contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey, contentPublicKey: encryption.contentDataKey,
            }), 'base64url'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
        }, { ...endpointFactsContent, retiredFactsField: true,
            machine: { ...endpointFactsContent.machine, retiredMachineField: true } });
        const prepared = await prepareRunnerActivationReviewV1({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', { token: 'token', secret: encodeBase64(accountSecret, 'base64url') }),
            projection: fixture.projection, expectedBinding: fixture.binding, preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials: { token: 'token', secret: encodeBase64(accountSecret, 'base64url') }, encryption,
        });
        expect(prepared.custody.launchManifest.endpointFacts).toEqual(endpointFactsContent);
        expect(prepared.custody.launchManifest.connectedServiceReviewBindings).toEqual({ v: 1, bindings: [] });
        await expect(prepareRunnerActivationReviewV1({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', { token: 'token', secret: encodeBase64(accountSecret, 'base64url') }),
            projection: { ...fixture.projection, endpointFacts: { ...fixture.projection.endpointFacts,
                facts: { ...fixture.projection.endpointFacts.facts, activationSignature: 'A'.repeat(86) } } },
            expectedBinding: fixture.binding, preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials: { token: 'token', secret: encodeBase64(accountSecret, 'base64url') }, encryption,
        })).rejects.toMatchObject({ code: 'runner_endpoint_facts_unavailable' });
    });
    it('rejects a later Home-substituted binding instead of replacing accepted creator custody', async () => {
        const values = new Map<string, string>();
        vi.stubGlobal('window', { localStorage: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => { values.set(key, value); },
            removeItem: (key: string) => { values.delete(key); },
        } });
        try {
            const fixture = claimedFixture();
            const scope = { serverId: 'srv_runner', accountId: 'creator' };
            const prepared = await prepareRunnerActivationReviewV1({
                projection: fixture.projection, expectedBinding: fixture.binding, preparedAuthoring,
                credentialSelectionBinding, reviewedProviderModel, displayFacts,
                credentials: { token: 'token' }, encryption: null,
            });
            expect(prepared.review.endpointFactsProof).toEqual({
                activationSignature: fixture.projection.endpointFacts.facts.activationSignature,
                installationSignature: fixture.projection.endpointFacts.facts.installationSignature,
            });
            expect(prepared.review.authoringCommitment).toBe(fixture.binding.authoringCommitment);
            await writePreparedRunnerCreatorLaunchCustody({ scope, activationId: fixture.binding.activationId, preparedAuthoring });
            await acceptRunnerCreatorActivationBinding(scope, fixture.projection);
            expect(await readAcceptedRunnerCreatorActivationBinding(scope, fixture.binding.activationId, fixture.projection)).toEqual(fixture.binding);
            const retained = [...values.entries()];
            await expect(readAcceptedRunnerCreatorActivationBinding(scope, fixture.binding.activationId, {
                ...fixture.projection, machineId: 'substituted-machine',
            })).rejects.toMatchObject({ code: 'runner_creator_launch_custody_unavailable' });
            await expect(writeReviewedRunnerCreatorLaunchCustody({
                scope, activationId: fixture.binding.activationId,
                custody: { ...prepared.custody, binding: { ...fixture.binding, machineId: 'substituted-machine' } },
            })).rejects.toMatchObject({ code: 'runner_creator_launch_custody_unavailable' });
            expect([...values.entries()]).toEqual(retained);
        } finally {
            vi.unstubAllGlobals();
        }
    });
    it('reports absent endpoint facts as the typed unavailable result rather than failing on the projection', async () => {
        const fixture = claimedFixture();
        // A claimed activation whose winning endpoint has not published facts
        // yet projects `endpointFacts: null`, which review must refuse through
        // its own contract instead of reading the missing projection.
        let caught: unknown;
        try {
            await prepareRunnerActivationReviewV1({
                projection: { ...fixture.projection, endpointFacts: null },
                expectedBinding: fixture.binding, preparedAuthoring,
                credentialSelectionBinding, reviewedProviderModel, displayFacts,
                credentials: { token: 'token' }, encryption: null,
            });
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(RunnerMaterializationPreparationError);
        expect(caught).toMatchObject({ code: 'runner_endpoint_facts_unavailable' });
    });
    it('opens the current Account endpoint facts and prepares review with rotated-only custody', async () => {
        const incumbent = tweetnacl.sign.keyPair();
        const retired = tweetnacl.box.keyPair();
        const currentSecret = new Uint8Array(32).fill(83);
        const root = deriveAccountContentRootV2(currentSecret);
        const xWing = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
        const signingSeed = new Uint8Array(32).fill(84);
        const digest = encodeBase64(new Uint8Array(32).fill(85), 'base64url');
        const recipientEd25519Pk = encodeBase64(incumbent.publicKey, 'base64url');
        const currentBinding = {
            v: 2 as const, homeId: creatorScope.serverId, accountId: creatorScope.accountId,
            ed25519Pk: recipientEd25519Pk,
            mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
            xWingDraft11Pk: encodeBase64(xWing.publicKey, 'base64url'),
            previousBindingDigest: digest, historyDigest: digest,
            expectedPasswordRevision: null, passwordEnvelopeDigest: null,
        };
        const recipient = {
            mode: 'e2ee' as const, creatorAccountId: 'creator',
            accountSigningPublicKey: recipientEd25519Pk,
            contentPublicKey: encodeBase64(retired.publicKey, 'base64url'),
            contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                accountSigningSecretKey: incumbent.secretKey, contentPublicKey: retired.publicKey,
            }), 'base64url'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(retired.publicKey),
            accountRecipient: { recipientEd25519Pk, signedXWingRecipient: {
                binding: currentBinding, possessionSignature: encodeBase64(await signAccountMlDsa65(
                    createAccountRecoveryRotationPossessionSigningInputV1(currentBinding), signingSeed, tweetnacl.randomBytes,
                ), 'base64url'),
            } },
        };
        const custody = await createRunnerActivationKeyCustody(creatorScope);
        const secretKey = decodeBase64(await readRunnerActivationSigningKey(creatorScope, custody), 'base64url');
        const kem = await loadXWingDraft11();
        const fixture = claimedFixture(recipient, {
            activationId: custody.activationId, key: tweetnacl.sign.keyPair.fromSecretKey(secretKey),
        }, endpointFactsContent, binding => encodeBase64(sealXWingBoxV1({
            plaintext: new TextEncoder().encode(JSON.stringify(endpointFactsContent)),
            recipientPublicKey: xWing.publicKey,
            purpose: 'runner-endpoint-facts',
            context: new TextEncoder().encode(createCanonicalJsonSigningInput(binding)),
            kem, randomBytes: tweetnacl.randomBytes,
        }), 'base64url'));
        const encryption = Encryption.createForRotatedAccount({
            readContentRoot: async () => root.slice(),
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(xWing.publicKey),
        });
        const credentials = { token: 'token', secret: encodeBase64(currentSecret, 'base64url'), recoveryLocator: recipientEd25519Pk };
        const material = { type: 'contentRoot' as const, contentRoot: root };
        const accountOwnerContent = { material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 12 }) };
        const prepareInput = {
            projection: fixture.projection, expectedBinding: fixture.binding, preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials, encryption, accountOwnerContent,
        };
        await expect(prepareRunnerActivationReviewV1({
            ...prepareInput,
            encryption: Encryption.createForRotatedAccount({
                readContentRoot: async () => new Uint8Array(32).fill(91),
                contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(xWing.publicKey),
            }),
        })).rejects.toMatchObject({ code: 'runner_endpoint_facts_unavailable' });
        const prepared = await prepareRunnerActivationReviewV1(prepareInput);
        expect(prepared.custody.launchManifest.endpointFacts).toEqual(endpointFactsContent);
        expect(prepared.custody.launchManifest.connectedServiceReviewBindings).toEqual({ v: 1, bindings: [] });
        const binding = prepared.review.machineContentKeyBinding;
        expect(openRunnerMachineContentKeyVerifierFactV1({
            ciphertext: binding?.creatorVerifierFactCiphertext, material,
            expectedActivationId: fixture.binding.activationId, expectedMachineId: fixture.binding.machineId,
        })).toBe(fixture.binding.activationSigningPublicKey);
        const consent = signRunnerConsentV1({
            payload: { v: 1, purpose: 'happier.ephemeral-session-runner.consent', allow: true, claim: fixture.claim.payload,
                launchManifestCommitment: prepared.review.launchManifestCommitment },
            activationSecretKey: fixture.activationKey.secretKey, installationSecretKey: fixture.installationKey.secretKey,
        });
        const readiness = signRunnerReadinessV1({
            payload: {
                v: 1, purpose: 'happier.ephemeral-session-runner.readiness', claim: fixture.claim.payload,
                launchManifestCommitment: prepared.review.launchManifestCommitment,
                installation: { agentTarget: preparedAuthoring.authoring.agentTarget!, agentRuntimeId: 'codex', executablePath: '/runner/agent', authoritativeVersion: null },
                credentialSelectionBinding: prepared.review.credentialSelectionBinding,
                brokerReadinessRequest: brokerReadinessRequest(fixture, prepared.review, reviewedProviderModel.selection.modelId),
            }, activationSecretKey: fixture.activationKey.secretKey, installationSecretKey: fixture.installationKey.secretKey,
        });
        const request = await buildRunnerMaterializationRequestV1({
            projection: { ...fixture.projection, state: 'consented', review: prepared.review, consent, readiness },
            custody: prepared.custody, credentials, encryption, accountOwnerContent, tag: 'rotated-runner', agentState: null,
            request: noRecipientRequest,
            assertCurrent: () => {},
        });
        const bootstrap = RunnerRuntimeBootstrapV1Schema.parse(await openRunnerPacketV1({ packet: 'runtime-bootstrap',
            claim: fixture.claim.payload, sealed: request.sealedBootstrap, recipient: runnerXWing }));
        expect(bootstrap.storedContent.mode).toBe('e2ee');
        if (bootstrap.storedContent.mode !== 'e2ee') throw new Error('Expected encrypted Runner Session');
        const sessionKey = decodeBase64(bootstrap.storedContent.sessionDataEncryptionKey, 'base64url');
        expect(await openEncryptedDataKeyEnvelopeV1({
            envelope: decodeBase64(request.session.dataEncryptionKey!, 'base64'), recipient: xWing, purpose: 'session', kem,
        })).toEqual(sessionKey);
        expect(await openEncryptedDataKeyEnvelopeV1({
            envelope: decodeBase64(request.machine.dataEncryptionKey, 'base64'), recipient: xWing, purpose: 'machine', kem,
        })).toEqual(prepared.custody.machineContentKey);
        expect(request.accountRecipientAdmission?.activationSignature).toBeTruthy();
    });

    it('materializes a reviewed encrypted launch, replays a failed write and releases creator custody at settlement', async () => {
        const accountSecret = new Uint8Array(32).fill(73);
        const credentials = { token: 'token', secret: encodeBase64(accountSecret, 'base64url') };
        const encryption = await Encryption.create(accountSecret);
        const accountOwnerContent = createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials);
        const signing = tweetnacl.sign.keyPair.fromSeed(accountSecret);
        const fixture = await claimedFixtureWithCreatorCustody({
            mode: 'e2ee', creatorAccountId: creatorScope.accountId,
            accountSigningPublicKey: encodeBase64(signing.publicKey, 'base64url'),
            contentPublicKey: encodeBase64(encryption.contentDataKey, 'base64url'),
            contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: encryption.contentDataKey }), 'base64url'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
        });
        const { activationId, sessionId, machineId } = fixture.binding;
        await writePreparedRunnerCreatorLaunchCustody({ scope: creatorScope, activationId, preparedAuthoring });
        await acceptRunnerCreatorActivationBinding(creatorScope, fixture.projection);
        const prepared = await prepareRunnerActivationReviewV1({
            accountOwnerContent, projection: fixture.projection, expectedBinding: fixture.binding, preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts, credentials, encryption,
        });
        await writeReviewedRunnerCreatorLaunchCustody({ scope: creatorScope, activationId, custody: prepared.custody });
        let published: RunnerActivationProjectionV1 = { ...fixture.projection, review: prepared.review };
        const writes: RunnerMaterializationRequestV1[] = [];
        const client = createRunnerActivationClient(async (path, init) => {
            if (path === ephemeralRunnerActivationPathV1(activationId)) return Response.json(published);
            expect(path).toBe(ephemeralRunnerMaterializationPathV1(activationId));
            expect(init?.method).toBe('PUT');
            writes.push(RunnerMaterializationRequestV1Schema.parse(JSON.parse(String(init?.body))));
            if (writes.length === 1) return new Response(null, { status: 503 });
            return Response.json({ status: 'materialized', result: { v: 1, activationId, sessionId, machineId } });
        });
        const existingPublicRef = { v: 1, activationId, createdOnDeviceLabel: 'Creator device' } as const;
        const hook = await renderHook(() => useTemporaryComputerLaunch({
            client,
            serverId: creatorScope.serverId,
            draftId: fixture.projection.draftId,
            existingPublicRef,
            prepareActivation: async () => { throw new Error('Already created'); },
            persistPublicRef: () => { throw new Error('Already persisted'); },
            materialize: async (projection) => client.materialize(await getOrCreateRunnerMaterializationRequest({
                scope: creatorScope, activationId, projection,
                build: (custody) => buildRunnerMaterializationRequestV1({
                    projection, custody, credentials, encryption, accountOwnerContent,
                    tag: 'runner-session', agentState: null, request: noRecipientRequest, assertCurrent: () => {},
                }),
            })),
            onMaterialized: () => removeRunnerCreatorCustodyForActivation(creatorScope, activationId),
        }));
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('waiting_for_approval'));
        const { contentRoot } = resolveAccountScopedCryptoMaterialFromCredentials(credentials, true);
        const xWing = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot!));
        published = {
            ...published,
            state: 'consented',
            accountRecipient: await signCurrentRecipient(fixture, signing, xWing.publicKey),
            consent: signRunnerConsentV1({
                payload: { v: 1, purpose: 'happier.ephemeral-session-runner.consent', allow: true, claim: fixture.claim.payload, launchManifestCommitment: prepared.review.launchManifestCommitment },
                activationSecretKey: fixture.activationKey.secretKey, installationSecretKey: fixture.installationKey.secretKey,
            }),
            readiness: signRunnerReadinessV1({
                payload: {
                    v: 1, purpose: 'happier.ephemeral-session-runner.readiness', claim: fixture.claim.payload,
                    launchManifestCommitment: prepared.review.launchManifestCommitment,
                    installation: { agentTarget: preparedAuthoring.authoring.agentTarget!, agentRuntimeId: 'codex', executablePath: '/runner/agent', authoritativeVersion: null },
                    credentialSelectionBinding: prepared.review.credentialSelectionBinding,
                    brokerReadinessRequest: brokerReadinessRequest(fixture, prepared.review, reviewedProviderModel.selection.modelId),
                },
                activationSecretKey: fixture.activationKey.secretKey, installationSecretKey: fixture.installationKey.secretKey,
            }),
        };
        await act(async () => { await hook.getCurrent().refresh(); });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('failed'));
        expect(hook.getCurrent().error).toBeInstanceOf(RunnerActivationClientError);
        expect(hook.getCurrent().error).toMatchObject({ status: 503, retryable: true });
        expect(writes).toHaveLength(1);
        expect(writes[0]?.accountRecipientAdmission?.activationSignature).toBeTruthy();
        await expect(openRunnerActivationKeyCustody(creatorScope, activationId)).resolves.toMatchObject({
            activationSigningPublicKey: fixture.binding.activationSigningPublicKey,
        });

        await act(async () => { await hook.getCurrent().retry(); });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('succeeded'));
        expect(writes).toEqual([writes[0], writes[0]]);
        await expect(openRunnerActivationKeyCustody(creatorScope, activationId)).rejects.toBeInstanceOf(RunnerActivationKeyUnavailableError);
        await expect(readAcceptedRunnerCreatorActivationBinding(creatorScope, activationId, published)).rejects.toBeInstanceOf(RunnerCreatorLaunchCustodyUnavailableError);
    });

    it.each(['before', 'after'] as const)('uses the admitted Account material in runner storage %s rotation', async (rotation) => {
        const accountSecret = new Uint8Array(32).fill(73);
        const encryption = await Encryption.create(accountSecret);
        const credentials = { token: 'token', secret: encodeBase64(accountSecret, 'base64url') };
        const materializationCredentials = rotation === 'before' ? credentials : {
            token: credentials.token,
            secret: encodeBase64(new Uint8Array(32).fill(74), 'base64url'),
            recoveryLocator: encodeBase64(new Uint8Array(32).fill(75), 'base64url'),
            legacyContentKey: encodeBase64(encryption.getContentPrivateKey(), 'base64url'),
        };
        const material = resolveAccountScopedCryptoMaterialFromCredentials(materializationCredentials, true);
        const accountOwnerContent = {
            material,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: rotation === 'after' ? 12 : null }),
        };
        const signing = tweetnacl.sign.keyPair.fromSeed(accountSecret);
        const fixture = await claimedFixtureWithCreatorCustody({
            mode: 'e2ee', creatorAccountId: 'creator',
            accountSigningPublicKey: encodeBase64(signing.publicKey, 'base64url'),
            contentPublicKey: encodeBase64(encryption.contentDataKey, 'base64url'),
            contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: encryption.contentDataKey }), 'base64url'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
        });
        const prepared = await prepareRunnerActivationReviewV1({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials),
            projection: fixture.projection, expectedBinding: fixture.binding, preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials, encryption,
        });
        expect(prepared.custody.machineContentKey).toHaveLength(32);
        expect(prepared.custody.machineContentKey).not.toEqual(accountSecret);
        expect(prepared.custody.machineContentKey).not.toEqual(encryption.getContentPrivateKey());
        expect(prepared.review.machineContentKeyBinding).toEqual(prepared.custody.launchManifest.machineContentKeyBinding);
        const consent = signRunnerConsentV1({
            payload: { v: 1, purpose: 'happier.ephemeral-session-runner.consent', allow: true, claim: fixture.claim.payload, launchManifestCommitment: prepared.review.launchManifestCommitment },
            activationSecretKey: fixture.activationKey.secretKey, installationSecretKey: fixture.installationKey.secretKey,
        });
        const readiness = signRunnerReadinessV1({
            payload: {
                v: 1, purpose: 'happier.ephemeral-session-runner.readiness', claim: fixture.claim.payload,
                launchManifestCommitment: prepared.review.launchManifestCommitment,
                installation: { agentTarget: preparedAuthoring.authoring.agentTarget!, agentRuntimeId: 'codex', executablePath: '/runner/agent', authoritativeVersion: null },
                credentialSelectionBinding: prepared.review.credentialSelectionBinding,
                brokerReadinessRequest: brokerReadinessRequest(
                    fixture,
                    prepared.review,
                    prepared.custody.launchManifest.reviewedProviderModel.selection.modelId,
                ),
            }, activationSecretKey: fixture.activationKey.secretKey, installationSecretKey: fixture.installationKey.secretKey,
        });
        const recipientContent = tweetnacl.box.keyPair();
        const recipientSigning = tweetnacl.sign.keyPair();
        const recipientContentSignature = signAccountContentKeyBindingV1({
            accountSigningSecretKey: recipientSigning.secretKey,
            contentPublicKey: recipientContent.publicKey,
        });
        const prepareRecipient = vi.fn(async (path: string, init: RequestInit) => {
            expect(path).toBe(PREPARE_INITIAL_SESSION_GRANT_RECIPIENT_PATH_V1);
            const { recipientAccountId } = JSON.parse(String(init.body));
            return Response.json(recipientAccountId === 'ready-reader' ? {
                kind: 'legacy',
                recipientAccountId,
                recipientEd25519Pk: encodeBase64(recipientSigning.publicKey, 'base64url'),
                contentPublicKey: encodeBase64(recipientContent.publicKey, 'base64'),
                contentPublicKeySig: encodeBase64(recipientContentSignature, 'base64'),
            } : { kind: 'unavailable', recipientAccountId, reason: 'encryption_setup_required' });
        });
        const xWing = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(material.contentRoot!));
        const accountRecipient = await signCurrentRecipient(fixture, signing, xWing.publicKey);
        const input = {
            projection: { ...fixture.projection, state: 'consented', review: prepared.review, consent, readiness,
                accountRecipient },
            custody: prepared.custody, credentials: materializationCredentials, encryption, accountOwnerContent, tag: 'runner-session',
            agentState: null,
            initialAccess: undefined,
            request: prepareRecipient,
            assertCurrent: () => {},
        };
        const request = await buildRunnerMaterializationRequestV1(input);
        {
            await writePreparedRunnerCreatorLaunchCustody({ scope: creatorScope, activationId: fixture.binding.activationId, preparedAuthoring });
            await acceptRunnerCreatorActivationBinding(creatorScope, fixture.projection);
            await writeReviewedRunnerCreatorLaunchCustody({ scope: creatorScope, activationId: fixture.binding.activationId, custody: prepared.custody });
            const { accountRecipientAdmission: _admission, ...predecessorRequest } = request;
            const args = { scope: creatorScope, activationId: fixture.binding.activationId, projection: input.projection };
            await getOrCreateRunnerMaterializationRequest({
                ...args, projection: { ...input.projection, state: 'materialized', materialization: { sessionId: fixture.binding.sessionId, machineId: fixture.binding.machineId } }, build: async () => predecessorRequest,
            });
            await expect(getOrCreateRunnerMaterializationRequest({ ...args, build: async () => request })).resolves.toEqual(request);
            await expect(getOrCreateRunnerMaterializationRequest({
                ...args, projection: { ...input.projection, state: 'materialized', materialization: { sessionId: fixture.binding.sessionId, machineId: fixture.binding.machineId }, accountRecipient: undefined },
                build: async () => { throw new Error('Already committed'); },
            })).resolves.toEqual(request);
        }
        const bootstrap = RunnerRuntimeBootstrapV1Schema.parse(await openRunnerPacketV1({ packet: 'runtime-bootstrap',
            claim: fixture.claim.payload, sealed: request.sealedBootstrap, recipient: runnerXWing }));
        expect(bootstrap).toMatchObject({
            homeServerIdentityId: fixture.binding.homeServerIdentityId,
            activationId: fixture.binding.activationId,
            creatorAccountId: fixture.binding.creatorAccountId,
            sessionId: fixture.binding.sessionId,
            machineId: fixture.binding.machineId,
            installationId: fixture.claim.payload.installation.installationId,
            launchManifestCommitment: prepared.review.launchManifestCommitment,
        });
        expect(bootstrap.storedContent.mode).toBe('e2ee');
        if (bootstrap.storedContent.mode !== 'e2ee') throw new Error('Expected encrypted Session');
        expect(bootstrap.machineContent).toMatchObject({
            mode: 'e2ee',
            binding: {
                homeServerIdentityId: fixture.binding.homeServerIdentityId,
                creatorAccountId: fixture.binding.creatorAccountId,
                installationId: fixture.claim.payload.installation.installationId,
            },
        });
        const sessionKey = decodeBase64(bootstrap.storedContent.sessionDataEncryptionKey, 'base64url');
        expect(sessionKey).not.toEqual(accountSecret);
        expect(sessionKey).not.toEqual(encryption.getContentPrivateKey());
        expect(sessionKey).not.toEqual(prepared.custody.machineContentKey);
        expect(request.session.dataEncryptionKey).not.toBeNull();
        {
            const sessionEnvelope = decodeBase64(request.session.dataEncryptionKey!, 'base64');
            const machineEnvelope = decodeBase64(request.machine.dataEncryptionKey, 'base64');
            expect(readEncryptedDataKeyEnvelopeV1Tag(sessionEnvelope)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
            expect(readEncryptedDataKeyEnvelopeV1Tag(machineEnvelope)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
            const kem = await loadXWingDraft11();
            expect(await openEncryptedDataKeyEnvelopeV1({ envelope: sessionEnvelope, recipient: xWing, purpose: 'session', kem })).toEqual(sessionKey);
            expect(await openEncryptedDataKeyEnvelopeV1({ envelope: machineEnvelope, recipient: xWing, purpose: 'machine', kem })).toEqual(prepared.custody.machineContentKey);
            expect(prepareRecipient).not.toHaveBeenCalled();
            const sharedRequest = await buildRunnerMaterializationRequestV1({ ...input, initialAccess: { grants: [
                { subject: { kind: 'account', accountId: 'ready-reader' }, accessLevel: 'view', canApprovePermissions: false },
                { subject: { kind: 'account', accountId: 'pending-reader' }, accessLevel: 'view', canApprovePermissions: false },
                { subject: { kind: 'team', teamId: 'session-team' }, accessLevel: 'view', canApprovePermissions: false },
            ] } });
            const grants = sharedRequest.session.initialAccess?.grants;
            const readyGrant = grants?.[0];
            const envelope = readyGrant && 'accountEnvelopeInput' in readyGrant
                ? readyGrant.accountEnvelopeInput?.encryptedDataKey
                : undefined;
            const readerKey = envelope && openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(envelope, 'base64'), recipientSecretKeyOrSeed: recipientContent.secretKey,
            });
            if (!readerKey) throw new Error('Expected the direct reader to open the Session key');
            expect(await new AES256Encryption(readerKey).decrypt([decodeBase64(sharedRequest.session.metadata, 'base64')]))
                .toMatchObject([{ teamShareStatementV1: { v: 1, teamIds: ['session-team'] } }]);
            expect(grants?.slice(1)).toEqual([
                { subject: { kind: 'account', accountId: 'pending-reader' }, accessLevel: 'view', canApprovePermissions: false },
                { subject: { kind: 'team', teamId: 'session-team' }, accessLevel: 'view', canApprovePermissions: false },
            ]);
        }
        expect(await new AES256Encryption(sessionKey).decrypt([decodeBase64(request.session.metadata, 'base64')])).toEqual([{ v: 1 }]);
        expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: request.session.ownerMetadata, material })).toMatchObject({ ok: true, ownerMetadata: { sessionId: fixture.binding.sessionId,
            sessionKeyDigest: computeSessionKeyDigestV1(fixture.binding.sessionId, sessionKey), workspace: { path: '/work/project' } } });
        expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: request.session.ownerMetadata, material: { type: 'legacy', secret: sessionKey, contentRoot: sessionKey } })).toMatchObject({ ok: false });
        const display = SessionDisplayProjectionV1Schema.parse(request.session.displayProjectionV1);
        expect(display).toMatchObject({ sourceMetadataVersion: 0, metadataLayoutVersion: 1,
            shared: { t: 'encrypted' }, owner: { t: 'encrypted' } });
        expect(await openSessionSharedDisplayEnvelopeV1({
            sessionMode: 'e2ee', envelope: display.shared,
            decryptPayload: async (ciphertext) => (await new AES256Encryption(sessionKey)
                .decrypt([decodeBase64(ciphertext, 'base64')]))[0],
        })).toEqual({ ok: true, display: { v: 1 } });
        expect(openSessionOwnerDisplayEnvelopeV1({
            accountMode: 'e2ee', envelope: display.owner,
            material,
        })).toMatchObject({ ok: true, display: { path: '/work/project', host: 'runner.example.test',
            homeDir: '/runner/home', machineId: fixture.binding.machineId } });
        expect(openSessionOwnerDisplayEnvelopeV1({
            accountMode: 'e2ee', envelope: display.owner,
            material: { type: 'legacy', secret: sessionKey, contentRoot: sessionKey },
        })).toMatchObject({ ok: false });
        const machineEncryption = encryption.getMachineEncryption(fixture.binding.machineId);
        expect(machineEncryption).not.toBeNull();
        expect(await machineEncryption!.decryptMetadata(1, request.machine.metadata)).toEqual(endpointFactsContent.machine);

    });

    it('signs the scoped Machine key proof for a data-key credential that holds no Account signing key', async () => {
        const accountSecret = new Uint8Array(32).fill(59);
        const accountEncryption = await Encryption.create(accountSecret);
        const encryption = await Encryption.createFromContentKeyPair({
            publicKey: accountEncryption.contentDataKey,
            machineKey: accountEncryption.getContentPrivateKey(),
        });
        // The Account content-key binding is public material the Home projects.
        // This creator's credential carries no signing secret at all.
        const accountSigning = tweetnacl.sign.keyPair.fromSeed(accountSecret);
        const credentials = {
            token: 'token',
            encryption: {
                publicKey: encodeBase64(encryption.contentDataKey, 'base64'),
                machineKey: encodeBase64(encryption.getContentPrivateKey(), 'base64'),
            },
        };
        const fixture = await claimedFixtureWithCreatorCustody({
            mode: 'e2ee', creatorAccountId: 'creator',
            accountSigningPublicKey: encodeBase64(accountSigning.publicKey, 'base64url'),
            contentPublicKey: encodeBase64(encryption.contentDataKey, 'base64url'),
            contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                accountSigningSecretKey: accountSigning.secretKey,
                contentPublicKey: encryption.contentDataKey,
            }), 'base64url'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
        });

        const prepared = await prepareRunnerActivationReviewV1({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials),
            projection: fixture.projection, expectedBinding: fixture.binding, preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials, encryption,
        });

        const binding = prepared.review.machineContentKeyBinding!;
        expect(prepared.custody.machineContentKey).toHaveLength(32);
        expect(binding.machineContentKeyFingerprint)
            .toBe(computeRunnerMachineContentKeyFingerprintV1(prepared.custody.machineContentKey!));
        // The proof verifies against the creator's activation identity, and not
        // against the Account signing identity the Home publishes.
        const { accountSignatureBase64Url: _signature, ...payload } = binding;
        expect(verifyRunnerMachineContentKeyBindingV1({
            binding,
            expectedPayload: payload,
            expectedAccountSigningPublicKey: fixture.binding.activationSigningPublicKey,
        })).toEqual(binding);
        expect(verifyRunnerMachineContentKeyBindingV1({
            binding,
            expectedPayload: payload,
            expectedAccountSigningPublicKey: encodeBase64(accountSigning.publicKey, 'base64url'),
        })).toBeNull();
        // The creating device retains the exact verifier for a later read of the
        // published Machine row.
        await expect(loadRunnerCreatorMachineContentKeyTrust(creatorScope, fixture.binding.machineId))
            .resolves.toEqual({
                activationId: fixture.binding.activationId,
                activationSigningPublicKey: fixture.binding.activationSigningPublicKey,
            });
        // …and seals the same non-secret verifier for every other authorized
        // device of the Account, bound to this exact activation and Machine.
        const material = { type: 'dataKey', machineKey: encryption.getContentPrivateKey() } as const;
        expect(openRunnerMachineContentKeyVerifierFactV1({
            ciphertext: binding.creatorVerifierFactCiphertext,
            material,
            expectedActivationId: fixture.binding.activationId,
            expectedMachineId: fixture.binding.machineId,
        })).toBe(fixture.binding.activationSigningPublicKey);
        expect(openRunnerMachineContentKeyVerifierFactV1({
            ciphertext: binding.creatorVerifierFactCiphertext,
            material,
            expectedActivationId: fixture.binding.activationId,
            expectedMachineId: 'another-runner-machine',
        })).toBeNull();
    });

    it('refuses to sign the scoped Machine key without creator activation custody', async () => {
        const accountSecret = new Uint8Array(32).fill(61);
        const encryption = await Encryption.create(accountSecret);
        const accountSigning = tweetnacl.sign.keyPair.fromSeed(accountSecret);
        const fixture = claimedFixture({
            mode: 'e2ee', creatorAccountId: 'creator',
            accountSigningPublicKey: encodeBase64(accountSigning.publicKey, 'base64url'),
            contentPublicKey: encodeBase64(encryption.contentDataKey, 'base64url'),
            contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                accountSigningSecretKey: accountSigning.secretKey,
                contentPublicKey: encryption.contentDataKey,
            }), 'base64url'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
        });
        await expect(prepareRunnerActivationReviewV1({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', { token: 'token', secret: encodeBase64(accountSecret, 'base64url') }),
            projection: fixture.projection, expectedBinding: fixture.binding, preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials: { token: 'token', secret: encodeBase64(accountSecret, 'base64url') },
            encryption,
        })).rejects.toMatchObject({ code: 'runner_activation_signing_custody_unavailable' });
    });

    it('rejects readiness for an Agent other than the reviewed launch Agent', async () => {
        const fixture = claimedFixture();
        const prepared = await prepareRunnerActivationReviewV1({
            projection: fixture.projection,
            expectedBinding: fixture.binding,
            preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials: { token: 'token' },
            encryption: null,
        });
        const consent = signRunnerConsentV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.consent',
                allow: true,
                claim: fixture.claim.payload,
                launchManifestCommitment: prepared.review.launchManifestCommitment,
            },
            activationSecretKey: fixture.activationKey.secretKey,
            installationSecretKey: fixture.installationKey.secretKey,
        });
        const readiness = signRunnerReadinessV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.readiness',
                claim: fixture.claim.payload,
                launchManifestCommitment: prepared.review.launchManifestCommitment,
                installation: {
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.opencode', localId: 'opencode' } },
                    agentRuntimeId: 'opencode',
                    executablePath: '/runner/opencode',
                    authoritativeVersion: null,
                },
                credentialSelectionBinding: prepared.review.credentialSelectionBinding,
                brokerReadinessRequest: brokerReadinessRequest(
                    fixture,
                    prepared.review,
                    prepared.custody.launchManifest.reviewedProviderModel.selection.modelId,
                ),
            },
            activationSecretKey: fixture.activationKey.secretKey,
            installationSecretKey: fixture.installationKey.secretKey,
        });

        await expect(buildRunnerMaterializationRequestV1({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('plain', { token: 'token' }),
            projection: { ...fixture.projection, state: 'consented', review: prepared.review, consent, readiness },
            custody: prepared.custody,
            credentials: { token: 'token' },
            encryption: null,
            tag: 'runner-session',
            agentState: null,
            request: noRecipientRequest,
            assertCurrent: () => {},
        })).rejects.toMatchObject({ code: 'runner_review_mismatch' });
    });

    it('rejects endpoint Machine-fact substitution after creator review', async () => {
        const fixture = claimedFixture();
        const prepared = await prepareRunnerActivationReviewV1({
            projection: fixture.projection,
            expectedBinding: fixture.binding,
            preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials: { token: 'token' },
            encryption: null,
        });
        const consent = signRunnerConsentV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.consent',
                allow: true,
                claim: fixture.claim.payload,
                launchManifestCommitment: prepared.review.launchManifestCommitment,
            },
            activationSecretKey: fixture.activationKey.secretKey,
            installationSecretKey: fixture.installationKey.secretKey,
        });
        const readiness = signRunnerReadinessV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.readiness',
                claim: fixture.claim.payload,
                launchManifestCommitment: prepared.review.launchManifestCommitment,
                installation: {
                    agentTarget: preparedAuthoring.authoring.agentTarget!,
                    agentRuntimeId: 'codex',
                    executablePath: '/runner/agent',
                    authoritativeVersion: null,
                },
                credentialSelectionBinding: prepared.review.credentialSelectionBinding,
                brokerReadinessRequest: brokerReadinessRequest(
                    fixture,
                    prepared.review,
                    prepared.custody.launchManifest.reviewedProviderModel.selection.modelId,
                ),
            },
            activationSecretKey: fixture.activationKey.secretKey,
            installationSecretKey: fixture.installationKey.secretKey,
        });
        await expect(buildRunnerMaterializationRequestV1({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('plain', { token: 'token' }),
            projection: { ...fixture.projection, state: 'consented', review: prepared.review, consent, readiness },
            custody: {
                ...prepared.custody,
                launchManifest: {
                    ...prepared.custody.launchManifest,
                    endpointFacts: {
                        ...prepared.custody.launchManifest.endpointFacts,
                        machine: {
                            ...prepared.custody.launchManifest.endpointFacts.machine,
                            host: 'substituted.example.test',
                        },
                    },
                },
            },
            credentials: { token: 'token' },
            encryption: null,
            tag: 'runner-session',
            agentState: null,
            request: noRecipientRequest,
            assertCurrent: () => {},
        })).rejects.toMatchObject({ code: 'runner_review_mismatch' });
    });

    it('sends nothing when the Home names another X-Wing key for the Runner', async () => {
        const fixture = claimedFixture();
        const storeReview = vi.fn(async (activationId, review) => review);
        const other = await createXWingDraft11Recipient(new Uint8Array(32).fill(70));
        const { installation } = fixture.claim.payload;
        const claim = { ...fixture.claim, payload: { ...fixture.claim.payload,
            installation: { ...installation, installationXWingPublicKey: encodeBase64(other.publicKey, 'base64url') } } };
        const { facts } = fixture.projection.endpointFacts;
        await expect(prepareAndStoreRunnerActivationReviewV1({
            client: { storeReview } as never,
            projection: { ...fixture.projection, claim, endpointFacts: { status: 'available',
                facts: { ...facts, payload: { ...facts.payload, claim: claim.payload } } } },
            expectedBinding: fixture.binding, preparedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials: { token: 'token' }, encryption: null,
        })).rejects.toMatchObject({ code: 'runner_endpoint_facts_unavailable' });
        expect(storeReview).not.toHaveBeenCalled();
    });

    it('stores one sealed reviewed manifest, then builds the strict plain materialization request', async () => {
        const file = { id: 'notes', name: 'notes.txt', mimeType: 'text/plain', sizeBytes: 8, sha256: 'a'.repeat(64) };
        const submittedAuthoring = { ...preparedAuthoring, files: [file] };
        const fixture = claimedFixture(undefined, undefined, undefined, undefined, submittedAuthoring);
        const storeReview = vi.fn(async (activationId, review) => review);
        const prepared = await prepareAndStoreRunnerActivationReviewV1({
            client: { storeReview } as never,
            projection: fixture.projection, expectedBinding: fixture.binding, preparedAuthoring: submittedAuthoring,
            credentialSelectionBinding, reviewedProviderModel, displayFacts,
            credentials: { token: 'token' }, encryption: null,
        });
        expect((prepared.review as unknown as Record<string, unknown>).agentTargetKey)
            .toBe('agent:happier.codex/codex');
        expect(storeReview).toHaveBeenCalledWith(fixture.binding.activationId, prepared.review);
        expect(await openRunnerPacketV1({ packet: 'launch-manifest', claim: fixture.claim.payload,
            sealed: prepared.review.sealedLaunchManifest, recipient: runnerXWing })).toEqual(prepared.custody.launchManifest);

        const consent = signRunnerConsentV1({
            payload: { v: 1, purpose: 'happier.ephemeral-session-runner.consent', allow: true, claim: fixture.claim.payload, launchManifestCommitment: prepared.review.launchManifestCommitment },
            activationSecretKey: fixture.activationKey.secretKey, installationSecretKey: fixture.installationKey.secretKey,
        });
        const readiness = signRunnerReadinessV1({
            payload: {
                v: 1, purpose: 'happier.ephemeral-session-runner.readiness', claim: fixture.claim.payload,
                launchManifestCommitment: prepared.review.launchManifestCommitment,
                installation: { agentTarget: preparedAuthoring.authoring.agentTarget!, agentRuntimeId: 'codex', executablePath: '/runner/agent', authoritativeVersion: null },
                credentialSelectionBinding: prepared.review.credentialSelectionBinding,
                brokerReadinessRequest: brokerReadinessRequest(
                    fixture,
                    prepared.review,
                    prepared.custody.launchManifest.reviewedProviderModel.selection.modelId,
                ),
            }, activationSecretKey: fixture.activationKey.secretKey, installationSecretKey: fixture.installationKey.secretKey,
        });
        const prepareRecipient = vi.fn(async () => {
            throw new Error('Plain materialization must not request recipient key material');
        });
        const request = await buildRunnerMaterializationRequestV1({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('plain', { token: 'token' }),
            projection: { ...fixture.projection, state: 'consented', review: prepared.review, consent, readiness },
            custody: prepared.custody, credentials: { token: 'token' }, encryption: null, tag: 'runner-session',
            agentState: null,
            initialAccess: {
                grants: [{
                    subject: { kind: 'account', accountId: 'plain-recipient' },
                    accessLevel: 'view',
                    canApprovePermissions: false,
                    accountEnvelopeInput: {
                        v: 1,
                        encryptedDataKey: encodeBase64(new Uint8Array(105), 'base64'),
                    },
                }],
            },
            request: prepareRecipient,
            assertCurrent: () => {},
        });
        expect(request).toMatchObject({
            v: 1, activationId: fixture.binding.activationId,
            session: {
                requestedEncryptionMode: 'plain',
                dataEncryptionKey: null,
                displayProjectionV1: {
                    v: 1,
                    sourceMetadataVersion: 0,
                    metadataLayoutVersion: 1,
                    shared: { t: 'plain' },
                    owner: { t: 'plain' },
                },
            },
            machine: { dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, runnerContentKeyBinding: null },
        });
        expect(prepareRecipient).not.toHaveBeenCalled();
        const display = SessionDisplayProjectionV1Schema.parse(request.session.displayProjectionV1);
        expect(await openSessionSharedDisplayEnvelopeV1({
            sessionMode: 'plain', envelope: display.shared,
        })).toEqual({ ok: true, display: { v: 1 } });
        expect(openSessionOwnerDisplayEnvelopeV1({
            accountMode: 'plain', envelope: display.owner,
        })).toMatchObject({ ok: true, display: { path: '/work/project', host: 'runner.example.test',
            homeDir: '/runner/home', machineId: fixture.binding.machineId } });
        expect(request.session.initialAccess?.grants).toEqual([{
            subject: { kind: 'account', accountId: 'plain-recipient' },
            accessLevel: 'view',
            canApprovePermissions: false,
        }]);
        expect(decodePlainMachineStoredContent(request.machine.metadata)).toEqual(endpointFactsContent.machine);
        expect(openSessionOwnerMetadataEnvelopeV1({
            accountMode: 'plain',
            envelope: request.session.ownerMetadata,
            material: null,
        })).toMatchObject({
            ok: true,
            ownerMetadata: {
                workspace: {
                    path: endpointFactsContent.directory,
                    host: endpointFactsContent.machine.host,
                    version: endpointFactsContent.machine.happyCliVersion,
                    os: endpointFactsContent.machine.platform,
                    machineId: fixture.binding.machineId,
                    homeDir: endpointFactsContent.machine.homeDir,
                    happyHomeDir: endpointFactsContent.machine.happyHomeDir,
                },
            },
        });
        expect(request.accessKeyData).toMatch(/^session-machine-control:/);

        const values = new Map<string, string>();
        let rejectNextWrite = false;
        Reflect.set(Platform, 'OS', 'web');
        vi.stubGlobal('window', { localStorage: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => {
                if (rejectNextWrite) {
                    rejectNextWrite = false;
                    throw new Error('device storage rejected replacement');
                }
                values.set(key, value);
            },
            removeItem: (key: string) => { values.delete(key); },
        } });
        const scope = { serverId: 'srv_runner', accountId: 'creator' };
        const activationId = fixture.binding.activationId;
        await writePreparedRunnerCreatorLaunchCustody({ scope, activationId, preparedAuthoring: submittedAuthoring,
            attachmentUpload: {
                attachmentMessageLocalId: 'attachment-message', firstTurnLocalId: 'first-turn', maxFileBytes: 1024,
                files: [{ ...file, custody: { kind: 'native_cache_file', fileUri: 'file:///runner-stage/notes.txt' } }],
            },
        });
        expect([...values.values()].some(value => value.includes('file:///runner-stage/notes.txt'))).toBe(true);
        const currentProjection = { ...fixture.projection, state: 'consented' as const, review: prepared.review, consent, readiness };
        const steps = [
            () => acceptRunnerCreatorActivationBinding(scope, fixture.projection),
            () => writeReviewedRunnerCreatorLaunchCustody({ scope, activationId, custody: prepared.custody }),
            () => getOrCreateRunnerMaterializationRequest({ scope, activationId, projection: currentProjection, build: async () => request }),
        ] as const;
        for (const [index, replace] of steps.entries()) {
            const incumbent = new Map(values);
            rejectNextWrite = true;
            await expect(replace()).rejects.toMatchObject({ code: 'runner_creator_launch_custody_unavailable' });
            expect.soft(values, `replacement ${index + 1} must preserve the prior bytes and staged locator`).toEqual(incumbent);
            // Keep the remaining transitions testable if an earlier replacement erased the record.
            for (const [key, value] of incumbent) {
                if (values.get(key) !== value) values.set(key, value);
            }
            if (index < steps.length - 1) await replace();
        }
        const build = vi.fn(async () => request);
        const [first, concurrent] = await Promise.all([
            getOrCreateRunnerMaterializationRequest({ scope, activationId: fixture.binding.activationId, projection: currentProjection, build }),
            getOrCreateRunnerMaterializationRequest({ scope, activationId: fixture.binding.activationId, projection: currentProjection, build }),
        ]);
        expect(build).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(first)).toBe(JSON.stringify(request));
        expect(JSON.stringify(concurrent)).toBe(JSON.stringify(request));
        expect(JSON.stringify(await getOrCreateRunnerMaterializationRequest({
            scope,
            activationId: fixture.binding.activationId,
            projection: currentProjection,
            build: async () => { throw new Error('must not rebuild after remount'); },
        }))).toBe(JSON.stringify(request));
        await expect(getOrCreateRunnerMaterializationRequest({
            scope,
            activationId: fixture.binding.activationId,
            projection: { ...currentProjection, machineId: 'different-machine' },
            build,
        })).rejects.toMatchObject({ code: 'runner_creator_launch_custody_unavailable' });
        const transport = vi.fn(async () => new Response(JSON.stringify({
            status: 'materialized',
            result: { v: 1, activationId: fixture.binding.activationId, sessionId: 'session-a', machineId: 'machine-a' },
        }), { status: 200 }));
        await expect(createRunnerActivationClient(transport).materialize(request)).resolves.toMatchObject({ status: 'materialized' });
        expect(transport).toHaveBeenCalledWith(
            `/v1/ephemeral-runners/activations/${fixture.binding.activationId}/session`,
            expect.objectContaining({ method: 'PUT', body: JSON.stringify(request) }),
            { includeAuth: true, retry: 'none' },
        );
        vi.unstubAllGlobals();
    });

    it('replays the exact retained sealed review after a committed response is lost', async () => {
        const fixture = claimedFixture();
        let retained: RunnerReviewCustodyV1 | null = null;
        const submitted: unknown[] = [];
        const storeReview = vi.fn(async (_activationId: string, review: unknown) => {
            submitted.push(review);
            if (submitted.length === 1) throw new Error('response_lost_after_commit');
            return review;
        });
        const input = {
            client: { storeReview } as never,
            projection: fixture.projection,
            expectedBinding: fixture.binding,
            preparedAuthoring,
            credentialSelectionBinding,
            reviewedProviderModel,
            displayFacts,
            credentials: { token: 'token' },
            encryption: null,
            readRetainedCustody: async () => retained,
            retainPreparedCustody: async (custody: RunnerReviewCustodyV1) => { retained = custody; },
        } as const;

        await expect(prepareAndStoreRunnerActivationReviewV1(input)).rejects.toThrow('response_lost_after_commit');
        await expect(prepareAndStoreRunnerActivationReviewV1(input)).resolves.toMatchObject({ custody: retained });
        expect(submitted).toHaveLength(2);
        expect(JSON.stringify(submitted[1])).toBe(JSON.stringify(submitted[0]));
    });
});

import { runnerActivationKeyFixture } from '../../../../../packages/protocol/src/ephemeralRunner/runnerActivationKey.testkit';
import { signRunnerEndpointFactsV1, signRunnerConsentV1, signRunnerReadinessV1, signRunnerBrokerReadinessRequestV1, signRunnerClaimV1, signRunnerMachineContentKeyBindingV1, signRunnerActivationStatementV1 } from '@happier-dev/protocol/ephemeralRunner/runnerStatements';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import tweetnacl from 'tweetnacl';
import { expect } from 'vitest';
import { runnerActivationProjectionBindingV1 } from '@happier-dev/protocol/ephemeralRunner/projection';
import { createRunnerEndpointFactsBoxContextV1 } from '@happier-dev/protocol/ephemeralRunner/endpoint';
import { claimEphemeralRunnerActivation } from './activationClaim';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodeBase64, encodePlainMachineStoredContent, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { computeRunnerMachineContentKeyFingerprintV1, sealRunnerMachineContentKeyVerifierFactV1 } from '@happier-dev/protocol/ephemeralRunner/machineContentKeyBinding';
import zipVector from '../../../../../packages/release-runtime/tests/fixtures/runnerZipMinisign.json';
import { mutateSessionDraft as mutateSessionDraftWithAuthentication } from '@/app/account/sessionDrafts/sessionDraftService';
import { db } from '@/storage/db';
import { createEphemeralRunnerActivation as createEphemeralRunnerActivationWithAuthentication } from './activationService';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { type RunnerActivationBindingV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import { storeRunnerActivationConsent, storeRunnerActivationReadiness, storeRunnerActivationReview } from './activationProgress';
import { readVerifiedRunnerBrokerReadinessInTx } from './runnerBrokerReadinessVerification';
import { readRunnerBrokerReadinessProjectionInTx } from '@/app/teams/credentials/runnerBrokerReadinessAuthorization';
import { resolveRunnerCredentialSelection } from './credentialSelection';
import { storeRunnerEndpointFacts } from './activationFacts';
import { createRunnerArtifactPublicationSnapshotStore } from './runnerArtifactAvailability';
import { resolveAuthPolicyFromEnv } from '@/app/auth/authPolicy';
import { resolveJoinScreenHomeDisplayName } from '@/app/teams/invitations/joinScreenHome';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { readRunnerCreatorRecipient } from './activationCurrentness';

export function expectedRunnerHomeName(): string {
    return resolveAuthPolicyFromEnv(process.env).accountServicePresentation?.displayName
        ?? resolveJoinScreenHomeDisplayName(process.env)
        ?? 'Happier Home';
}

export function runnerOpenAiProviderProjection(
    application: Readonly<{
        agentTargetKey: string;
        implementationIdentity: Readonly<{ pluginId: string; localId: string }>;
        endpointTemplateId: string;
        protocol: 'openai-responses';
    }>,
    sourceRevision: string,
) {
    return {
        status: 'success' as const,
        agentTargetKey: application.agentTargetKey,
        groups: [{
            connectionId: 'runner-materialization-provider',
            providerName: 'OpenAI', connectionName: 'Runner', connectionRole: 'named' as const,
            connectionDisplayNameMode: 'custom' as const, connectionRevision: 1,
            sourceAuthority: {
                provider: { identity: application.implementationIdentity, definitionRevision: 1 as const },
                connectionSecurityFingerprint: `connection-security:v1:${'a'.repeat(43)}`,
            },
            sourceRevision,
            modelLoadAction: 'available' as const, modelLoadPreflightPolicy: null,
            authorization: { authorized: true }, manualModelPolicy: 'allowed' as const,
            supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
            rows: [{
                ref: {
                    agentTargetKey: application.agentTargetKey,
                    providerConnectionId: 'runner-materialization-provider',
                    modelId: 'gpt-5',
                },
                descriptor: { id: 'gpt-5', name: 'GPT-5' },
                application,
                sources: { manual: false, static: true, probe: false },
                confidence: 'verified_static' as const,
                compatibility: {
                    result: {
                        status: 'verified' as const,
                        selectedProtocol: application.protocol,
                        evidence: { sourceUrls: ['https://docs.example.test/openai'], verifiedAt: '2026-09-10' },
                    },
                    compatibilityFingerprint: 'compatibility:v1:runner-selection', confirmed: false,
                },
                endpointHealth: 'not_checked' as const,
                catalog: { stale: false },
                loadState: 'unknown' as const,
                visibility: 'visible' as const,
            }],
        }],
    };
}

/** Stands in for the credential context the authenticated route stamps on the request. */
export const presentUserAuthentication = {
    env: process.env,
    authority: 'present_user' as const,
    authenticationEvidence: undefined,
};

export type CreateActivationParams = Parameters<typeof createEphemeralRunnerActivationWithAuthentication>[0];
export function createEphemeralRunnerActivation(
    params: Omit<CreateActivationParams, 'authentication'> & Partial<Pick<CreateActivationParams, 'authentication'>>,
    options: Parameters<typeof createEphemeralRunnerActivationWithAuthentication>[1],
) {
    return createEphemeralRunnerActivationWithAuthentication(
        { ...params, authentication: params.authentication ?? presentUserAuthentication },
        options,
    );
}

export type MutateSessionDraftParams = Parameters<typeof mutateSessionDraftWithAuthentication>[0];
export function mutateSessionDraft(params: Omit<MutateSessionDraftParams, 'authentication'>) {
    return mutateSessionDraftWithAuthentication({ ...params, authentication: presentUserAuthentication });
}

export function artifactNetwork() {
    const base = 'https://github.com/happier-dev/happier/releases/download/runner-v0.3.0';
    const checksums = 'checksums-happier-runner-v0.3.0.txt';
    const files = new Map([
        [`${base}/${checksums}`, zipVector.checksumsText],
        [`${base}/${checksums}.minisig2`, zipVector.signatureFile],
        [`${base}/latest.json`, JSON.stringify({
            schemaVersion: 'v1', product: 'happier-runner', channel: 'stable', version: '0.3.0',
            publishedAt: '2026-09-08T00:00:00.000Z',
            records: [{ schemaVersion: 'v1', product: 'happier-runner', channel: 'stable', version: '0.3.0', os: 'linux', arch: 'x64',
                url: `${base}/${zipVector.artifactName}`, sha256: zipVector.artifactSha256, signature: `${base}/${checksums}.minisig2`,
                publishedAt: '2026-09-08T00:00:00.000Z', minSupportedVersion: null, rolloutPercent: 100,
                critical: false, notesUrl: null, build: { commitSha: 'b'.repeat(40), workflowRunId: '123' },
                publication: { workflowRunId: '456' } }],
        })],
    ]);
    // HTTP acquisition and trusted release key are test boundaries; verifier stays real.
    const fetchImpl: typeof fetch = async (input) => {
        const url = String(input);
        if (url === 'https://api.github.com/repos/happier-dev/happier/releases/tags/runner-v0.3.0') {
            return Response.json({ tag_name: 'runner-v0.3.0', draft: false,
                assets: [...files.keys(), `${base}/${zipVector.artifactName}`].map((url) => ({ name: url.slice(url.lastIndexOf('/') + 1), browser_download_url: url })),
            });
        }
        const body = files.get(url);
        return new Response(body ?? '', { status: body === undefined ? 404 : 200 });
    };
    // Artifact verification has its own focused owner tests. Activation tests
    // consume the canonical cache only after seeding an already-verified exact
    // immutable artifact, so changes to release-fixture signing do not turn
    // every activation assertion into a publication test.
    const publicationSnapshots = createRunnerArtifactPublicationSnapshotStore();
    publicationSnapshots.write('happier-dev/happier\u0000stable\u00000.3.0', [{
        identity: {
            product: 'happier-runner',
            version: '0.3.0',
            target: 'linux-x64',
            sha256: zipVector.artifactSha256,
        },
        channel: 'stable',
        url: `${base}/${zipVector.artifactName}`,
        checksumsUrl: `${base}/${checksums}`,
        checksumsSignatureUrl: `${base}/${checksums}.minisig2`,
        sizeBytes: 123,
        entries: [{ path: 'happier-runner', kind: 'file', sizeBytes: 100, mode: 0o755 }],
    }]);
    return { fetchImpl, minisignPublicKeyFile: zipVector.publicKeyFile, publicationSnapshots };
}

/** What an enrolled creator holds, and what it needs to write its own Account content. */
async function enrollActivationCreator(accountId: string, recoverySecret: Uint8Array) {
    const enrollment = await enrollE2eeFixtureAccount(accountId, recoverySecret);
    const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({
        where: { id: accountId }, select: { accountScopedWriteV2At: true },
    });
    if (!accountScopedWriteV2At) throw new Error('Expected the enrolled creator to write current Account content');
    const material = { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(recoverySecret) };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At.getTime() });
    return {
        enrollment, material, writePolicy,
        xWing: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(material.contentRoot)),
        sealDraft: (payload: unknown) => ({ t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            kind: 'account_session_draft_private_payload', material, writePolicy, payload, randomBytes: tweetnacl.randomBytes,
        }) }),
    };
}

export async function activationFixture(
    encryptionMode: 'plain' | 'e2ee' = 'plain',
    /** `enrolled: false` leaves an E2EE Account without its signed current key. */
    creator: Readonly<{ recoverySecret?: Uint8Array; contentPublicKey?: Uint8Array; enrolled?: false }> = {},
) {
        const recoverySecret = creator.recoverySecret ?? tweetnacl.randomBytes(32);
        const accountSigningKey = encryptionMode === 'e2ee' ? tweetnacl.sign.keyPair.fromSeed(recoverySecret) : null;
        const contentPublicKey = new Uint8Array(creator.contentPublicKey ?? tweetnacl.box.keyPair().publicKey);
        const accountContentBinding = accountSigningKey === null ? null
            : createSignedAccountContentBinding(contentPublicKey, accountSigningKey);
        const account = await db.account.create({
            data: accountContentBinding === null
                ? { encryptionMode, name: 'Alice Example', firstName: 'Alice', lastName: 'Example', username: `alice-${randomUUID()}` }
                : { encryptionMode, ...accountContentBinding, name: 'Alice Example', firstName: 'Alice', lastName: 'Example', username: `alice-${randomUUID()}` },
        });
        const draftId = randomUUID();
        const mutationId = randomUUID();
        const draft = await mutateSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId }, expectedRevision: 'absent',
            content: encryptionMode === 'e2ee' ? { t: 'encrypted', c: 'opaque-original-draft' } : { t: 'plain', v: { v: 1, address: { kind: 'newSession', draftId }, document: {
                v: 1, composer: { text: { mutationId, value: 'Inspect this project' }, mentions: { mutationId, value: [] }, attachments: { mutationId, value: [] } },
                target: { kind: 'newSession', authoring: {} }, extensions: {},
            } } },
        });
        if (draft.status !== 'updated') throw new Error('Draft setup failed');
        const enrolledCreator = accountSigningKey === null || creator.enrolled === false ? null
            : await enrollActivationCreator(account.id, recoverySecret);
        const recipient = enrolledCreator && await readRunnerCreatorRecipient(account.id);
        if (recipient && recipient.status !== 'ready') throw new Error('Expected the enrolled creator recipient');
        const activationKey = runnerActivationKeyFixture();
        const request = {
            v: 1, activationId: randomUUID(), draftId, homeServerIdentityId: 'srv_activation_service',
            activationSigningPublicKey: encodeBase64(activationKey.publicKey, 'base64url'),
            activationExpiresAt: null, workspace: { kind: 'choose_on_endpoint' as const }, authoringCommitment: encodeBase64(tweetnacl.randomBytes(32), 'base64url'),
            artifact: { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256: zipVector.artifactSha256 },
            endpointFactsRecipient: recipient?.endpointFactsRecipient ?? { mode: 'plain' as const, creatorAccountId: account.id },
        };
        const options = { artifactSource: artifactNetwork(), homeServerIdentityId: 'srv_activation_service' };
        return { account, draftId, draft, request, options, activationKey, accountSigningKey, contentPublicKey, enrolledCreator };
}

/** The endpoint seals its facts to the creator's current key for this exact activation. */
export async function sealEndpointFactsFixture(binding: RunnerActivationBindingV1, recipientPublicKey: Uint8Array, facts: unknown) {
    return { t: 'encrypted' as const, c: encodeBase64(sealXWingBoxV1({
        plaintext: new TextEncoder().encode(JSON.stringify(facts)), recipientPublicKey, purpose: 'runner-endpoint-facts',
        context: createRunnerEndpointFactsBoxContextV1(binding), kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes,
    }), 'base64url') };
}

export function runnerClaimPayload(binding: RunnerActivationBindingV1, installationKey = installationKeyPairFixture(), installationXWingPublicKey = encodeBase64(new Uint8Array(1216).fill(69), 'base64url')) {
    const installationId = randomUUID();
    return {
        v: 1 as const, purpose: 'happier.ephemeral-session-runner.claim' as const, binding,
        protocolEpoch: 1 as const,
        installation: { installationId, publicKey: encodeBase64(installationKey.ed25519PublicKey, 'base64url'), mlDsa65PublicKey: encodeBase64(installationKey.publicKey, 'base64url'), installationXWingPublicKey,
            proof: signMachineInstallationProof({ payload: { version: 1, installationId, installationXWingPublicKey, machineId: binding.machineId, accountId: binding.creatorAccountId }, privateKey: installationKey.secretKey }),
        },
    };
}

export async function materializationCredentialFixture(accountId: string, scope: string) {
    const team = await db.team.create({ data: { name: `Runner materialization ${scope}` } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'owner' } });
    const brokerEndpointId = 'b'.repeat(64);
    const brokerMachine = await db.machine.create({ data: {
        id: `broker-${scope}`,
        accountId,
        metadata: '{}',
        kind: 'persistent',
        operationProtocolCapabilities: {
            providerBrokerIngress: { protocolVersions: [1] },
            irohMachineEndpoint: { protocolVersions: [1], endpointId: brokerEndpointId },
        },
        operationProtocolCapabilitiesRevision: 1,
    } });
    const resource = await db.teamCredentialResource.create({ data: {
        teamId: team.id,
        custodianAccountId: accountId,
        displayName: 'Runner materialization resource',
        disclosureCeiling: 'brokered_only',
        sessionUsePolicy: 'personal_allowed',
        allMembersDeliveryMode: 'brokered',
        sourceBindingJson: JSON.stringify({
            v: 1,
            kind: 'provider_connection',
            connectionId: 'runner-materialization-provider',
            connectionSecurityFingerprint: `connection-security:v1:${'a'.repeat(43)}`,
            credentialSlotId: 'apiKey',
        }),
        brokerMachineId: brokerMachine.id,
    } });
    return { team, resource, brokerMachine, brokerEndpointId };
}

/** Scoped Runner Machine content key; never the Account-wide key or the Session DEK. */
export const RUNNER_MACHINE_CONTENT_KEY = new Uint8Array(32).fill(29);
/** Opaque Layout-1 owner envelope an E2EE creator seals locally. */
export const ENCRYPTED_OWNER_METADATA = {
    t: 'encrypted' as const,
    c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==',
};

export function runnerMachineContentKeyBindingPayload(input: Readonly<{
    homeServerIdentityId: string;
    activationId: string;
    creatorAccountId: string;
    machineId: string;
    installationId: string;
    machineContentKey: Uint8Array;
}>) {
    return {
        v: 1 as const,
        purpose: 'happier.ephemeral-runner.machine-content-key' as const,
        homeServerIdentityId: input.homeServerIdentityId,
        activationId: input.activationId,
        creatorAccountId: input.creatorAccountId,
        machineId: input.machineId,
        installationId: input.installationId,
        machineContentKeyFingerprint: computeRunnerMachineContentKeyFingerprintV1(input.machineContentKey),
    };
}

export function sealedDataKeyEnvelopeBase64(dataKey: Uint8Array, recipientPublicKey: Uint8Array): string {
    return Buffer.from(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'machine',
        suite: 'legacy',
        dataKey,
        recipientPublicKey,
        randomBytes: (length) => tweetnacl.randomBytes(length),
    })).toString('base64');
}

export async function materializationFixture(
    mode: 'plain' | 'e2ee' = 'plain',
    authorizeRestrictedTeamAccess = false,
    verifyVerifierWritePolicy = false,
    /** The creator's own keys when the test later acts as that person. */
    creator?: Readonly<{ recoverySecret: Uint8Array; content: tweetnacl.BoxKeyPair }>,
    brokerCustodianAccountId?: string,
    prepareCredentialSource?: (resource: Awaited<ReturnType<typeof materializationCredentialFixture>>['resource']) => Promise<void>,
) {
    const { account, draftId, draft, request: activationRequest, options, activationKey, contentPublicKey, enrolledCreator } = await activationFixture(mode,
        creator && { recoverySecret: creator.recoverySecret, contentPublicKey: creator.content.publicKey });
    const created = await createEphemeralRunnerActivation({
        creatorAccountId: account.id,
        request: {
            ...activationRequest,
            ...(authorizeRestrictedTeamAccess ? { authorizeUnattendedTeamAccess: true as const } : {}),
        },
        ...(authorizeRestrictedTeamAccess ? { authentication: {
            ...presentUserAuthentication,
            authenticationEvidence: [{ kind: 'home_method' as const, methodId: 'key_challenge' }],
        } } : {}),
    }, options);
    if (created.status !== 'created') throw new Error('Activation setup failed');
    const installationKey = installationKeyPairFixture();
    const runnerXWing = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
    const claim = signRunnerClaimV1({
        payload: runnerClaimPayload(runnerActivationProjectionBindingV1(created.activation), installationKey, encodeBase64(runnerXWing.publicKey, 'base64url')),
        activationSecretKey: activationKey.secretKey,
    });
    if ((await claimEphemeralRunnerActivation({ activationId: activationRequest.activationId, claim }, options)).status !== 'claimed') {
        throw new Error('Claim setup failed');
    }
    const endpointFactsContent = {
        v: 1 as const,
        directory: '/work/materialized-runner',
        machine: {
            host: 'runner.example.test',
            platform: 'linux' as const,
            happyCliVersion: '0.3.0',
            happyHomeDir: '/runner/home',
            homeDir: '/runner/home',
        },
    };
    const endpointFacts = signRunnerEndpointFactsV1({
        payload: {
            v: 1,
            purpose: 'happier.ephemeral-session-runner.endpoint-facts',
            claim: claim.payload,
            content: enrolledCreator
                ? await sealEndpointFactsFixture(claim.payload.binding, enrolledCreator.xWing.publicKey, endpointFactsContent)
                : { t: 'plain', v: endpointFactsContent },
        },
        installationSecretKey: installationKey.secretKey,
    });
    expect(await storeRunnerEndpointFacts(
        { activationId: activationRequest.activationId, endpointFacts },
        { homeServerIdentityId: options.homeServerIdentityId },
    )).toMatchObject({ status: 'stored' });
    const { team, resource, brokerMachine, brokerEndpointId } = await materializationCredentialFixture(
        brokerCustodianAccountId ?? account.id,
        activationRequest.activationId,
    );
    await prepareCredentialSource?.(resource);
    if (brokerCustodianAccountId) {
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'member' } });
    }
    if (authorizeRestrictedTeamAccess) {
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
            v: 1,
            mode: 'restricted',
            accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
        } } });
    }
    const machineContentKeyBindingPayload = runnerMachineContentKeyBindingPayload({
        homeServerIdentityId: activationRequest.homeServerIdentityId,
        activationId: activationRequest.activationId,
        creatorAccountId: account.id,
        machineId: created.activation.machineId,
        installationId: claim.payload.installation.installationId,
        machineContentKey: RUNNER_MACHINE_CONTENT_KEY,
    });
    const review = {
        sealedLaunchManifest: 'sealed-materialization-manifest',
        authoringCommitment: activationRequest.authoringCommitment,
        launchManifestCommitment: encodeBase64(new Uint8Array(32).fill(61), 'base64url'),
        endpointFactsProof: {
            installationSignature: endpointFacts.installationSignature,
        },
        agentTargetKey: 'agent:happier.agent.codex/codex',
        machineContentKeyBinding: mode === 'plain' ? null : {
            ...signRunnerMachineContentKeyBindingV1({
                payload: machineContentKeyBindingPayload,
                activationSigningSecretKey: activationKey.secretKey,
            }),
            ...(enrolledCreator ? { creatorVerifierFactCiphertext: sealRunnerMachineContentKeyVerifierFactV1({
                payload: {
                    v: 1, activationId: activationRequest.activationId, machineId: created.activation.machineId,
                    activationSigningPublicKey: encodeBase64(activationKey.publicKey, 'base64url'),
                },
                material: enrolledCreator.material,
                writePolicy: enrolledCreator.writePolicy,
                randomBytes: tweetnacl.randomBytes,
            }) } : {}),
        },
        credentialSelectionBinding: { v: 1 as const, resourceId: resource.id, brokerMachineId: brokerMachine.id, revision: resource.revision,
            application: { agentTargetKey: 'agent:happier.agent.codex/codex', implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' }, endpointTemplateId: 'responses', protocol: 'openai-responses' as const },
            sourceRevision: 'source-revision-1' },
        displayFacts: {
            v: 1 as const,
            homeId: activationRequest.homeServerIdentityId,
            homeName: expectedRunnerHomeName(),
            requesterId: account.id,
            requesterName: 'Alice Example',
            credentialScope: { kind: 'team' as const, teamId: team.id, teamName: team.name },
        },
    };
    const selectionRequest = {
        v: 1 as const,
        selection: {
            kind: 'team_credential_provider_model' as const,
            resourceId: resource.id,
            teamId: team.id,
            expectedResourceRevision: resource.revision,
            agentTargetKey: review.credentialSelectionBinding.application.agentTargetKey,
            modelId: 'gpt-5',
            // Runner only ever reviews a brokered route: the endpoint must never
            // receive Provider material directly. The canonical selection carries
            // that route, so the fixture states it rather than leaving the strict
            // schema to reject the whole request as malformed.
            deliveryMode: 'brokered' as const,
        },
        application: review.credentialSelectionBinding.application,
        sourceRevision: review.credentialSelectionBinding.sourceRevision,
        plannedSession: { primaryTeamId: null, teamVisibilityTeamIds: [] },
    };
    expect(await resolveRunnerCredentialSelection({
        creatorAccountId: account.id,
        activationId: activationRequest.activationId,
        request: selectionRequest,
        authentication: presentUserAuthentication,
        signal: new AbortController().signal,
        readCurrentPresence: async () => ({ state: 'known', machineIds: new Set<string>() }),
        readPoolSourceEligibility: async () => { throw new Error('An exact broker placement selects no Pool member'); },
        readProviderProjection: async () => runnerOpenAiProviderProjection(
            review.credentialSelectionBinding.application,
            review.credentialSelectionBinding.sourceRevision,
        ),
    })).toEqual({
        v: 1,
        status: 'resolved',
        credentialSelectionBinding: review.credentialSelectionBinding,
        displayFacts: review.displayFacts,
    });
    const storeReview = (value: typeof review) => storeRunnerActivationReview({
        creatorAccountId: account.id, activationId: activationRequest.activationId, review: value,
    });
    if (verifyVerifierWritePolicy) {
        const predecessorBinding = {
            ...signRunnerMachineContentKeyBindingV1({
                payload: machineContentKeyBindingPayload, activationSigningSecretKey: activationKey.secretKey,
            }),
            creatorVerifierFactCiphertext: sealRunnerMachineContentKeyVerifierFactV1({
                payload: {
                    v: 1, activationId: activationRequest.activationId, machineId: created.activation.machineId,
                    activationSigningPublicKey: encodeBase64(activationKey.publicKey, 'base64url'),
                },
                material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(11) },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                randomBytes: tweetnacl.randomBytes,
            }),
        };
        expect(await storeReview({ ...review, machineContentKeyBinding: predecessorBinding })).toEqual({ status: 'invalid_proof' });
        await expect(db.ephemeralRunnerActivation.findUnique({
            where: { id: activationRequest.activationId }, select: { review: true },
        })).resolves.toEqual({ review: null });
    }
    expect(await storeReview(review)).toMatchObject({ status: 'stored' });
    const consent = signRunnerConsentV1({
        payload: { v: 1, purpose: 'happier.ephemeral-session-runner.consent', allow: true, claim: claim.payload, launchManifestCommitment: review.launchManifestCommitment },
        installationSecretKey: installationKey.secretKey,
    });
    expect(await storeRunnerActivationConsent({ activationId: activationRequest.activationId, consent })).toMatchObject({ status: 'stored' });
    const readiness = signRunnerReadinessV1({
        payload: {
            v: 1, purpose: 'happier.ephemeral-session-runner.readiness', claim: claim.payload,
            launchManifestCommitment: review.launchManifestCommitment,
            credentialSelectionBinding: review.credentialSelectionBinding,
            installation: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                agentRuntimeId: 'codex', executablePath: '/managed/codex', authoritativeVersion: '1.0.0' },
            brokerReadinessRequest: signRunnerBrokerReadinessRequestV1({
                facts: {
                    v: 1,
                    kind: 'provider_broker_readiness',
                    homeServerIdentityId: activationRequest.homeServerIdentityId,
                    activationId: activationRequest.activationId,
                    launchManifestCommitment: review.launchManifestCommitment,
                    resourceId: resource.id,
                    agentTargetKey: review.agentTargetKey,
                    modelId: selectionRequest.selection.modelId,
                    protocol: 'openai-responses',
                    initiator: {
                        installationId: claim.payload.installation.installationId,
                        endpointId: 'a'.repeat(64),
                    },
                    target: {
                        machineId: brokerMachine.id,
                        endpointId: brokerEndpointId,
                    },
                },
                claim,
                installationSecretKey: installationKey.secretKey,
            }),
        },
        installationSecretKey: installationKey.secretKey,
    });
    expect(await storeRunnerActivationReadiness({ activationId: activationRequest.activationId, readiness })).toMatchObject({ status: 'stored' });
    expect(await inReadSnapshot(tx => readVerifiedRunnerBrokerReadinessInTx(tx, readiness.payload.brokerReadinessRequest))).not.toBeNull();
    expect(await inTx(tx => readRunnerBrokerReadinessProjectionInTx(tx, {
        activationId: activationRequest.activationId,
        selection: review.credentialSelectionBinding,
    }))).toMatchObject({
        credentialSelectionBinding: review.credentialSelectionBinding,
        target: { endpointId: brokerEndpointId },
        provider: { identity: review.credentialSelectionBinding.application.implementationIdentity, definitionRevision: 1 },
        readiness: { kind: 'available' },
    });
    return { mode, account, contentPublicKey, draftId, draft, activationRequest, created, activationKey, installationKey, runnerXWing, claim,
        review, consent, readiness, machineContentKeyBindingPayload, enrolledCreator,
        team, resource, brokerMachine, brokerEndpointId };
}

export function materializationRequest(fixture: Awaited<ReturnType<typeof materializationFixture>>) {
    const e2ee = fixture.mode === 'e2ee';
    return {
        v: 1 as const,
        activationId: fixture.activationRequest.activationId,
        launchManifestCommitment: fixture.review.launchManifestCommitment,
        consent: fixture.consent,
        readiness: fixture.readiness,
        sealedBootstrap: 'sealed-bootstrap-materialize',
        session: {
            tag: `runner-${fixture.activationRequest.activationId}`,
            metadata: e2ee ? 'opaque-session-metadata-ciphertext' : JSON.stringify({ v: 1 }),
            ownerMetadata: e2ee ? ENCRYPTED_OWNER_METADATA : { t: 'plain' as const, v: { v: 1 } },
            agentState: null,
            // The creator seals the Session key to its own current content key; the
            // Home stores that owner envelope and never opens it.
            dataEncryptionKey: e2ee
                ? sealedDataKeyEnvelopeBase64(tweetnacl.randomBytes(32), fixture.contentPublicKey)
                : null,
            requestedEncryptionMode: e2ee ? 'e2ee' as const : 'plain' as const,
        },
        machine: {
            metadata: e2ee ? 'opaque-machine-metadata-ciphertext' : encodePlainMachineStoredContent({ v: 1 }),
            dataEncryptionKey: e2ee
                ? sealedDataKeyEnvelopeBase64(RUNNER_MACHINE_CONTENT_KEY, fixture.contentPublicKey)
                : MACHINE_PLAIN_DATA_KEY_MARKER,
            runnerContentKeyBinding: fixture.review.machineContentKeyBinding,
        },
        accessKeyData: 'sealed-runner-access-key',
    };
}

/** The request a creator submits after enrolling: both keys sealed to the Account's current recipient and signed by the activation. */
export async function protectedMaterializationRequest(
    fixture: Awaited<ReturnType<typeof materializationFixture>>,
    recipient: ReturnType<typeof projectVerifiedOtherResourceRecipientV1>,
    sessionKey: Uint8Array,
) {
    const activation = fixture.created.activation;
    const [session, machine] = await Promise.all([
        sealAccountRecipientDataKey({ purpose: 'session', dataKey: sessionKey, recipient: { kind: 'other', recipient }, randomBytes: tweetnacl.randomBytes }),
        sealAccountRecipientDataKey({ purpose: 'machine', dataKey: RUNNER_MACHINE_CONTENT_KEY, recipient: { kind: 'other', recipient }, randomBytes: tweetnacl.randomBytes }),
    ]);
    const base = materializationRequest(fixture);
    const accountRecipientAdmission = (activationId: string) => {
        const bindingFingerprint = recipient.bindingFingerprint;
        const payload = { domain: 'happier.ephemeral-runner.account-recipient-birth.v1', activationId,
            homeId: activation.homeServerIdentityId, accountId: fixture.account.id, sessionId: activation.sessionId, machineId: activation.machineId,
            bindingFingerprint, sessionDataKey: session.encryptedDataKey, machineDataKey: machine.encryptedDataKey };
        return { bindingFingerprint, activationSignature: signRunnerActivationStatementV1(
            new TextEncoder().encode(createCanonicalJsonSigningInput(payload)), fixture.activationKey.secretKey) };
    };
    const request = { ...base, session: { ...base.session, dataEncryptionKey: session.encryptedDataKey },
        machine: { ...base.machine, dataEncryptionKey: machine.encryptedDataKey },
        accountRecipientAdmission: accountRecipientAdmission(activation.activationId) };
    return { request, accountRecipientAdmission };
}

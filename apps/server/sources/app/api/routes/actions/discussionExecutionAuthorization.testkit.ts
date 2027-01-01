import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1, signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { type ZodTypeProvider } from 'fastify-type-provider-zod';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { decodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { expect } from 'vitest';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent, encodePasswordCredentialFieldV1,
    API_TOKEN_FULL_GRANT_V1, type AccountPasswordCredentialV1 } from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema, type ExternalActionExecutionAuthorizationV1,
    type ReviewedActionChildHttpProofV1, type ExternalActionServerPrincipalV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  encodeExternalActionResolvedTargetV1,
  computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { buildDiscussionModelSessionCreationProofPayloadV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_CREATION_AUTHORIZATION_HEADER_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { readDiscussionSecondOpinionReviewerLaunchV1 } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { auth } from '@/app/auth/auth';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { verifyExternalActionDomainExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { db } from '@/storage/db';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { registerSessionCreateOrLoadRoute } from '../session/registerSessionCreateOrLoadRoute';
import { registerSessionListingRoutes } from '../session/registerSessionListingRoutes';
import { userRoutes } from '../user/userRoutes';
import { createDiscussion } from '@/app/discussions/mutations';
import { inviteDiscussionParticipant } from '@/app/discussions/accessService';
import { registerDiscussionRoutes } from '../discussions/registerDiscussionRoutes';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerAutomationActionIndexRoutes } from '../automations/registerAutomationActionIndexRoutes';
import { featuresRoutes } from '../features/featuresRoutes';
import { accessKeysRoutes } from '../accessKeys/accessKeysRoutes';
import { sessionPendingRoutes } from '../session/pendingRoutes';
import { registerSessionLookupByTagsRoute } from '../session/registerSessionLookupByTagsRoute';
import { registerSessionOrganizationRoutes } from '../session/registerSessionOrganizationRoutes';
import { registerSessionPatchRoute } from '../session/registerSessionPatchRoute';
import { registerArtifactSignedInLinkRoutes } from '../share/registerArtifactSignedInLinkRoutes';
import { registerStoredContentPublicShareRoutes } from '../share/registerStoredContentPublicShareRoutes';
import { registerSessionDataKeyEnvelopeRoutes } from '../session/registerSessionDataKeyEnvelopeRoutes';
import { registerSessionReadBatchRoute } from '../session/registerSessionReadBatchRoute';
import { artifactsRoutes } from '../artifacts/artifactsRoutes';
import { registerMcpServerCatalogRoutes } from '@/app/account/mcp/registerMcpServerCatalogRoutes';
import { registerPromptLibraryRoutes } from '@/app/account/prompts/registerPromptLibraryRoutes';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { machinesRoutes } from '../machines/machinesRoutes';
import type { Fastify as HomeTestApp } from '@/app/api/types';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { createReadyMachineContentRootSlot, createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { SESSION_LAUNCH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createMachineDataEncryptionKeyV1, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { encodeBase64 } from 'privacy-kit';
import { sealSessionStoredContent } from '../../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { taskRoutes } from '../todos/taskRoutes';
import { sealFixtureDiscussionParticipantLaunch } from '@/app/discussions/participantLaunch.testkit';

export async function createSignedDiscussionHttpFixture(allowedActionId?: ActionId, allowedSessionIds: readonly string[] = [], candidateDirectories = false, machineCustodianAccountId?: string,
    options?: Readonly<{ allowedActionIds?: readonly ActionId[]; accountScopedToken?: true; pending?: true; dataKeyEnvelopes?: true; sessionReads?: true; artifactReads?: true; templateCatalogs?: true; machineReads?: true;
        sessionLookup?: true; sessionOrganization?: true; sessionDetail?: true; signedInLinks?: true; publicShares?: true;
        actionAutomationIndex?: true; taskResources?: true;
        configureApp?: (app: HomeTestApp) => void;
        dispatch?: NonNullable<Parameters<typeof registerExternalActionRoutes>[1]>['dispatch'] }>) {
    const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const credential: AccountPasswordCredentialV1 = { v: 1, kind: 'password_verifier', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: {
        v: 1, algorithm: 'scrypt', parameters: { n: 16_384, r: 8, p: 5, keyLength: 32 },
        salt: encodePasswordCredentialFieldV1(new Uint8Array(16).fill(3)),
        digest: encodePasswordCredentialFieldV1(new Uint8Array(32).fill(5)),
    } } };
    await db.accountIdentity.create({ data: { accountId: account.id, provider: 'email',
        providerUserId: `${account.id}@discussion-auth.test`, profile: {} } });
    await db.accountPasswordCredential.create({ data: { accountId: account.id, credential } });
    const keyPair = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: machineCustodianAccountId ?? account.id,
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), metadataVersion: 1,
        daemonState: null, daemonStateVersion: 0,
        installationId: randomUUID(), installationPublicKey: new Uint8Array(keyPair.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(keyPair.publicKey),
    } });
    if (machine.accountId !== account.id) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: machine.accountId, machineId: machine.id, principal: { kind: 'account', accountId: account.id }, level: 'admin',
    }))).toMatchObject({ kind: 'saved' });
    const grantedActionIds = options?.allowedActionIds ?? (allowedActionId ? [allowedActionId] : undefined);
    const pat = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label: plainPrivateLabel('Discussion test'),
        ...(grantedActionIds ? { grant: { ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: [...grantedActionIds] },
            targets: options?.accountScopedToken ? null : { sessions: [...allowedSessionIds], machines: [machine.id] } } } : {}),
        authenticationEvidence: [{ kind: 'home_method', methodId: 'email_password' }] });
    const presentUserToken = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    expect(await auth.verifyToken(presentUserToken)).toMatchObject({ userId: account.id, authority: 'present_user' });
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(app);
    enableAuthentication(app);
    app.decorate('resolveCurrentSessionMachine', async () => machine.id);
    registerSessionCreateOrLoadRoute(app);
    if (candidateDirectories || options?.sessionDetail) {
        registerSessionListingRoutes(app);
        if (candidateDirectories) await userRoutes(app);
    }
    if (options?.sessionDetail) registerSessionPatchRoute(app);
    registerDiscussionRoutes(app);
    if (options?.taskResources) taskRoutes(app);
    registerAccountEncryptionRoutes(app);
    if (options?.actionAutomationIndex) registerAutomationActionIndexRoutes(app);
    featuresRoutes(app);
    accessKeysRoutes(app);
    if (options?.pending) sessionPendingRoutes(app);
    if (options?.sessionLookup) registerSessionLookupByTagsRoute(app);
    if (options?.sessionOrganization) registerSessionOrganizationRoutes(app);
    if (options?.signedInLinks) registerArtifactSignedInLinkRoutes(app);
    if (options?.publicShares) registerStoredContentPublicShareRoutes(app);
    if (options?.dataKeyEnvelopes) registerSessionDataKeyEnvelopeRoutes(app);
    if (options?.sessionReads) registerSessionReadBatchRoute(app);
    if (options?.machineReads) machinesRoutes(app);
    if (options?.artifactReads) await artifactsRoutes(app);
    if (options?.templateCatalogs) {
        registerMcpServerCatalogRoutes(app);
        registerPromptLibraryRoutes(app);
    }
    options?.configureApp?.(app);
    const dispatchPrincipals: ExternalActionServerPrincipalV1[] = [];
    registerExternalActionRoutes(app, {
        // The daemon network is the only replaced boundary; issuance, signatures and DB admission are real.
        dispatch: async (request, dispatchOptions) => {
            dispatchPrincipals.push(request.principal);
            if (options?.dispatch) return options.dispatch(request, dispatchOptions);
            return { kind: 'placement_error', code: 'target_unavailable' };
        },
    });
    await app.ready();

    async function mint(actionId: ActionId, input: unknown, presentUser = false) {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: randomUUID(),
            target: { kind: 'machine', machineId: machine.id }, input });
        const response = await app.inject({ method: 'POST',
            url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
            headers: { authorization: `Bearer ${presentUser ? presentUserToken : pat.token}` },
            payload: { v: 1, machineId: machine.id, envelope } });
        expect(response.statusCode, `${actionId} (${presentUser ? 'person' : 'automation'}): ${response.body}`).toBe(200);
        return ExternalActionExecutionAuthorizationV1Schema.parse(response.json());
    }

    async function verify(authorization: ExternalActionExecutionAuthorizationV1,
        request: Readonly<{ method: string; path: string; body?: unknown; routeInput?: unknown;
            reviewedChild?: ReviewedActionChildHttpProofV1;
            sessionRouteTarget?: { kind: 'session'; sessionId: string; actionId?: ActionId } }>,
        effectActionId = authorization.binding.actionId) {
        const signed = { authorizationToken: authorization.token, installationId: machine.installationId!,
            requestId: authorization.binding.requestId, target: authorization.binding.target,
            effectActionId, method: request.method, path: request.path, body: request.body,
            ...(request.reviewedChild ? { reviewedChild: request.reviewedChild } : {}) };
        return verifyExternalActionDomainExecutionRequest({ ...request,
            body: request.body,
            authorizationToken: authorization.token, effectActionId,
            encodedTarget: encodeExternalActionResolvedTargetV1(authorization.binding.target),
            machineSignature: signExternalActionMachineRequestV1({ ...signed, privateKey: keyPair.secretKey }) });
    }
    return { app, mint, verify, account, pat, machine, keyPair, presentUserToken, dispatchPrincipals };
}


export async function createSignedDiscussionModelBirthFixture(
    f: Awaited<ReturnType<typeof createSignedDiscussionHttpFixture>>,
    fromSession = false,
    encrypted = false,
) {
    const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Independent resource' }] };
    const targetKeys = fromSession ? f.keyPair : installationKeyPairFixture();
    const target = fromSession ? f.machine : await db.machine.create({ data: { ...f.machine, id: randomUUID(),
        installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(targetKeys.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(targetKeys.publicKey) } });
    if (target.accountId !== f.account.id) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: target.accountId, machineId: target.id, principal: { kind: 'account', accountId: f.account.id }, level: 'admin',
    }))).toMatchObject({ kind: 'saved' });
    const serverId = await getOrCreateServerIdentityId();
    const enrolled = encrypted ? await createRotatedE2eeAccount({ existingAccountId: f.account.id }) : null;
    const material = enrolled ? { type: 'dataKey' as const, publicKey: enrolled.retiredContent.publicKey,
        machineKey: enrolled.retiredContent.secretKey, contentRoot: enrolled.rotatedRoot } : null;
    const account = await db.account.findUniqueOrThrow({ where: { id: f.account.id } });
    const writePolicy = admitAccountWritePolicy({ mode: enrolled ? 'e2ee' : 'plain',
        accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null });
    const machineKey = material ? createMachineDataEncryptionKeyV1({ material, dataKeyPublicKey: material.publicKey,
        randomBytes: tweetnacl.randomBytes }) : null;
    if (machineKey) {
        const metadata = sealSessionStoredContent({ mode: 'e2ee',
            ctx: { encryptionKey: machineKey.encryptionKey, encryptionVariant: 'dataKey' },
            payload: decodePlainMachineStoredContent(f.machine.metadata) });
        if (metadata.t !== 'encrypted') throw new Error('Expected encrypted Machine metadata');
        await db.machine.update({ where: { id: f.machine.id }, data: {
            metadata: metadata.c, dataEncryptionKey: new Uint8Array(machineKey.dataEncryptionKey),
            contentRootUpgradeV1: await createReadyMachineContentRootSlot({
                accountId: f.account.id, machineId: f.machine.id, installationId: f.machine.installationId!,
                installation: f.keyPair, currentRecipient: enrolled!.currentRecipient,
                installationXWingPublicKey: f.machine.installationXWingPublicKey!,
            }),
        } });
    }
    const token = fromSession
        ? await auth.createToken(f.account.id, undefined, { signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation' })
        : f.presentUserToken;
    const sourceSession = fromSession ? await db.session.create({ data: {
        accountId: f.account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
    } }) : null;
    if (sourceSession) await db.accessKey.create({ data: { accountId: f.account.id, machineId: f.machine.id,
        sessionId: sourceSession.id, data: 'source' } });
    const launch = { executionTarget: { serverId, machineId: target.id },
        directory: { kind: 'path' as const, path: '/review' },
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    // The asker named no permission, so the reviewer is invited and started read-only.
    const reviewerLaunch = readDiscussionSecondOpinionReviewerLaunchV1(launch);
    const retry = { creationLocalId: randomUUID(), quoteLocalId: randomUUID(), questionLocalId: randomUUID() };
    const source = { kind: 'session', message: { kind: 'session',
        session: { serverId, sessionId: sourceSession?.id ?? 'cmv3sourceopinion' }, messageId: 'answer-1' } };
    const reviewer = { selection: { kind: 'model', launch }, participantSlotId: 'model-reviewer' };
    const input = { intent: 'ask', source, title: 'Review', question: 'Check this', reviewers: [reviewer], retry,
        confirmedPreview: { source, sourceAudienceAccountIds: [f.account.id], sourceContentReady: true,
            discussionAudienceAccountIds: [f.account.id], missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true }, canGrantSource: true,
            reviewers: [{ ...reviewer, sourceAccess: 'read', runtimeAccountId: f.account.id, audienceAccountIds: [f.account.id], missingSourceAccountIds: [],
                canGrantSource: true, disclosure: { ok: true } }] } };
    const actionId = 'discussion.second_opinion.start';
    const requestId = randomUUID();
    const operand = { kind: 'machine' as const, machineId: f.machine.id };
    const envelope = material
        ? sealExternalActionRequestV2({ writePolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding: { serverIdentityId: serverId, accountId: f.account.id, actionId, requestId,
                target: operand, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch } },
            input, material, randomBytes: tweetnacl.randomBytes })
        : ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target: operand, input });
    const sessionActionSource = { machineId: f.machine.id, installationId: f.machine.installationId! };
    const sessionActionOrigin = sourceSession ? SessionActionRpcOriginV1Schema.parse({
        v: 1, caller: { kind: 'session', sessionId: sourceSession.id, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'opinion-turn', callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' }, requestId,
    }) : null;
    const minted = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
        headers: { authorization: `Bearer ${token}` },
        payload: { v: 1, machineId: f.machine.id, envelope,
            ...(sessionActionOrigin ? { sessionActionOrigin, sessionActionSource,
                installationProof: signMachineInstallationProof({ privateKey: f.keyPair.secretKey,
                    payload: { version: 1, accountId: f.account.id, ...sessionActionSource,
                        externalActionOrigin: { homeId: serverId, actionId, requestId,
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin: sessionActionOrigin } } }) } : {}),
        },
    });
    expect(minted.statusCode, minted.body).toBe(200);
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
    const authentication = createPresentUserSessionAccessAuthentication();
    const recipient = material ? await inTx(tx => readAccountSealRecipientInTx(tx, f.account.id)) : null;
    const envelopeKey = recipient?.kind === 'other'
        ? prepareVerifiedOtherResourceRecipientEnvelopeV1({ recipient: recipient.recipient, purpose: 'discussion',
            dataKey: tweetnacl.randomBytes(32), kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes }) : null;
    const created = await createDiscussion({ actorAccountId: f.account.id, authentication,
        request: envelopeKey ? {
            creationLocalId: retry.creationLocalId, titleContent: { t: 'encrypted', c: 'opaque-title' },
            creationEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'A'.repeat(43) },
            dataEncryptionKey: envelopeKey.encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: envelopeKey.recipientContentPublicKeyFingerprint,
            firstMessage: { localId: retry.quoteLocalId, content: { t: 'encrypted', c: 'opaque-quote' },
                requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'B'.repeat(43) }, mentionedAccountIds: [] },
        } : buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: retry.creationLocalId,
            titleContent: { t: 'plain', v: { v: 1, title: 'Review' } },
            firstMessage: { localId: retry.quoteLocalId, content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] } }) });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.error);
    const ref = { discussionId: created.value.discussion.id, participantSlotId: 'model-reviewer' };
    const reservationLaunch = material ? sealFixtureDiscussionParticipantLaunch({ ...ref, launch: reviewerLaunch, material, writePolicy }) : reviewerLaunch;
    const reserved = await inviteDiscussionParticipant({ actorAccountId: f.account.id, authentication, discussionId: ref.discussionId,
        request: { participant: { kind: 'model', participantSlotId: ref.participantSlotId, launch: reservationLaunch }, answerPolicy: 'when_addressed' } });
    if (!reserved.ok || !reserved.value.modelParticipant) throw new Error('Expected a reserved reviewer');
    const storedLaunch = reserved.value.modelParticipant.launch;
    // The asker's computer settles the accounts and the place before it sends the start. The slot keeps the launch as asked.
    const publicInput = { ...reviewerLaunch, connectedServices: { v: 2, bindingsByServiceId: {} },
        sessionPlacement: { kind: 'machine', target: launch.executionTarget }, creationKey: ref.participantSlotId, discussionParticipant: ref, initialTriggers: [] };
    const method = `${target.id}:${RPC_METHODS.SESSION_SPAWN_NEW}`;
    const rpcRequestId = randomUUID();
    const encryptedInput = machineKey ? sealSessionStoredContent({ mode: 'e2ee',
        ctx: { encryptionKey: machineKey.encryptionKey, encryptionVariant: 'dataKey' }, payload: publicInput }) : null;
    const rpcParams = encryptedInput?.t === 'encrypted' ? encryptedInput.c : publicInput;
    const signed = { authorizationToken: authorization.token, effectActionId: 'session.spawn_new',
        target: authorization.binding.target, installationId: f.machine.installationId!, method, requestId: rpcRequestId, params: rpcParams };
    const sourceExecution = { method, requestId: rpcRequestId, params: rpcParams, originalActionEnvelope: envelope,
        externalActionExecution: { v: 1 as const, authorization, effectActionId: 'session.spawn_new',
            target: authorization.binding.target, installationId: f.machine.installationId!,
            machineSignature: signExternalActionMachineRpcRequestV1({ ...signed, privateKey: f.keyPair.secretKey }) } };
    const machineAdmission = { machineId: target.id, installationId: target.installationId!, actorAccountId: f.account.id,
        custodianAccountId: target.accountId, role: 'manage' as const, encryptionMode: encrypted ? 'e2ee' as const : 'plain' as const };
    const preparedFinalSessionId = material ? randomUUID() : undefined;
    const metadata = { tag: 'review', path: '/review', host: 'controller', flavor: 'codex' };
    const metadataFields = material && machineKey
        ? buildSessionMetadataEnvelopeCreateFields({ credentials: { token, encryption: material },
            accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', writePolicy, metadata, agentState: null,
            preparedFinalSessionId, encryptionKey: machineKey.encryptionKey, encryptionVariant: 'dataKey' })
        : buildSessionMetadataEnvelopeCreateFields({ credentials: { token, encryption: null },
            accountEncryptionMode: 'plain', storedContentMode: 'plain', writePolicy, metadata, agentState: null });
    const body = { tag: deriveSessionCreationTagV1({ callerCreationNamespace: JSON.stringify(['discussion-participant', ref.discussionId]),
        creationKey: ref.participantSlotId }), ...metadataFields, encryptionMode: encrypted ? 'e2ee' : 'plain',
        ...(preparedFinalSessionId ? { preparedFinalSessionId } : {}),
        dataEncryptionKey: material && machineKey ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: 'self', purpose: 'session', contentRoot: material.contentRoot,
            dataKey: machineKey.encryptionKey, randomBytes: tweetnacl.randomBytes,
        }), 'base64') : null,
        originKind: 'discussion', discussionParticipant: ref, discussionParticipantLaunch: storedLaunch };
    const proof = { v: 1 as const, machineAdmission, sourceExecution, proof: signMachineInstallationProof({
        privateKey: targetKeys.secretKey, payload: buildDiscussionModelSessionCreationProofPayloadV1({ machineAdmission, sourceExecution, body }) }) };
    const send = (payload: unknown) => f.app.inject({ method: 'POST', url: '/v1/sessions',
        headers: { authorization: `Bearer ${token}`, [SESSION_CREATION_AUTHORIZATION_HEADER_V1]: authorization.token,
            ...(material ? { [SESSION_LAUNCH_HEADER_V1]: JSON.stringify({ machineId: target.id, installationId: target.installationId }) } : {}),
            'content-type': 'application/json', 'x-happier-account-stored-content-protocol': '2' }, payload: JSON.stringify(payload) });
    return { target, body, proof, machineAdmission, sourceExecution, ref, send, sourceSession };
}


import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import type { z } from 'zod';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { io as connectSocket } from 'socket.io-client';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { sealMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DISCUSSION_AGENT_POST_EVENT_V1, DISCUSSION_HTTP_PATHS_V1, DiscussionAgentPublisherResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { createMachineDataEncryptionKeyV1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { bindRestrictedSessionSocketSigningPathV1, deriveRestrictedSpawnSessionCreationTagV1,
    sealRestrictedSpawnSessionDataKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { SESSION_LAUNCH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveSessionMessageReplyReturnLocalIdV1, SessionMessageReplyProgressV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { SessionFollowObserveInactiveResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { deriveWorkflowSessionInputLocalIdV2, readSessionInputRequest, SESSION_MESSAGE_PROVENANCE_META_KEY, SessionInputAdmissionReceiptV1Schema, SessionInputRequestV1Schema,
    settleSessionInputRequestV1, settleSessionMessageProvenanceV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { accessKeysRoutes } from '@/app/api/routes/accessKeys/accessKeysRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerAccountSignInRoutes } from '@/app/api/routes/auth/registerAccountSignInRoutes';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { startSocket } from '@/app/api/socket';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { ensureOtherComputerSignInInTx } from '@/app/auth/accountSignIns';
import { auth } from '@/app/auth/auth';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionInputReplyProgressInTx, projectSessionInputRepliesFromTurnInTx } from '@/app/session/messages/sessionMessageReply';
import { listWaitingGuestStarts, refuseGuestStart } from '@/app/session/pending/guestStartRefusal';
import { materializeNextPendingMessage, settlePendingInputAdmission } from '@/app/session/pending/pendingMessageService';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { makeOtherComputerSignIn } from '@/testkit/otherComputerSignIn.testkit';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createReadyMachineContentRootSlot, createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { inviteDiscussionParticipant, listDiscussionParticipantsInTx, removeDiscussionParticipant } from './accessService';
import { createDiscussion, postDiscussionMessage } from './mutations';
import { assertWorkflowDiscussionAdmissionInTx } from '@/app/workflows/workflowRunAccess';
import { sealFixtureDiscussionParticipantLaunch } from './participantLaunch.testkit';
import { createDiscussionFollowInputIntake } from '../../../../cli/src/agent/runtime/session/follow/discussionFollowInput';
import { createMachineSocketTransport } from '../../../../cli/src/api/machine/connection/createMachineSocketTransport';
import { enqueueSessionPendingByMachineOnSocket } from '../../../../cli/src/api/machine/enqueueSessionPendingByMachine';
import { publishMachineOperationProtocolCapabilitiesOnSocket } from '../../../../cli/src/api/machine/publishMachineOperationProtocolCapabilities';
import { addRestrictedSessionRuntimeCallProof } from '../../../../cli/src/api/session/client/transport/restrictedSessionRuntimeCallProof';
import { createSessionDataKeyCipher } from '../../../../cli/src/api/encryption';
import { projectExternalActionRequesterHttpAuthorization } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { configuration } from '../../../../cli/src/configuration';
import { openScopedDiscussionReceiver, readScopedSessionFollowObservations } from '../../../../cli/src/daemon/agentRuntime/createScopedSessionFollowTransport';
import { readInstallationIdentityIfExistsSync } from '../../../../cli/src/daemon/identity/store';
import { ensureLocalMachineId, updateMachineRegistration } from '../../../../cli/src/daemon/machineIdentity/machineRegistrationStore';
import { writeSessionMarker } from '../../../../cli/src/daemon/sessionRegistry';
import { commitRestrictedDaemonSessionBirth, readRestrictedSessionHttpAuthority } from '../../../../cli/src/daemon/spawn/commitRestrictedDaemonSessionBirth';
import { retainRestrictedSessionBirthCarrier } from '../../../../cli/src/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { readScopedSessionDiscussionKey } from '../../../../cli/src/daemon/spawn/readScopedSessionDiscussionKey';
import { legacyPidSessionTrackingKey } from '../../../../cli/src/daemon/sessions/sessionTrackingKey';
import { resolveWorkflowSessionConversation } from '../../../../cli/src/daemon/workflows/invocationRecoveryObserver';
import { createWorkflowCoordinator } from '../../../../cli/src/daemon/workflows/coordinator';
import { createCoordinatorWorkspaceResolver } from '../../../../cli/src/daemon/workflows/resolveWorkflowWorkspace';
import { createWorkflowStepExecutorDispatcher } from '../../../../cli/src/daemon/workflows/executionRunStepExecutor';
import { bindAutomationWorkflowInputs } from '../../../../cli/src/daemon/workflows/input';
import { createProductionWorkflowConversationOwner, createProductionWorkflowSessionStepExecutor } from '../../../../cli/src/daemon/workflows/sessionStepExecutor';
import { createInMemoryWorkflowCoordinatorStore } from '../../../../cli/src/daemon/workflows/workflowCoordinator.testkit';
import { buildWorkflowActionContext } from '../../../../cli/src/daemon/workflows/workflowActionContext';
import { createWorkflowDiscussionResultPublisher } from '../../../../cli/src/daemon/workflows/workflowDiscussionPublication';
import { createDiscussionReplyReturnPublisher } from '../../../../cli/src/discussions/discussionReplyReturnPublisher';
import { classifyWorkflowSessionInputResult, enqueueWorkflowSessionInput, observeWorkflowSessionInputResult } from '../../../../cli/src/daemon/workflows/stepExecution';
import { withConfiguredDaemonTestHome } from '../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createDiscussionActionDeps } from '../../../../cli/src/discussions/discussionActionDeps';
import { createSignedSessionDiscussionAnswers } from '../../../../cli/src/discussions/signedSessionDiscussionAnswers';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '../../../../cli/src/features/serverFeaturesClient';
import { fetchInactiveSessionFollowObservations } from '../../../../cli/src/session/transport/http/sessionFollowInactiveObservationsHttp';
import { openSessionStoredContent, sealSessionStoredContent } from '../../../../cli/src/session/transport/encryption/sessionEncryptionContext';

// The person owns the Session and the Discussions. The computer that runs the Session belongs to a colleague.
const authentication = createPresentUserSessionAccessAuthentication();
const words = (text: string, asks?: string) => ({ t: 'plain' as const, v: { v: 1, parts: [
    ...(asks ? [{ t: 'mention', participant: { kind: 'session', sessionId: asks } }] : []), { t: 'text', text }] } });
const refused = { ok: false, v: 1, error: expect.stringMatching(/^discussion_(post_denied|access_forbidden|publication_context_unavailable)$/) };
type Writes = Readonly<{
    say: (text: string, asks?: string) => Record<string, unknown>;
    newDiscussion: (title: string) => Promise<Record<string, unknown>>;
}>;
const plainWrites: Writes = {
    say: (text, asks) => ({ content: words(text, asks) }),
    newDiscussion: async title => ({ titleContent: { t: 'plain', v: { v: 1, title } } }),
};
/** The Home stores what an encrypted person writes without reading it. */
const encryptedWrites = (accountId: string, dataKey = new Uint8Array(randomBytes(32))): Writes => ({
    say: (text, asks) => ({ content: sealSessionStoredContent({ mode: 'e2ee', ctx: { encryptionKey: dataKey, encryptionVariant: 'dataKey' }, payload: words(text, asks).v }), requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'B'.repeat(43) } }),
    newDiscussion: async title => {
        const own = await inTx(tx => readAccountSealRecipientInTx(tx, accountId));
        if (own.kind !== 'other') throw new Error('Expected the current key of this Account');
        const envelope = prepareVerifiedOtherResourceRecipientEnvelopeV1({ recipient: own.recipient, purpose: 'discussion',
            dataKey, kem: await loadXWingDraft11(), randomBytes });
        return { titleContent: { t: 'encrypted', c: `sealed-${title}` }, creationEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'A'.repeat(43) },
            dataEncryptionKey: envelope.encryptedDataKey, expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint };
    },
});
const computerRuns = { externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
    sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } };
type Emit = (event: string, payload: unknown) => Promise<unknown>;

describe('Discussion posts of a Session on a colleague\'s computer', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-session-discussion-scope-', initAuth: true, initEncrypt: true, env: {
            AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function createMachine(accountId: string) {
        const keys = installationKeyPairFixture();
        const machineId = randomUUID();
        const installationId = randomUUID();
        const signIn = await db.accountSignIn.create({ data: { accountId, kind: 'terminal' } });
        await db.machine.create({ data: { id: machineId, accountId, signInId: signIn.id, accessClass: 'full', active: true,
            installationId, installationPublicKey: new Uint8Array(keys.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: computerRuns } });
        return { keys, machineId, installationId, signInId: signIn.id };
    }

    /** What the Agent of this Session asks for, over whatever connection its computer has. */
    async function agentOf(personId: string, sessionId: string, connection: () => Emit, { say, newDiscussion } = plainWrites) {
        const discussionIds: string[] = [];
        for (const title of ['Joined', 'Other']) {
            const created = await createDiscussion({ authentication, actorAccountId: personId, request: { creationLocalId: randomUUID(),
                ...await newDiscussion(title), firstMessage: { localId: randomUUID(), ...say('Start'), mentionedAccountIds: [] } } as never });
            if (!created.ok) throw new Error(created.error);
            discussionIds.push(created.value.discussion.id);
        }
        const [joined, other] = discussionIds as [string, string];
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: personId, discussionId: joined,
            request: { participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed' } })).toMatchObject({ ok: true });
        // Any Session of the person that asks for an Action about this Session leaves such a row.
        const artifactId = randomUUID();
        await db.artifact.create({ data: { id: artifactId, accountId: personId, approvalSessionId: sessionId,
            kind: deriveArtifactStoredKindV1({ kind: APPROVAL_ARTIFACT_KINDS_V1.builtIn }),
            header: new Uint8Array([0]), body: new Uint8Array([0]), dataEncryptionKey: new Uint8Array([0]) } });
        const audience = await inReadSnapshot(tx => listDiscussionParticipantsInTx(tx, { authentication,
            actorAccountId: personId, discussionId: other, includeAudience: true }));
        if (!audience.ok || !audience.value.audiencePreview?.reviewedAudience) throw new Error('Review receipt unavailable');
        const { reviewedAudience } = audience.value.audiencePreview;
        return { sessionId, joined, other,
            post: (discussionId: string) => connection()(DISCUSSION_AGENT_POST_EVENT_V1, { v: 1, sessionId, discussionId,
                request: { localId: randomUUID(), ...say('Answer'), mentionedAccountIds: [] } }),
            bringApprovedResult: () => connection()(DISCUSSION_AGENT_POST_EVENT_V1, { v: 1, sessionId, discussionId: other,
                draftReview: { artifactId, decidingAccountId: personId, taskReturn: true },
                request: { localId: randomUUID(), ...say('Result'), mentionedAccountIds: [], reviewedAudience } }),
            /** A Workflow step's answer to the first question of a Discussion this Session takes no part in. */
            returnStepAnswer: async () => {
                const question = await db.discussionMessage.findFirstOrThrow({ where: { discussionId: other }, orderBy: { seq: 'asc' } });
                const run = await db.automationRun.create({ data: { accountId: personId, originKind: 'direct', causeKind: null, scheduledAt: new Date(),
                    dueAt: new Date(), workflowAcceptedSnapshotEnvelope: 'accepted', workflowCustodyState: 'pending' } });
                await db.session.update({ where: { id: sessionId }, data: { originKind: 'run_step', originRunId: run.id } });
                const invocation = await db.workflowRunInvocation.create({ data: { runId: run.id, sequence: 1n, memberOrdinal: 0n,
                    lifecycle: 'running', contentEnvelope: 'sealed' } });
                const workflow = { purpose: 'invocation' as const, runId: run.id, invocationRecordId: invocation.id };
                const progress = await inTx(tx => createSessionInputReplyProgressInTx(tx, { accountId: personId, requestSessionId: sessionId,
                    reply: { mode: 'wait', workflow, discussion: { discussionId: other, messageId: question.id, throughSeq: question.seq,
                        participantSessionId: sessionId } } }));
                if (!progress) throw new Error('The step was not asked');
                const requestLocalId = deriveWorkflowSessionInputLocalIdV2(workflow), acceptedTurnId = 'step-turn';
                await db.sessionMessage.create({ data: { sessionId, localId: requestLocalId, seq: 1, messageRole: 'user',
                    content: { t: 'plain', v: {} }, replyDisposition: 'observing', replyProgress: { ...progress, acceptedTurnId,
                        outcome: { kind: 'answer', result: { sessionId, messageId: 'final-answer' } } } } });
                await db.workflowRunInvocation.update({ where: { id: invocation.id }, data: { lifecycle: 'completed' } });
                const returned = (localId: string) => connection()(DISCUSSION_AGENT_POST_EVENT_V1, { v: 1, sessionId, discussionId: other,
                    replyReturn: { serverId: 'home', requestLocalId, acceptedTurnId,
                        workflow: { runId: run.id, invocationRecordId: invocation.id, invocationAttempt: '0' } },
                    request: { localId, ...say('Step answer'), mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: question.id } } });
                return { otherAnswer: await returned(randomUUID()),
                    answer: await returned(deriveSessionMessageReplyReturnLocalIdV1({ sessionId, localId: requestLocalId, acceptedTurnId })) };
            },
            create: async () => connection()(DISCUSSION_AGENT_POST_EVENT_V1, { v: 1, operation: 'create', sessionId, toolCallId: 'create-tool',
                request: { creationLocalId: randomUUID(), ...await newDiscussion('New'),
                    firstMessage: { localId: randomUUID(), ...say('First'), mentionedAccountIds: [] } } }),
            /** The person asks this Session in the Discussion. */
            ask: async (discussionId: string, text = 'Question') => {
                expect(await postDiscussionMessage({ authentication, actorAccountId: personId, discussionId,
                    request: { localId: randomUUID(), ...say(text, sessionId), mentionedAccountIds: [], mentionedSessionIds: [sessionId] } } as never)).toMatchObject({ ok: true });
            },
            /** The person asks several with Fresh opinions: their question names none of them, and the Home admits the Workflow about it. */
            askThroughWorkflow: async (discussionId: string, text: string) => {
                const quote = await db.discussionMessage.findFirstOrThrow({ where: { discussionId }, orderBy: { seq: 'asc' } });
                const posted = await postDiscussionMessage({ authentication, actorAccountId: personId, discussionId,
                    request: { localId: randomUUID(), ...say(text), mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: quote.id } } } as never);
                if (!posted.ok) throw new Error(posted.error);
                await inTx(tx => assertWorkflowDiscussionAdmissionInTx(tx, { accountId: personId, authentication, publishes: true, targetSessionIds: [sessionId],
                    origin: { discussion: { serverId: 'home', discussionId }, messageId: posted.value.message.id, throughSeq: posted.value.message.seq } }));
            },
            discussions: () => db.discussion.count({ where: { createdByAccountId: personId } }),
            messages: (discussionId: string) => db.discussionMessage.count({ where: { discussionId } }),
        };
    }

    /** The person's App opens a Discussion and keeps a place in it for the Agent it starts next. */
    async function reservePlace(personId: string, homeId: string, machineId: string, encryptedPerson?: Readonly<{ contentRoot: Uint8Array; writesSince: Date }>) {
        const discussionKey = new Uint8Array(randomBytes(32));
        const writes = encryptedPerson ? encryptedWrites(personId, discussionKey) : plainWrites;
        const created = await createDiscussion({ authentication, actorAccountId: personId, request: { creationLocalId: randomUUID(),
            ...await writes.newDiscussion('Opinion'), firstMessage: { localId: randomUUID(), ...writes.say('Quote'), mentionedAccountIds: [] } } as never });
        if (!created.ok) throw new Error(created.error);
        return { discussionKey, ...await reserveSlot(personId, homeId, machineId, created.value.discussion.id, 'model-reviewer', encryptedPerson) };
    }

    async function reserveSlot(personId: string, homeId: string, machineId: string, discussionId: string, participantSlotId: string, encryptedPerson?: Readonly<{ contentRoot: Uint8Array; writesSince: Date }>) {
        const discussionParticipant = { discussionId, participantSlotId };
        const reviewer = { executionTarget: { serverId: homeId, machineId }, directory: { kind: 'path' as const, path: '/workspace' }, permissionMode: 'read-only' as const,
            agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
        const launch = encryptedPerson ? sealFixtureDiscussionParticipantLaunch({ ...discussionParticipant, material: { type: 'contentRoot', contentRoot: encryptedPerson.contentRoot },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: encryptedPerson.writesSince.getTime() }), launch: reviewer }) : reviewer;
        const invite = async () => {
            const reserved = await inviteDiscussionParticipant({ actorAccountId: personId, authentication, discussionId: discussionParticipant.discussionId,
                request: { participant: { kind: 'model', participantSlotId, launch }, answerPolicy: 'when_addressed' } });
            if (!reserved.ok || !reserved.value.modelParticipant) throw new Error('Expected a reserved place');
            return reserved.value.modelParticipant;
        };
        return { invite, discussionParticipant, discussionParticipantLaunch: (await invite()).launch };
    }

    type Journey = Awaited<ReturnType<typeof agentOf>> & Readonly<{
        machineId: string; colleagueId: string; personId: string; answersIn: string;
        /** The person asks for the same place once more. The result is the Session that has it. */
        inviteAgain: () => Promise<string | null | undefined>;
        /** The person's App seals the Discussion's key for this Session there and invites it. `box` names something else inside, `named` in the request. */
        inviteWithKey: (discussionId: string, wrong?: Readonly<{ box?: object; named?: object }>) => Promise<Readonly<{ status: number; body: any }>>; ownersHeaders: Record<string, string>; personsHeaders: Record<string, string>;
        waitingQuestions: () => Promise<z.infer<typeof SessionFollowObserveInactiveResponseV1Schema>>;
        read: (url: string, headers?: Record<string, string>) => Promise<Readonly<{ status: number; body: any }>>;
        setAccess: (accessClass: 'full' | 'restricted') => Promise<void>; signInThere: () => Promise<string>; connect: () => Promise<void>;
        /** A Workflow of this person, on a computer of their own, asks this Session about a Discussion. The result reads its answer. */
        workflowAsks: (discussionId: string, question: string) => Promise<(() => Promise<unknown>) & Readonly<{
            /** The Workflow settles this step and brings the answer into the Discussion. */
            publish: () => Promise<void> }>>;
        /** One more Session of this person on the colleague's computer that takes part in the Discussion. */
        secondReviewer: (discussionId: string) => Promise<string>;
        /** The Workflow Fresh opinions runs on a computer of the person's own and asks these Sessions. */
        freshOpinions: (discussionId: string, question: string, reviewers: readonly string[], whileTheyWork: () => Promise<void>) => Promise<Readonly<{ state: unknown;
            /** What the Run keeps of the step that asked each of them. */
            opinions: unknown }>>;
        /** Another Agent of this person, on a computer of their own, asks this Session in a Discussion. The result gives the answers waiting for that Agent. */
        ownAgentAsks: (discussionId: string, question: string, afterMessageOf?: 'colleague') => Promise<() => Promise<string[]>>;
        colleaguesPrograms: (use: (programs: Readonly<{
            /** The computer's service finds the waiting questions and puts them into the Session. */
            bringQuestions: () => Promise<boolean[]>;
            /** The computer names another turn than the one that asked. */
            bringQuestionsAs: (sourceTurnId: string) => Promise<boolean[]>;
            agentAsks: (actionId: 'discussion.read' | 'discussion.post' | 'discussion.create' | 'discussion.participants.list', input: unknown) => Promise<unknown>;
            /** The Agent ends its turn with this answer. */
            /** The Session's process takes the waiting question, as in a plain Session, and says for whom its turn works. */
            takeQuestion: () => Promise<unknown>;
            finishTurn: (answer: string) => Promise<void>;
            openInput: () => Promise<string>;
            /** What the person reads on another of their devices. */
            openDiscussion: (discussionId: string) => Promise<string[]>;
            /** The Session asks for a Discussion's key while the Home can't be reached. */
            keyWithoutHome: (discussionId: string) => Promise<string | null>;
        }>) => Promise<void>) => Promise<void>;
    }>;

    /** The Session is started, signed and connected as the colleague's computer does it. */
    async function withColleaguesComputer(start: 'restricted' | 'plain, for a Discussion' | 'encrypted, for a Discussion' | 'encrypted, invited later' | 'full, plain person' | 'full, encrypted person' | 'full, by API key', run: (journey: Journey) => Promise<void>, { starting = false, reservedFor }: Readonly<{ starting?: boolean; reservedFor?: string }> = {}) {
        const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
        const encrypted = start === 'full, encrypted person' || start === 'encrypted, for a Discussion' || start === 'encrypted, invited later' ? await createRotatedE2eeAccount() : undefined;
        const writesSince = new Date();
        const person = encrypted ? await db.account.update({ where: { id: encrypted.accountId }, data: { accountScopedWriteV2At: writesSince } })
            : await db.account.create({ data: { encryptionMode: 'plain' } });
        const { keys, machineId, installationId, signInId } = await createMachine(colleague.id);
        const xWingSeed = randomBytes(32);
        const installationXWingPublicKey = Buffer.from((await createXWingDraft11Recipient(xWingSeed)).publicKey);
        if (encrypted) await db.machine.update({ where: { id: machineId }, data: { installationXWingPublicKey } });
        const setAccess = async (accessClass: 'full' | 'restricted') => {
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: colleague.id, machineId,
                principal: { kind: 'account', accountId: person.id }, level: 'view', accessClass }))).toMatchObject({ kind: 'saved' });
        };
        await setAccess(start.startsWith('full') ? 'full' : 'restricted');
        const homeId = await getOrCreateServerIdentityId();
        const bearer = await auth.createToken(colleague.id, undefined,
            { kind: 'terminal', authority: 'account_automation', signIn: { existing: signInId } });
        const personBearer = await auth.createToken(person.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const received: unknown[] = [];
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: createSocketRoomDiscoveryHarness(async () => []),
            forwardRpc: async request => { received.push(request.callParams); return { ok: false, error: 'kept for the test' } as never; } }) });
        featuresRoutes(app);
        sessionRoutes(app);
        sessionPendingRoutes(app);
        registerAccountSignInRoutes(app);
        registerAccountEncryptionRoutes(app);
        accessKeysRoutes(app);
        machinesRoutes(app);
        registerDiscussionRoutes(app);
        const closeSocket = startSocket(app);
        let runner: ReturnType<typeof connectSocket> | undefined;
        try {
            const actionId = 'session.spawn_new';
            const input = { directory: { kind: 'path', path: '/workspace' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
            const target = { kind: 'machine' as const, machineId };
            const encryptedPerson = encrypted && { contentRoot: encrypted.rotatedRoot, writesSince };
            const place = start.endsWith('for a Discussion') ? await reservePlace(person.id, homeId, reservedFor ?? machineId, encryptedPerson) : undefined;
            const origin = await app.listen({ port: 0, host: '127.0.0.1' });
            const startSession = async (slot?: Awaited<ReturnType<typeof reserveSlot>>) => {
                const requestId = randomUUID();
                const readProof = async () => {
                    if (start === 'full, by API key') {
                        const key = await auth.createApiToken({ accountId: person.id, tokenId: randomUUID(),
                            label: await preparePlainAccountApiTokenLabel(person.id, 'Key'), grant: API_TOKEN_FULL_GRANT_V1 });
                        await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${key.token}` },
                            payload: { v: 1, requestId, target, input } });
                        return (received[0] as { executionAuthorization?: unknown } | undefined)?.executionAuthorization;
                    }
                    const minted = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
                        headers: { authorization: `Bearer ${personBearer}` },
                        payload: { v: 1, machineId, ...(encrypted ? { restrictedSpawnBeforeActionSelection: [] } : {}),
                            envelope: encrypted ? sealExternalActionRequestV2({ writePolicy: 'invocation',
                                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                                material: { type: 'dataKey', machineKey: randomBytes(32) }, randomBytes, input,
                                binding: { serverIdentityId: homeId, accountId: person.id, actionId, requestId, target,
                                    authentication: { kind: 'account', tokenEpoch: person.tokenEpoch } } })
                                : { v: 1, requestId, target, input } } });
                    expect(minted.statusCode, minted.body).toBe(200);
                    return minted.json();
                };
                const proof = ExternalActionExecutionAuthorizationV1Schema.parse(await readProof());
                const signed = (method: 'GET' | 'POST', path: string, body?: unknown) => ({
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: proof.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(proof.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: proof.token,
                        effectActionId: actionId, target: proof.binding.target, installationId, requestId: proof.binding.requestId,
                        method, path, body, privateKey: keys.secretKey }),
                });
                // A plain person's Full start isn't signed for one Session: the computer works with the sign-in it got.
                const lentSignIn = start === 'full, plain person' ? await makeOtherComputerSignIn(app, personBearer, machineId) : undefined;
                expect([proof.binding.restrictedTarget, proof.binding.sealsRequesterSignIn])
                    .toEqual([lentSignIn ? undefined : true, start === 'full, encrypted person' ? true : undefined]);
                const dataKey = randomBytes(32);
                const birth = { tag: lentSignIn ? randomUUID() : deriveRestrictedSpawnSessionCreationTagV1(proof.binding), metadataLayoutVersion: 1,
                    ...(encrypted ? { preparedFinalSessionId: randomUUID(), sharedMetadata: { ciphertext: encodeBase64(await sealSessionDataKeyBundleV0({ v: 1 }, dataKey)) },
                        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { v: 1, workspace: { path: '/workspace', machineId } }, randomBytes,
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: writesSince.getTime() }),
                            material: { type: 'contentRoot', contentRoot: encrypted.rotatedRoot } }),
                        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'self',
                            dataKey, contentRoot: encrypted.rotatedRoot, randomBytes })), encryptionMode: 'e2ee' }
                        : { sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) }, ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/workspace', machineId } } },
                            dataEncryptionKey: null, encryptionMode: 'plain' }) };
                /** The computer's own writer starts the Session for its place in the Discussion. */
                const startForPlace = async ({ discussionParticipant, discussionParticipantLaunch }: NonNullable<typeof slot>) => {
                    const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: proof, serverId: homeId, serverIdentityId: homeId,
                        serverHttpBaseUrl: origin, target, installationId, privateKey: keys.secretKey, rootAdmitted: true, isCurrent: async () => true });
                    const authority = projected && readRestrictedSessionHttpAuthority(projected, bearer);
                    if (!projected || !authority) throw new Error('Expected the computer to hold the signed start');
                    if (encrypted) retainRestrictedSessionBirthCarrier(projected, { birth: { sessionId: birth.preparedFinalSessionId, sessionDataKey: encodeBase64(dataKey),
                        ownerMetadata: birth.ownerMetadata, dataEncryptionKey: birth.dataEncryptionKey } as never,
                        discussion: { participant: discussionParticipant, launch: discussionParticipantLaunch as never } });
                    let refusal: number | undefined;
                    const born = await commitRestrictedDaemonSessionBirth({ authorization: projected, authority, token: bearer,
                        metadata: { path: '/workspace', host: 'shared', homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier',
                            happyLibDir: '/home/shared/lib', happyToolsDir: '/home/shared/tools', machineId },
                        discussion: { discussionParticipant, discussionParticipantLaunch }, onHttpRefusal: status => { refusal = status; } });
                    if (!born) throw new Error(`The Home refused the start: ${refusal}`);
                    return born.sessionId;
                };
                const startAnySession = async (): Promise<string> => {
                    const born = await app.inject({ method: 'POST', url: '/v1/sessions', payload: birth, headers: {
                        ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${lentSignIn ?? bearer}`,
                        [SESSION_LAUNCH_HEADER_V1]: JSON.stringify({ machineId, installationId }), ...(lentSignIn ? {} : signed('POST', '/v1/sessions', birth)) } });
                    expect(born.statusCode, born.body).toBe(200);
                    return born.json().session.id;
                };
                const sessionId = await (slot ? startForPlace(slot) : startAnySession());
                const machineEnvelope = encrypted && await sealRestrictedSpawnSessionDataKeyV1({ binding: proof.binding,
                    installation: proof.installationRecipient!, dataKey, sessionId, randomBytes });
                const keyed = await app.inject({ method: 'POST', url: `/v1/access-keys/${sessionId}/${machineId}`,
                    headers: { authorization: `Bearer ${personBearer}` }, payload: { data: 'requester-only',
                        ...(machineEnvelope ? { machineEnvelope: encodeBase64(machineEnvelope) } : {}) } });
                expect([200, 409], keyed.body).toContain(keyed.statusCode);
                return { proof, signed, lentSignIn, dataKey, sessionId };
            };
            const { proof, signed, lentSignIn, dataKey, sessionId } = await startSession(place);
            const discussionKey = place?.discussionKey ?? new Uint8Array(randomBytes(32));

            const openRunner = async ({ sessionId, signed, lentSignIn }: Pick<Awaited<ReturnType<typeof startSession>>, 'sessionId' | 'signed' | 'lentSignIn'>) => {
                const socket = connectSocket(origin, { path: '/v1/updates', transports: ['websocket'], reconnection: false,
                    timeout: 5000, auth: { token: lentSignIn ?? bearer, clientType: 'session-scoped', sessionId, machineId,
                        ...(lentSignIn ? {} : { restrictedSessionExecution: signed('GET', bindRestrictedSessionSocketSigningPathV1(sessionId)) }) } });
                await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
                expect(await socket.timeout(5000).emitWithAck(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, {
                    sessionId, mutationId: randomUUID(), snapshot: { state: 'idle', activeCount: 0 },
                })).toMatchObject({ status: 'applied' });
                return socket;
            };
            const connect = async () => {
                runner?.disconnect();
                runner = await openRunner({ sessionId, signed, lentSignIn });
            };
            // A person's App goes on as soon as the start is accepted. The Session's process connects later.
            if (!starting) await connect();
            const agent = await agentOf(person.id, sessionId, () => (event, payload) => runner!.timeout(10_000).emitWithAck(event, payload),
                encrypted ? encryptedWrites(person.id, discussionKey) : plainWrites);
            const inviteWithKey: Journey['inviteWithKey'] = async (discussionId, wrong = {}) => {
                const { sealedContent } = await sealMachineSessionSecretGrantV1({ issuer: { homeId, accountId: person.id }, installationXWingPublicKey, randomBytes,
                    subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'discussion', discussionId }, ...wrong.box },
                    sessionCipher: createSessionDataKeyCipher(dataKey), content: { kind: 'discussion', dataKey: encodeBase64(discussionKey) } });
                const answer = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.invite.replace(':discussionId', discussionId),
                    headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${personBearer}` },
                    payload: { participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed', sessionKey: { machineId, installationId, sealedContent, ...wrong.named } } });
                return { status: answer.statusCode, body: answer.json() };
            };
            /** What the Session's process asks the Home for, with the proof of its connection. */
            const read = async (url: string, headers: Record<string, string> = { authorization: `Bearer ${bearer}`,
                ...signed('GET', bindRestrictedSessionSocketSigningPathV1(sessionId)) }) => {
                const answer = await app.inject({ method: 'GET', url, headers: { ...currentAccountStoredContentCompatibilityHeaders, ...headers } });
                return { status: answer.statusCode, body: answer.json() };
            };
            /** What the computer's service asks after a restart: which questions still wait for this Session. */
            const waitingQuestions = async () => {
                const url = SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1.inactiveObservations.replace(':destinationSessionId', sessionId);
                const payload = { v: 1, machineId, installationId };
                const answer = await app.inject({ method: 'POST', url, payload, headers: { ...currentAccountStoredContentCompatibilityHeaders,
                    authorization: `Bearer ${bearer}`, ...signed('POST', url, payload) } });
                expect(answer.statusCode, answer.body).toBe(200);
                return SessionFollowObserveInactiveResponseV1Schema.parse(answer.json());
            };
            const sessionContent = encrypted ? { mode: 'e2ee' as const, ctx: { encryptionKey: dataKey, encryptionVariant: 'dataKey' as const } } : { mode: 'plain' as const };
            /** A computer of the person's own, with their sign-in. */
            const createOwnComputer = async () => {
                const own = await createMachine(person.id);
                if (encrypted) {
                    const { retiredContent: { publicKey, secretKey }, rotatedRoot, currentRecipient } = encrypted;
                    const machineKey = createMachineDataEncryptionKeyV1({ material: { type: 'dataKey', publicKey, machineKey: secretKey, contentRoot: rotatedRoot },
                        dataKeyPublicKey: publicKey, randomBytes });
                    const metadata = sealSessionStoredContent({ mode: 'e2ee', ctx: { encryptionKey: machineKey.encryptionKey, encryptionVariant: 'dataKey' },
                        payload: { host: 'own', platform: 'linux', homeDir: '/home/own' } });
                    if (metadata.t !== 'encrypted') throw new Error('Expected encrypted computer facts');
                    await db.machine.update({ where: { id: own.machineId }, data: { metadata: metadata.c, dataEncryptionKey: new Uint8Array(machineKey.dataEncryptionKey),
                        contentRootUpgradeV1: await createReadyMachineContentRootSlot({ accountId: person.id, machineId: own.machineId,
                            installationId: own.installationId, installation: own.keys, currentRecipient, signInId: own.signInId }) } });
                }
                const token = await auth.createToken(person.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: { existing: own.signInId } });
                return { ...own, token, credentials: { token, encryption: encrypted ? { type: 'rotatedContent' as const, contentRoot: encrypted.rotatedRoot, recoveryLocator: new Uint8Array(32) } : null } };
            };
            type OwnComputer = Awaited<ReturnType<typeof createOwnComputer>>;
            const onOwnComputer = <T>(own: OwnComputer, use: (send: NonNullable<Parameters<typeof enqueueWorkflowSessionInput>[0]['machineAdmissionTransport']>,
                emit: (event: string, payload: unknown) => Promise<unknown>) => Promise<T>) => withConfiguredDaemonTestHome({
                prefix: 'session-discussion-scope-own-', env: { HAPPIER_SERVER_URL: origin, HAPPIER_ACTIVE_SERVER_ID: homeId } }, async () => {
                const publicKey = Buffer.from(own.keys.ed25519PublicKey).toString('base64url');
                const { socket, transport } = createMachineSocketTransport({ serverUrl: origin, token: own.token, machineId: own.machineId, installationId: own.installationId,
                    installationPublicKey: publicKey, env: {}, installationProof: signMachineInstallationProof({ privateKey: own.keys.secretKey,
                        payload: { version: 1, installationId: own.installationId, machineId: own.machineId, accountId: person.id } }) });
                await transport.connect();
                try {
                    await publishMachineOperationProtocolCapabilitiesOnSocket({ socket, machineId: own.machineId, capabilities: computerRuns });
                    return await runWithServerHttpBaseUrl(origin, () => use((request, options) => enqueueSessionPendingByMachineOnSocket({ socket, machineId: own.machineId, request,
                        readInstallation: () => ({ version: 1, installationId: own.installationId, createdAt: 1, publicKey,
                            privateKey: Buffer.from(own.keys.secretKey).toString('base64url') }), ...(options ? { options } : {}) }),
                        (event, payload) => socket.timeout(10_000).emitWithAck(event as never, payload as never)));
                } finally { await transport.disconnect({ intentional: true }); }
            });
            const workflowAsks: Journey['workflowAsks'] = async (discussionId, question) => {
                const own = await createOwnComputer();
                const { credentials } = own;
                return await onOwnComputer(own, async machineAdmissionTransport => {
                    const run = await db.automationRun.create({ data: { accountId: person.id, originKind: 'direct', causeKind: null, scheduledAt: new Date(),
                        dueAt: new Date(), workflowAcceptedSnapshotEnvelope: 'accepted', workflowCustodyState: 'pending', claimedByMachineId: own.machineId, assignments: { create: { machineId: own.machineId } } } });
                    const invocation = await db.workflowRunInvocation.create({ data: { runId: run.id, sequence: 1n, memberOrdinal: 0n, lifecycle: 'running', contentEnvelope: 'sealed' } });
                    const about = await db.discussionMessage.findFirstOrThrow({ where: { discussionId }, orderBy: { seq: 'desc' } });
                    const none = async (): Promise<never> => { throw new Error('The step names an existing Session'); };
                    const conversations = createProductionWorkflowConversationOwner({ credentials, machineId: own.machineId, createFreshConversation: none,
                        resolveSharedRunConversation: none, resolveProducerConversation: none,
                        resolveExistingSessionConversation: input => resolveWorkflowSessionConversation({ ...input, credentials }) });
                    const step = { runId: run.id, invocationRecordId: invocation.id, step: { kind: 'step', id: 'opinion', document: { text: question, references: [], attachments: [] },
                            input: [], result: { kind: 'text' } }, input: { text: question, references: [], attachments: [], values: [] },
                        invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'opinion', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id },
                        execution: { conversation: { kind: 'existing_session', sessionId, machineId } }, executionTarget: { kind: 'session' },
                        workspace: { machineId, directory: '/workspace', checkoutRootPath: '/workspace' },
                        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } as unknown as Parameters<typeof conversations.materialize>[1];
                    const ready = await conversations.materialize(await conversations.prepare(step), step);
                    const sent = await enqueueWorkflowSessionInput({ credentials, sessionId: ready.sessionId, targetMachineId: machineId, text: question,
                        workflow: { purpose: 'invocation', runId: run.id, invocationRecordId: invocation.id },
                        discussionAddressing: { discussionId, messageId: about.id, throughSeq: about.seq, participantSessionId: sessionId },
                        machineAdmissionTransport });
                    expect(sent, JSON.stringify(sent)).toMatchObject({ status: 'accepted' });
                    const { localId } = sent as { localId: string };
                    const answer = () => runWithServerHttpBaseUrl(origin, async () => {
                        const observed = await observeWorkflowSessionInputResult({ credentials, sessionId, localId, deadlineMs: Date.now() + 5000 });
                        return observed.ok ? classifyWorkflowSessionInputResult(observed.result, observed.replyOutcome) : observed;
                    });
                    let kept: ReturnType<typeof answer> | undefined;
                    return Object.assign(answer, { publish: async () => {
                        // The Run keeps the result of its step; bringing it again reads nothing again.
                        const settled = await (kept ??= answer());
                        if (!('kind' in settled) || settled.kind !== 'completed') throw new Error(JSON.stringify(settled));
                        await db.workflowRunInvocation.update({ where: { id: invocation.id }, data: { lifecycle: 'completed' } });
                        await onOwnComputer(own, async (_send, emit) => {
                            const signal = new AbortController().signal;
                            await createWorkflowDiscussionResultPublisher({ credentials, isCurrent: async () => true, signal,
                                origin: { discussion: { serverId: homeId, discussionId }, messageId: about.id, throughSeq: about.seq },
                                publish: createDiscussionReplyReturnPublisher({ credentials, machineId: own.machineId, serverId: homeId, serverHttpBaseUrl: origin, signal, isCurrent: async () => true,
                                    workflowActionContext: buildWorkflowActionContext({ runId: run.id, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } as never),
                                    postWorkflowMessage: async publication => DiscussionAgentPublisherResponseV1Schema.parse(await emit(DISCUSSION_AGENT_POST_EVENT_V1,
                                        { v: 2, operation: 'terminal_return', machineId: own.machineId, publication })) as never }),
                            })({ runId: run.id, invocation: { ...step.invocation, runId: run.id, recordId: invocation.id, attempt: 0, lifecycle: 'completed', result: settled.result,
                                execution: { kind: 'session', sessionId, localInputId: localId } } as never });
                        });
                    } });
                });
            };
            const secondReviewer: Journey['secondReviewer'] = async discussionId => {
                const second = await startSession(place && await reserveSlot(person.id, homeId, machineId, discussionId, 'second-reviewer', encryptedPerson));
                // It ran there once. A Session that never ran is still on its way, and nobody refuses its start.
                (await openRunner(second)).disconnect();
                if (!place) expect(await inviteDiscussionParticipant({ authentication, actorAccountId: person.id, discussionId,
                    request: { participant: { kind: 'session', sessionId: second.sessionId }, answerPolicy: 'when_addressed' } })).toMatchObject({ ok: true });
                return second.sessionId;
            };
            const freshOpinions: Journey['freshOpinions'] = async (discussionId, question, reviewers, whileTheyWork) => {
                const own = await createOwnComputer();
                const { credentials } = own;
                return await onOwnComputer(own, async (machineAdmissionTransport, emit) => {
                    const run = await db.automationRun.create({ data: { accountId: person.id, originKind: 'direct', causeKind: null, scheduledAt: new Date(), dueAt: new Date(),
                        workflowAcceptedSnapshotEnvelope: 'accepted', workflowCustodyState: 'pending', claimedByMachineId: own.machineId, assignments: { create: { machineId: own.machineId } } } });
                    const about = await db.discussionMessage.findFirstOrThrow({ where: { discussionId }, orderBy: { seq: 'desc' } });
                    const originOfRun = { discussion: { serverId: homeId, discussionId }, messageId: about.id, throughSeq: about.seq };
                    const workspace = { machineId: own.machineId, directory: '/own', checkoutRootPath: '/own' };
                    // Only the step in which everybody answers; collecting and summing up the answers starts afterwards.
                    const { finalOutput: _collected, ...builtin } = resolveBuiltinWorkflowDefinitionV1('fresh-opinions')!.definition;
                    const definition = { ...builtin, blocks: builtin.blocks.filter(block => block.id === 'opinions') };
                    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' }, context: { source: { kind: 'inline' },
                        inputs: bindAutomationWorkflowInputs({ definition, evidence: { question, synthesis: false,
                            participants: reviewers.map(id => ({ kind: 'session', session: { serverId: homeId, sessionId: id } })) } }),
                        machineId: own.machineId, executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
                        origin: { kind: 'direct', discussion: originOfRun }, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
                        effects: { resolveTargetAvailability: async () => true, readActionContract: async () => null,
                            resolveSessionTarget: async value => ({ address: (typeof value === 'string' ? { serverId: homeId, sessionId: value } : value) as { serverId: string; sessionId: string }, machineId }) } });
                    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
                    const none = async (): Promise<never> => { throw new Error('Every reviewer names an existing Session'); };
                    let steps = 0n, waiting = 0;
                    const stop = new AbortController();
                    let theyWork: (work: Promise<void>) => void = () => {};
                    const answersCanCome = new Promise<void>(resolve => { theyWork = resolve; });
                    const signal = new AbortController().signal;
                    const publish = createWorkflowDiscussionResultPublisher({ credentials, isCurrent: async () => true, signal, origin: originOfRun,
                        publish: createDiscussionReplyReturnPublisher({ credentials, machineId: own.machineId, serverId: homeId, serverHttpBaseUrl: origin, signal, isCurrent: async () => true,
                            workflowActionContext: buildWorkflowActionContext({ runId: run.id, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } as never),
                            postWorkflowMessage: async publication => DiscussionAgentPublisherResponseV1Schema.parse(await emit(DISCUSSION_AGENT_POST_EVENT_V1,
                                { v: 2, operation: 'terminal_return', machineId: own.machineId, publication })) as never }) });
                    const store = createInMemoryWorkflowCoordinatorStore();
                    const conversationDeps = { credentials, machineId: own.machineId, createFreshConversation: none, resolveSharedRunConversation: none, resolveProducerConversation: none,
                        resolveExistingSessionConversation: (input: { sessionId: string; machineId: string; signal?: AbortSignal }) => resolveWorkflowSessionConversation({ ...input, credentials }) };
                    const conversations = createProductionWorkflowConversationOwner(conversationDeps);
                    const coordinator = createWorkflowCoordinator({ serverId: homeId, store, resolveWorkspace: createCoordinatorWorkspaceResolver({ store, projectWorkspace: workspace }),
                        // Each answers in the folder of its own Session, on the other computer.
                        prepareStep: async step => {
                            const preparedStep = await conversations.prepare(step);
                            return { preparedStep, conversationWorkspace: { machineId: preparedStep.existing!.machineId, directory: preparedStep.existing!.directory } };
                        },
                        executeStep: createWorkflowStepExecutorDispatcher({ detachedRun: none, session: createProductionWorkflowSessionStepExecutor({ ...conversationDeps, machineAdmissionTransport,
                            sessionInput: {
                                enqueue: async request => {
                                    await db.workflowRunInvocation.create({ data: { id: request.workflow.invocationRecordId, runId: run.id, sequence: steps += 1n, memberOrdinal: 0n,
                                        lifecycle: 'running', contentEnvelope: 'sealed' } });
                                    return await enqueueWorkflowSessionInput(request);
                                },
                                observe: async request => {
                                    // Both have their question now. The other computer works before this one looks for the answers.
                                    if (++waiting === reviewers.length) theyWork(whileTheyWork());
                                    await answersCanCome;
                                    return await observeWorkflowSessionInputResult(request);
                                } } }) }),
                        onInvocationSettled: async settled => {
                            await db.workflowRunInvocation.updateMany({ where: { id: settled.invocation.recordId }, data: { lifecycle: settled.invocation.lifecycle } });
                            await publish(settled);
                        } });
                    const finished = await Promise.race([coordinator.run({ ...accepted.snapshot, runId: run.id, signal: stop.signal }),
                        // Nobody waits for an answer that can't come any more.
                        new Promise<never>((_resolve, reject) => { answersCanCome.catch(error => { reject(error); stop.abort(); }); })]);
                    return { state: finished, opinions: store.list().filter(row => row.blockId === 'answer') };
                });
            };
            const ownAgentAsks: Journey['ownAgentAsks'] = async (discussionId, question, afterMessageOf) => {
                const own = await createOwnComputer();
                const askingKey = randomBytes(32);
                const birth = { tag: randomUUID(), metadataLayoutVersion: 1, ...(encrypted ? { sharedMetadata: { ciphertext: encodeBase64(await sealSessionDataKeyBundleV0({ v: 1 }, askingKey)) },
                    ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { v: 1, workspace: { path: '/own', machineId: own.machineId } }, randomBytes,
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: writesSince.getTime() }), material: { type: 'contentRoot', contentRoot: encrypted.rotatedRoot } }),
                    dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'self', dataKey: askingKey, contentRoot: encrypted.rotatedRoot, randomBytes })), encryptionMode: 'e2ee' }
                    : { sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) }, ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/own', machineId: own.machineId } } }, dataEncryptionKey: null, encryptionMode: 'plain' }) };
                const born = await app.inject({ method: 'POST', url: '/v1/sessions', payload: birth, headers: { ...currentAccountStoredContentCompatibilityHeaders,
                    authorization: `Bearer ${own.token}`, [SESSION_LAUNCH_HEADER_V1]: JSON.stringify({ machineId: own.machineId, installationId: own.installationId }) } });
                expect(born.statusCode, born.body).toBe(200);
                const askingSessionId: string = born.json().session.id;
                const askingKeyed = await app.inject({ method: 'POST', url: `/v1/access-keys/${askingSessionId}/${own.machineId}`,
                    headers: { authorization: `Bearer ${own.token}` }, payload: { data: 'own-computer' } });
                expect([200, 409], askingKeyed.body).toContain(askingKeyed.statusCode);
                expect(await inviteDiscussionParticipant({ authentication, actorAccountId: person.id, discussionId,
                    request: { participant: { kind: 'session', sessionId: askingSessionId }, answerPolicy: 'when_addressed' } })).toMatchObject({ ok: true });
                // The message to that Agent, in whose turn it asks: the person's, or a colleague's who may write in that Session.
                const sourceSession = { sourceSessionId: askingSessionId, sourceTurnId: randomUUID(), sourceInputId: randomUUID(), via: 'action' as const };
                const askingContent = encrypted ? { mode: 'e2ee' as const, ctx: { encryptionKey: askingKey, encryptionVariant: 'dataKey' as const } } : { mode: 'plain' as const };
                await db.sessionMessage.create({ data: { sessionId: askingSessionId, localId: sourceSession.sourceInputId, seq: 1, messageRole: 'user', acceptedTurnId: sourceSession.sourceTurnId,
                    turnStartWitnessId: sourceSession.sourceTurnId, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', ...(afterMessageOf ? { actorAccountId: colleague.id, sessionRelationship: 'sharedEditor' }
                        : { actorAccountId: person.id, sessionRelationship: 'owner' }), verifiedPresentUser: true },
                    content: sealSessionStoredContent({ ...askingContent, payload: { role: 'user', content: { type: 'text', text: 'Get a second opinion.' } } }) } });
                await db.sessionTurn.create({ data: { sessionId: askingSessionId, turnId: sourceSession.sourceTurnId, status: 'in_progress', startedAt: 1n, updatedAt: 2n,
                    transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1, userMessageSeqs: [1] }) } });
                const agentsConnection = connectSocket(origin, { path: '/v1/updates', transports: ['websocket'], reconnection: false,
                    timeout: 5000, auth: { token: own.token, clientType: 'session-scoped', sessionId: askingSessionId, machineId: own.machineId } });
                try {
                    await new Promise<void>((resolve, reject) => { agentsConnection.once('connect', resolve); agentsConnection.once('connect_error', reject); });
                    expect(await agentsConnection.timeout(5000).emitWithAck(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, { sessionId: askingSessionId, mutationId: randomUUID(),
                        snapshot: { state: 'idle', activeCount: 0 } })).toMatchObject({ status: 'applied' });
                    const writes = encrypted ? encryptedWrites(person.id, discussionKey) : plainWrites;
                    expect(await agentsConnection.timeout(10_000).emitWithAck(DISCUSSION_AGENT_POST_EVENT_V1, { v: 1, sessionId: askingSessionId, discussionId, sourceSession,
                        request: { localId: randomUUID(), ...writes.say(question, sessionId), mentionedAccountIds: [], mentionedSessionIds: [sessionId] } }))
                        .toMatchObject({ ok: true, value: { message: { producerV1: { kind: 'agent', sessionId: askingSessionId, sourceSession } } } });
                } finally { agentsConnection.disconnect(); }
                return () => onOwnComputer(own, async machineAdmissionTransport => {
                    const features = await fetchServerFeaturesSnapshot({ serverUrl: origin, token: own.token });
                    const signal = new AbortController().signal;
                    const intake = createDiscussionFollowInputIntake({ credentials: own.credentials, session: { sessionId: askingSessionId, getServerBinding: () => ({ serverId: homeId, serverUrl: origin }),
                        getServerFeaturesSnapshot: () => features, getMachineAdmissionTransport: () => machineAdmissionTransport, runSessionFollowSourceRequest: ({ request }) => request() } });
                    const observed = await fetchInactiveSessionFollowObservations({ token: own.token, destinationSessionId: askingSessionId, machineId: own.machineId,
                        installationId: own.installationId, reason: 'receiver-recovery', signal });
                    if (!observed || 'failure' in observed || !observed.ok) throw new Error(`Nothing to read for the asking Agent: ${JSON.stringify(observed)}`);
                    for (const observation of observed.observations) if ('source' in observation) expect(await intake({ observation, signal })).toBe(true);
                    const waiting = await db.sessionPendingMessage.findMany({ where: { sessionId: askingSessionId }, orderBy: { position: 'asc' } });
                    return waiting.map(row => JSON.stringify(openSessionStoredContent({ ...askingContent, content: row.content as never })));
                });
            };
            /** What the colleague's computer keeps of this start, and its own programs that use it. */
            const colleaguesPrograms: Journey['colleaguesPrograms'] = use => withConfiguredDaemonTestHome({ prefix: 'session-discussion-scope-',
                env: { HAPPIER_SERVER_URL: origin, HAPPIER_ACTIVE_SERVER_ID: homeId } }, async () => {
                await mkdir(dirname(configuration.installationIdentityFile), { recursive: true });
                await writeFile(configuration.installationIdentityFile, JSON.stringify({ version: 1, installationId, createdAt: 1,
                    publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url'),
                    xWingSeed: xWingSeed.toString('base64url') }), { mode: 0o600 });
                await ensureLocalMachineId({ accountId: colleague.id, initialMachineId: machineId });
                await updateMachineRegistration(current => ({ ...current, confirmedByServer: true }));
                const startValues = place && (encrypted ? { discussion: { discussionId: place.discussionParticipant.discussionId, dataKey: encodeBase64(place.discussionKey) } }
                    : { discussionParticipantLaunch: place.discussionParticipantLaunch });
                const requester = { homeServerIdentityId: homeId, start: proof, attribution: { serverId: homeId, accountId: person.id, machineId, installationId },
                    ...(encrypted ? { sessionKeyDigest: digestScopedSessionKey(sessionId, dataKey) } : {}), ...(startValues ? { startValues } : {}) };
                await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(12_372), pid: 12_372, processStartTimeMs: 1, happySessionId: sessionId,
                    respawn: { version: 1, directory: '/workspace' }, scopedSessionRequester: requester });
                const { socket, transport } = createMachineSocketTransport({ serverUrl: origin, token: bearer, machineId, installationId,
                    installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), env: {},
                    installationProof: signMachineInstallationProof({ privateKey: keys.secretKey, payload: { version: 1, installationId, machineId, accountId: colleague.id } }) });
                await transport.connect();
                try {
                    await publishMachineOperationProtocolCapabilitiesOnSocket({ socket, machineId, capabilities: computerRuns });
                    const features = await fetchServerFeaturesSnapshot({ serverUrl: origin, token: bearer });
                    const signal = new AbortController().signal;
                    const home = { token: bearer, serverId: homeId, serverHttpBaseUrl: origin };
                    addRestrictedSessionRuntimeCallProof({ sessionId, serverUrl: origin, token: bearer, proof: signed('GET', bindRestrictedSessionSocketSigningPathV1(sessionId)) });
                    const signedSession = { sessionId, accountId: person.id, encryptionMode: encrypted ? 'e2ee' as const : 'plain' as const,
                        readDiscussionKey: (discussionId: string) => readScopedSessionDiscussionKey(home, sessionId, requester, discussionId, signal) };
                    const deps = { credentials: { token: bearer, encryption: null }, serverId: homeId, serverHttpBaseUrl: origin, resolveServerFeaturesSnapshot: () => features };
                    const post = async (publication: object) => DiscussionAgentPublisherResponseV1Schema.parse(await runner!.timeout(10_000)
                        .emitWithAck(DISCUSSION_AGENT_POST_EVENT_V1, { v: 1, sessionId, ...publication }));
                    const bring = async (sourceTurnId?: string) => {
                        const observed = await readScopedSessionFollowObservations({ destinationSessionId: sessionId, home, machineId, signal });
                        const scoped = await openScopedDiscussionReceiver({ destinationSessionId: sessionId, home, signal, resolveServerFeaturesSnapshot: () => features,
                            machineAdmissionTransport: (request, options) => enqueueSessionPendingByMachineOnSocket({ socket, machineId,
                                readInstallation: readInstallationIdentityIfExistsSync, request: sourceTurnId && request.reply?.sourceSession
                                    ? { ...request, reply: { ...request.reply, sourceSession: { ...request.reply.sourceSession, sourceTurnId } } } : request,
                                ...(options ? { options } : {}) }) });
                        if (!scoped) throw new Error('This computer keeps no start of the Session');
                        const intake = createDiscussionFollowInputIntake({ credentials: { token: bearer, encryption: null }, scoped, session: {
                            sessionId, getServerBinding: () => ({ serverId: homeId, serverUrl: origin }), getServerFeaturesSnapshot: () => features,
                            getMachineAdmissionTransport: () => undefined, runSessionFollowSourceRequest: ({ request }) => request() } });
                        const brought: boolean[] = [];
                        for (const observation of observed?.observations ?? []) if ('source' in observation) brought.push(await intake({ observation, signal }));
                        return brought;
                    };
                    await runWithServerHttpBaseUrl(origin, () => use({
                        bringQuestions: () => bring(),
                        bringQuestionsAs: bring,
                        agentAsks: (actionId, input) => createDiscussionActionDeps({ ...deps, signedSession,
                            postAgentMessage: async ({ v: _v, sessionId: _sessionId, ...publication }) => await post(publication) }).discussionAction!({ actionId, input,
                            context: { surface: 'agent', authority: 'account_automation', serverId: homeId, defaultSessionId: sessionId, actionCaller: { kind: 'session', sessionId } } }),
                        takeQuestion: async () => {
                            const { localId, content, replyProgress } = await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId, status: 'queued' }, orderBy: { position: 'desc' } });
                            const { lastActiveAt } = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
                            const publisher = { actorUserId: person.id, sessionId, publisherAuthority: { accountId: person.id, sessionId, machineId, committedFence: lastActiveAt } };
                            const claimed = await materializeNextPendingMessage({ ...publisher, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
                            if (!claimed.ok || !claimed.didMaterialize) throw new Error(JSON.stringify(claimed));
                            const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse(claimed.message.inputAdmissionReceipt);
                            const { t, v } = content as { t: 'plain'; v: { meta: Record<string, unknown> } };
                            const request = SessionInputRequestV1Schema.parse(readSessionInputRequest(v.meta));
                            const inputAuthority = settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
                            const { discussion, sourceSession, mode, actionRequestAttributionV1 } = SessionMessageReplyProgressV1Schema.parse(replyProgress);
                            const settled = await settlePendingInputAdmission({ ...publisher, localId, decision: { kind: 'admit',
                                finalContent: { t, v: { ...v, meta: { ...withSessionInputAuthorityV1(v.meta, inputAuthority), [SESSION_MESSAGE_PROVENANCE_META_KEY]:
                                    settleSessionMessageProvenanceV1({ request, requestedProvenance: v.meta[SESSION_MESSAGE_PROVENANCE_META_KEY], inputAdmissionReceipt }) } } } as never,
                                validation: { reply: { mode, discussion, sourceSession, ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}) }, sourceSession } } });
                            expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true, result: { status: 'accepted' } });
                            const taken = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
                            const work = deriveSessionInputActionRequestAttributionV1({ requestRef: localId, persona: { serverId: homeId, sessionId }, messageRole: taken.messageRole,
                                inputAdmissionReceipt: taken.inputAdmissionReceipt, inputAuthority, origin: null });
                            return { requester: work?.requester, fromAnotherPerson: work?.fromAnotherPerson };
                        },
                        finishTurn: async answer => {
                            const waiting = await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId, status: 'queued' }, orderBy: { position: 'desc' } });
                            const { discussion: addressing } = SessionMessageReplyProgressV1Schema.parse(waiting.replyProgress);
                            const answers = createSignedSessionDiscussionAnswers({ own: signedSession, deps, signal, post,
                                readServerIdentityId: () => readServerIdentityIdFromFeaturesSnapshot(features), readAnswer: async () => answer });
                            answers.observe({ localId: waiting.localId, addressing: addressing!, signal });
                            const turnId = randomUUID();
                            const last = await db.sessionMessage.aggregate({ where: { sessionId }, _max: { seq: true } });
                            const seq = (last._max.seq ?? 0) + 1;
                            await db.sessionPendingMessage.delete({ where: { id: waiting.id } });
                            await db.sessionMessage.createMany({ data: [
                                { sessionId, localId: waiting.localId, seq, messageRole: 'user', content: waiting.content!, replyDisposition: waiting.replyDisposition,
                                    replyProgress: { ...waiting.replyProgress as object, acceptedTurnId: turnId } },
                                { sessionId, localId: randomUUID(), seq: seq + 1, messageRole: 'agent',
                                    content: sealSessionStoredContent({ ...sessionContent, payload: { role: 'agent', content: { type: 'text', text: answer } } }) }] });
                            await inTx(tx => projectSessionInputRepliesFromTurnInTx(tx, { sessionId, turnId, status: 'completed', lastRuntimeIssueJson: null,
                                transcriptAnchorsJson: JSON.stringify({ userMessageSeqs: [seq], finalAssistantMessageSeq: seq + 1 }) }));
                            await answers.settle();
                            // Asking again adds nothing: the Home already has this answer.
                            answers.observe({ localId: waiting.localId, addressing: addressing!, signal });
                            await answers.settle();
                        },
                        keyWithoutHome: discussionId => readScopedSessionDiscussionKey({ ...home, serverHttpBaseUrl: 'http://127.0.0.1:1' }, sessionId, requester, discussionId, signal),
                        openInput: async () => {
                            const waiting = await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId, status: 'queued' }, orderBy: { position: 'desc' } });
                            return JSON.stringify(openSessionStoredContent({ ...sessionContent, content: waiting.content as never }));
                        },
                        openDiscussion: async discussionId => {
                            const rows = await db.discussionMessage.findMany({ where: { discussionId }, orderBy: { seq: 'asc' } });
                            return rows.map(row => JSON.stringify(openSessionStoredContent({ ...(encrypted ? { mode: 'e2ee' as const,
                                ctx: { encryptionKey: discussionKey, encryptionVariant: 'dataKey' as const } } : { mode: 'plain' as const }), content: row.content as never })));
                        },
                    }));
                } finally { await transport.disconnect({ intentional: true }); }
            });
            await run({ ...agent, workflowAsks, secondReviewer, freshOpinions, ownAgentAsks, read, waitingQuestions, colleaguesPrograms, ownersHeaders: { authorization: `Bearer ${bearer}` }, personsHeaders: { authorization: `Bearer ${personBearer}` }, answersIn: place?.discussionParticipant.discussionId ?? '', inviteAgain: async () => (await place?.invite())?.sessionId, machineId, colleagueId: colleague.id, personId: person.id, inviteWithKey, setAccess, connect, signInThere: () => makeOtherComputerSignIn(app, personBearer, machineId) });
        } finally {
            runner?.disconnect();
            await closeSocket();
            await app.close();
        }
    }

    it.each(['encrypted, for a Discussion', 'restricted'] as const)('reads and answers where it takes part, and nowhere else (%s)', start => withColleaguesComputer(start, async agent => {
        const joined = agent.answersIn || agent.joined;
        const messages = (discussionId: string, sessionId = agent.sessionId) => `/v2/sessions/${sessionId}/discussions/${discussionId}/messages`;
        const attachmentOn = async (discussionId: string) => {
            const message = await db.discussionMessage.findFirstOrThrow({ where: { discussionId }, orderBy: { seq: 'asc' } });
            const blobId = randomUUID();
            await db.discussionAttachment.create({ data: { blobId, messageId: message.id, encryptionMode: agent.answersIn ? 'e2ee' : 'plain',
                storageKey: `removed/${blobId}`, storedSizeBytes: 0n, removedByAccountId: message.authorAccountId } });
            return { url: `${messages(discussionId)}/${message.id}/attachments/${blobId}`, blobId };
        };
        const [own, others] = [await attachmentOn(joined), await attachmentOn(agent.other)];
        const seqs = async (url: string) => (await agent.read(url)).body.messages.map((message: { seq: number }) => message.seq);
        expect(await seqs(messages(joined))).toEqual([1]);
        expect(await agent.read(own.url)).toMatchObject({ status: 200, body: { blobId: own.blobId } });
        for (const url of [messages(agent.other), others.url]) expect(await agent.read(url)).toMatchObject({ status: 404 });
        expect(await agent.post(joined)).toMatchObject({ ok: true,
            value: { message: { producerV1: { kind: 'agent', sessionId: agent.sessionId } } } });
        expect(await agent.post(agent.other)).toEqual(refused);
        expect(await agent.create()).toEqual(refused);

        // Neither the computer's owner nor this proof on another route or for another Session opens anything.
        for (const url of [messages(joined), own.url]) expect(await agent.read(url, agent.ownersHeaders)).toMatchObject({ status: 404 });
        for (const url of [`/v1/discussions/${joined}/messages`, `/v1/discussions/${agent.other}/messages`, messages(joined, randomUUID())]) {
            expect((await agent.read(url)).status).toBeGreaterThanOrEqual(400);
        }

        // The computer's service starts again: it finds the next question, which is read and answered.
        await agent.ask(joined);
        await agent.connect();
        expect(await agent.waitingQuestions()).toMatchObject({ ok: true, observations: [{ source: { discussionId: joined }, destinationSessionId: agent.sessionId }] });
        expect(await seqs(`${messages(joined)}?afterSeq=2`)).toEqual([3]);
        expect(await agent.post(joined)).toMatchObject({ ok: true });

        await db.discussionParticipant.updateMany({ where: { discussionId: joined, sessionId: agent.sessionId }, data: { removedAt: new Date() } });
        for (const url of [messages(joined), own.url]) expect(await agent.read(url)).toMatchObject({ status: 404 });
        expect(await agent.post(joined)).toEqual(refused);
    }));

    it.each(['encrypted, for a Discussion', 'plain, for a Discussion', 'restricted'] as const)('gets a question from its Discussion and returns the answer, also after a restart (%s)', start => withColleaguesComputer(start, async agent => {
        const joined = agent.answersIn || agent.joined;
        await agent.ask(joined, 'Is the plan complete?');
        await agent.colleaguesPrograms(async programs => {
            expect(await programs.bringQuestions()).toEqual([true]);
            expect(await programs.openInput()).toContain('Is the plan complete?');
            // Its Agent reads the messages before, and no other Discussion.
            const read = await programs.agentAsks('discussion.read', { discussionId: joined });
            expect(read, JSON.stringify(read)).toMatchObject({ messages: expect.arrayContaining([expect.objectContaining({ content: expect.anything() })]), incomplete: false });
            expect(await programs.agentAsks('discussion.read', { discussionId: agent.other })).toMatchObject({ ok: false });
            expect(await programs.agentAsks('discussion.participants.list', { discussionId: joined })).toMatchObject({ ok: false, errorCode: 'discussion_read_denied' });
            expect(await programs.agentAsks('discussion.create', { title: 'New', firstMessage: { content: words('Hello').v } })).toMatchObject({ ok: false });
            await programs.finishTurn('Nothing is missing.');
        });
        // The computer's service starts again: only what it keeps on disk is left.
        await agent.ask(joined, 'And the tests?');
        await agent.connect();
        await agent.colleaguesPrograms(async programs => {
            expect(await programs.bringQuestions()).toEqual([true]);
            expect(await programs.openInput()).toContain('And the tests?');
            await programs.finishTurn('Two cases are missing.');
            const messages = await programs.openDiscussion(joined);
            for (const answer of ['Nothing is missing.', 'Two cases are missing.']) expect(messages.filter(message => message.includes(answer))).toHaveLength(1);
            // Taken out of the Discussion, it reads and answers nothing more.
            await db.discussionParticipant.updateMany({ where: { discussionId: joined, sessionId: agent.sessionId }, data: { removedAt: new Date() } });
            expect(await programs.agentAsks('discussion.read', { discussionId: joined })).toMatchObject({ ok: false });
            expect(await programs.agentAsks('discussion.post', { discussionId: joined, content: words('More').v })).toMatchObject({ ok: false });
        });
        expect(await agent.messages(agent.other)).toBe(1);
    }));

    it.each(['encrypted, for a Discussion', 'plain, for a Discussion'] as const)('answers what it was asked while it was still starting, and keeps its place when it is asked for again (%s)', start => withColleaguesComputer(start, async agent => {
        expect(await agent.inviteAgain()).toBe(agent.sessionId);
        await agent.ask(agent.answersIn, 'Is the plan complete?');
        await agent.connect();
        await agent.colleaguesPrograms(async programs => {
            expect(await programs.bringQuestions()).toEqual([true]);
            expect(await programs.openInput()).toContain('Is the plan complete?');
            await programs.finishTurn('Nothing is missing.');
            expect((await programs.openDiscussion(agent.answersIn)).filter(message => message.includes('Nothing is missing.'))).toHaveLength(1);
        });
        expect(await agent.post(agent.other)).toEqual(refused);
    }, { starting: true }));

    it('starts nothing for a place its person reserved for another computer', async () => {
        const answers = vi.fn();
        await expect(withColleaguesComputer('plain, for a Discussion', answers, { reservedFor: 'another-computer' })).rejects.toThrow('The Home refused the start: 403');
        expect(answers).not.toHaveBeenCalled();
    });

    it('reads and answers where its encrypted person invites it later, until it is removed', () => withColleaguesComputer('encrypted, invited later', async agent => {
        const row = async (accountId = agent.personId) => {
            const roster = await inReadSnapshot(tx => listDiscussionParticipantsInTx(tx, { authentication, actorAccountId: accountId, discussionId: agent.other }));
            return roster.ok ? roster.value.participants.find(({ participant }) => participant.kind === 'session') : roster;
        };
        const keptKeys = () => db.machineSecretGrant.count({ where: { sessionId: agent.sessionId, name: agent.other } });
        // What the person's App asks before it seals: an ordinary computer, shared with Restricted access.
        const lent = () => agent.read(`/v1/sessions/${agent.sessionId}/machine-secret-grants/lent?project=1`, agent.personsHeaders);
        expect(await lent()).toMatchObject({ body: { projectSelection: { machineId: agent.machineId, accessRestricted: true, installation: { accessClass: 'full' } } } });
        // Another computer than the one it runs on: nobody joins.
        for (const named of [{ machineId: randomUUID() }, { installationId: randomUUID() }]) {
            expect(await agent.inviteWithKey(agent.other, { named })).toMatchObject({ status: 400, body: { error: 'machine_key_changed' } });
        }
        expect(await row()).toBeUndefined();
        const colleagues = await db.session.create({ data: { accountId: agent.colleagueId, tag: randomUUID(), encryptionMode: 'e2ee', metadata: '{}' } });
        const sessionKey = { machineId: agent.machineId, installationId: 'installation', sealedContent: 'sealed' };
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: agent.personId, discussionId: agent.other,
            request: { participant: { kind: 'session', sessionId: colleagues.id }, sessionKey } })).toMatchObject({ ok: false, error: 'discussion_access_forbidden' });
        expect(await inviteDiscussionParticipant({ authentication: backgroundDeliveryAuthentication(), actorAccountId: agent.personId, discussionId: agent.other,
            request: { participant: { kind: 'session', sessionId: agent.sessionId }, sessionKey } })).toMatchObject({ ok: false });
        expect([await row(), await keptKeys()]).toEqual([undefined, 0]);

        await agent.colleaguesPrograms(async programs => {
            const read = (discussionId: string) => programs.agentAsks('discussion.read', { discussionId });
            // A box made for something else than the request says stays closed there.
            for (const box of [{ credential: { kind: 'discussion', discussionId: agent.joined } }, { sessionId: randomUUID() }, { installationId: randomUUID() }]) {
                expect(await agent.inviteWithKey(agent.other, { box })).toMatchObject({ status: 200 });
                expect(await read(agent.other)).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
            }
            expect(await agent.inviteWithKey(agent.other)).toMatchObject({ status: 200 });
            // While the Home doesn't answer, nobody is told to invite the Session again.
            await expect(programs.keyWithoutHome(agent.other)).rejects.toMatchObject({ code: 'server_unreachable' });
            expect(await row()).toMatchObject({ hasKey: true });
            expect(await read(agent.other)).toMatchObject({ messages: [expect.objectContaining({ content: expect.anything() })], incomplete: false });
            // Invited without a key, as an Agent does it.
            expect(await read(agent.joined)).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable', error: expect.stringContaining('invite it again') });
            await agent.ask(agent.other, 'Is the plan complete?');
            expect(await programs.bringQuestions()).toEqual([true]);
            expect(await programs.openInput()).toContain('Is the plan complete?');
            await programs.finishTurn('Nothing is missing.');
        });
        // The computer's service starts again: it reads the key there again.
        await agent.ask(agent.other, 'And the tests?');
        await agent.connect();
        await agent.colleaguesPrograms(async programs => {
            expect(await programs.bringQuestions()).toEqual([true]);
            await programs.finishTurn('Two cases are missing.');
            const messages = await programs.openDiscussion(agent.other);
            for (const answer of ['Nothing is missing.', 'Two cases are missing.']) expect(messages.filter(message => message.includes(answer))).toHaveLength(1);
            expect(await removeDiscussionParticipant({ authentication, actorAccountId: agent.personId, discussionId: agent.other,
                request: { participant: { kind: 'session', sessionId: agent.sessionId } } })).toMatchObject({ ok: true });
            expect(await keptKeys()).toBe(0);
            expect(await programs.agentAsks('discussion.read', { discussionId: agent.other })).toMatchObject({ ok: false });
        });
    }));

    it('answers in the Discussion it takes part in, and in no other', () => withColleaguesComputer('restricted', async agent => {
        expect(await agent.post(agent.joined)).toMatchObject({ ok: true,
            value: { message: { producerV1: { kind: 'agent', sessionId: agent.sessionId } } } });
        expect(await agent.post(agent.other)).toEqual(refused);
        await db.discussionParticipant.updateMany({ where: { discussionId: agent.joined, sessionId: agent.sessionId }, data: { removedAt: new Date() } });
        expect(await agent.post(agent.joined)).toEqual(refused);
        expect([await agent.messages(agent.joined), await agent.messages(agent.other)]).toEqual([2, 1]);
    }));

    it('returns the answer its Workflow step was asked for, and nothing else, where it takes no part', () => withColleaguesComputer('restricted', async agent => {
        const { otherAnswer, answer } = await agent.returnStepAnswer();
        expect(otherAnswer).toEqual(refused);
        expect(answer).toMatchObject({ ok: true, value: { message: { producerV1: { kind: 'agent', sessionId: agent.sessionId } } } });
        expect(await agent.post(agent.other)).toEqual(refused);
        expect(await agent.messages(agent.other)).toBe(2);
    }));

    it.each(['encrypted, for a Discussion', 'restricted'] as const)('answers a Workflow of its person, also after it was closed (%s)', start => withColleaguesComputer(start, async agent => {
        const discussionId = agent.answersIn || agent.joined;
        const asked = await agent.workflowAsks(discussionId, 'Is the plan complete?');
        await agent.colleaguesPrograms(async programs => {
            expect(await programs.openInput()).toContain('Is the plan complete?');
            await programs.finishTurn('Nothing is missing.');
        });
        expect(await asked()).toMatchObject({ kind: 'completed', result: 'Nothing is missing.' });
        await db.session.update({ where: { id: agent.sessionId }, data: { active: false } });
        const askedAgain = await agent.workflowAsks(discussionId, 'And the tests?');
        // The Home asks the colleague's computer to start the Session for this message.
        expect(await db.session.findUniqueOrThrow({ where: { id: agent.sessionId } })).toMatchObject({ pendingActivationStatus: 'waiting' });
        await agent.connect();
        await agent.colleaguesPrograms(async programs => {
            expect(await programs.openInput()).toContain('And the tests?');
            await programs.finishTurn('Two cases are missing.');
        });
        expect(await askedAgain()).toMatchObject({ kind: 'completed', result: 'Two cases are missing.' });
        await db.session.update({ where: { id: agent.sessionId }, data: { active: false } });
        const refusedAnswer = (await agent.workflowAsks(discussionId, 'And the docs?'))();
        // The Home names the Session the message waits in, and that computer can't start it any more.
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: agent.machineId } });
        const computer = { custodianAccountId: agent.colleagueId, machineId: agent.machineId, installationId: installationId! };
        const waiting = await listWaitingGuestStarts(computer);
        if (!waiting.ok || !('waitingStarts' in waiting) || waiting.waitingStarts?.length !== 1) throw new Error('Expected one waiting start');
        expect(waiting.waitingStarts[0]).toMatchObject({ sessionId: agent.sessionId });
        expect(await refuseGuestStart(computer, { v: 1, operation: 'refuse_start', ...waiting.waitingStarts[0]! } as never)).toMatchObject({ ok: true });
        expect(await refusedAnswer).toMatchObject({ kind: 'failed', message: 'The message wasn’t delivered. Its Session couldn’t be started or reached.' });
        // The Workflow itself writes the answers into the Discussion.
        expect(await agent.messages(discussionId)).toBe(1);
    }));

    it.each(['encrypted, for a Discussion', 'restricted'] as const)('gets the question of Fresh opinions on its person\'s own computer once and answers once (%s)', start => withColleaguesComputer(start, async agent => {
        const discussionId = agent.answersIn || agent.joined;
        await agent.askThroughWorkflow(discussionId, 'Is the plan complete?');
        // The Discussion itself brings it nothing: the Workflow asks.
        await agent.colleaguesPrograms(async programs => { expect(await programs.bringQuestions()).toEqual([]); });
        const asked = await agent.workflowAsks(discussionId, 'Is the plan complete?');
        await agent.colleaguesPrograms(async programs => {
            expect(await programs.openInput()).toContain('Is the plan complete?');
            await programs.finishTurn('Nothing is missing.');
        });
        // The Session's own process leaves the answer to the Workflow, which brings it once, also when it starts again.
        expect(await agent.messages(discussionId)).toBe(2);
        await asked.publish();
        await asked.publish();
        await agent.colleaguesPrograms(async programs => {
            expect(await programs.bringQuestions()).toEqual([]);
            const messages = await programs.openDiscussion(discussionId);
            expect(messages).toHaveLength(3);
            expect(messages.filter(message => message.includes('Nothing is missing.'))).toHaveLength(1);
        });
    }));

    it.each(['encrypted, for a Discussion', 'restricted'] as const)('brings the answer of one reviewer and the reason of the other, which can\'t start any more (%s)', start => withColleaguesComputer(start, async agent => {
        const discussionId = agent.answersIn || agent.joined;
        const stopped = await agent.secondReviewer(discussionId);
        await db.session.update({ where: { id: stopped }, data: { active: false } });
        await agent.askThroughWorkflow(discussionId, 'Is the plan complete?');
        const finished = await agent.freshOpinions(discussionId, 'Is the plan complete?', [agent.sessionId, stopped], async () => {
            const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: agent.machineId } });
            const computer = { custodianAccountId: agent.colleagueId, machineId: agent.machineId, installationId: installationId! };
            const waiting = await listWaitingGuestStarts(computer);
            if (!waiting.ok || !('waitingStarts' in waiting)) throw new Error(JSON.stringify(waiting));
            expect(waiting.waitingStarts, JSON.stringify(waiting)).toEqual([expect.objectContaining({ sessionId: stopped })]);
            expect(await refuseGuestStart(computer, { v: 1, operation: 'refuse_start', ...waiting.waitingStarts[0]! } as never)).toMatchObject({ ok: true });
            await agent.colleaguesPrograms(async programs => {
                expect(await programs.openInput()).toContain('Is the plan complete?');
                await programs.finishTurn('Nothing is missing.');
            });
        });
        expect(finished.state, JSON.stringify(finished)).toMatchObject({ state: 'succeeded', completedWithFailures: true });
        // The Run shows why one of them gave no opinion; the Discussion gets only the answer.
        expect(finished.opinions, JSON.stringify(finished.opinions)).toEqual(expect.arrayContaining([
            expect.objectContaining({ lifecycle: 'completed', result: 'Nothing is missing.' }),
            expect.objectContaining({ lifecycle: 'failed', reasonMessage: 'The message wasn’t delivered. Its Session couldn’t be started or reached.' })]));
        await agent.colleaguesPrograms(async programs => {
            const messages = await programs.openDiscussion(discussionId);
            expect(messages.filter(message => message.includes('Nothing is missing.')), JSON.stringify(messages)).toHaveLength(1);
            expect(messages).toHaveLength(3);
        });
    }));

    it.each(['encrypted, for a Discussion', 'restricted'] as const)('answers another Agent of its person, once (%s)', start => withColleaguesComputer(start, async agent => {
        const discussionId = agent.answersIn || agent.joined;
        const answersForTheAsker = await agent.ownAgentAsks(discussionId, 'Is the plan complete?');
        await agent.colleaguesPrograms(async programs => {
            const waiting = async () => (await db.sessionPendingMessage.findMany({ where: { sessionId: agent.sessionId } })).map(row => row.id);
            // The Home knows which turn asked and takes no other from this computer.
            await programs.bringQuestionsAs(randomUUID()).catch(() => undefined);
            expect(await waiting()).toEqual([]);
            expect(await programs.bringQuestions()).toEqual([true]);
            const arrived = await waiting();
            expect(arrived).toHaveLength(1);
            expect(await programs.openInput()).toContain('Is the plan complete?');
            // An Agent asked, so nobody takes it for the person's own words.
            expect(JSON.parse(await programs.openInput()).meta).toMatchObject({ happierProvenanceV1: { kind: 'happierSession' } });
            // Looking again brings no second question.
            await programs.bringQuestions();
            expect(await waiting()).toEqual(arrived);
            await programs.finishTurn('Nothing is missing.');
            expect((await programs.openDiscussion(discussionId)).filter(message => message.includes('Nothing is missing.'))).toHaveLength(1);
        });
        for (let look = 0; look < 2; look += 1) expect(await answersForTheAsker()).toEqual([expect.stringContaining('Nothing is missing.')]);
    }));

    it.each(['the person', 'a colleague'] as const)('works for nobody by name when an Agent asks, also after a message of %s', author => withColleaguesComputer('restricted', async agent => {
        await agent.ownAgentAsks(agent.joined, 'Is the plan complete?', author === 'a colleague' ? 'colleague' : undefined);
        await agent.colleaguesPrograms(async programs => {
            expect(await programs.bringQuestions()).toEqual([true]);
            expect(await programs.takeQuestion()).toEqual({ requester: null, fromAnotherPerson: author === 'a colleague' ? true : undefined });
        });
    }));

    it('starts nothing for the Account while its computer has no sign-in of this person', () => withColleaguesComputer('restricted', async agent => {
        // A Restricted start keeps this person's sign-in listed for the computer, which got no copy of it.
        expect(await db.accountSignIn.count({ where: { kind: 'terminal', method: { endsWith: agent.machineId } } })).toBe(1);
        // Neither the colleague's own sign-in nor another guest's is this person's.
        const third = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const accountId of [third.id, agent.colleagueId]) await inTx(tx => ensureOtherComputerSignInInTx(tx, accountId, agent.machineId));
        expect(await agent.create()).toEqual(refused);
        expect(await agent.bringApprovedResult()).toEqual(refused);
        expect([await agent.discussions(), await agent.messages(agent.other)]).toEqual([2, 1]);
    }));

    it('keeps a Session started without the sign-in as it is after the access was raised', () => withColleaguesComputer('restricted', async agent => {
        await agent.setAccess('full');
        await agent.connect();
        expect(await agent.create()).toEqual(refused);
        expect(await agent.bringApprovedResult()).toEqual(refused);
        // The sign-in then comes for another Session there. A new Session gets it, this one doesn't.
        await agent.signInThere();
        await agent.connect();
        expect(await agent.create()).toEqual(refused);
        expect(await agent.bringApprovedResult()).toEqual(refused);
        expect(await agent.post(agent.joined)).toMatchObject({ ok: true });
    }));

    it('starts nothing in a Session the person started there with their API key', () => withColleaguesComputer('full, by API key', async agent => {
        expect(await db.accountSignIn.count({ where: { kind: 'terminal', method: { endsWith: agent.machineId } } })).toBe(1);
        expect(await agent.create()).toEqual(refused);
        expect(await agent.bringApprovedResult()).toEqual(refused);
        expect(await agent.post(agent.joined)).toMatchObject({ ok: true });
    }));

    it('changes nothing for a plain person\'s Session with full access', () => withColleaguesComputer('full, plain person', async agent => {
        expect(await agent.post(agent.joined)).toMatchObject({ ok: true });
        expect(await agent.create()).toMatchObject({ ok: true });
        expect(await agent.bringApprovedResult()).toMatchObject({ ok: true });
    }));

    it('starts Discussions and brings an approved result where the start brought the sign-in, until the access is lowered', () => withColleaguesComputer('full, encrypted person', async agent => {
        await agent.signInThere();
        const lent = await agent.read(`/v1/sessions/${agent.sessionId}/machine-secret-grants/lent?project=1`, agent.personsHeaders);
        expect(lent.body.projectSelection).toMatchObject({ machineId: agent.machineId });
        expect(lent.body.projectSelection).not.toHaveProperty('accessRestricted');
        // The first turn can ask before the computer made any connection with the sign-in it got.
        expect(await db.accountSignIn.findMany({ where: { kind: 'terminal', method: { endsWith: agent.machineId } }, select: { lastSeenAt: true } }))
            .toEqual([{ lastSeenAt: null }]);
        expect(await agent.create()).toMatchObject({ ok: true });
        expect(await agent.bringApprovedResult()).toMatchObject({ ok: true });
        // A Session started to answer in one Discussion stays with it, whatever its computer holds.
        await db.session.update({ where: { id: agent.sessionId }, data: { originKind: 'discussion' } });
        expect(await agent.create()).toEqual(refused);
        expect(await agent.bringApprovedResult()).toEqual(refused);
        expect(await agent.post(agent.joined)).toMatchObject({ ok: true });
        await db.session.update({ where: { id: agent.sessionId }, data: { originKind: 'none' } });
        expect(await agent.create()).toMatchObject({ ok: true });

        await agent.setAccess('restricted');
        await vi.waitFor(async () => expect(await db.accountSignIn.count({ where: { kind: 'terminal', method: { endsWith: agent.machineId } } })).toBe(0));
        await agent.connect();
        expect(await agent.create()).toEqual(refused);
        expect(await agent.bringApprovedResult()).toEqual(refused);
        expect(await agent.post(agent.joined)).toMatchObject({ ok: true });
        expect([await agent.discussions(), await agent.messages(agent.other)]).toEqual([4, 2]);
    }));

    it('changes nothing on the person\'s own computer', async () => {
        const person = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machineId } = await createMachine(person.id);
        const session = await db.session.create({ data: { accountId: person.id, tag: randomUUID(), encryptionMode: 'plain',
            metadata: '{}', active: false, runtimeActivityState: 'unknown', runtimeActivityActiveCount: 0, runtimeActivityRevision: 0n } });
        await db.accessKey.create({ data: { accountId: person.id, machineId, sessionId: session.id, data: 'encrypted' } });
        const socket = createFakeSocket({ data: { authAuthority: 'account_automation' } });
        sessionUpdateHandler(person.id, socket as never,
            { connectionType: 'session-scoped', socket, userId: person.id, sessionId: session.id } as never,
            { presence: createSessionPublisherPresence(), binding: { accountId: person.id, machineId, sessionId: session.id } });
        const emit: Emit = async (event, payload) => {
            let answer: unknown;
            await getSocketHandler(socket, event)(payload, (value: unknown) => { answer = value; });
            return answer;
        };
        await emit(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, { sessionId: session.id,
            mutationId: `runtime-activity-snapshot:${session.id}`, snapshot: { state: 'idle', activeCount: 0 } });
        const agent = await agentOf(person.id, session.id, () => emit);
        expect(await agent.post(agent.joined)).toMatchObject({ ok: true });
        expect(await agent.create()).toMatchObject({ ok: true });
        expect(await agent.bringApprovedResult()).toMatchObject({ ok: true });
    });
});

import { WORKFLOW_ORIGIN_REPORT_GRANT_KIND } from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import {
    MachineSessionSecretGrantSubjectV1Schema,
    type MachineSessionSecretGrantSubjectV1,
    type MachineSessionSecretGrantV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import {
    computeSessionSecretGrantRequestDigestV1,
    type SessionLentAccountsV1,
    type SessionProjectSelectionV1,
    type SessionSecretGrantRequestV1,
    type SessionSecretGrantResultV1,
    type SessionSecretGrantWithheldV1,
} from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { isConnectedServiceCredentialHealthStatusUsable } from '@happier-dev/protocol/connect/connected-service-schemas';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { ScopedWorkProofsV1Schema } from '@happier-dev/protocol/crypto/accountKeyProofCreationV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readRestrictedSpawnSessionIdentityV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import { readSessionMachineEnvelopeInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { areSavedSecretRevisionsCurrentInTx } from '@/app/account/savedSecrets/savedSecretCurrentness';
import { readQualifiedConnectedAccountSourceIdentitiesInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { hasCurrentSessionScopedMachineAccessInTx, readCurrentAttachedRunMachineAdmissionInTx } from '@/app/api/socket/sessionScopedBinding';
import { machineSecretGrantStorageKey } from '@/app/deployments/environmentSecretGrantRepository';
import { resolveEffectiveMachineAccessClassInTx } from '@/app/machines/machineAccess';
import { projectMachineInstallationRecipient } from '@/app/machines/installationProof';
import { readInstallationCustodianProofInTx } from '@/app/encryption/accountContentKeyAdmission';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { readMachineInstallationRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { acquireAccountAndSessionFencesInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { findOtherComputerSignInInTx } from '@/app/auth/accountSignIns';
import { auth } from '@/app/auth/auth';
import { verifyCurrentExternalActionPrincipalInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { eventRouter } from '@/app/events/eventRouter';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { requiresDirectModelInstallationGrantInTx } from '@/app/session/secretGrants/directModelChange';
import { readStoredSessionMachineBinding, writeSessionRuntimeMachineTargetInTx } from '@/app/session/messages/sessionInputAdmission';
import { retirePendingNativeAnswersForPublisherInTx } from '@/app/session/pending/retainedPendingNativeAnswer';
import { moveWaitingInputsToMachineInTx } from '@/app/session/pending/retainedPendingContext';
import { wakePendingActivationAfterSignInRenewal } from '@/app/session/pending/publishPendingMutation';
import { validateExistingSessionTeamCredentialResourceInTx, validateSessionDirectTeamCredentialGrantInTx, writeSessionTeamCredentialBindingsInTx } from '@/app/teams/credentials/sessionBinding';
import { afterTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { log } from '@/utils/logging/log';
import { readWaitingRequesterSignInRenewalsInTx } from './requesterSignInRenewal';
import { isSessionGrantProjectAvailableInTx, sessionProjectGrantStorageKey, setSessionProjectGrantInTx } from './sessionProjectGrant';
import { readSessionProjectGrantContent } from './sessionProjectGrantRecord';
import { hasFullGuestSignInAccessInTx, readPlacementWaitingForRequesterSignInInTx, readSessionRequesterSignInGrantIdInTx } from './requesterSignInGrant';

export async function listWaitingRequesterSignInRenewalsInTx(tx: Tx, accountId: string, machineIds?: readonly string[]) {
    const candidates = await readWaitingRequesterSignInRenewalsInTx(tx, accountId, machineIds);
    const sessions = [];
    for (const renewal of candidates) {
        if (await readSessionWithoutItsSignInInTx(tx, { accountId, sessionId: renewal.sessionId })) sessions.push(renewal);
    }
    return sessions;
}

type GrantRow = NonNullable<Awaited<ReturnType<Tx['machineSecretGrant']['findUnique']>>>;

/** What a Session's own person renews from their device: the accounts it was lent, and their Project in its folder. */
const isRenewed = ({ credential }: Pick<MachineSessionSecretGrantV1, 'credential'>) =>
    credential.kind === 'connectedService' || credential.kind === 'startProject';
const isSignIn = ({ credential }: Pick<MachineSessionSecretGrantV1, 'credential'>) => credential.kind === 'requesterSignIn';

/**
 * Where an encrypted Session waits for its person's sign-in again. The one it began with ended there, for a while of
 * Restricted access or because the person signed that computer out, so their own next start of the Session may bring one.
 */
async function readSessionWithoutItsSignInInTx(tx: Tx, input: Readonly<{ accountId: string; sessionId: string }>) {
    const session = await tx.session.findUnique({ where: { id: input.sessionId },
        select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true, encryptionMode: true, createdAt: true } });
    return session?.accountId === input.accountId ? readPlacementWaitingForRequesterSignInInTx(tx, session) : null;
}

/** A Saved Secret this Session was started with, changed since: its old content is gone. */
const isChangedSecret = (row: Pick<GrantRow, 'resourceId' | 'contentEnvelope'>) => row.resourceId !== null && row.contentEnvelope === '';

type GrantFailure = Extract<SessionSecretGrantResultV1, { ok: false }>;

function failure(error: GrantFailure['error'], reason?: GrantFailure['reason']): SessionSecretGrantResultV1 {
    return { ok: false, error, ...(reason ? { reason } : {}) };
}

function storedSessionGrant(row: GrantRow): MachineSessionSecretGrantV1 | null {
    const subject = row.contentEnvelope ? storedSessionSubject(row) : null;
    if (!subject) return null;
    if (subject.credential.kind === 'connectedService') {
        if (!row.contentEnvelope.startsWith('{')) return { ...subject, sealedContent: row.contentEnvelope };
        const content = readScopedWorkGrantContent(row.contentEnvelope);
        return content && { ...subject, ...content };
    }
    if (subject.credential.kind !== 'startProject' || row.name === null) return { ...subject, sealedContent: row.contentEnvelope };
    const selection = readSessionProjectGrantContent(row);
    return selection && { ...subject, sealedContent: selection.sealedContent,
        credential: { kind: 'startProject', workspaceRef: selection.project } };
}

function readScopedWorkGrantContent(value: string) {
    try {
        const content: unknown = JSON.parse(value);
        if (!content || typeof content !== 'object') return null;
        const sealedContent = Reflect.get(content, 'sealedContent');
        const proofs = ScopedWorkProofsV1Schema.safeParse(Reflect.get(content, 'scopedWorkProofs'));
        return typeof sealedContent === 'string' && sealedContent.length && proofs.success && proofs.data.length
            ? { sealedContent, scopedWorkProofs: proofs.data } : null;
    } catch {
        return null;
    }
}

function storedSessionSubject(row: GrantRow): MachineSessionSecretGrantSubjectV1 | null {
    // What a start itself brought has no locator of its own, so the row's key says which kind it is.
    return readStoredSessionSubject(row, { kind: 'startEnvironment' }) ?? readStoredSessionSubject(row, { kind: 'startSkills' })
        ?? readStoredSessionSubject(row, { kind: 'startProject' }) ?? readStoredSessionSubject(row, { kind: 'requesterSignIn' })
        ?? (row.name === null ? null : readStoredSessionSubject(row, { kind: 'discussion', discussionId: row.name }));
}

function readStoredSessionSubject(row: GrantRow, withoutLocator: MachineSessionSecretGrantSubjectV1['credential']): MachineSessionSecretGrantSubjectV1 | null {
    const parsed = MachineSessionSecretGrantSubjectV1Schema.safeParse({
        v: 1, kind: row.kind, machineId: row.machineId, installationId: row.installationId, sessionId: row.sessionId,
        credential: row.teamCredentialResourceId !== null
            ? { kind: 'teamCredential', teamId: row.teamId, resourceId: row.teamCredentialResourceId, resourceRevision: row.resourceRevision }
            : row.connectedAccountId !== null
                ? { kind: 'connectedService', service: { pluginId: row.providerPluginId, localId: row.providerLocalId },
                    accountId: row.connectedAccountId }
                : row.resourceId !== null
                    ? { kind: 'savedSecret', resourceId: row.resourceId, resourceRevision: row.resourceRevision }
                    : withoutLocator,
    });
    return parsed.success && machineSecretGrantStorageKey(parsed.data) === row.subjectKey ? parsed.data : null;
}

/** Proved installations can access grants only for their current Session binding. */
export async function accessSessionSecretGrantsInTx(tx: Tx, actor: Readonly<{
    accountId: string; presentUserIssuer: boolean; installedReaderAccountId?: string;
    /** A verified present person at the App's own sign-in. */
    attachedSavedSecretIssuer?: boolean;
    restrictedSpawnPublicationProof?: string;
    requesterSignInIssuerEpoch?: number;
    /**
     * A person at their Machine's own CLI Account sign-in, or the sign-in the Home made for their work on the target
     * Machine: it publishes only what its own signed start proves.
     */
    machineSignInId?: string;
    /** The terminal that signed in for the person's own plain Session start. */
    presentTerminalPublisherSignInId?: string;
    /** A Machine's own CLI sign-in at Agent authority. Only its Home-admitted spawn can publish. */
    agentMachineSignInId?: string;
    /** The computer enrolled for one Workflow Run, admitted for a step Session of that Run it just started. */
    enrolledStepIssuer?: boolean;
    /** The Home itself, for the saved secrets a start by the person's own API key names. */
    apiTokenStartIssuer?: true;
    /** The issuer's own sign-in; a `pick` is admitted under it. */
    authentication?: SessionAccessAuthentication;
}>,
    request: SessionSecretGrantRequestV1,
): Promise<SessionSecretGrantResultV1> {
    const actorAccountId = actor.accountId;
    const project = request.operation === 'set' ? request.project : undefined;
    const changesProject = project !== undefined;
    const accountPick = request.operation === 'set' ? request.connectedAccountPick : undefined;
    const picksConnectedAccount = accountPick !== undefined;
    const changesAttachedSelection = changesProject || picksConnectedAccount;
    if (changesAttachedSelection && (!actor.presentUserIssuer || actor.machineSignInId || actor.enrolledStepIssuer || actor.apiTokenStartIssuer)) {
        return failure('machine_unavailable');
    }
    let issued = request.operation === 'set' ? request.grants : [];
    if (request.operation === 'set' || request.operation === 'pick') {
        if (!actor.presentUserIssuer && !(actor.restrictedSpawnPublicationProof
            && (actor.machineSignInId || actor.presentTerminalPublisherSignInId || actor.agentMachineSignInId
                || actor.enrolledStepIssuer || actor.apiTokenStartIssuer))) {
            return failure('machine_unavailable');
        }
        await acquireAccountAndSessionFencesInTx(tx, {
            accountIds: [actorAccountId], sessionIds: [request.sessionId],
            // Saved Secret revisions and Project removals hold the same Account fence when retiring old grants.
            intent: changesProject || issued.some(grant => grant.credential.kind === 'savedSecret') ? 'serializing' : 'content',
        });
    }
    const publicationProof = request.operation !== 'read' ? actor.restrictedSpawnPublicationProof : undefined;
    const session = await tx.session.findUnique({ where: { id: request.sessionId }, select: { id: true, accountId: true, archivedAt: true,
        runtimeMachineTarget: true, originKind: true, ...(publicationProof ? { tag: true } : {}), encryptionMode: true,
        ...(picksConnectedAccount ? { account: { select: { encryptionMode: true } } } : {}) } });
    if (!session || session.accountId !== actorAccountId || session.archivedAt) return failure('session_unavailable');
    const target = { sessionId: request.sessionId, machineId: request.machineId, installationId: request.installationId };
    const exactTarget = (grant: MachineSessionSecretGrantV1) => grant.sessionId === target.sessionId
        && grant.machineId === target.machineId && grant.installationId === target.installationId;
    if (request.operation === 'set' || request.operation === 'pick') {
        const pickPlacement = picksConnectedAccount
            ? await readGuestSessionSelectionPlacementInTx(tx, session, target.machineId) : undefined;
        if (pickPlacement?.accessRestricted && session.runtimeMachineTarget == null) return failure('machine_unavailable');
        const admission = picksConnectedAccount ? pickPlacement?.admission
            : await readCurrentAttachedRunMachineAdmissionInTx({ tx, accountId: actorAccountId,
                sessionId: target.sessionId, machineId: target.machineId, lockAuthority: true, currentAccessOnly: changesProject });
        if (admission?.installationId !== target.installationId) return failure('machine_unavailable');
        const { machineId } = target;
        const recipient = await readMachineInstallationRecipientInTx(tx, { machineId, ...(actor.enrolledStepIssuer ? { enrolledForRun: true } : {}) });
        if (recipient.status !== 'available'
            || recipient.recipient.installationId !== target.installationId
            || recipient.recipient.accountId !== admission.custodianAccountId) return failure('machine_unavailable');
        // A Follow relation and an invitation to a Discussion bring their own keys.
        if (issued.some(grant => grant.credential.kind === 'followSource' || grant.credential.kind === 'discussion' || !exactTarget(grant))) return failure('grant_invalid');
        const selectsAttachedSavedSecrets = actor.attachedSavedSecretIssuer && !publicationProof
            && session.originKind !== 'run_step' && session.encryptionMode === 'e2ee'
            && issued.length > 0 && issued.every(({ credential }) => credential.kind === 'savedSecret');
        const placement = picksConnectedAccount ? pickPlacement?.target
            : changesProject || selectsAttachedSavedSecrets ? readStoredSessionMachineBinding(session) : undefined;
        const attachedForeignInstallation = admission.custodianAccountId !== actorAccountId && placement?.machineId === target.machineId
            && placement.installationId === target.installationId && placement.homeId === recipient.recipient.homeId;
        if (changesAttachedSelection) {
            if (!attachedForeignInstallation) return failure('machine_unavailable');
            if (request.operation !== 'set' || request.requesterSignInId !== undefined) return failure('grant_invalid');
            if (accountPick) {
                const mode = session.account && resolveEffectiveAccountEncryptionModeFromAccountRow(session.account);
                if (mode?.status !== 'ready' || mode.mode !== session.encryptionMode
                    || changesProject || issued.length !== 1 || issued[0]?.credential.kind !== 'connectedService'
                    || Boolean(issued[0].scopedWorkProofs) !== (mode.mode === 'e2ee')) {
                    return failure('grant_invalid');
                }
            }
            if (project !== undefined) {
                return setSessionProjectGrantInTx(tx, { ...target, accountId: actorAccountId, project, grants: issued });
            }
        }
        if (issued.some(({ credential }) => credential.kind === 'startProject' && credential.workspaceRef !== undefined)) {
            return failure('grant_invalid');
        }

        const machine = await tx.machine.findUnique({ where: { id: machineId }, select: { accessClass: true } });
        let signedPublication = false;
        let signedStepTeamModel = false;
        let heldWorkflowBrokerPick = false;
        let signedMove: { homeId: string; fromMachineId: string; fromInstallationId: string } | undefined;
        if (publicationProof && (admission.custodianAccountId !== actorAccountId || machine?.accessClass === 'restricted')
            && session.runtimeMachineTarget != null) {
            const placement = readStoredSessionMachineBinding(session);
            const claims = placement && await auth.verifyExternalActionExecutionAuthorizationClaims(publicationProof);
            const binding = claims?.binding;
            const publisherSignInId = claims?.restrictedSpawnPublisherSignInId;
            const callerSignInId = binding?.accountEncryptionMode === 'plain'
                ? actor.presentTerminalPublisherSignInId : actor.agentMachineSignInId;
            if (publisherSignInId !== undefined && publisherSignInId !== callerSignInId) {
                return failure('machine_unavailable');
            }
            const start = binding && readRestrictedSpawnSessionIdentityV1(binding);
            const moves = binding?.movesSession;
            // The Session stands on this Machine already, or still on the one this start moves it from.
            const alreadyThere = placement?.machineId === target.machineId && placement.installationId === target.installationId;
            const leaves = placement && moves && !alreadyThere
                && placement.machineId === moves.fromMachineId && placement.installationId === moves.fromInstallationId;
            if (placement && binding && start && 'authentication' in binding
                && (publisherSignInId !== undefined
                    || binding.authentication.kind === 'account' && actor.presentUserIssuer
                    || actor.enrolledStepIssuer && binding.enrolledWorkflowRunStep !== undefined
                    // A key taken back since the start hands out nothing more.
                    || actor.apiTokenStartIssuer && binding.startedByApiTokenId !== undefined && await auth.verifyCurrentApiTokenPrincipal({
                        accountId: actorAccountId, principalId: actorAccountId, credentialId: binding.startedByApiTokenId }, undefined, tx) !== null
                    || actor.machineSignInId !== undefined
                        // The Home signs this codec for a `terminal` sign-in only on the Machine it was made for.
                        && (readExternalActionBindingAuthority(binding) === 'present_user'
                            || binding.authentication.kind === 'terminal' && binding.restrictedSessionSpawnCodec === true))
                && (machine?.accessClass === 'restricted' || binding.restrictedTarget === true)
                && binding.actionId === 'session.spawn_new' && binding.accountId === actorAccountId
                && binding.custodianAccountId === admission.custodianAccountId && binding.serverIdentityId === placement.homeId
                && binding.target.kind === 'machine' && binding.target.machineId === target.machineId
                && binding.machineId === target.machineId && binding.installationId === target.installationId
                && (leaves || alreadyThere)
                && !binding.sessionActionOrigin && !binding.sessionActionSource && !binding.workflowActionOrigin
                && !binding.managedContinuation && !binding.managedAdmission && !binding.handoffContinuation && !binding.nativeCredentialSpawnChild
                && binding.accountEncryptionMode === session.encryptionMode
                && ('id' in start ? session.id === start.id : session.tag === start.tag)
                && await verifyCurrentExternalActionPrincipalInTx(tx, binding)) {
                const key = binding.accountEncryptionMode === 'e2ee' ? await tx.accessKey.findUnique({
                    where: { accountId_machineId_sessionId: { accountId: actorAccountId, machineId: target.machineId, sessionId: target.sessionId } },
                    select: { machineEnvelope: true },
                }) : null;
                signedPublication = binding.accountEncryptionMode === 'plain'
                    || Boolean(binding.restrictedSessionSpawnCodec && key?.machineEnvelope);
                if (signedPublication && request.operation === 'pick') {
                    const [pick] = request.teamCredentialBindings;
                    if (request.teamCredentialBindings.length === 1 && pick?.slot.kind === 'provider_model'
                        && pick.resourceId !== null && (pick.deliveryMode === 'brokered' || pick.deliveryMode === 'direct') && pick.nativeDelivery === undefined) {
                        const model = binding.enrolledWorkflowRunStep?.teamModel;
                        signedStepTeamModel = Boolean(actor.enrolledStepIssuer && model
                            && pick.resourceId === model.resourceId && pick.teamId === model.teamId && pick.deliveryMode === model.deliveryMode
                            && (model.deliveryMode === 'brokered' || pick.expectedResourceRevision === model.expectedResourceRevision)
                            && sameStrictJsonValue(pick.providerModelSelection, { agentTargetKey: model.agentTargetKey, modelId: model.modelId }));
                        // A held Full step publishes under the requester's sign-in. Its saved choice names the model,
                        // and the usual binding writer accepts the current resource only while that model is still shared.
                        heldWorkflowBrokerPick = pick.deliveryMode === 'brokered' && session.originKind === 'run_step' && !moves && binding.sealsRequesterSignIn === true
                            && binding.authentication.kind === 'terminal' && actor.machineSignInId !== undefined
                            && pick.providerModelSelection !== undefined;
                    }
                }
                if (signedPublication && leaves) {
                    signedMove = { homeId: placement.homeId, fromMachineId: moves.fromMachineId, fromInstallationId: moves.fromInstallationId };
                }
            }
        }
        const rows = await tx.machineSecretGrant.findMany({ where: { kind: 'session', ...target },
            select: { subjectKey: true, resourceId: true, name: true, contentEnvelope: true } });
        const projectSlot = issued.some(({ credential }) => credential.kind === 'startProject')
            ? rows.find(row => row.subjectKey === sessionProjectGrantStorageKey(target)) : undefined;
        const stored = new Map(rows.map(row => [row.subjectKey, row.contentEnvelope]));
        if (issued.some(grant => {
            if (grant.credential.kind !== 'connectedService') return grant.scopedWorkProofs !== undefined;
            const previous = stored.get(machineSecretGrantStorageKey(grant));
            // Renewal replaces a proved ciphertext with a new proof, and cannot restore a retired one.
            return !picksConnectedAccount && (Boolean(grant.scopedWorkProofs) !== Boolean(previous?.startsWith('{')));
        })) return failure('grant_invalid');
        const changedSecrets = new Set(rows.filter(isChangedSecret).map(row => row.resourceId));
        // The person's own device renews what this Session already has, or began with: nothing else is added.
        const mayRenew = !signedPublication && actor.presentUserIssuer && issued.length > 0;
        const requesterSignInId = request.operation === 'set' ? request.requesterSignInId : undefined;
        const bringsSignIn = issued.some(isSignIn);
        if (bringsSignIn !== (requesterSignInId !== undefined)) return failure('grant_invalid');
        const waitsHere = mayRenew && bringsSignIn
            ? await readSessionWithoutItsSignInInTx(tx, { accountId: actorAccountId, sessionId: session.id }) : null;
        if (requesterSignInId && (waitsHere?.machineId !== target.machineId || waitsHere.installationId !== target.installationId
            || await findOtherComputerSignInInTx(tx, actorAccountId, target.machineId) !== requesterSignInId
            || !await auth.isSignedCredentialCurrent(tx, { accountId: actorAccountId, tokenEpoch: actor.requesterSignInIssuerEpoch,
                expectedAccountMode: 'e2ee', signInId: requesterSignInId }))) return failure('grant_invalid');
        const renews = mayRenew && issued.every(grant => isSignIn(grant) || (grant.credential.kind === 'savedSecret' ? changedSecrets.has(grant.credential.resourceId)
            : isRenewed(grant) && stored.has(machineSecretGrantStorageKey(grant))));
        if ((machine?.accessClass !== 'restricted' || !actor.presentUserIssuer) && !signedPublication && !renews && !picksConnectedAccount) {
            // The guest can lend a newly selected Saved Secret to the installation that holds their protected Session.
            // A Workflow step's grant authority belongs to its finite Run.
            if (!selectsAttachedSavedSecrets || !placement || !attachedForeignInstallation
                || !await readSessionMachineEnvelopeInTx(tx, { accountId: actorAccountId, machineId, sessionId: session.id })
                || !await requiresDirectModelInstallationGrantInTx(tx, placement)) {
                return failure('machine_unavailable');
            }
        }
        const takesAccounts = signedPublication || admission.custodianAccountId === actorAccountId || picksConnectedAccount;
        if (!takesAccounts && !renews && issued.some(({ credential }) => credential.kind !== 'savedSecret')) return failure('grant_invalid');
        if (request.operation === 'pick') {
            // Another person's Machine sends the birth, so the member's own request records their Team picks.
            // It publishes nothing: the member's device opens each direct one for this Session, then `set` carries the grants.
            // A brokered model has no secret grant. An enrolled installation can record only the model lent to this step;
            // a Direct one keeps the revision the person's device opened at Start.
            if (actor.enrolledStepIssuer && !signedStepTeamModel) return failure('grant_invalid', 'authentication_unavailable');
            if (!takesAccounts || request.teamCredentialBindings.some(pick => pick.resourceId === null || pick.teamId === undefined
                || pick.deliveryMode !== 'direct' && !(pick.slot.kind === 'provider_model' && pick.deliveryMode === 'brokered'))) {
                return failure('grant_invalid');
            }
            const picked = await writeSessionTeamCredentialBindingsInTx(tx, { sessionId: target.sessionId,
                accountId: actorAccountId, intents: request.teamCredentialBindings, authentication: actor.authentication,
                useCurrentWorkflowModelRevision: (signedStepTeamModel || heldWorkflowBrokerPick)
                    && request.teamCredentialBindings.every(pick => pick.resourceId !== null && pick.deliveryMode === 'brokered') });
            return picked.ok ? { ok: true, grants: [] } : failure('grant_invalid', picked.reason);
        }

        // An older App may still send a folder Project while renewing other credentials or replaying a birth.
        if (projectSlot && (projectSlot.name !== null || projectSlot.contentEnvelope === '')) {
            issued = issued.filter(({ credential }) => credential.kind !== 'startProject');
        }

        const optionalAccounts = request.optionalConnectedAccounts ?? [];
        if (optionalAccounts.length && (!signedPublication || signedMove || !actor.presentUserIssuer || actor.machineSignInId
            || admission.custodianAccountId === actorAccountId || changesAttachedSelection
            || optionalAccounts.some(account => !issued.some(({ credential }) => credential.kind === 'connectedService'
                && sameQualifiedConnectedAccountRef(account, credential))))) return failure('grant_invalid');

        const credentials = issued.map(grant => grant.credential);
        const saved = credentials.filter(credential => credential.kind === 'savedSecret');
        if (!await areSavedSecretRevisionsCurrentInTx(tx, saved.map(credential => ({ ...credential, ownerAccountId: actorAccountId })))) {
            return failure('grant_invalid');
        }
        const connected = credentials.filter(credential => credential.kind === 'connectedService');
        const sources = await readQualifiedConnectedAccountSourceIdentitiesInTx(tx, connected.map(({ service, accountId }) => ({
            accountId: actorAccountId, ref: { service, accountId },
        })));
        const omitted = new Set<typeof connected[number]>();
        const unavailable = connected.flatMap((credential, index) => {
            const status = sources[index]?.status;
            if (isConnectedServiceCredentialHealthStatusUsable(status)) return [];
            if (!optionalAccounts.some(account => sameQualifiedConnectedAccountRef(account, credential))) return [{ status }];
            omitted.add(credential);
            return [];
        });
        if (unavailable.some(({ status }) => status === 'needs_reauth')) {
            return failure('grant_invalid', CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired);
        }
        if (unavailable.length) return failure('grant_invalid');
        if (omitted.size) issued = issued.filter(({ credential }) =>
            credential.kind !== 'connectedService' || !omitted.has(credential));
        for (const { credential, sealedContent } of issued) {
            if (credential.kind !== 'teamCredential') continue;
            const retained = await validateSessionDirectTeamCredentialGrantInTx(tx, { sessionId: target.sessionId,
                accountId: actorAccountId, teamId: credential.teamId, resourceId: credential.resourceId,
                resourceRevision: credential.resourceRevision, sealedContent });
            if (!retained.ok) return failure('grant_invalid', retained.reason);
        }

        // Final publication moves the Session and waiting inputs together after its grants are accepted.
        if (signedMove) {
            const placement = { homeId: signedMove.homeId, accountId: actorAccountId, ...target };
            if (!await writeSessionRuntimeMachineTargetInTx(tx, { id: session.id, AND: [
                { runtimeMachineTarget: jsonPathEquals(['machineId'], signedMove.fromMachineId) },
                { runtimeMachineTarget: jsonPathEquals(['installationId'], signedMove.fromInstallationId) },
            ] }, placement)) return failure('machine_unavailable');
            await moveWaitingInputsToMachineInTx(tx, placement);
            // An answer kept for the computer it left ends, as in every other move.
            await retirePendingNativeAnswersForPublisherInTx(tx, { sessionId: session.id, accountId: actorAccountId });
            await deleteLeftMachineSessionSecretGrantsInTx(tx, target);
        }

        const broughtAgain = saved.map(({ resourceId }) => resourceId).filter(resourceId => changedSecrets.has(resourceId));
        let connectedGrantChanged = false;
        if (broughtAgain.length > 0) {
            await tx.machineSecretGrant.deleteMany({ where: { kind: 'session', ...target, resourceId: { in: broughtAgain }, contentEnvelope: '' } });
        }
        if (issued.length > 0) {
            // Last-write-wins per subjectKey matches sequential upsert while collapsing
            // fresh Session birth inserts into 1 key lookup + 1 batched createMany.
            const latestBySubjectKey = new Map<string, MachineSessionSecretGrantV1>();
            for (const grant of issued) {
                latestBySubjectKey.set(machineSecretGrantStorageKey(grant), grant);
            }
            const toCreate: Array<{
                subjectKey: string;
                kind: string;
                sessionId: string;
                machineId: string;
                installationId: string;
                resourceId?: string;
                resourceRevision?: number;
                teamId?: string | null;
                teamCredentialResourceId?: string;
                providerPluginId?: string;
                providerLocalId?: string;
                connectedAccountId?: string;
                contentEnvelope: string;
            }> = [];
            const toUpdate: Array<Readonly<{ subjectKey: string; contentEnvelope: string }>> = [];
            for (const [subjectKey, grant] of latestBySubjectKey) {
                if (grant.credential.kind === 'requesterSignIn') {
                    const content = { name: requesterSignInId, contentEnvelope: grant.sealedContent };
                    await tx.machineSecretGrant.upsert({ where: { subjectKey }, create: { subjectKey, kind: 'session', ...target, ...content },
                        update: content, select: { subjectKey: true } });
                } else if (stored.has(subjectKey)) {
                    const previous = stored.get(subjectKey);
                    const contentEnvelope = grant.scopedWorkProofs
                        ? JSON.stringify({ sealedContent: grant.sealedContent, scopedWorkProofs: grant.scopedWorkProofs }) : grant.sealedContent;
                    if (contentEnvelope === previous) continue;
                    if (renews && !picksConnectedAccount && grant.credential.kind === 'connectedService') {
                        connectedGrantChanged = true;
                    }
                    toUpdate.push({ subjectKey, contentEnvelope });
                } else {
                    const { credential } = grant;
                    // At most one locator per row: the Protocol arm decides which. What a start itself brought has none.
                    const locator = credential.kind === 'savedSecret'
                        ? { resourceId: credential.resourceId, resourceRevision: credential.resourceRevision }
                        : credential.kind === 'teamCredential'
                            ? { teamId: credential.teamId, teamCredentialResourceId: credential.resourceId,
                                resourceRevision: credential.resourceRevision }
                            : credential.kind === 'connectedService'
                                ? { providerPluginId: credential.service.pluginId, providerLocalId: credential.service.localId,
                                    connectedAccountId: credential.accountId }
                                : {};
                    toCreate.push({
                        subjectKey, kind: 'session', ...target, ...locator,
                        contentEnvelope: grant.scopedWorkProofs
                            ? JSON.stringify({ sealedContent: grant.sealedContent, scopedWorkProofs: grant.scopedWorkProofs }) : grant.sealedContent,
                    });
                }
            }
            if (toCreate.length > 0) {
                for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 13, fixedBindings: 0 })) {
                    await tx.machineSecretGrant.createMany({ data: [...chunk] });
                }
            }
            if (toUpdate.length > 1 && typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function') {
                const { sql, identifier } = storageSql();
                const table = identifier('MachineSecretGrant');
                const subjectKeyCol = identifier('subjectKey');
                const contentEnvelopeCol = identifier('contentEnvelope');
                for (const chunk of portableQueryChunks({ values: toUpdate, bindingsPerValue: 3, fixedBindings: 0 })) {
                    const contentCases = sql.join(
                        chunk.map(({ subjectKey, contentEnvelope }) => sql.sql`WHEN ${subjectKey} THEN ${contentEnvelope}`),
                        ' ',
                    );
                    const subjectKeyList = sql.join(chunk.map(({ subjectKey }) => sql.sql`${subjectKey}`));
                    await tx.$executeRaw(sql.sql`
                        UPDATE ${table}
                        SET ${contentEnvelopeCol} = CASE ${subjectKeyCol} ${contentCases} ELSE ${contentEnvelopeCol} END
                        WHERE ${subjectKeyCol} IN (${subjectKeyList})
                    `);
                }
            } else {
                for (const item of toUpdate) {
                    await tx.machineSecretGrant.update({
                        where: { subjectKey: item.subjectKey },
                        data: { contentEnvelope: item.contentEnvelope },
                        select: { subjectKey: true },
                    });
                }
            }
        }
        if (signedPublication || connectedGrantChanged) {
            afterTx(tx, () => eventRouter.emitRestrictedSessionBirthPublished({ ...target, custodianAccountId: admission.custodianAccountId }));
        }
        if (waitsHere) afterTx(tx, () => {
            void wakePendingActivationAfterSignInRenewal(waitsHere).catch(error =>
                log({ module: 'session-pending-publication', level: 'warn', sessionId: target.sessionId },
                    'Failed to wake waiting input after Session sign-in renewal', error));
        });
        return { ok: true, grants: issued };
    }
    // Home attributes the birth to the requester and authenticates the installed reader as its separate custodian.
    const installationAccountId = actor.installedReaderAccountId ?? actorAccountId;
    const machine = await tx.machine.findUnique({ where: { id: request.machineId }, select: {
        accountId: true, installationId: true, installationMlDsa65PublicKey: true, revokedAt: true, replacedByMachineId: true } });
    if (!machine || machine.accountId !== installationAccountId || machine.revokedAt || machine.replacedByMachineId
        || machine.installationId !== request.installationId || !machine.installationMlDsa65PublicKey) return failure('machine_unavailable');

    const { proof, ...body } = request;
    if (!verifyMachineInstallationProof({ proof, publicKey: machine.installationMlDsa65PublicKey, payload: { version: 1,
        accountId: installationAccountId, machineId: request.machineId, installationId: request.installationId,
        sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } } })) {
        return failure('machine_unavailable');
    }
    if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, accountId: actorAccountId,
        sessionId: target.sessionId, machineId: target.machineId })) return failure('machine_unavailable');

    const rows = await tx.machineSecretGrant.findMany({ where: { kind: 'session', ...target }, orderBy: { subjectKey: 'asc' } });
    const grants: MachineSessionSecretGrantV1[] = [];
    const withheld: SessionSecretGrantWithheldV1[] = [];
    for (const row of rows) {
        const grant = storedSessionGrant(row);
        if (!grant) {
            // The Session uses another model since; the key is gone from here. A sharing without a row here was deleted, or never lent.
            const left = row.teamCredentialResourceId !== null && !row.contentEnvelope ? storedSessionSubject(row) : null;
            if (left?.credential.kind !== 'teamCredential') continue;
            const current = await validateExistingSessionTeamCredentialResourceInTx(tx, { sessionId: target.sessionId,
                accountId: actorAccountId, resourceId: left.credential.resourceId, deliveryMode: 'direct', qualifiedAtAdmission: true });
            withheld.push({ subject: left, reason: current.ok ? 'binding_missing' : current.reason });
            continue;
        }
        const project = grant.credential.kind === 'startProject' ? grant.credential.workspaceRef : undefined;
        if (project) {
            const placement = readStoredSessionMachineBinding(session);
            if (placement?.machineId !== target.machineId || placement.installationId !== target.installationId
                || (session.originKind === 'run_step' && !await hasCurrentSessionScopedMachineAccessInTx({ tx,
                    accountId: actorAccountId, sessionId: target.sessionId, machineId: target.machineId, currentAccessOnly: true }))
                || !await isSessionGrantProjectAvailableInTx(tx, { accountId: actorAccountId, machineId: target.machineId, project })) continue;
        }
        if (isSignIn(grant) && (!row.name || !await hasFullGuestSignInAccessInTx(tx, { machineId: target.machineId, accountId: actorAccountId })
            || await findOtherComputerSignInInTx(tx, actorAccountId, target.machineId) !== row.name)) continue;
        if (grant.credential.kind === 'teamCredential') {
            // The Session owner's retained check, never the Machine reader's.
            const { teamId, resourceId, resourceRevision } = grant.credential;
            const current = await validateSessionDirectTeamCredentialGrantInTx(tx, { sessionId: target.sessionId,
                accountId: actorAccountId, teamId, resourceId, resourceRevision, sealedContent: grant.sealedContent });
            if (!current.ok) {
                const { sealedContent: _sealed, ...subject } = grant;
                withheld.push({ subject, reason: current.reason });
                continue;
            }
        }
        grants.push(grant);
    }
    return { ok: true, grants, ...(withheld.length > 0 ? { withheld } : {}) };
}

export async function withdrawSessionConnectedAccountLoanInTx(tx: Tx, input: Readonly<{
    accountId: string;
    ref?: QualifiedConnectedAccountRef;
}>): Promise<void> {
    const { ref } = input;
    await tx.machineSecretGrant.updateMany({
        where: {
            kind: 'session',
            session: { accountId: input.accountId },
            teamCredentialResourceId: null,
            ...(ref ? {
                providerPluginId: ref.service.pluginId,
                providerLocalId: ref.service.localId,
                connectedAccountId: ref.accountId,
            } : { connectedAccountId: { not: null } }),
        },
        data: { contentEnvelope: '' },
    });
}

/** What the Session's own person may seal again for it on another person's Machine; the renewing `set` decides once more. */
export async function readSessionLentAccountsInTx(tx: Tx, input: Readonly<{ accountId: string; sessionId: string }>): Promise<SessionLentAccountsV1 | null> {
    const rows = await tx.machineSecretGrant.findMany({ where: { kind: 'session', teamCredentialResourceId: null, OR: [{ resourceId: null }, { contentEnvelope: '' }],
        session: { id: input.sessionId, accountId: input.accountId, archivedAt: null } }, orderBy: { subjectKey: 'asc' } });
    const subjects = rows.flatMap(row => {
        const subject = storedSessionSubject(row);
        if (subject?.credential.kind === 'startProject' && (row.name !== null || !row.contentEnvelope)) return [];
        return subject && (isRenewed(subject) || isChangedSecret(row)) ? [subject] : [];
    });
    const connectedAccountPicks = rows.flatMap(row => {
        if (!row.connectedAccountId || !row.contentEnvelope.startsWith('{')) return [];
        const grant = storedSessionGrant(row);
        return grant?.scopedWorkProofs ? [grant] : [];
    });
    const waits = await readSessionWithoutItsSignInInTx(tx, input);
    if (waits) subjects.push({ v: 1, kind: 'session', sessionId: input.sessionId, machineId: waits.machineId, installationId: waits.installationId,
        credential: { kind: 'requesterSignIn' } });
    const target = subjects[0];
    if (!target) return null;
    const { machineId, installationId } = target;
    const installation = await readLentInstallationInTx(tx, { ...input, machineId, installationId });
    return installation && { ...installation,
        subjects: subjects.filter(subject => subject.machineId === machineId && subject.installationId === installationId),
        ...(connectedAccountPicks.length > 0 ? { connectedAccountPicks: connectedAccountPicks.filter(grant =>
            grant.machineId === machineId && grant.installationId === installationId) } : {}) };
}

/**
 * The guest's current selection recipient. A refused start with no committed
 * placement can discover its sole current guest computer.
 */
async function readGuestSessionSelectionPlacementInTx(
    tx: Tx,
    session: Parameters<typeof readStoredSessionMachineBinding>[0],
    writeMachineId?: string,
) {
    if (session.archivedAt !== null) return null;
    const stored = readStoredSessionMachineBinding(session);
    if (!stored && session.runtimeMachineTarget != null) return null;
    const { accountId, id: sessionId } = session;
    const candidates = stored ? [{ machineId: stored.machineId }]
        : await tx.accessKey.findMany({ where: { accountId, sessionId }, select: { machineId: true } });
    const current: NonNullable<Awaited<ReturnType<typeof readCurrentAttachedRunMachineAdmissionInTx>>>[] = [];
    for (const { machineId } of candidates) {
        const admission = await readCurrentAttachedRunMachineAdmissionInTx({ tx, accountId, sessionId, machineId,
            currentAccessOnly: true, lockAuthority: writeMachineId === machineId });
        if (admission) current.push(admission);
    }
    const [admission] = current;
    if (current.length !== 1 || !admission || admission.custodianAccountId === accountId) return null;
    const { machineId, installationId } = admission;
    if (writeMachineId !== undefined && writeMachineId !== machineId) return null;
    if (stored && stored.installationId !== installationId) return null;
    const accessRestricted = !await hasFullGuestSignInAccessInTx(tx, { machineId, accountId });
    const homeId = stored?.homeId ?? await readCurrentServerIdentityId(process.env, tx);
    if (!homeId) return null;
    return { target: { homeId, accountId, sessionId, machineId, installationId }, admission, accessRestricted };
}

export async function readSessionProjectSelectionInTx(tx: Tx, input: Readonly<{
    accountId: string; sessionId: string;
}>): Promise<SessionProjectSelectionV1 | null> {
    const session = await tx.session.findUnique({ where: { id: input.sessionId },
        select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true } });
    if (!session || session.accountId !== input.accountId) return null;
    const placement = await readGuestSessionSelectionPlacementInTx(tx, session);
    if (!placement) return null;
    const { target, admission, accessRestricted } = placement;
    const { machineId, installationId } = target;
    const installation = await readLentInstallationInTx(tx, { ...input, machineId, installationId,
        admittedCustodianAccountId: admission.custodianAccountId });
    if (!installation || installation.homeId !== target.homeId) return null;
    const row = await tx.machineSecretGrant.findUnique({ where: { subjectKey: sessionProjectGrantStorageKey(target) },
        select: { name: true, contentEnvelope: true } });
    const project = row ? readSessionProjectGrantContent(row)?.project : undefined;
    const workspaceRef = project && await isSessionGrantProjectAvailableInTx(tx, { ...input, machineId, project }) ? project : null;
    const hasProject = workspaceRef !== null || Boolean(row?.name === null && row.contentEnvelope);
    return { ...installation, machineId, installationId, workspaceRef, hasProject,
        ...(accessRestricted ? { accessRestricted: true as const } : {}) };
}

async function readLentInstallationInTx(tx: Tx, input: Readonly<{
    accountId: string; machineId: string; installationId: string; admittedCustodianAccountId?: string;
}>): Promise<Pick<SessionLentAccountsV1, 'homeId' | 'custodianAccountId' | 'installation'> | null> {
    const { machineId, installationId } = input;
    const machine = await tx.machine.findUnique({ where: { id: machineId }, select: { accountId: true, accessClass: true, revokedAt: true,
        replacedByMachineId: true, installationId: true, installationMlDsa65PublicKey: true, installationXWingPublicKey: true, installationBinding: true } });
    const recipient = machine && projectMachineInstallationRecipient(machine);
    if (!machine || !recipient || !machine.installationMlDsa65PublicKey || machine.installationId !== installationId
        || machine.revokedAt || machine.replacedByMachineId || machine.accountId === input.accountId
        || (input.admittedCustodianAccountId ? machine.accountId !== input.admittedCustodianAccountId
            : !await resolveEffectiveMachineAccessClassInTx(tx, { machineId, actorAccountId: input.accountId }))) return null;
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    if (!homeId) return null;
    return { homeId, custodianAccountId: machine.accountId,
        installation: { installationId, accessClass: machine.accessClass,
            installationMlDsa65PublicKey: encodeBase64(machine.installationMlDsa65PublicKey, 'base64url'), ...recipient,
            ...await readInstallationCustodianProofInTx(tx, machine.accountId) } };
}

/** Archive or delete retires the Session's placement; idle and runtime exit do not (R5). */
export async function deleteSessionSecretGrantsInTx(tx: Tx, sessionId: string): Promise<void> {
    await tx.machineSecretGrant.deleteMany({ where: { kind: { in: ['session', WORKFLOW_ORIGIN_REPORT_GRANT_KIND] }, sessionId } });
}

/** A Session that moved leaves nothing readable for the Machine it left. */
export async function deleteLeftMachineSessionSecretGrantsInTx(tx: Tx, placement: Readonly<{ sessionId: string; machineId: string }>): Promise<void> {
    await tx.machineSecretGrant.deleteMany({ where: { kind: { in: ['session', WORKFLOW_ORIGIN_REPORT_GRANT_KIND] }, sessionId: placement.sessionId, NOT: { machineId: placement.machineId } } });
}

/** Machine revoke retires every Session grant sealed to it; deployment grants keep their own lifecycle. */
export async function deleteMachineSessionSecretGrantsInTx(tx: Tx, machineId: string): Promise<void> {
    await tx.machineSecretGrant.deleteMany({ where: { kind: { in: ['session', WORKFLOW_ORIGIN_REPORT_GRANT_KIND] }, machineId } });
}

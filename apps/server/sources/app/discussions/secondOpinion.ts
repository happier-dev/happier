import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { decodeStoredSessionMessage } from "@/storage/sessionMessageContent";
import { DiscussionSecondOpinionPreviewInputV1Schema, type DiscussionSecondOpinionPreviewInputV1,
    type DiscussionSecondOpinionPreviewV1 } from '@happier-dev/protocol/discussions/secondOpinion';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PQ_ACCOUNT_FOREIGN_MACHINE } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DiscussionAnchorV1Schema } from '@happier-dev/protocol/discussions/replyTargets';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resolveEffectiveSessionAccess, resolveEffectiveSessionAccessForSessionsInTx, resolveStructuralSessionAccessForAccountsInTx } from '@/app/session/access/sessionAccess';
import { resolveShareAccountSubjectsInTx, validateShareAccountSubjectIdentity } from '@/app/teams/shareEligibility';
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx, type CurrentSessionRecipientSessionRow } from '@/app/session/access/sessionRecipients';
import { evaluateContextDisclosurePair, mayInjectResourceContextInTx, type ContextDisclosureResource, type ResourceContextInjectionDecision } from '@/app/session/access/sessionContextInjection';
import { createSessionDataKeyEnvelopeViewerSelect, resolveViewerSessionContentReadAvailability } from '@/app/session/encryption/sessionDataKeyEnvelopePersistence';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { SESSION_TRANSCRIPT_PUBLICATION_SELECT } from '@/app/session/sessionTranscriptPublicationPolicy';
import { isPublicSessionShareActive } from '@/app/share/publicSessionSharePublication';
import { readArtifactForCallerInTx, resolveArtifactAccessInTx, resolveArtifactAudienceInTx } from '@/app/artifacts/artifactAccessService';
import { resolveResourceGrantAudienceFromFacts, resourceGrantRelationsSelect,
    validateResourceGrantAccountPrincipalsInTx, type ResourceGrantAccessFacts } from '@/app/teams/resourceGrantAccess';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { readCurrentCommittedSessionInputMachineTargetInTx } from '@/app/session/messages/sessionInputAdmission';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { discussionContextStorageAdapter, discussionGrantStorageAdapter, isDiscussionAccountCredentialAdmittedInTx } from './access';
import { discussionFailure, discussionSuccess, type DiscussionResult } from './serviceTypes';

type Actor = Readonly<{ actorAccountId: string; authentication: SessionAccessAuthentication }>;

async function isQuotedSessionSourceReadyInTx(tx: Tx, input: Actor & Readonly<{ sessionId: string; messageId: string }>) {
    const sessionId = input.sessionId;
    const access = await resolveEffectiveSessionAccess(tx, { accountId: input.actorAccountId, sessionId, authentication: input.authentication });
    if (!access?.capabilities.readTranscript) return false;
    const session = await tx.session.findUnique({ where: { id: sessionId }, select: withSessionContentSelect({
        ...createSessionDataKeyEnvelopeViewerSelect({ viewerAccountId: input.actorAccountId }),
        accountId: true, account: { select: RECIPIENT_READINESS_SELECT },
    }) }).then(decodeSessionStoredContent);
    const message = await tx.sessionMessage.findFirst({ where: { sessionId, id: input.messageId }, select: { contentBytes: true, content: true } }).then(row => decodeStoredSessionMessage(row));
    if (!session || !message) return false;
    const envelope = SessionStoredMessageContentSchema.safeParse(message.content);
    const modeMatches = envelope.success && envelope.data.t === (session.encryptionMode === 'plain' ? 'plain' : 'encrypted');
    return modeMatches && resolveViewerSessionContentReadAvailability(session, input.actorAccountId);
}

/** Content-free preview is read-only and uses G's complete current audience/custody policy for every selection. */
export async function previewDiscussionSecondOpinionInTx(tx: Tx, input: Actor & Readonly<{
    request: DiscussionSecondOpinionPreviewInputV1;
    /** The person's own App asks. It holds the key of the Discussion a reviewer on another person's computer answers in. */
    askedInApp?: boolean;
    /** Machine from the authenticated Account sign-in, never from the preview body. */
    askingMachineId?: string;
}>): Promise<DiscussionResult<DiscussionSecondOpinionPreviewV1>> {
    const parsed = DiscussionSecondOpinionPreviewInputV1Schema.safeParse(input.request);
    if (!parsed.success) return discussionFailure('discussion_invalid_content');
    if (!await isDiscussionAccountCredentialAdmittedInTx(tx, { accountId: input.actorAccountId, authentication: input.authentication })) {
        return discussionFailure('discussion_access_forbidden');
    }
    const request = parsed.data;
    const externalParticipantIds = [...new Set(
        (request.participants ?? [])
            .map(participant => participant.accountId)
            .filter(accountId => accountId !== input.actorAccountId),
    )];
    const validatedExternalParticipants = new Set<string>();
    if (externalParticipantIds.length > 0) {
        const participantValidation = await validateResourceGrantAccountPrincipalsInTx(tx, {
            actorAccountId: input.actorAccountId,
            ownerAccountId: input.actorAccountId,
            accountIds: externalParticipantIds,
        });
        for (const accountId of externalParticipantIds) {
            const error = participantValidation.get(accountId);
            if (error) return discussionFailure(`discussion_${error}`);
            validatedExternalParticipants.add(accountId);
        }
    }

    const sourceSessionId = request.source.kind === 'session' ? request.source.message.session.sessionId : null;
    const targetSessionIds = [...new Set([
        ...(request.publisherSessionId !== undefined ? [request.publisherSessionId] : []),
        ...request.reviewers.flatMap(reviewer => reviewer.selection.kind === 'session' ? [reviewer.selection.session.sessionId] : []),
    ])];
    const allSessionIds = [...new Set([
        ...(sourceSessionId !== null ? [sourceSessionId] : []),
        ...targetSessionIds,
    ])];
    // One batched Session access read serves source read-transcript, source grant-manage, and target submit-input checks.
    const accessBySession = allSessionIds.length > 0
        ? await resolveEffectiveSessionAccessForSessionsInTx(tx, {
            accountId: input.actorAccountId,
            sessionIds: allSessionIds,
            authentication: input.authentication,
        })
        : new Map();

    let artifactAudience: readonly string[] | null = null;
    let sourceSessionRow: (CurrentSessionRecipientSessionRow & Readonly<{
        archivedAt: Date | null;
        publicShare: Readonly<{ expiresAt: Date | null }> | null;
    }>) | null = null;
    let sourceOwnerAccountId: string | null;
    let sourceReady = false;
    let canGrant = false;
    let sourceAudience: readonly string[] = [];
    let preloadedActorEncryptionMode: string | null | undefined;

    if (request.source.kind === 'doc_passage') {
        const artifactId = request.source.doc.ref.artifactId;
        const caller = { actorAccountId: input.actorAccountId, authentication: input.authentication, artifactId };
        const content = await readArtifactForCallerInTx(tx, caller);
        if (!content.ok && content.signInTeamId) return discussionFailure('team_authentication_required', content.signInTeamId);
        const access = content.ok ? content.artifact : await resolveArtifactAccessInTx(tx, caller);
        if (!access) return discussionFailure('discussion_content_unavailable');
        artifactAudience = await resolveArtifactAudienceInTx(tx, artifactId);
        sourceOwnerAccountId = access.ownerAccountId;
        sourceReady = content.ok;
        canGrant = access.canManageGrants;
        sourceAudience = canGrant ? artifactAudience : [];
    } else {
        const sourceAccess = accessBySession.get(sourceSessionId!);
        if (!sourceAccess?.capabilities.readTranscript) return discussionFailure('discussion_content_unavailable');
        const session = await tx.session.findUnique({ where: { id: sourceSessionId! }, select: withSessionContentSelect({
            id: true,
            archivedAt: true,
            ...createSessionDataKeyEnvelopeViewerSelect({ viewerAccountId: input.actorAccountId }),
            ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
            publicShare: { select: { expiresAt: true } },
            account: { select: { ...RECIPIENT_READINESS_SELECT, status: true } },
        }) }).then(decodeSessionStoredContent);
        const message = await tx.sessionMessage.findFirst({
            where: { sessionId: sourceSessionId!, id: request.source.message.messageId },
            select: { contentBytes: true, content: true },
        }).then(row => decodeStoredSessionMessage(row));
        if (!session || !message) return discussionFailure('discussion_content_unavailable');
        const envelope = SessionStoredMessageContentSchema.safeParse(message.content);
        const modeMatches = envelope.success && envelope.data.t === (session.encryptionMode === 'plain' ? 'plain' : 'encrypted');
        sourceSessionRow = session;
        sourceOwnerAccountId = session.accountId;
        sourceReady = modeMatches && resolveViewerSessionContentReadAvailability(session, input.actorAccountId);
        canGrant = sourceAccess.capabilities.manageAccess;
        if (session.accountId === input.actorAccountId) {
            preloadedActorEncryptionMode = session.account.encryptionMode;
        }
    }

    const actorEncryptionMode = preloadedActorEncryptionMode !== undefined
        ? preloadedActorEncryptionMode
        : (await tx.account.findUnique({ where: { id: input.actorAccountId }, select: { encryptionMode: true } }))?.encryptionMode;
    if (actorEncryptionMode !== 'plain' && actorEncryptionMode !== 'e2ee') return discussionFailure('discussion_content_unavailable');

    for (const sessionId of targetSessionIds) {
        if (accessBySession.get(sessionId)?.capabilities.submitAgentInput !== true) {
            return discussionFailure('discussion_subject_ineligible');
        }
    }
    const unloadedTargetIds = targetSessionIds.filter(id => id !== sourceSessionId);
    const targetSessionsById = new Map<string, CurrentSessionRecipientSessionRow & Readonly<{
        publicShare: Readonly<{ expiresAt: Date | null }> | null;
    }>>();
    if (sourceSessionRow && sourceSessionId !== null && targetSessionIds.includes(sourceSessionId) && sourceSessionRow.archivedAt === null) {
        targetSessionsById.set(sourceSessionId, sourceSessionRow);
    }
    if (unloadedTargetIds.length > 0) {
        for (const chunk of portableQueryChunks({ values: unloadedTargetIds, bindingsPerValue: 1, fixedBindings: 2 })) {
            const rows = await tx.session.findMany({
                where: { id: { in: [...chunk] }, archivedAt: null },
                select: withSessionContentSelect({
                    id: true,
                    ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
                    publicShare: { select: { expiresAt: true } },
                    account: { select: { status: true } },
                }),
            }).then(decodeSessionStoredContent);
            for (const row of rows) targetSessionsById.set(row.id, row);
        }
    }
    if (request.publisherSessionId !== undefined && !targetSessionsById.has(request.publisherSessionId)) {
        return discussionFailure('discussion_subject_ineligible');
    }
    for (const reviewer of request.reviewers) {
        if (reviewer.selection.kind === 'session' && !targetSessionsById.has(reviewer.selection.session.sessionId)) {
            return discussionFailure('discussion_subject_ineligible');
        }
    }

    // One batched recipient census serves source audience (when manager) and every target Session.
    const recipientSessionIds = [...new Set([
        ...(sourceSessionId !== null && canGrant ? [sourceSessionId] : []),
        ...targetSessionIds,
    ])];
    const preloadedRecipientSessions: CurrentSessionRecipientSessionRow[] = [];
    for (const sessionId of recipientSessionIds) {
        const row = targetSessionsById.get(sessionId) ?? (sessionId === sourceSessionId ? sourceSessionRow : null);
        if (row) preloadedRecipientSessions.push(row);
    }
    const recipientsBySession = recipientSessionIds.length > 0
        ? await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
            sessionIds: recipientSessionIds,
            sessions: preloadedRecipientSessions,
        })
        : new Map<string, readonly string[]>();
    if (sourceSessionId !== null && canGrant) {
        sourceAudience = recipientsBySession.get(sourceSessionId) ?? [];
    }

    const sessionAudiences = new Map<string, Readonly<{
        runtimeAccountId: string;
        rawRecipients: readonly string[];
        audienceAccountIds: string[];
        destinationPublic: boolean;
    }>>();
    for (const sessionId of targetSessionIds) {
        const session = targetSessionsById.get(sessionId)!;
        const rawRecipients = recipientsBySession.get(sessionId) ?? [];
        sessionAudiences.set(sessionId, {
            runtimeAccountId: session.accountId,
            rawRecipients,
            audienceAccountIds: [...new Set([session.accountId, ...rawRecipients])].sort(),
            destinationPublic: isPublicSessionShareActive(session.publicShare),
        });
    }

    // A reviewer Session's readers see the Discussion through its answers. Admit them as readers
    // of the new Discussion, independently of whom the author addressed in the question.
    const requiredReaderIds = [...new Set(request.reviewers.flatMap(({ selection }) => {
        if (selection.kind !== 'session') return [];
        const session = sessionAudiences.get(selection.session.sessionId)!;
        return session.destinationPublic ? [] : session.audienceAccountIds;
    }))].filter(accountId => accountId !== input.actorAccountId && !validatedExternalParticipants.has(accountId));
    const additionalDiscussionAccountIds: string[] = [];
    if (requiredReaderIds.length > 0) {
        const validation = await validateResourceGrantAccountPrincipalsInTx(tx, {
            actorAccountId: input.actorAccountId,
            ownerAccountId: input.actorAccountId,
            accountIds: requiredReaderIds,
        });
        for (const [accountId, error] of validation) {
            if (error !== null) continue;
            additionalDiscussionAccountIds.push(accountId);
            validatedExternalParticipants.add(accountId);
        }
        additionalDiscussionAccountIds.sort();
    }
    const discussionAudience = [input.actorAccountId, ...validatedExternalParticipants].sort();

    // One structural readability resolution over the union of Discussion and target Session audiences.
    const allCheckedAccountIds = [...new Set([
        ...discussionAudience,
        ...[...sessionAudiences.values()].flatMap(entry => entry.audienceAccountIds),
    ])];
    let readableAccountIds: Set<string>;
    if (allCheckedAccountIds.length === 0) {
        readableAccountIds = new Set<string>();
    } else if (artifactAudience !== null) {
        readableAccountIds = new Set(artifactAudience);
    } else {
        const structuralAccess = await resolveStructuralSessionAccessForAccountsInTx(tx, {
            sessionId: sourceSessionId!,
            accountIds: allCheckedAccountIds,
        });
        readableAccountIds = new Set(
            [...structuralAccess].filter(([, value]) => value?.capabilities.readTranscript).map(([accountId]) => accountId),
        );
    }

    const discussionDisclosure = evaluateContextDisclosurePair({
        runtimeMayReadSource: true,
        destinationPublic: false,
        audienceMayReadSource: discussionAudience.every(accountId => readableAccountIds.has(accountId)),
    });
    let publisher: DiscussionSecondOpinionPreviewV1['publisher'];
    if (request.publisherSessionId !== undefined) {
        const audience = sessionAudiences.get(request.publisherSessionId)!;
        publisher = { sessionId: request.publisherSessionId, answerPolicy: 'when_addressed',
            audienceAccountIds: audience.audienceAccountIds,
            disclosure: evaluateContextDisclosurePair({
                runtimeMayReadSource: readableAccountIds.has(audience.runtimeAccountId),
                destinationPublic: audience.destinationPublic,
                audienceMayReadSource: audience.rawRecipients.every(accountId => readableAccountIds.has(accountId)),
            }) };
    }

    // A new reviewer's start asks this same owner. The person or Agent reads its refusal here, before a Discussion exists.
    const foreignMachineIds = new Set<string>();
    let requesterAppStartsReviewers = false;
    let appMayStartForPublisher: boolean | undefined;
    const mayStartForPublisher = async () => {
        if (!publisher || !publisher.disclosure.ok || input.authentication.sessionRuntimePrincipal
            || input.authentication.apiTokenGrant || input.authentication.admittedApiTokenGrant
            || !(input.askedInApp || input.askingMachineId)) return false;
        const placement = await readCurrentCommittedSessionInputMachineTargetInTx(tx, publisher.sessionId);
        if (!placement || placement.accountId !== input.actorAccountId
            || !input.askedInApp && placement.machineId !== input.askingMachineId) return false;
        const machine = await tx.machine.findUnique({ where: { id: placement.machineId }, select: { accountId: true } });
        return machine?.accountId === input.actorAccountId;
    };
    for (const machineId of new Set(request.reviewers.flatMap(({ selection }) => selection.kind === 'session' ? []
        : [(selection.kind === 'agent' ? selection.placement : selection.launch).executionTarget.machineId]))) {
        const admission = await resolveMachineAdmissionInTx(tx, { actorAccountId: input.actorAccountId, machineId,
            requiredRole: 'use', operationRpcMethod: RPC_METHODS.SESSION_SPAWN_NEW });
        // A computer that never registered an installation still starts over the older route.
        if (admission.kind === 'admitted' || admission.diagnostic?.reason === 'machine_installation_missing') continue;
        if (admission.code !== PQ_ACCOUNT_FOREIGN_MACHINE) return discussionFailure(admission.code);
        // The person's App starts each reviewer there without their sign-in.
        if (publisher) appMayStartForPublisher ??= await mayStartForPublisher();
        if ((appMayStartForPublisher || input.askedInApp)
            && (await resolveMachineAdmissionInTx(tx, { actorAccountId: input.actorAccountId,
                machineId, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
                requesterStart: { kind: 'session', signIn: 'account', startsWithoutSignIn: true } })).kind === 'admitted') {
            requesterAppStartsReviewers = appMayStartForPublisher === true;
            continue;
        }
        foreignMachineIds.add(machineId);
    }

    const preparedReviewers = request.reviewers.map(reviewer => {
        let runtimeAccountId: string | null = null;
        let audience = discussionAudience;
        let disclosure: ResourceContextInjectionDecision = discussionDisclosure;
        if (reviewer.selection.kind === 'session') {
            const sessionId = reviewer.selection.session.sessionId;
            const session = sessionAudiences.get(sessionId)!;
            runtimeAccountId = session.runtimeAccountId;
            audience = [...new Set([...discussionAudience, ...session.audienceAccountIds])].sort();
            // The Ask invites this Session, which only works once everybody who reads it reads the new Discussion.
            // Whoever of them, its owner included, can't read the source yet is then the Discussion's own gap.
            if (session.destinationPublic) disclosure = { ok: false, reason: 'destination_public' };
            else if (!session.audienceAccountIds.every(accountId => discussionAudience.includes(accountId))) {
                disclosure = { ok: false, reason: 'destination_runtime_not_allowed' };
            }
        } else if (foreignMachineIds.has(
            (reviewer.selection.kind === 'agent' ? reviewer.selection.placement : reviewer.selection.launch).executionTarget.machineId)) {
            disclosure = { ok: false, reason: 'destination_runtime_not_allowed' };
        }
        return { reviewer, runtimeAccountId, audience, disclosure };
    });

    const reviewers: DiscussionSecondOpinionPreviewV1['reviewers'] = preparedReviewers.map(({ reviewer, runtimeAccountId, audience, disclosure }) => ({
        selection: reviewer.selection,
        ...(reviewer.participantSlotId === undefined ? {} : { participantSlotId: reviewer.participantSlotId }),
        sourceAccess: 'read',
        runtimeAccountId,
        audienceAccountIds: audience,
        missingSourceAccountIds: audience.filter(accountId => !readableAccountIds.has(accountId)),
        canGrantSource: canGrant,
        disclosure,
    }));
    const missingDiscussionSourceAccountIds = discussionAudience.filter(accountId => !readableAccountIds.has(accountId));
    // Existing readers need no new grant. Reuse already-validated participants from this snapshot and
    // resolve any remaining subjects together through the grant writer's owner.
    const missingAccountIds = [...new Set([...missingDiscussionSourceAccountIds, ...reviewers.flatMap(reviewer => reviewer.missingSourceAccountIds)])];
    const grantableAccountIds = new Set<string>();
    if (canGrant && missingAccountIds.length > 0) {
        const uncheckedMissingIds: string[] = [];
        for (const accountId of missingAccountIds) {
            if (validatedExternalParticipants.has(accountId)) {
                if (validateShareAccountSubjectIdentity({
                    actorAccountId: input.actorAccountId,
                    resourceOwnerAccountId: sourceOwnerAccountId,
                    subjectAccountId: accountId,
                }) === null) {
                    grantableAccountIds.add(accountId);
                }
            } else {
                uncheckedMissingIds.push(accountId);
            }
        }
        if (uncheckedMissingIds.length > 0) {
            if (request.source.kind === 'doc_passage') {
                const eligibility = await validateResourceGrantAccountPrincipalsInTx(tx, {
                    actorAccountId: input.actorAccountId,
                    ownerAccountId: sourceOwnerAccountId,
                    accountIds: uncheckedMissingIds,
                });
                for (const [accountId, error] of eligibility) {
                    if (error === null) grantableAccountIds.add(accountId);
                }
            } else {
                const subjects = await resolveShareAccountSubjectsInTx(tx, {
                    actorAccountId: input.actorAccountId,
                    resourceOwnerAccountId: sourceOwnerAccountId,
                    subjectAccountIds: uncheckedMissingIds,
                    hasExistingGrant: false,
                });
                for (const subject of subjects) {
                    if (subject.ok && subject.subject.kind === 'account') {
                        grantableAccountIds.add(subject.subject.accountId);
                    }
                }
            }
        }
    }
    for (const reviewer of reviewers) {
        reviewer.canGrantSource = reviewer.canGrantSource && reviewer.missingSourceAccountIds.every(accountId => grantableAccountIds.has(accountId));
    }
    return discussionSuccess({ source: request.source, sourceAudienceAccountIds: [...sourceAudience].sort(), sourceContentReady: sourceReady,
        discussionAudienceAccountIds: discussionAudience,
        ...(additionalDiscussionAccountIds.length > 0 ? { additionalDiscussionAccountIds } : {}),
        missingDiscussionSourceAccountIds,
        discussionDisclosure, canGrantSource: canGrant && missingDiscussionSourceAccountIds.every(accountId => grantableAccountIds.has(accountId)),
        ...(requesterAppStartsReviewers ? { requesterAppStartsReviewers: true as const } : {}),
        ...(publisher ? { publisher } : {}), reviewers });
}

export function previewDiscussionSecondOpinion(input: Parameters<typeof previewDiscussionSecondOpinionInTx>[1]) {
    return inReadSnapshot(tx => previewDiscussionSecondOpinionInTx(tx, input));
}

/** A committed source-message anchor marks the quoted-source flow; a Session-only anchor stays a link. */
function readQuotedSessionSource(anchor: unknown): Readonly<{ sessionId: string; messageId: string }> | null {
    const parsed = DiscussionAnchorV1Schema.safeParse(anchor);
    if (!parsed.success || parsed.data.kind !== 'session' || !parsed.data.messageId) return null;
    return { sessionId: parsed.data.sessionId, messageId: parsed.data.messageId };
}

export async function admitDiscussionSecondOpinionSourceInTx(tx: Tx, input: Actor & Readonly<{
    anchor: unknown; destination: ContextDisclosureResource; allowMissingSource?: true;
}>): Promise<DiscussionResult<void>> {
    const source = readQuotedSessionSource(input.anchor);
    return source ? admitQuotedSessionSourceInTx(tx, input, source) : discussionSuccess(undefined);
}

/** Prepare the committed quote once before admitting it to the selected Sessions. */
export async function readReadyDiscussionSecondOpinionSourceInTx(tx: Tx, input: Actor & Readonly<{
    anchor: unknown;
}>): Promise<DiscussionResult<Extract<ContextDisclosureResource, { kind: 'session' }> | null>> {
    const source = readQuotedSessionSource(input.anchor);
    if (!source) return discussionSuccess(null);
    if (!await isQuotedSessionSourceReadyInTx(tx, { ...input, ...source })) return discussionFailure('discussion_content_unavailable');
    return discussionSuccess({ kind: 'session', sessionId: source.sessionId });
}

async function admitQuotedSessionSourceInTx(tx: Tx, input: Actor & Readonly<{
    destination: ContextDisclosureResource; allowMissingSource?: true;
}>, source: Readonly<{ sessionId: string; messageId: string }>): Promise<DiscussionResult<void>> {
    // Retained-resource invitations need no grant to a physically absent source.
    // Read only identity here: absent access/key readiness is NOT source deletion.
    // Fresh quotes and active source disclosure keep the strict default below.
    if (input.allowMissingSource && !await tx.sessionMessage.findFirst({
        where: { sessionId: source.sessionId, id: source.messageId }, select: { id: true },
    })) return discussionSuccess(undefined);
    if (!await isQuotedSessionSourceReadyInTx(tx, { ...input, ...source })) return discussionFailure('discussion_content_unavailable');
    const disclosure = await mayInjectResourceContextInTx(tx, { configuringAccountId: input.actorAccountId,
        authentication: input.authentication, source: { kind: 'session', sessionId: source.sessionId }, destination: input.destination });
    return disclosure.ok ? discussionSuccess(undefined) : discussionFailure('discussion_access_forbidden');
}

/** Prospective grant facts go through the existing resource evaluator before any write. */
export async function admitDiscussionSecondOpinionGrantInTx(tx: Tx, input: Actor & Readonly<{
    discussionId: string; principal: PrincipalRefV1;
}>): Promise<DiscussionResult<void>> {
    const row = await tx.discussion.findUnique({ where: { id: input.discussionId }, select: { anchorV1: true } });
    const source = readQuotedSessionSource(row?.anchorV1);
    if (!source) return discussionSuccess(undefined);
    const current = await discussionGrantStorageAdapter.readAccessFactsInTx(tx, input.discussionId);
    if (!current) return discussionFailure('discussion_not_found');
    const facts: ResourceGrantAccessFacts = { ...current };
    const relation = resourceGrantRelationsSelect();
    const principal = input.principal;
    if (principal.kind === 'account') {
        const account = await tx.account.findUnique({ where: { id: principal.accountId }, select: { status: true } });
        if (!account) return discussionFailure('discussion_subject_not_found');
        facts.accountGrants = [...current.accountGrants, { accountId: principal.accountId, accessLevel: 'view', account }];
    } else if (principal.kind === 'team') {
        const team = await tx.team.findUnique({ where: { id: principal.teamId }, select: relation.grants.select.team.select });
        if (!team) return discussionFailure('discussion_subject_not_found');
        facts.teamGrants = [...current.teamGrants, { accessLevel: 'view', team }];
    } else {
        const teamGroup = await tx.teamGroup.findUnique({ where: { id: principal.groupId }, select: relation.grants.select.teamGroup.select });
        if (!teamGroup) return discussionFailure('discussion_subject_not_found');
        facts.groupGrants = [...current.groupGrants, { accessLevel: 'view', teamGroup }];
    }
    const currentAudience = new Set(resolveResourceGrantAudienceFromFacts(current));
    if (resolveResourceGrantAudienceFromFacts(facts).every(accountId => currentAudience.has(accountId))) return discussionSuccess(undefined);
    return admitQuotedSessionSourceInTx(tx, { ...input, allowMissingSource: true,
        destination: { kind: 'resource', resourceId: input.discussionId, adapter: {
            ...discussionContextStorageAdapter,
            async readAccessFactsBatchInTx(_tx, resourceIds) {
                return new Map(resourceIds.includes(input.discussionId) ? [[input.discussionId, facts]] : []);
            },
            async readAccessFactsInTx(tx, resourceId, actorAccountId) {
                return (await this.readAccessFactsBatchInTx(tx, [resourceId], actorAccountId)).get(resourceId) ?? null;
            },
        } } }, source);
}

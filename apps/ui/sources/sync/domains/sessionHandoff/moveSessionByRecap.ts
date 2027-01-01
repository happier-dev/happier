import { readAgentAccountStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { isSessionStartOutcomeUnknownV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { HandoffWorkspaceOutcomeV1Schema, type HandoffWorkspaceActionV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { resolveSessionHandoffSourceMachine } from '@happier-dev/protocol/sessions/control/handoff/resolveSourceMachine';
import type { SessionHandoffActionResultV1 } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { projectCopiedSessionStart, projectSessionStartRecap, RestrictedSessionStartValuesV1Schema } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { SessionSentSecretsV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionSpawnNewInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { CopiedSessionStart, HandoffRecapReceiver, MovedSessionStart } from '@/sync/api/externalActionAccountTransport';
import type { StartSessionHandoffResult } from '@/sync/ops/sessionHandoffs';
import type { Metadata } from '@happier-dev/session-core/state';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionMachineAccessRemoved } from '@/components/sessions/access/sessionMachineAccessRemoved';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { t } from '@/text';
import { normalizeSessionHandoffMachineId } from './normalizeSessionHandoffMachineId';
import type { Settings } from '@/sync/domains/settings/settings';
import { readSessionAuthoringAdmittedPreset } from '@/sync/domains/sessionAuthoring/deriveSessionAuthoringSnapshot';

type AuthoredStart = ReturnType<typeof import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters').buildSessionSpawnNewInputV2FromAuthoringDraft>;
type HandoffSource = ReturnType<typeof resolveSessionHandoffSourceMachine>;
type MovableSession = Omit<Session, 'presence'> & { presence?: 'online' | number };
const stoppedSourceRecovery = { kind: 'session_handoff_source_stopped' } as const;
/** A start as its first one was made, with what limits the Agent wherever it runs. The computer's own sandbox rule applies there. */
type MovedStart = Readonly<{
    start: AuthoredStart;
    context: Pick<ActionExecutorContext, 'admittedSessionRolesV1' | 'admittedPresetSecretBindingsV1' | 'workspaceWrites'>;
}>;
/** Up to where the copy goes, and the person's message they edit there. It starts empty when that was their first one. */
export type CopiedConversation = Readonly<{ upToSeqInclusive: number; firstPrompt: boolean; draft?: Readonly<{ text: string; sourceMessageId: string }> }>;

function usesMachineTranscript(
    session: Pick<Session, 'currentStorageState'>,
    source: Extract<HandoffSource, { ok: true }>,
): boolean {
    return source.transcriptStorage === 'direct' || session.currentStorageState === 'machine_only';
}

/** Recap uses the hosted transcript when the move cannot exchange the Agent's own conversation. */
export function movesSessionByRecap(input: Readonly<{
    session: Pick<Session, 'encryptionMode' | 'currentStorageState' | 'access' | 'accessLevel'>;
    source: HandoffSource;
    sourceAccessRemoved: boolean;
    sourceRole?: MachineAccessRoleV1;
    targetRole?: MachineAccessRoleV1;
    /** The source or the target is another person's Restricted computer. */
    restricted: boolean;
    copy?: boolean;
}>): boolean {
    if (!input.source.ok || !input.source.sourceMachineId || usesMachineTranscript(input.session, input.source)) return false;
    const canKeepHostedConversation = input.sourceAccessRemoved && isSessionAccessOwner(input.session.access, input.session.accessLevel);
    return input.session.encryptionMode === 'plain'
        ? !input.copy && (input.restricted || input.sourceRole === 'use' || input.targetRole === 'use'
            || Boolean(input.sourceRole && input.targetRole))
        : Boolean(input.copy || input.sourceRole || input.targetRole || canKeepHostedConversation);
}

export function canMoveFilesByRecap(input: Readonly<{
    encryptionMode?: Session['encryptionMode'];
    sourceRole?: MachineAccessRoleV1;
    targetRole?: MachineAccessRoleV1;
    sourceAccessRemoved: boolean;
    restricted: boolean;
    sourceWithoutFolder: boolean;
}>): boolean {
    return input.encryptionMode === 'e2ee' && !input.sourceAccessRemoved && !input.sourceWithoutFolder
        && !input.restricted && ((!input.sourceRole && input.targetRole === 'manage')
            || (input.sourceRole === 'manage' && !input.targetRole));
}

/** The Session as it runs now, for a start on another computer or a copy on the same one: its Agent, model, permissions, accounts and limits. */
async function projectMovedSessionStart(input: Readonly<{
    session: MovableSession; target: Readonly<{ serverId: string; machineId: string }>; directory: string | null; requestId: string;
}>): Promise<MovedStart> {
    const { session, target, directory, requestId } = input;
    const [{ buildNewSessionTempDataFromSessionConfiguration }, drafts] = await Promise.all([
        import('@/components/sessions/authoring/draft/sessionConfigurationSeed'),
        import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters'),
    ]);
    const draft = drafts.buildNewSessionAuthoringDraftFromTempData(buildNewSessionTempDataFromSessionConfiguration({
        session: session as Session, machineId: target.machineId, directoryOverride: directory }));
    const start = drafts.buildSessionSpawnNewInputV2FromAuthoringDraft({
        draft: { ...draft, executionTarget: { kind: 'machine', target } },
        permissionMode: draft.permissionMode ?? 'default', configurationUpdatedAtMs: draft.permissionModeUpdatedAt ?? 0, creationKey: requestId,
    });
    const { allowedTools, unlistedTools, workspaceWrites, approvalProfileId } = session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata.runtime ?? {};
    const metadata = readSessionOwnerMetadataView(session);
    const roles = readSessionRolesV1(metadata);
    const admittedPresetSecretBindingsV1 = readSessionAuthoringAdmittedPreset(metadata);
    return { context: { ...(roles ? { admittedSessionRolesV1: roles } : {}),
        ...(admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1 } : {}),
        ...(workspaceWrites ? { workspaceWrites } : {}) }, start: { ...start, transcriptStorage: 'persisted',
        ...(allowedTools ? { allowedTools } : {}), ...(unlistedTools ? { unlistedTools } : {}),
        // Also a Team's profile: what limits the Agent keeps limiting it.
        ...(approvalProfileId === undefined ? {} : { approvalProfileId }) } };
}

/**
 * Moves a Session by recap to or from another person's computer. The Session stops once nothing on this device refuses
 * the start. A refusal before the destination tries to start, or a missing Agent, restores the stopped source.
 * With `copy` nothing stops: a new Session starts beside this one, where it runs, and goes on from its messages.
 */
export async function moveSessionByRecap(input: Readonly<{
    targetMachineId: string;
    copy?: CopiedConversation;
    targetPath?: string;
    serverId: string;
    requestId: string;
    workspaceAction?: HandoffWorkspaceActionV1;
    runWorkspaceHandoff?(sourceMachineId: string, receive: HandoffRecapReceiver, routeToTarget: boolean): Promise<StartSessionHandoffResult>;
    settings: Pick<Settings, 'sessionReplayMaxSeedChars'>;
    readForeignMachineRole(machineId: string): MachineAccessRoleV1 | undefined;
    isForeignMachineRestricted(machineId: string): boolean;
    opened: Readonly<{ session: MovableSession; machineId: string | null }>;
    readSession(): Promise<Readonly<{ session: MovableSession }>>;
    readDataKey(): Promise<Uint8Array | null>;
    /** Whether that computer answers and has the folder. */
    checkFolder(machineId: string, directory: SessionSpawnNewInputV2['directory']): Promise<ActionExecuteFailure | null>;
    checkAgent(machineId: string, target: NonNullable<AuthoredStart['agentTarget']>): Promise<ActionExecuteFailure | null>;
    stop(): Promise<ActionExecuteFailure | null>;
    /** The destination start’s roster, or null when the destination received no secrets. */
    updateMetadata(update: (metadata: Metadata) => Metadata, sentSecrets?: SessionSentSecretsV1 | null): Promise<void>;
    /** Starts the Session there, and answers once it runs or was refused. */
    startThere(started: MovedStart, from: Readonly<{ movesSession: MovedSessionStart }> | Readonly<{ copiesSession: CopiedSessionStart }>): Promise<Readonly<{ ok: true; sessionId?: string }> | ActionExecuteFailure>;
    readAdmittedStart?(requestId: string): Promise<Readonly<{ ok: true; sessionId: string }> | ActionExecuteFailure | null>;
    resumeHere(session: MovableSession, target: Readonly<{ machineId: string; basePath: string }>): Promise<ActionExecuteFailure | null>;
}>): Promise<Readonly<{ ok: true; result: SessionHandoffActionResultV1; copySessionId?: string }> | ActionExecuteFailure | null> {
    const { targetMachineId, serverId, requestId, copy } = input;
    let { session } = input.opened;
    const metadata = readSessionOwnerMetadataView(session);
    const source = resolveSessionHandoffSourceMachine(metadata, () =>
        input.opened.machineId ?? normalizeSessionHandoffMachineId(metadata?.machineId));
    if (!source.ok) {
        return {
            ok: false,
            errorCode: source.error,
            error: t('session.agentContinuation.handedOver.unavailableSource'),
            details: { reason: source.reason },
            effectAttempted: false,
        };
    }
    const { sourceMachineId } = source;
    if (!sourceMachineId) return null;
    const sourceRole = input.readForeignMachineRole(sourceMachineId);
    const targetRole = input.readForeignMachineRole(targetMachineId);
    const restricted = input.isForeignMachineRestricted(sourceMachineId) || input.isForeignMachineRestricted(targetMachineId);
    if (!copy && sourceMachineId !== targetMachineId && sourceRole && targetRole
        && usesMachineTranscript(session, source)) {
        return failure('handoff_guest_unsupported');
    }
    const sourceAccessRemoved = isSessionMachineAccessRemoved({ session, serverId });
    if (!movesSessionByRecap({ session, source, sourceRole, targetRole, restricted, sourceAccessRemoved, copy: copy !== undefined })) return null;
    if (!copy && sourceMachineId === targetMachineId) return failure('invalid_parameters', 'The Session already runs on this computer.');
    const withFiles = Boolean(input.workspaceAction && input.workspaceAction.kind !== 'none');
    const withoutFolder = readSessionDirectoryKind(metadata) === 'managed';
    const returnsToOwner = Boolean(sourceRole && !targetRole);
    if (withFiles && (!input.runWorkspaceHandoff || (returnsToOwner && input.workspaceAction?.kind !== 'relationship') || !canMoveFilesByRecap({ encryptionMode: session.encryptionMode,
        sourceRole, targetRole, sourceAccessRemoved, restricted, sourceWithoutFolder: withoutFolder }))) {
        return failure('unsupported_action', 'Choose to move the Session without files.');
    }

    let stoppedSource = false;
    const stop = async () => {
        if (session.active === false) return null;
        const refused = await input.stop();
        if (!refused) {
            stoppedSource = true;
            ({ session } = await input.readSession());
        }
        return refused;
    };
    if (!metadata) return failure('content_unavailable');
    const retained = metadata.moveRecapV1;
    const directory = !withoutFolder ? input.targetPath ?? metadata.path
        : copy || targetRole ? null
            : input.targetPath ?? (retained?.machineId === targetMachineId ? retained.path : null);
    if (withoutFolder && !copy && !targetRole && !directory) return failure('target_unavailable');
    // The name and home folder of the computer it left go too: they would still make that computer count as this Session's.
    const place = (current: Metadata, destinationPath = directory): Metadata => ({ ...current, machineId: targetMachineId,
        path: withoutFolder && current.machineId === targetMachineId && current.path ? current.path : destinationPath ?? '',
        ...(current.host === metadata.host ? { host: '' } : {}), ...(current.homeDir === metadata.homeDir ? { homeDir: '' } : {}) });
    const missing = directory && !withFiles ? await input.checkFolder(targetMachineId, { kind: 'path', path: directory }) : null;
    if (missing) return missing;
    const maxSeedChars = input.settings.sessionReplayMaxSeedChars;
    const recapSource = {
        maxSeedChars, sessionRollbackRangesV1: metadata.sessionRollbackRangesV1, forkV1: metadata.forkV1,
    };
    const done = { ok: true as const, result: { handoffId: requestId, workspace: { kind: 'none' as const },
        status: { handoffId: requestId, status: 'completed' as const, phase: 'finalizing' as const, recoveryActions: [] } } };

    if (copy) {
        const { upToSeqInclusive, firstPrompt, draft } = copy;
        const dataKey = firstPrompt ? null : await input.readDataKey();
        if (!firstPrompt && !dataKey) return failure('content_unavailable');
        const moved = await projectMovedSessionStart({ session, target: { serverId, machineId: targetMachineId }, directory, requestId });
        const agent = moved.start.agentTarget?.identity;
        const agentAccountSettings = agent && readAgentAccountStartSettingsV1(
            session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata.work, agent,
        );
        const copiesSession = projectCopiedSessionStart({
            ...recapSource, sessionId: session.id, sourceMetadata: metadata, upToSeqInclusive, requestId, createdAtMs: Date.now(), draft, agentAccountSettings,
            ...(dataKey ? { firstPrompt: false, dataKey } : { firstPrompt: true }),
        });
        const started = await input.startThere(moved, { copiesSession });
        if (!started.ok) return started;
        // Without its id nobody can open the copy, or say that there is none.
        return started.sessionId ? { ...done, copySessionId: started.sessionId } : failure('outcome_unknown');
    }

    const moved = await projectMovedSessionStart({ session, target: { serverId, machineId: targetMachineId }, directory, requestId });
    if (moved.start.agentTarget) {
        const refusal = await input.checkAgent(targetMachineId, moved.start.agentTarget);
        if (refusal) return refusal;
    }
    const recoverRefusedMove = async (refusal: ActionExecuteFailure, restorePlacement?: () => Promise<void>): Promise<ActionExecuteFailure> => {
        if (isUncertainMoveFailure(refusal)) return refusal;
        try {
            await restorePlacement?.();
            if (stoppedSource && (refusal.effectAttempted === false || refusal.errorCode === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING)) {
                const sourceSession = restorePlacement ? (await input.readSession()).session : session;
                if (!await input.resumeHere(sourceSession, { machineId: sourceMachineId, basePath: metadata.path })) return refusal;
            }
        } catch {
            // The original refusal is still the result of the move.
        }
        if (!stoppedSource) return refusal;
        return { ...refusal, details: { ...failureDetails(refusal.details), handoffRecovery: stoppedSourceRecovery } };
    };

    const runWorkspaceCutover = async (leave: () => Promise<number | ActionExecuteFailure>,
        start: (targetPath: string, handoffId: string, authorization: Parameters<HandoffRecapReceiver>[1], leftAtSeq: number) => Promise<Readonly<{ ok: true }> | ActionExecuteFailure>,
    ): Promise<Readonly<{ ok: true; result: SessionHandoffActionResultV1 }> | ActionExecuteFailure> => {
        let leftAtSeq: number | undefined;
        let refusal: { phase: 'leave' | 'start'; result: ActionExecuteFailure } | undefined;
        const reply = (phase: 'leave' | 'start', result: Readonly<{ ok: true }> | ActionExecuteFailure) => {
            if (!result.ok) refusal = { phase, result };
            return recapReply(result);
        };
        let targetStart: Readonly<{ handoffId: string; result: ReturnType<typeof start> }> | undefined;
        const result = await input.runWorkspaceHandoff!(sourceMachineId, async (frame, authorization) => {
            if (frame.phase === 'leave') {
                const left = await leave();
                if (typeof left !== 'number') return reply('leave', left);
                leftAtSeq = left;
                return { ok: true };
            }
            if (leftAtSeq === undefined) return { ok: false, errorCode: 'credential_scope_denied', effectAttempted: false };
            ({ session } = await input.readSession());
            // A reawakened source may have written files after the final copy.
            if (session.active !== false) return reply('start', {
                ok: false, errorCode: 'session_stop_failed', error: 'The Session started on the source again.', effectAttempted: false,
                ...(stoppedSource ? { details: { handoffRecovery: stoppedSourceRecovery } } : {}),
            });
            if ((session.seq ?? 0) > leftAtSeq) {
                const left = await leave();
                if (typeof left !== 'number') return reply('leave', left);
                leftAtSeq = left;
            }
            const result = start(frame.targetPath, frame.handoffId, authorization, leftAtSeq)
                .then(result => {
                    if (!result.ok) refusal = { phase: 'start', result };
                    return result;
                });
            targetStart = { handoffId: frame.handoffId, result };
            return recapReply(await result);
        }, returnsToOwner);
        let outcome = unwrapWorkspaceHandoff(result);
        if (outcome.ok) return outcome;

        if (targetRole && targetStart && isUncertainMoveFailure(outcome)) {
            const workspace = HandoffWorkspaceOutcomeV1Schema.safeParse(failureDetails(outcome.details).handoffWorkspace).data;
            if (workspace && workspace.kind !== 'none') {
                // The coordinator kept the copy. A lost recap reply can precede
                // the admitted destination start's receipt on the App connection.
                const { handoffId, result } = targetStart;
                const settled = await result.catch(() => null);
                if (settled?.ok) return { ok: true, result: { handoffId, workspace,
                    status: { handoffId, status: 'completed', phase: 'finalizing', recoveryActions: [] } } };
                if (settled && !isUncertainMoveFailure(settled)) {
                    outcome = { ...settled, details: { handoffWorkspace: workspace } };
                }
            }
        }

        const appFailure = refusal?.result;
        const { handoffRecovery: appRecovery, ...appDetails } = failureDetails(appFailure?.details);
        const { handoffRecovery: _coordinatorRecovery, ...coordinatorDetails } = failureDetails(outcome.details);
        const matched = appFailure?.errorCode === outcome.errorCode ? appFailure : undefined;
        const { details: _details, ...failure } = { ...outcome, ...matched };
        // Only the App knows whether the source stopped or already resumed.
        const handoffRecovery = isUncertainMoveFailure(outcome) || (appFailure && isUncertainMoveFailure(appFailure))
            ? undefined
            : refusal?.phase === 'start' ? appRecovery : stoppedSource ? stoppedSourceRecovery : undefined;
        const details = { ...coordinatorDetails, ...(matched ? appDetails : {}),
            ...(handoffRecovery === undefined ? {} : { handoffRecovery }) };
        if (Object.keys(details).length) return { ...failure, details };
        if (!matched && outcome.details !== undefined && (outcome.details === null || typeof outcome.details !== 'object')) {
            return { ...failure, details: outcome.details };
        }
        return failure;
    };

    if (targetRole) {
        const plain = session.encryptionMode === 'plain';
        const dataKey = plain ? null : await input.readDataKey();
        if (!plain && !dataKey) return failure('content_unavailable');
        const agent = moved.start.agentTarget?.identity;
        const agentAccountSettings = dataKey && agent && readAgentAccountStartSettingsV1(
            session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata.work, agent,
        );
        const leave = async () => {
            const refused = await stop();
            if (refused) return refused;
            // Its own computer still has the Agent's conversation up to here, and goes on from it when the Session comes back.
            if (!sourceRole) await input.updateMetadata(current => current.path ? { ...current,
                moveRecapV1: { v: 1, machineId: sourceMachineId, path: current.path, seenSeq: session.seq } } : current);
            return session.seq ?? 0;
        };
        const start = async (targetPath: string | null, handoff?: MovedSessionStart['handoff'], leftAtSeq?: number) => {
            let sentSecrets: SessionSentSecretsV1 | undefined;
            const startInput = handoff && targetPath
                ? { ...moved, start: { ...moved.start, directory: { kind: 'path' as const, path: targetPath } } } : moved;
            const current = readSessionOwnerMetadataView(session);
            const { data: tellLeadWhenQuietAfterMs } = RestrictedSessionStartValuesV1Schema.shape.tellLeadWhenQuietAfterMs
                .safeParse(current?.tellLeadWhenQuietAfterMs);
            const recap = projectSessionStartRecap({ maxSeedChars,
                sessionRollbackRangesV1: current?.sessionRollbackRangesV1, forkV1: current?.forkV1 });
            let started = await input.startThere(startInput, { movesSession: {
                sessionId: session.id, sourceMachineId, dataKey, recap,
                ...(agentAccountSettings ? { agentAccountSettings } : {}),
                ...(tellLeadWhenQuietAfterMs === undefined ? {} : { tellLeadWhenQuietAfterMs }),
                onSecretsSent: secrets => { sentSecrets = secrets; },
                leave: leftAtSeq === undefined ? leave : async () => leftAtSeq,
                ...(handoff ? { handoff } : {}),
            } }).catch(error => {
                const refusal = parseActionExecuteFailure(error);
                if (!handoff || !refusal || !isUncertainMoveFailure(refusal)) throw error;
                return refusal;
            });
            if (!started.ok && isUncertainMoveFailure(started) && handoff && input.readAdmittedStart) {
                const recorded = await input.readAdmittedStart(handoff.authorization.binding.requestId).catch(() => null);
                if (recorded && (recorded.ok ? recorded.sessionId === session.id : !isUncertainMoveFailure(recorded))) {
                    started = recorded;
                }
            }
            if (!started.ok) return await recoverRefusedMove(started);
            await input.updateMetadata(current => place(current, targetPath), sentSecrets ?? null);
            return started;
        };
        if (withFiles && input.runWorkspaceHandoff) {
            return runWorkspaceCutover(leave, (targetPath, handoffId, authorization, leftAtSeq) =>
                start(targetPath, { authorization, handoffId }, leftAtSeq));
        }
        const started = await start(directory);
        if (!started.ok) return started;
    } else {
        const sentSecrets = session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata.sentSecrets ?? null;
        const resume = async (targetPath: string | null) => {
            await input.updateMetadata(current => {
                const next = place(current, targetPath);
                const kept = current.moveRecapV1;
                return { ...next, moveRecapV1: kept?.machineId === targetMachineId && kept.path === next.path ? kept
                    : { v: 1, machineId: targetMachineId, path: next.path } };
            }, null);
            ({ session } = await input.readSession());
            const notStarted = await input.resumeHere(session, { machineId: targetMachineId, basePath: readSessionOwnerMetadataView(session)?.path ?? '' });
            return notStarted ? await recoverRefusedMove(notStarted, () => input.updateMetadata(current => ({
                ...current, machineId: sourceMachineId, path: metadata.path, host: metadata.host, homeDir: metadata.homeDir,
                moveRecapV1: metadata.moveRecapV1,
            }), sentSecrets)) : { ok: true as const };
        };
        if (withFiles) {
            return runWorkspaceCutover(async () => (await stop()) ?? (session.seq ?? 0), resume);
        }
        const refused = await stop();
        if (refused) return refused;
        const started = await resume(directory);
        if (!started.ok) return started;
    }
    return done;
}

function failureDetails(details: unknown): Record<string, unknown> {
    return typeof details === 'object' && details !== null ? details as Record<string, unknown> : {};
}

function isUncertainMoveFailure(failure: ActionExecuteFailure): boolean {
    return failure.effectAttempted !== false && (isSessionStartOutcomeUnknownV1(failure.errorCode)
        || failure.errorCode === SPAWN_SESSION_ERROR_CODES.CANCELLED);
}

function recapReply(outcome: Readonly<{ ok: true }> | ActionExecuteFailure) {
    return outcome.ok ? { ok: true as const }
        : { ok: false as const, errorCode: outcome.errorCode,
            ...(outcome.effectAttempted === undefined ? {} : { effectAttempted: outcome.effectAttempted }) };
}

function unwrapWorkspaceHandoff(result: StartSessionHandoffResult): Readonly<{ ok: true; result: SessionHandoffActionResultV1 }> | ActionExecuteFailure {
    if (!result.ok) {
        const { errorMessage, ...refusal } = result;
        return { ...refusal, error: errorMessage };
    }
    return 'handoffId' in result.result ? { ok: true, result: result.result } : failure('outcome_unknown');
}

function failure(errorCode: string, error = errorCode): ActionExecuteFailure {
    return { ok: false, errorCode, error };
}

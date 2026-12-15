import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';

import { classifyMachineAvailabilityState, readMachineOnlineAvailabilityDiagnostic } from "@/app/machines/machineStateGuards";
import { resolveSessionAccessForOperation, type SessionAccessOperationInput } from "@/app/session/access/sessionAccess";
import { markSessionProjectionRecipientsChanged } from "@/app/session/changeTracking/markSessionProjectionRecipientsChanged";
import { prepareSessionAccountCursorLocks } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { clearSessionRuntimeActivityProjectionInTx } from "@/app/session/sessionWriteService";
import { readRetainedCommittedSessionInputMachineTarget } from "@/app/session/messages/sessionInputAdmission";
import { transitionSessionArchiveStateInTx } from "@/app/session/archive/transitionSessionArchiveStateInTx";
import { prepareSessionLifecyclePoolSelections, type SessionLifecyclePoolTransport } from '@/app/automations/automationSessionLifecycleAdmission';
import { isAutomationOriginRunPublisherTx } from "@/app/automations/automationTriggerCauseChain";
import { inTx, type Tx } from "@/storage/inTx";
import { db } from "@/storage/db";
import { didSessionActivityBadgeSignalChange } from "@/app/activity/accountActivityBadge";
import { SESSION_TRANSCRIPT_PUBLICATION_SELECT } from "@/app/session/sessionTranscriptPublicationPolicy";
import { publishSessionArchiveTransition } from "@/app/session/archive/publishSessionArchiveTransition";
import { resolveSessionAccountChangePublications } from "@/app/session/changeTracking/markAccountChangesForSessionAccounts";
import { parseStoredPrimaryTurnStatus } from "@/app/session/readCursor/manualUnreadBoundary";
import { log } from "@/utils/logging/log";

export async function resolveSessionArchiveAccessRefusal(
    input: Omit<SessionAccessOperationInput, "capability">,
    reader: Tx = db,
) {
    const admission = await resolveSessionAccessForOperation(reader, { ...input, capability: "archiveSession" });
    if (admission.status === "authentication_required") return "team_authentication_required" as const;
    if (admission.status === "team_seat_required") return admission.status;
    if (admission.status === "authentication_unavailable") return "team_authentication_unavailable" as const;
    if (admission.status !== "allowed") return "forbidden" as const;
    return null;
}

/** Commits an admitted archive and publishes the change without holding its receipt for delivery. */
export async function archiveAdmittedSession(input: Readonly<{
    accountId: string;
    sessionId: string;
    transport: SessionLifecyclePoolTransport;
    origin?: Readonly<{ runId: string; machineId: string }>;
}>) {
    const { accountId, sessionId, transport, origin } = input;
    const presetPoolSelections = await prepareSessionLifecyclePoolSelections({
        sessionId, event: 'sessionArchived',
        transport,
    });
    const res = await inTx(async (tx) => {
        if (origin && !await isAutomationOriginRunPublisherTx(tx, {
            accountId, machineId: origin.machineId, runId: origin.runId,
        })) return { ok: false as const, error: "unavailable" as const };
        const session = await tx.session.findUnique({
            where: { id: sessionId },
            select: withSessionContentSelect({
                id: true,
                runtimeMachineTarget: true,
                ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
                pendingCount: true,
                pendingBlockedCount: true,
                pendingPermissionRequestCount: true,
                pendingUserActionRequestCount: true,
                active: true,
                archivedAt: true,
            }),
        }).then(decodeSessionStoredContent);
        if (!session) {
            return { ok: false as const, error: "not-found" as const };
        }
        // Presence can lag either way when the daemon goes offline. A committed Machine
        // placement lets us record Archive while leaving physical Stop to re-adoption.
        const target = readRetainedCommittedSessionInputMachineTarget(session);
        const machine = target ? await tx.machine.findFirst({
            where: { id: target.machineId, installationId: target.installationId },
            select: { active: true, revokedAt: true, replacedByMachineId: true },
        }) : null;
        const stopOutcome = machine && classifyMachineAvailabilityState(machine) === "available"
            && readMachineOnlineAvailabilityDiagnostic(machine, true)
            ? { status: "physical_stop_unconfirmed", reason: "target_daemon_unavailable" } as const
            : undefined;
        if (session.active && !stopOutcome) {
            return { ok: false as const, error: "session-active" as const };
        }

        const updated = await transitionSessionArchiveStateInTx({
            tx,
            sessionId,
            wasArchived: session.archivedAt !== null,
            archivedAt: new Date(),
            presetPoolSelections,
            ...(origin ? { originRunId: origin.runId } : {}),
        });
        if (!updated.didWrite) {
            return { ok: true as const, didWrite: false as const, archivedAt: updated.session.archivedAt!.getTime(), stopOutcome };
        }
        const runtimeActivityClear = await clearSessionRuntimeActivityProjectionInTx({ tx, sessionId });

        const archivedAt = updated.session.archivedAt?.getTime();
        if (!archivedAt) {
            return { ok: false as const, error: "not-found" as const };
        }
        const recipientCursors = await markSessionProjectionRecipientsChanged({
            tx,
            sessionId,
            hint: { archivedAt },
        });
        return {
            ok: true as const,
            didWrite: true as const,
            archivedAt,
            stopOutcome,
            projection: {
                archivedAt,
                latestTurnId: updated.session.latestTurnId,
                latestTurnStatus: parseStoredPrimaryTurnStatus(updated.session.latestTurnStatus),
                latestTurnStatusObservedAt: updated.session.latestTurnStatusObservedAt === null
                    ? null : Number(updated.session.latestTurnStatusObservedAt),
                ...(runtimeActivityClear.didWrite ? runtimeActivityClear.projection : {}),
            },
            recipientCursors,
            badgeAttentionChanged: didSessionActivityBadgeSignalChange(session, {
                ...session,
                archivedAt: new Date(archivedAt),
            }),
        };
    }, {
        transactionClass: "session-archive",
        prepare: () => prepareSessionAccountCursorLocks([sessionId], [accountId], { includeLifecyclePublications: true }),
    });
    if (!res.ok) return res;
    const receipt = { ok: true as const, archivedAt: res.archivedAt, stopOutcome: res.stopOutcome };
    if (!res.didWrite) return { ...receipt, publication: undefined };

    log({ module: "session-archive", sessionId, operation: "archive", phase: "committed" }, "Session archive transition committed");
    log({ module: "session-archive", sessionId, operation: "archive", phase: "publication_started" }, "Publishing Session archive transition");
    const publication = publishSessionArchiveTransition({
        sessionId,
        projection: res.projection,
        recipientCursors: resolveSessionAccountChangePublications(res.recipientCursors),
        badgeAttentionChanged: res.badgeAttentionChanged,
    }).then(() => {
        log({ module: "session-archive", sessionId, operation: "archive", phase: "publication_completed" }, "Published Session archive transition");
    }, () => {
        log({ module: "session-archive", level: "warn", sessionId, operation: "archive", phase: "publication_failed" }, "Failed to publish committed Session archive transition");
    });
    return { ...receipt, publication };
}

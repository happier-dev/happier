import { encodeStoredText } from '@/storage/storedContent';
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { workerLeaseActiveWhere, workerLeaseExpiredWhere } from "@/app/workers/workerLeaseContract";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { publishManagedRunWakeInTx } from '@/app/machines/managed/managedWake';
import { publishQueuedAutomationRuleMachineWakesInTx } from '@/app/workflows/workflowRunMachineRouting';
import { invalidateSessionReviewProjectionForRunInTx } from './sessionReviewProjectionInvalidation';
import { AutomationRunResultStoredV1Schema, validateAutomationReplyHandoffStoredEnvelopeOuterForModeV1, type AutomationRunResultStoredV1 } from '@happier-dev/protocol/automations/event';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { isAutomationComposerPurposeV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { deleteAutomationTx } from './automationCrudService';
import { parseAutomationRunExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { type AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { type ExecutionRunWaitResult } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { type SessionServerStartDispatchResultV1 } from '@happier-dev/protocol/sessions/creation/sessionServerStartV1';
import {
    acquireAccountEncryptionTransitionFenceInTx,
    type AccountEncryptionTransitionFenceResult,
} from "@/app/encryption/accountEncryptionTransition";
import { AccountScopedWritePolicyChangedError, readAccountScopedWritePolicyRejectionInTx } from "@/app/encryption/accountScopedWritePolicy";
import { acquireWorkflowPublicationLocksInTx, acquireWorkflowRunOwnerPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { readMachineAvailabilityStateInTx } from "@/app/machines/machineStateGuards";
import { prepareWorkflowRunLifecyclePoolSelections } from './automationRunLifecycleAdmission';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { cancelWorkflowRunTx, WorkflowRunServiceError } from "@/app/workflows/workflowRunService";

import { emitAutomationRunTransition, markAutomationRunSummaryChangedTx } from "./automationChangePublisher";
import { matchesAutomationAccountContentIdentityAtFence } from "./automationAccountCurrentness";
import type { Prisma } from "@prisma/client";
import { automationRunItemSelect, standaloneWorkflowSpendingCauseWhere } from "./automationPersistenceSelect";
import {
    decodeAutomationRunCause,
    projectAutomationOriginRun,
    retainedV2OriginKindForRun,
} from "./automationRunCauseCodec";
import { applyAutomationRunTerminalEffectsTx, failAutomationRunWithoutContentInTx } from "./automationRunSucceeded";
import { cancelCloudAutomationRunInTx } from './automationCloudClaimService';
import { AutomationStoredContentReadError, validateAutomationRunFailureDetailEnvelopeOuterForMode } from "./automationStoredContentRead";
import { deriveStrictNewSessionCreationTag, findStrictNewSessionByRunCreationTagTx } from "./automationRunSessionTarget";
import { type AutomationRunItem } from "./automationTypes";
import { AutomationValidationError } from "./automationValidation";
import { updateAutomationSchedulePauseTx } from "./automationRunQueueService";
import { isCanonicalScheduleKind } from "./automationSchedulingService";
import { markSharedWorkflowTriggerSummaryChangedInTx } from "./automationSharedWorkflowSummaries";

function isConversationRun(run: AutomationRunItem): boolean {
    return decodeAutomationRunCause(run).kind === "conversation";
}

type AutomationRunStartResult = Readonly<{
    run: AutomationRunItem;
    /** Mode/key identity admitted at start; Account publication is not revocation. */
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
}>;

export type AutomationExecutionDispatchOutcome =
    | Readonly<{ kind: "noRunCreated"; errorCode: string }>
    | Readonly<{ kind: "outcomeUnknown"; errorCode: string }>
    | Readonly<{
        kind: "started";
        runId: string;
        callId: string;
        sidechainId: string;
        wait?: ExecutionRunWaitResult;
    }>;

/**
 * The per-transition Run audit trail. `AutomationRun` keeps only the current
 * terminal fact — one state, one errorCode — so the ordered transition history
 * (which attempt started, which dispatch retry was scheduled, and why a Run
 * became uncertain rather than cancelled) exists only here.
 *
 * Its readers are the authenticated Run detail — `automationRunDetailSelect`
 * plus `toAutomationRunV3DetailApiDto`, which project a bounded newest-first
 * tail by named payload keys only — and the operator, through the published
 * `automationRunEvents` retention domain that decides how long this history is
 * kept. A new payload key is not user-facing until that projection names it.
 */
async function appendRunEventTx(params: {
    tx: any;
    runId: string;
    type: string;
    payload?: Record<string, unknown>;
    now: Date;
}): Promise<void> {
    await params.tx.automationRunEvent.create({
        data: {
            runId: params.runId,
            ts: params.now,
            type: params.type,
            payload: params.payload ?? null,
        },
    });
}

async function fetchRunForAccount(params: {
    tx: any;
    accountId: string;
    runId: string;
}) {
    const row = await params.tx.automationRun.findFirst({
        where: {
            id: params.runId,
            accountId: params.accountId,
            originKind: "automation",
            automationId: { not: null },
            causeKind: { not: null },
        },
        select: automationRunItemSelect,
    });
    return row ? projectAutomationOriginRun(row) : null;
}

async function markRunAutomationChanged(params: { tx: Tx; accountId: string; run: AutomationRunItem }) {
    await invalidateSessionReviewProjectionForRunInTx(params.tx, params.run);
    return await markAutomationRunSummaryChangedTx(params.tx, {
        accountId: params.accountId,
        automationId: params.run.automationId,
        runId: params.run.id,
    });
}

async function resolveProducedSessionIdTx(params: {
    tx: any;
    accountId: string;
    producedSessionId: string | null | undefined;
}): Promise<string | null> {
    const candidate = typeof params.producedSessionId === "string" ? params.producedSessionId.trim() : "";
    if (!candidate) return null;

    const session = await params.tx.session.findFirst({
        where: {
            id: candidate,
            accountId: params.accountId,
        },
        select: { id: true },
    });
    return session ? session.id : null;
}

async function resolveStrictNewSessionProducedSessionIdTx(params: {
    tx: any;
    accountId: string;
    originKind: string;
    automationId: string | null;
    runId: string;
    executionInputEnvelope: string | null;
    producedSessionId: string | null | undefined;
}): Promise<string | null> {
    const candidate = typeof params.producedSessionId === "string" ? params.producedSessionId.trim() : "";
    if (!candidate) return null;
    const session = await findStrictNewSessionByRunCreationTagTx(params);
    return session?.id === candidate ? session.id : null;
}

async function resolveProducedSessionIdForRunTx(params: {
    tx: any;
    accountId: string;
    originKind: string;
    automationId: string | null;
    runId: string;
    executionInputEnvelope: string | null;
    producedSessionId: string | null | undefined;
}): Promise<string | null> {
    if (params.originKind !== "automation" || params.automationId === null) return null;
    const recipe = parseAutomationRunExecutionRecipeV1(params.executionInputEnvelope);
    return recipe.kind === "available" && recipe.recipe.target.kind === "newSession"
        ? await resolveStrictNewSessionProducedSessionIdTx(params)
        : await resolveProducedSessionIdTx(params);
}

/**
 * Retains the exact Session produced by the Session-owned cross-machine start
 * before its source daemon receives the outer Socket acknowledgement. This
 * is intentionally nonterminal: the incumbent worker still owns success,
 * failure, cancellation, Account currentness, and all lifecycle events.
 */
export async function retainAutomationRunProducedSession(params: {
    accountId: string;
    machineId: string;
    runId: string;
    attempt: number;
    result: SessionServerStartDispatchResultV1;
}): Promise<AutomationRunItem | null> {
    const result = params.result;
    if (result.type !== "success") return null;

    return await inTx(async (tx) => {
        await acquireWorkflowRunOwnerPublicationLocksInTx(tx, { accountId: params.accountId, runId: params.runId });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (accountFence.status !== "ready") return null;

        const runRow = await tx.automationRun.findFirst({
            where: {
                id: params.runId,
                accountId: params.accountId,
                claimedByMachineId: params.machineId,
                attempt: params.attempt,
                workflowCustodyState: null,
                // Cancellation of a running Run settles outcome-uncertain, so
                // a Session the target committed around that cancellation
                // retains its exact canonical identity in that terminal state
                // too.
                state: { in: ["running", "cancelled", "outcome_uncertain"] },
            },
            select: automationRunItemSelect,
        });
        const run = runRow ? projectAutomationOriginRun(runRow) : null;
        if (!run) return null;

        const session = await findStrictNewSessionByRunCreationTagTx({
            tx,
            accountId: params.accountId,
            originKind: run.originKind,
            automationId: run.automationId,
            runId: params.runId,
            executionInputEnvelope: run.executionInputEnvelope,
        });
        if (!session) return null;
        if (result.sessionId !== session.id) {
            return null;
        }

        if (run.producedSessionId !== null) {
            return run.producedSessionId === session.id ? run : null;
        }

        const now = new Date();
        const retained = await tx.automationRun.updateMany({
            where: {
                id: params.runId,
                accountId: params.accountId,
                claimedByMachineId: params.machineId,
                attempt: params.attempt,
                state: run.state,
                revision: run.revision,
                executionInputEnvelope: run.executionInputEnvelope,
                workflowCustodyState: null,
                producedSessionId: null,
            },
            data: {
                producedSessionId: session.id,
                revision: { increment: 1 },
                updatedAt: now,
            },
        });
        if (retained.count !== 1) return null;

        return {
            ...run,
            producedSessionId: session.id,
            revision: run.revision + 1,
            updatedAt: now,
        };
    }, { transactionClass: "automation-run-produced-session-retain" });
}

/**
 * Retains a Workflow Run's child Session at the Session birth owner. Workflow
 * startup creates the child through the local Session constructor and therefore
 * does not pass through the Socket start ingress, where the Automation-shaped
 * retention callback normally runs. The caller supplies the row it just inserted
 * in this transaction, with its Workflow origin taken from that row.
 */
export async function retainWorkflowRunProducedSessionInTx(params: {
    tx: Tx;
    child: Readonly<{ id: string; accountId: string; originKind: "run_step"; originRunId: string }>;
}): Promise<boolean> {
    const { id: sessionId, accountId, originRunId: runId } = params.child;
    await acquireWorkflowPublicationLocksInTx(params.tx, {
        accountId,
        runIds: [runId],
    });
    if (getDbProviderFromEnv(process.env, "postgres") !== "sqlite") {
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
            params.tx,
            accountId,
            "content",
        );
        if (accountFence.status !== "ready") return false;
    }

    const run = await params.tx.automationRun.findFirst({
        where: {
            id: runId,
            accountId,
            workflowAcceptedSnapshotEnvelope: { not: null },
            workflowCustodyState: "pending",
            claimedByMachineId: { not: null },
            state: { in: ["running", "cancelled", "outcome_uncertain"] },
        },
        select: {
            state: true,
            revision: true,
            producedSessionId: true,
            workflowCustodyState: true,
        },
    });
    if (!run) return false;

    if (run.producedSessionId !== null) return run.producedSessionId === sessionId;

    const retained = await params.tx.automationRun.updateMany({
        where: {
            id: runId,
            accountId,
            state: run.state,
            revision: run.revision,
            workflowCustodyState: run.workflowCustodyState,
            producedSessionId: null,
        },
        data: {
            producedSessionId: sessionId,
            revision: { increment: 1 },
            updatedAt: new Date(),
        },
    });
    return retained.count === 1;
}


type ParsedAutomationRunResultEnvelope = Readonly<{
    raw: string;
    envelope: AutomationRunResultStoredV1;
}>;

function parseAutomationRunResultEnvelope(
    raw: string | null | undefined,
): ParsedAutomationRunResultEnvelope | null {
    if (raw === null || raw === undefined) {
        return null;
    }
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new AutomationValidationError("Automation Run result envelope is invalid");
    }
    const parsed = AutomationRunResultStoredV1Schema.safeParse(value);
    if (
        !parsed.success
        || parsed.data.t === "legacySummaryCiphertext"
    ) {
        throw new AutomationValidationError("Automation Run result envelope is invalid");
    }
    return { raw, envelope: parsed.data };
}

function hasExactPlainRunResultCorrespondence(params: Readonly<{
    envelope: AutomationRunResultStoredV1;
    accountId: string;
    automationId: string;
    runId: string;
    handoffId: string | null;
}>): boolean {
    if (params.envelope.t !== "plain") return true;
    const correspondence = params.envelope.v.correspondence;
    return correspondence.accountId === params.accountId
        && correspondence.automationId === params.automationId
        && correspondence.runId === params.runId
        && (params.handoffId === null
            ? !("handoffId" in correspondence)
            : (
                "handoffId" in correspondence
                && correspondence.handoffId === params.handoffId
            ));
}

async function settleSucceededAutomationRun(params: {
    accountId: string;
    runId: string;
    machineId: string;
    attempt?: number;
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1;
    producedSessionId?: string | null;
    resultEnvelope?: string | null;

}): Promise<AutomationRunItem | null> {
    const parsedResultEnvelope = parseAutomationRunResultEnvelope(
        params.resultEnvelope,
    );
    return await inTx(async (tx) => {
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId: params.accountId,
            runIds: [params.runId],
            includeScheduledComposerCompletion: true,
            includeWatchers: "if_schedule_cause",
            includeFollowDestinations: false,
            includeManagedWakes: false,
            includeLegacyPendingInputSessions: false,
            includeWorkflowRunRecipients: false,
        });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (accountFence.status !== "ready") return null;

        const now = new Date();
        const resultEnvelope = parsedResultEnvelope?.raw ?? null;
        const storedResult = encodeStoredText(resultEnvelope);
        const preflightRow = await tx.automationRun.findFirst({
            where: {
                id: params.runId,
                accountId: params.accountId,
                originKind: "automation",
                automationId: { not: null },
                causeKind: { not: null },
                workflowCustodyState: null,
                claimedByMachineId: params.machineId,
                ...(params.attempt === undefined ? {} : { attempt: params.attempt }),
                // A current success reports an effect the server authorized at
                // the start CAS, so it can only settle a Run that is running.
                state: "running",
                // A permitted dispatch is settled only by the execution
                // dispatch owner; a generic success claim cannot know the
                // external outcome it would be asserting. Retained rows that
                // predate dispatch-state initialization hold NULL and are the
                // same "never dispatched" fact as `notStarted`, so they are
                // matched explicitly rather than left to provider NULL
                // comparison semantics.
                OR: [
                    { executionDispatchState: null },
                    { executionDispatchState: { not: "dispatchPermitted" } },
                ],
                leaseExpiresAt: workerLeaseActiveWhere(now),
            },
            select: {
                ...automationRunItemSelect,
                automation: { select: { maxConcurrentRuns: true, workflowDefinitionId: true } },
            },
        });
        const preflight = preflightRow ? projectAutomationOriginRun(preflightRow) : null;
        if (!preflight) return null;
        const automationMaxConcurrentRuns = preflightRow && 'automation' in preflightRow && preflightRow.automation !== undefined
            ? (preflightRow.automation?.maxConcurrentRuns ?? null)
            : undefined;
        // The candidate is loaded under the exact Run authority first, then the
        // witness is judged by the Run's state. A `running` success reports an
        // external effect that already happened: for a strict new-Session
        // target the canonical Session creation it reports is itself an
        // Account write that advanced `Account.seq` past S, as does any
        // unrelated Account mutation, so that post-effect report compares
        // Account encryption identity instead of the stale sequence.
        if (
            params.accountCurrentness
            && !matchesAutomationAccountContentIdentityAtFence(accountFence, params.accountCurrentness)
        ) return null;
        const strictNewSession = deriveStrictNewSessionCreationTag({
            originKind: preflight.originKind,
            automationId: preflight.automationId,
            runId: params.runId,
            executionInputEnvelope: preflight.executionInputEnvelope,
        }) !== null;
        const producedSessionId = await resolveProducedSessionIdForRunTx({
            tx,
            accountId: params.accountId,
            originKind: preflight.originKind,
            automationId: preflight.automationId,
            runId: params.runId,
            executionInputEnvelope: preflight.executionInputEnvelope,
            producedSessionId: strictNewSession
                ? preflight.producedSessionId ?? params.producedSessionId
                : params.producedSessionId,
        });
        // Strict new-Session success cannot discard an already retained
        // canonical Session or settle without one. A concurrent retention wins
        // the CAS below and the worker may retry settlement against that fact.
        if (strictNewSession && producedSessionId === null) return null;


        const isConversation = isConversationRun(preflight);
        const isConversationHandoff = isConversation
            && preflight.replyHandoffState === "awaitingResult";
        if (
            isConversation
            && (
                isConversationHandoff
                    ? (
                        resultEnvelope === null
                        || typeof preflight.replyContextEnvelope !== "string"
                        || typeof preflight.replyHandoffActionPluginId !== "string"
                        || typeof preflight.replyHandoffActionLocalId !== "string"
                        || typeof preflight.replyHandoffTargetMachineId !== "string"
                        || typeof preflight.replyHandoffTargetMachineInstallationId !== "string"
                        || typeof preflight.replyHandoffTargetMaterializationId !== "string"
                        || typeof preflight.replyHandoffId !== "string"
                    )
                    : (
                        preflight.replyHandoffState !== "none"
                        || preflight.replyContextEnvelope !== null
                        || preflight.replyHandoffActionPluginId !== null
                        || preflight.replyHandoffActionLocalId !== null
                        || preflight.replyHandoffTargetMachineId !== null
                        || preflight.replyHandoffTargetMachineInstallationId !== null
                        || preflight.replyHandoffTargetMaterializationId !== null
                        || preflight.replyHandoffId !== null
                    )
            )
        ) {
            return null;
        }
        let resultEnvelopeAccountSeq: number | undefined;
        if (
            parsedResultEnvelope !== null
            && parsedResultEnvelope.envelope.t !== "legacySummaryCiphertext"
        ) {
            const outer = validateAutomationReplyHandoffStoredEnvelopeOuterForModeV1({
                content: "result",
                mode: accountFence.account.currentness.encryptionMode,
                envelope: parsedResultEnvelope.envelope,
            });
            if (outer.kind !== "available") return null;
            if (isConversation) {
                const handoffId = isConversationHandoff
                    ? preflight.replyHandoffId
                    : null;
                if (
                    (isConversationHandoff && typeof handoffId !== "string")
                    || !hasExactPlainRunResultCorrespondence({
                        envelope: parsedResultEnvelope.envelope,
                        accountId: params.accountId,
                        automationId: preflight.automationId,
                        runId: params.runId,
                        handoffId,
                    })
                ) {
                    return null;
                }
            }
            if (outer.envelope.t === "encrypted") {
                const refusal = await readAccountScopedWritePolicyRejectionInTx(tx, params.accountId, accountFence, {
                    kind: "automation_run_result", ciphertext: outer.envelope.c,
                });
                if (refusal) throw new AccountScopedWritePolicyChangedError(refusal.currentness);
            }
            resultEnvelopeAccountSeq = accountFence.account.version;
        }
        const updated = await tx.automationRun.updateMany({
            where: {
                id: params.runId,
                accountId: params.accountId,
                claimedByMachineId: params.machineId,
                attempt: preflight.attempt,
                state: preflight.state,
                revision: preflight.revision,
                workflowCustodyState: null,
                ...(strictNewSession
                    ? { producedSessionId: preflight.producedSessionId }
                    : {}),
                leaseExpiresAt: workerLeaseActiveWhere(now),
                ...(isConversation
                    ? {
                        causeKind: "conversation",
                        replyHandoffState: isConversationHandoff
                            ? "awaitingResult"
                            : "none",
                    }
                    : { causeKind: { not: "conversation" } }),
                ...(resultEnvelopeAccountSeq === undefined
                    ? {}
                    : { account: { is: { seq: resultEnvelopeAccountSeq } } }),
            },
            data: {
                state: "succeeded",
                finishedAt: now,
                resultEnvelope: storedResult.value,
                resultEnvelopeBytes: storedResult.bytes,
                // New/current settlement has one result-envelope owner. The
                // predecessor column remains read-only until its floor retires.
                summaryCiphertext: null,
                producedSessionId,
                errorCode: null,
                errorMessage: null,
                revision: { increment: 1 },
                updatedAt: now,
            },
        });
        if (updated.count !== 1) {
            return null;
        }

        const run: AutomationRunItem = {
            ...preflight,
            state: "succeeded",
            finishedAt: now,
            resultEnvelope,
            summaryCiphertext: null,
            producedSessionId,
            errorCode: null,
            errorMessage: null,
            revision: preflight.revision + 1,
            updatedAt: now,
        };
        const settled = await applyAutomationRunTerminalEffectsTx({
            tx,
            state: "succeeded",
            prepareWorkflowReplyHandoff: true,
            accountId: params.accountId,
            runId: run.id,
            previousState: preflight.state,
            now,
            eventPayload: {
                machineId: params.machineId,
                producedSessionId: producedSessionId ?? null,
            },
            prefetchedRun: run,
            ...(automationMaxConcurrentRuns !== undefined ? { automationMaxConcurrentRuns } : {}),
        });
        if (settled && preflight.causeTriggerKind === 'schedule'
            && isAutomationComposerPurposeV1(preflightRow?.automation?.workflowDefinitionId)) {
            await deleteAutomationTx(tx, { accountId: params.accountId, automationId: preflight.automationId });
        }
        return settled;
    }, { transactionClass: "automation-run-succeed" });
}

async function startAutomationRunInternal(params: {
    accountId: string;
    runId: string;
    machineId: string;
    attempt?: number;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;

}): Promise<AutomationRunStartResult | null> {
    return await inTx(async (tx) => {
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId: params.accountId,
            runIds: [params.runId],
            includeWatchers: false,
            includeFollowDestinations: false,
            includeManagedWakes: false,
            includeLegacyPendingInputSessions: false,
            includeWorkflowRunRecipients: false,
        });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (accountFence.status !== "ready") return null;

        if (await readMachineAvailabilityStateInTx({
            tx, accountId: params.accountId, machineId: params.machineId,
        }) !== "available") return null;

        if (!matchesAutomationAccountContentIdentityAtFence(accountFence, params.accountCurrentness)) {
            return null;
        }
        const now = new Date();
        const candidateRow = await tx.automationRun.findFirst({
            where: {
                id: params.runId,
                accountId: params.accountId,
                originKind: "automation",
                automationId: { not: null },
                causeKind: { not: null },
                workflowCustodyState: null,
                claimedByMachineId: params.machineId,
                ...(params.attempt === undefined ? {} : { attempt: params.attempt }),
                state: "claimed",
                leaseExpiresAt: workerLeaseActiveWhere(now),
            },
            select: automationRunItemSelect,
        });
        const candidate = candidateRow ? projectAutomationOriginRun(candidateRow) : null;
        if (!candidate) return null;

        const updated = await tx.automationRun.updateMany({
            where: {
                id: params.runId,
                accountId: params.accountId,
                revision: candidate.revision,
                claimedByMachineId: params.machineId,
                attempt: candidate.attempt,
                state: "claimed",
                leaseExpiresAt: workerLeaseActiveWhere(now),
                executionInputEnvelope: candidate.executionInputEnvelope,
                workflowCustodyState: null,
            },
            data: {
                state: "running",
                startedAt: now,
                revision: { increment: 1 },
                updatedAt: now,
            },
        });
        if (updated.count !== 1) {
            return null;
        }

        const run: AutomationRunItem = {
            ...candidate,
            state: "running",
            startedAt: now,
            revision: candidate.revision + 1,
            updatedAt: now,
        };
        await appendRunEventTx({
            tx,
            runId: run.id,
            type: "run_started",
            now,
            payload: { machineId: params.machineId },
        });

        const cursor = await markRunAutomationChanged({ tx, accountId: params.accountId, run });
        afterTx(tx, () => {
            emitAutomationRunTransition({
                accountId: params.accountId,
                run: run as AutomationRunItem,
                previousState: "claimed",
                cursor: cursor.resolveCursor(),
            });
        });

        return { run: run as AutomationRunItem, accountCurrentness: params.accountCurrentness };
    }, { transactionClass: "automation-run-start" });
}

export async function startAutomationRun(params: {
    accountId: string;
    runId: string;
    machineId: string;
    attempt: number;
    /** Content identity returned by a successful claim. */
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
}): Promise<AutomationRunStartResult | null> {
    return await startAutomationRunInternal(params);
}


function normalizeExecutionDispatchErrorCode(value: string): string {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 128) : "execution_run_outcome_unknown";
}

function resolveStartedExecutionDispatchSettlement(
    outcome: Extract<AutomationExecutionDispatchOutcome, { kind: "started" }>,
): Readonly<{
    state: "succeeded" | "failed" | "cancelled" | "outcome_uncertain";
    executionDispatchState: "settled" | "started";
    errorCode: string | null;
}> {
    const wait = outcome.wait;
    if (
        !wait
        || wait.ok === false
        || wait.status === "running"
        || wait.result.run.runId !== outcome.runId
    ) {
        return {
            state: "outcome_uncertain",
            executionDispatchState: "started",
            errorCode: wait?.ok === false
                ? `execution_run_wait_${wait.code}`
                : "execution_run_outcome_unknown",
        };
    }
    if (wait.status === "succeeded") {
        return { state: "succeeded", executionDispatchState: "settled", errorCode: null };
    }
    if (wait.status === "cancelled") {
        return { state: "cancelled", executionDispatchState: "settled", errorCode: "execution_run_cancelled" };
    }
    return {
        state: "failed",
        executionDispatchState: "settled",
        errorCode: wait.status === "timeout" ? "execution_run_timeout" : "execution_run_failed",
    };
}

/**
 * A permitted dispatch may be superseded by cancellation before its worker can
 * report the start it already issued. The published terminality stands, but the
 * native identity is the only pointer back to an execution that may still be
 * running, so the settlement owner retains it exactly as the incumbent
 * fail/cancel owner retains a known canonical Session identity.
 */
async function retainSupersededExecutionDispatchIdentityTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    runId: string;
    machineId: string;
    attempt: number;
    outcome: AutomationExecutionDispatchOutcome;
    now: Date;
}>): Promise<AutomationRunItem | null> {
    if (params.outcome.kind !== "started") return null;
    const supersededRow = await params.tx.automationRun.findFirst({
        where: {
            id: params.runId,
            accountId: params.accountId,
            originKind: "automation",
            automationId: { not: null },
            causeKind: { not: null },
            claimedByMachineId: params.machineId,
            attempt: params.attempt,
            state: "outcome_uncertain",
            executionDispatchState: "outcomeUnknown",
            executionNativeRunId: null,
            workflowCustodyState: null,
        },
        select: automationRunItemSelect,
    });
    const superseded = supersededRow ? projectAutomationOriginRun(supersededRow) : null;
    if (!superseded) return null;
    const retained = await params.tx.automationRun.updateMany({
        where: {
            id: params.runId,
            accountId: params.accountId,
            originKind: "automation",
            automationId: { not: null },
            causeKind: { not: null },
            claimedByMachineId: params.machineId,
            attempt: params.attempt,
            state: "outcome_uncertain",
            executionDispatchState: "outcomeUnknown",
            executionNativeRunId: null,
            workflowCustodyState: null,
            revision: superseded.revision,
        },
        data: {
            executionNativeRunId: params.outcome.runId,
            executionNativeCallId: params.outcome.callId,
            executionNativeSidechainId: params.outcome.sidechainId,
            revision: { increment: 1 },
            updatedAt: params.now,
        },
    });
    if (retained.count !== 1) return null;
    const run: AutomationRunItem = {
        ...superseded,
        executionNativeRunId: params.outcome.runId,
        executionNativeCallId: params.outcome.callId,
        executionNativeSidechainId: params.outcome.sidechainId,
        revision: superseded.revision + 1,
        updatedAt: params.now,
    };
    const cursor = await markRunAutomationChanged({
        tx: params.tx,
        accountId: params.accountId,
        run,
    });
    afterTx(params.tx, () => {
        emitAutomationRunTransition({
            accountId: params.accountId,
            run,
            previousState: "outcome_uncertain",
            cursor: cursor.resolveCursor(),
        });
    });
    return run;
}

/**
 * Commits the result of the one Action call authorized by dispatchPermitted.
 * Only strict pre-creation rejection returns the same logical Run to the
 * ordinary claim queue; every ambiguous or started result is terminal locally.
 */
export async function settleAutomationExecutionDispatch(params: Readonly<{
    accountId: string;
    runId: string;
    machineId: string;
    attempt: number;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    outcome: AutomationExecutionDispatchOutcome;
}>): Promise<AutomationRunItem | null> {
    return await inTx(async (tx) => {
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId: params.accountId,
            runIds: [params.runId],
            includeWatchers: "if_schedule_cause",
            includeFollowDestinations: false,
            includeManagedWakes: params.outcome.kind === "noRunCreated",
            includeLegacyPendingInputSessions: false,
            includeWorkflowRunRecipients: false,
        });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (accountFence.status !== "ready") return null;
        if (!matchesAutomationAccountContentIdentityAtFence(accountFence, params.accountCurrentness)) return null;

        const now = new Date();
        const candidateRow = await tx.automationRun.findFirst({
            where: {
                id: params.runId,
                accountId: params.accountId,
                originKind: "automation",
                automationId: { not: null },
                causeKind: { not: null },
                claimedByMachineId: params.machineId,
                attempt: params.attempt,
                state: "running",
                leaseExpiresAt: workerLeaseActiveWhere(now),
                executionDispatchState: "dispatchPermitted",
                workflowCustodyState: null,
            },
            select: {
                ...automationRunItemSelect,
                automation: { select: { maxConcurrentRuns: true } },
            },
        });
        const candidate = candidateRow ? projectAutomationOriginRun(candidateRow) : null;
        if (!candidate) {
            return await retainSupersededExecutionDispatchIdentityTx({
                tx,
                accountId: params.accountId,
                runId: params.runId,
                machineId: params.machineId,
                attempt: params.attempt,
                outcome: params.outcome,
                now,
            });
        }
        const automationMaxConcurrentRuns = candidateRow && 'automation' in candidateRow && candidateRow.automation !== undefined
            ? (candidateRow.automation?.maxConcurrentRuns ?? null)
            : undefined;

        const shouldRetry = params.outcome.kind === "noRunCreated";
        const startedSettlement = params.outcome.kind === "started"
            ? resolveStartedExecutionDispatchSettlement(params.outcome)
            : null;
        const terminalState = params.outcome.kind === "noRunCreated"
            ? "failed"
            : params.outcome.kind === "outcomeUnknown"
                ? "outcome_uncertain"
                : startedSettlement!.state;
        const dispatchState = params.outcome.kind === "noRunCreated"
            ? "settled"
            : params.outcome.kind === "outcomeUnknown"
                ? "outcomeUnknown"
                : startedSettlement!.executionDispatchState;
        const errorCode = params.outcome.kind === "started"
            ? startedSettlement!.errorCode
            : normalizeExecutionDispatchErrorCode(params.outcome.errorCode);

        const updated = await tx.automationRun.updateMany({
            where: {
                id: params.runId,
                accountId: params.accountId,
                originKind: "automation",
                automationId: { not: null },
                causeKind: { not: null },
                revision: candidate.revision,
                claimedByMachineId: params.machineId,
                attempt: params.attempt,
                state: "running",
                leaseExpiresAt: workerLeaseActiveWhere(now),
                executionDispatchState: "dispatchPermitted",
                executionAttempt: candidate.executionAttempt,
                workflowCustodyState: null,
            },
            data: shouldRetry
                ? {
                    state: "queued",
                    executionDispatchState: "retryWaiting",
                    executionDispatchDueAt: now,
                    dueAt: now,
                    claimedAt: null,
                    claimedByMachineId: null,
                    leaseExpiresAt: null,
                    startedAt: null,
                    errorCode,
                    errorMessage: null,
                    revision: { increment: 1 },
                    updatedAt: now,
                }
                : {
                    state: terminalState,
                    executionDispatchState: dispatchState,
                    executionDispatchDueAt: null,
                    executionNativeRunId: params.outcome.kind === "started" ? params.outcome.runId : null,
                    executionNativeCallId: params.outcome.kind === "started" ? params.outcome.callId : null,
                    executionNativeSidechainId: params.outcome.kind === "started" ? params.outcome.sidechainId : null,
                    finishedAt: now,
                    claimedByMachineId: null,
                    leaseExpiresAt: null,
                    errorCode,
                    errorMessage: null,
                    revision: { increment: 1 },
                    updatedAt: now,
                },
        });
        if (updated.count !== 1) return null;

        const run: AutomationRunItem = shouldRetry
            ? {
                ...candidate,
                state: "queued",
                executionDispatchState: "retryWaiting",
                executionDispatchDueAt: now,
                dueAt: now,
                claimedAt: null,
                claimedByMachineId: null,
                leaseExpiresAt: null,
                startedAt: null,
                errorCode,
                errorMessage: null,
                revision: candidate.revision + 1,
                updatedAt: now,
            }
            : {
                ...candidate,
                state: terminalState,
                executionDispatchState: dispatchState,
                executionDispatchDueAt: null,
                executionNativeRunId: params.outcome.kind === "started" ? params.outcome.runId : null,
                executionNativeCallId: params.outcome.kind === "started" ? params.outcome.callId : null,
                executionNativeSidechainId: params.outcome.kind === "started" ? params.outcome.sidechainId : null,
                finishedAt: now,
                claimedByMachineId: null,
                leaseExpiresAt: null,
                errorCode,
                errorMessage: null,
                revision: candidate.revision + 1,
                updatedAt: now,
            };
        if (!shouldRetry) return await applyAutomationRunTerminalEffectsTx({
            tx, accountId: params.accountId, runId: run.id, previousState: "running",
            state: terminalState, now,
            eventPayload: { machineId: params.machineId, executionAttempt: candidate.executionAttempt, outcome: params.outcome.kind },
            prefetchedRun: run,
            ...(automationMaxConcurrentRuns !== undefined ? { automationMaxConcurrentRuns } : {}),
        });
        await appendRunEventTx({
            tx,
            runId: run.id,
            type: "execution_dispatch_retry_scheduled",
            now,
            payload: {
                machineId: params.machineId,
                executionAttempt: candidate.executionAttempt,
                outcome: params.outcome.kind,
            },
        });

        const cursor = await markRunAutomationChanged({
            tx,
            accountId: params.accountId,
            run,
        });
        await publishManagedRunWakeInTx(tx, { accountId: params.accountId, runId: run.id, cursor });
        await publishQueuedAutomationRuleMachineWakesInTx(tx, { accountId: params.accountId, automationId: run.automationId, cursor });
        afterTx(tx, () => {
            emitAutomationRunTransition({
                accountId: params.accountId,
                run: run as AutomationRunItem,
                previousState: "running",
                cursor: cursor.resolveCursor(),
            });
        });
        return run as AutomationRunItem;
    }, { transactionClass: "automation-execution-dispatch-settle" });
}

/** Lease recovery may classify a committed dispatch as ambiguous, never retry it. */
export async function markAbandonedAutomationExecutionDispatchOutcomeUnknownTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    automationId: string;
    runId: string;
    state: "claimed" | "running";
    runRevision: number;
    executionInputEnvelope: string | null;
    expectedExecutionDispatchState: "dispatchPermitted" | null;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    accountFence?: AccountEncryptionTransitionFenceResult;
    now: Date;
}>): Promise<AutomationRunItem | null> {
    // Lease expiry is a post-effect decision: the dispatch lease was already
    // permitted, but the daemon did not return a settlement.  The external
    // effect may therefore have happened even when unrelated Account writes
    // advanced Account.seq after the daemon's witness.  Preserve the same
    // r0.46 authority split as the explicit outcomeUnknown settlement: an
    // encryption-mode/content-key transition refuses the write, while a
    // sequence-only change does not.  The exact Run/machine/attempt/revision
    // CAS below remains the linearization point and prevents stale lease
    // recovery from mutating a newer attempt.
    const accountFence = params.accountFence
        ?? await acquireAccountEncryptionTransitionFenceInTx(params.tx, params.accountId, "content");
    if (!matchesAutomationAccountContentIdentityAtFence(accountFence, params.accountCurrentness)) {
        return null;
    }
    const updated = await params.tx.automationRun.updateMany({
        where: {
            id: params.runId,
            accountId: params.accountId,
            automationId: params.automationId,
            state: params.state,
            revision: params.runRevision,
            executionInputEnvelope: params.executionInputEnvelope,
            executionDispatchState: params.expectedExecutionDispatchState,
            workflowCustodyState: null,
            leaseExpiresAt: workerLeaseExpiredWhere(params.now),
        },
        data: {
            state: "outcome_uncertain",
            executionDispatchState: "outcomeUnknown",
            executionDispatchDueAt: null,
            finishedAt: params.now,
            claimedByMachineId: null,
            leaseExpiresAt: null,
            errorCode: "execution_run_outcome_unknown",
            errorMessage: null,
            revision: { increment: 1 },
            updatedAt: params.now,
        },
    });
    if (updated.count !== 1) return null;

    return await applyAutomationRunTerminalEffectsTx({
        tx: params.tx, accountId: params.accountId, runId: params.runId,
        previousState: params.state, state: "outcome_uncertain", now: params.now,
        eventPayload: { reason: "dispatch_result_missing_after_lease_expiry" },
    });
}

export async function succeedAutomationRun(params: {
    accountId: string;
    runId: string;
    machineId: string;
    attempt: number;
    /**
     * The content identity echoed from a successful start. Success requires
     * a running Run; its exact claim/attempt/revision/lease CAS owns whose
     * report is accepted, independently of the Account change cursor.
     */
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    producedSessionId?: string | null;
    resultEnvelope?: string | null;
}): Promise<AutomationRunItem | null> {
    return await settleSucceededAutomationRun({
        ...params,
    });
}

/** Strict predecessor adapter. New/current callers cannot write legacy summaries. */


/**
 * The incumbent Run terminality owner for a recipe or source that is unavailable
 * before a worker may receive it. The caller supplies the preflight snapshot,
 * so this update is one CAS over the Account witness, Run revision, and exact
 * frozen bytes; a concurrent Account transition or Run rewrite wins instead.
 */
export async function failInvalidAutomationRunBeforeClaimTx(params: {
    tx: Tx;
    accountId: string;
    automationId: string;
    runId: string;
    state: "queued" | "claimed" | "running";
    runRevision: number;
    executionInputEnvelope: string | null;
    workflowCustodyState?: "pending" | null;
    errorCode?: "invalid_template" | "source_unavailable" | "automation_rearm_required";
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    now: Date;
}): Promise<AutomationRunItem | null> {
    const workflowCustodyState = params.workflowCustodyState ?? null;
    const errorCode = params.errorCode ?? "invalid_template";
    // A missing source disposes queued, pre-effect work only; existing effects
    // and accepted Workflow snapshots remain with their runtime settlement owner.
    if ((errorCode === "source_unavailable" || workflowCustodyState !== null) && params.state !== "queued") return null;
    const result = await failAutomationRunWithoutContentInTx({ tx: params.tx,
        accountId: params.accountId, runId: params.runId, previousState: params.state,
        errorCode, settleWorkflowCustody: workflowCustodyState !== null, now: params.now, tellPerson: true,
        where: {
            id: params.runId,
            accountId: params.accountId,
            automationId: params.automationId,
            state: params.state,
            revision: params.runRevision,
            executionInputEnvelope: params.executionInputEnvelope,
            workflowCustodyState,
            ...(errorCode === "source_unavailable" || workflowCustodyState !== null ? {
                startedAt: null, producedSessionId: null, workflowAcceptedSnapshotEnvelope: null,
                OR: [
                    { executionDispatchState: null },
                    { executionDispatchState: "notStarted" },
                    { executionDispatchState: "retryWaiting" },
                ],
            } : {}),
            account: {
                is: { seq: params.accountCurrentness.version },
            },
        },
    });
    return result.run;
}

async function pauseScheduleAtSpendingLimitTx(tx: Tx, run: AutomationRunItem, now: Date, pausedUntil: number): Promise<void> {
    if (run.triggerId === null || run.causeTriggerRevision === null) return;
    const trigger = await tx.automationTrigger.findFirst({
        where: { id: run.triggerId, automationId: run.automationId, revision: run.causeTriggerRevision,
            kind: 'schedule', enabled: true, deletedAt: null },
        select: { id: true, revision: true, enabled: true, scheduleKind: true, scheduleExpr: true, everyMs: true,
            timezone: true, scheduledAt: true, remainingOccurrences: true, schedulePolicyEnvelope: true, nextRunAt: true,
            automation: { select: { id: true, enabled: true, cloudJobKind: true, templateCiphertext: true,
                workflowDefinitionId: true, deletedAt: true } } },
    });
    const scheduleKind = trigger?.scheduleKind ?? null;
    if (!trigger || !trigger.automation.enabled || trigger.automation.deletedAt !== null || !isCanonicalScheduleKind(scheduleKind)) return;
    // An older Run can settle after a definition edit without pausing the new definition.
    const definition = parseAutomationStoredWorkflowDefinitionRecipeV2(trigger.automation.templateCiphertext);
    if (definition.kind !== 'available' || run.executionInputEnvelope !== createCanonicalJsonSigningInput(definition.recipe.workflow)) return;
    const saved = await updateAutomationSchedulePauseTx({ tx, automation: trigger.automation, trigger: { ...trigger, scheduleKind },
        scheduleKind, now, change: { kind: 'spending_limit', pausedUntil } });
    if (saved.kind !== 'updated') return;
    if (trigger.automation.workflowDefinitionId !== null) await markSharedWorkflowTriggerSummaryChangedInTx(tx, run.automationId);
    await markAccountChanged(tx, { accountId: run.accountId, kind: 'automation', entityId: run.automationId });
}

async function failAutomationRunInternal(params: {
    accountId: string;
    runId: string;
    machineId: string;
    attempt?: number;
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1;
    producedSessionId?: string | null;
    errorCode?: string | null;
    terminalState?: "skipped";
    spendingLimitDisposition?: Readonly<{ installationId: string; pausedUntil: number }>;
    /** V3 Account-mode-correct private failure detail. */
    errorDetailEnvelope?: string | null;

}): Promise<AutomationRunItem | null> {
    return await inTx(async (tx) => {
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId: params.accountId,
            runIds: [params.runId],
            includeWatchers: "if_schedule_cause",
            includeFollowDestinations: false,
            includeManagedWakes: false,
            includeLegacyPendingInputSessions: false,
            includeWorkflowRunRecipients: false,
        });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (accountFence.status !== "ready") return null;

        const now = new Date();
        const previousRunRow = await tx.automationRun.findFirst({
            where: {
                id: params.runId,
                accountId: params.accountId,
                originKind: "automation",
                automationId: { not: null },
                causeKind: { not: null },
                AND: [{ OR: [
                    ...(params.spendingLimitDisposition === undefined ? [{ workflowCustodyState: null }] : []),
                    { workflowCustodyState: "pending", state: "claimed", startedAt: null,
                        workflowAcceptedSnapshotEnvelope: null },
                ] }, ...(params.spendingLimitDisposition === undefined ? [] : [
                    standaloneWorkflowSpendingCauseWhere,
                    { OR: [{ causeTriggerKind: "schedule" }, { automation: { is: { scopeSessionId: null } } }] },
                ] satisfies Prisma.AutomationRunWhereInput[])],
                ...(params.spendingLimitDisposition === undefined ? {} : {
                    triggerId: { not: null }, causeTriggerRevision: { not: null },
                    workflowCheckpointEnvelope: null,
                    assignments: { some: { machineId: params.machineId,
                        admittedMachineInstallationId: params.spendingLimitDisposition.installationId } },
                }),
                claimedByMachineId: params.machineId,
                ...(params.attempt === undefined ? {} : { attempt: params.attempt }),
                state: { in: params.terminalState === "skipped" ? ["claimed"] : ["claimed", "running"] },
                // See settleSucceededAutomationRun: a permitted dispatch keeps
                // its outcome with the execution dispatch settlement owner, and
                // a retained NULL dispatch state means the same as `notStarted`.
                OR: [
                    { executionDispatchState: null },
                    { executionDispatchState: { not: "dispatchPermitted" } },
                ],
                leaseExpiresAt: workerLeaseActiveWhere(now),
            },
            select: automationRunItemSelect,
        });
        const previousRun = previousRunRow ? projectAutomationOriginRun(previousRunRow) : null;
        // The signed claimant reports why admission skipped. The exact pre-start
        // claim and absence of execution artifacts own eligibility for settlement.
        if (params.terminalState === "skipped" && (!previousRun || !params.errorCode?.trim()
            || previousRun.startedAt !== null || previousRunRow?.workflowAcceptedSnapshotEnvelope !== null
            || previousRun.producedSessionId !== null || params.producedSessionId != null)) return null;
        if (!previousRun) {
            // Cancellation may race a completed canonical Session create. The
            // incumbent fail/cancel owner retains only that known new-Session
            // identity; it never changes terminality or creates a second
            // receipt/settlement path. A running cancellation is
            // `outcome_uncertain`, so a late failure acknowledgement can
            // attach the same canonical Session without rewriting uncertainty.
            const cancelledRunRow = await tx.automationRun.findFirst({
                where: {
                    id: params.runId,
                    accountId: params.accountId,
                    originKind: "automation",
                    automationId: { not: null },
                    causeKind: { not: null },
                    workflowCustodyState: null,
                    claimedByMachineId: params.machineId,
                    ...(params.attempt === undefined ? {} : { attempt: params.attempt }),
                    state: { in: ["cancelled", "outcome_uncertain"] },
                },
                select: automationRunItemSelect,
            });
            const cancelledRun = cancelledRunRow ? projectAutomationOriginRun(cancelledRunRow) : null;
            if (!cancelledRun) return null;
            if (
                params.accountCurrentness
                && !matchesAutomationAccountContentIdentityAtFence(accountFence, params.accountCurrentness)
            ) {
                return null;
            }

            const producedSessionId = await resolveProducedSessionIdForRunTx({
                tx,
                accountId: params.accountId,
                originKind: cancelledRun.originKind,
                automationId: cancelledRun.automationId,
                runId: params.runId,
                executionInputEnvelope: cancelledRun.executionInputEnvelope,
                producedSessionId: params.producedSessionId,
            });
            if (!producedSessionId) return null;
            if (cancelledRun.producedSessionId !== null) {
                return cancelledRun.producedSessionId === producedSessionId
                    ? cancelledRun
                    : null;
            }
            const retained = await tx.automationRun.updateMany({
                where: {
                    id: params.runId,
                    accountId: params.accountId,
                    claimedByMachineId: params.machineId,
                    attempt: cancelledRun.attempt,
                    state: cancelledRun.state,
                    revision: cancelledRun.revision,
                    executionInputEnvelope: cancelledRun.executionInputEnvelope,
                    workflowCustodyState: null,
                    producedSessionId: null,
                },
                data: {
                    producedSessionId,
                    revision: { increment: 1 },
                    updatedAt: now,
                },
            });
            if (retained.count !== 1) return null;
            const run: AutomationRunItem = {
                ...cancelledRun,
                producedSessionId,
                revision: cancelledRun.revision + 1,
                updatedAt: now,
            };
            const cursor = await markRunAutomationChanged({
                tx,
                accountId: params.accountId,
                run,
            });
            afterTx(tx, () => {
                emitAutomationRunTransition({
                    accountId: params.accountId,
                    run,
                    previousState: cancelledRun.state,
                    cursor: cursor.resolveCursor(),
                });
            });
            return run;
        }
        // Failure never releases target work. Both a post-start outcome and a
        // pre-start refusal must survive unrelated Account publications;
        // encryption identity protects the detail, while the exact Run claim
        // and CAS below retain settlement authority.
        if (
            params.accountCurrentness
            && !matchesAutomationAccountContentIdentityAtFence(accountFence, params.accountCurrentness)
        ) {
            return null;
        }

        const errorMessage = params.errorDetailEnvelope ?? null;
        if (errorMessage !== null) {
            const outer = validateAutomationRunFailureDetailEnvelopeOuterForMode({
                raw: errorMessage,
                mode: accountFence.account.currentness.encryptionMode,
            });
            if (outer.kind !== "available") {
                throw new AutomationStoredContentReadError(outer.kind === "modeMismatch" ? "modeMismatch" : "contentInvalid");
            }
            if (outer.envelope.t === "encrypted") {
                const refusal = await readAccountScopedWritePolicyRejectionInTx(tx, params.accountId, accountFence, {
                    kind: "automation_run_failure_detail", ciphertext: outer.envelope.c,
                });
                if (refusal) throw new AccountScopedWritePolicyChangedError(refusal.currentness);
            }
        }
        const retainedStrictSessionId = deriveStrictNewSessionCreationTag({
            originKind: previousRun.originKind,
            automationId: previousRun.automationId,
            runId: params.runId,
            executionInputEnvelope: previousRun.executionInputEnvelope,
        }) !== null
            ? previousRun.producedSessionId
            : null;
        const producedSessionId = await resolveProducedSessionIdForRunTx({
            tx,
            accountId: params.accountId,
            originKind: previousRun.originKind,
            automationId: previousRun.automationId,
            runId: params.runId,
            executionInputEnvelope: previousRun.executionInputEnvelope,
            producedSessionId: retainedStrictSessionId ?? params.producedSessionId,
        });
        const terminalState = params.terminalState ?? "failed";
        const normalizedErrorCode = typeof params.errorCode === "string" && params.errorCode.trim().length > 0
            ? params.errorCode.trim().slice(0, 128)
            : null;
        // A cross-machine success may already have attached the canonical
        // Session before its outer acknowledgement was lost. A later terminal
        // error owns Run terminality, but must not erase that committed output.
        const updated = await tx.automationRun.updateMany({
            where: {
                id: params.runId,
                accountId: params.accountId,
                claimedByMachineId: params.machineId,
                attempt: previousRun.attempt,
                state: previousRun.state,
                revision: previousRun.revision,
                workflowCustodyState: previousRun.workflowCustodyState,
                leaseExpiresAt: workerLeaseActiveWhere(now),
            },
            data: {
                state: terminalState,
                ...(previousRun.workflowCustodyState !== null ? { workflowCustodyState: "settled" } : {}),
                finishedAt: now,
                errorCode: normalizedErrorCode,
                errorMessage,
                producedSessionId,
                revision: { increment: 1 },
                updatedAt: now,
            },
        });
        if (updated.count !== 1) {
            return null;
        }
        const failedRun: AutomationRunItem = {
            ...previousRun,
            state: terminalState,
            ...(previousRun.workflowCustodyState !== null ? { workflowCustodyState: "settled" as const } : {}),
            finishedAt: now,
            errorCode: normalizedErrorCode,
            errorMessage,
            producedSessionId,
            revision: previousRun.revision + 1,
            updatedAt: now,
        };
        if (failedRun.causeTriggerKind === "schedule" && params.spendingLimitDisposition
            && params.spendingLimitDisposition.pausedUntil > now.getTime()) {
            await pauseScheduleAtSpendingLimitTx(tx, failedRun, now, params.spendingLimitDisposition.pausedUntil);
        }
        return await applyAutomationRunTerminalEffectsTx({ tx, accountId: params.accountId,
            runId: params.runId, previousState: previousRun.state, state: terminalState,
            now, eventPayload: { machineId: params.machineId, errorCode: params.errorCode ?? null },
            prefetchedRun: failedRun,
        });
    }, { transactionClass: "automation-run-fail" });
}

export async function failAutomationRun(params: {
    accountId: string;
    runId: string;
    machineId: string;
    attempt: number;
    /**
     * C before start or S after start. Failure compares Account encryption
     * identity, not the change-feed sequence: it releases no target work.
     * The exact Run CAS owns whose report is accepted.
     */
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    producedSessionId?: string | null;
    errorCode?: string | null;
    terminalState?: "skipped";
    spendingLimitDisposition?: Readonly<{ installationId: string; pausedUntil: number }>;
    errorDetailEnvelope?: string | null;
}): Promise<AutomationRunItem | null> {
    return await failAutomationRunInternal(params);
}





export async function cancelAutomationRun(params: {
    accountId: string;
    runId: string;
    io?: MachineDaemonPresenceSocketServer;
}): Promise<AutomationRunItem | null> {
    const lifecyclePoolSelections = params.io
        ? await prepareWorkflowRunLifecyclePoolSelections({ runId: params.runId, io: params.io }) : undefined;
    return await inTx(async (tx) => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: params.accountId, runIds: [params.runId] });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (accountFence.status !== "ready") return null;
        const previousRun = await fetchRunForAccount({
            tx,
            accountId: params.accountId,
            runId: params.runId,
        });
        if (!previousRun) return null;
        if (previousRun.cloudSiteId !== null) {
            if (!await cancelCloudAutomationRunInTx(tx, {
                accountId: params.accountId, runId: params.runId, now: new Date(),
            })) return null;
            return await fetchRunForAccount({ tx, accountId: params.accountId, runId: params.runId });
        }
        try {
            await cancelWorkflowRunTx(tx, {
                accountId: params.accountId,
                runId: params.runId,
                expectedRevision: previousRun.revision,
                accountEncryptionMode: accountFence.account.currentness.encryptionMode,
                lifecyclePoolSelections,
            });
        } catch (error) {
            if (error instanceof WorkflowRunServiceError && error.code === "currentness_conflict") return null;
            throw error;
        }
        return await fetchRunForAccount({
            tx,
            accountId: params.accountId,
            runId: params.runId,
        });
    }, {
        // Publication locks and Run/pending-input CAS protect cancellation and watcher admission.
        isolationLevel: "ReadCommitted",
        transactionClass: "automation-run-cancel",
    });
}

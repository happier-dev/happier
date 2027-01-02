import { getTransactionContext, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { acquireAccountChangePublicationLocksInTx } from "@/app/changes/markAccountChanged";
import { hasManagedAccountAdmissionInTx, type AccountAdmissionIntent } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { getWorkflowPublicationAudienceInTx, type WorkflowPublicationScope } from "./workflowPublicationAudience";
import { acquireDiscussionMutationAccountsInTx } from '@/app/discussions/access';

interface AcquiredWorkflowPublicationLocks {
    intents: Set<AccountAdmissionIntent>;
    accountIds: Set<string>;
    sessionIds: Set<string>;
    runIds: Set<string>;
    discussionIds: Set<string>;
    automationIds: Set<string>;
    triggerIds: Set<string>;
    machineTargets: Set<string>;
    runWhereKeys: Set<string>;
    includedWatchers: boolean;
    includedFollowDestinations: boolean;
    includedManagedWakes: boolean;
    includedLegacyPendingInputSessions: boolean;
    includedWorkflowRunRecipients: boolean;
    runRecipientsByAuthority: Map<string, readonly string[]>;
}

/**
 * Tracks publication lock scopes already acquired within a single transaction attempt.
 * Keyed by the per-attempt TransactionContext (falling back to the raw tx object when
 * called outside `inTx`) so transaction retries always start with a fresh lock set.
 */
const acquiredLocksByTx = new WeakMap<object, AcquiredWorkflowPublicationLocks>();

function getOrCreateAcquiredLocks(tx: Tx): AcquiredWorkflowPublicationLocks {
    const key = getTransactionContext(tx, { optional: true }) ?? tx;
    let state = acquiredLocksByTx.get(key);
    if (!state) {
        state = {
            intents: new Set(),
            accountIds: new Set(),
            sessionIds: new Set(),
            runIds: new Set(),
            discussionIds: new Set(),
            automationIds: new Set(),
            triggerIds: new Set(),
            machineTargets: new Set(),
            runWhereKeys: new Set(),
            includedWatchers: false,
            includedFollowDestinations: false,
            includedManagedWakes: false,
            includedLegacyPendingInputSessions: false,
            includedWorkflowRunRecipients: false,
            runRecipientsByAuthority: new Map(),
        };
        acquiredLocksByTx.set(key, state);
    }
    return state;
}

/** Reuses the Run's admission recipients already resolved during lock acquisition in this transaction attempt. */
export function getCachedWorkflowRunRecipientsInTx(
    tx: Tx,
    run: Readonly<{ accountId: string; sourceArtifactId: string | null; visibleTeamId: string | null }>,
): readonly string[] | undefined {
    const key = getTransactionContext(tx, { optional: true }) ?? tx;
    const state = acquiredLocksByTx.get(key);
    if (!state) return undefined;
    return state.runRecipientsByAuthority.get(JSON.stringify([run.accountId, run.sourceArtifactId, run.visibleTeamId]));
}

function stableRunWhereKey(runWhere: NonNullable<WorkflowPublicationScope["runWhere"]>): string | null {
    try {
        return JSON.stringify(runWhere);
    } catch {
        return null;
    }
}

function machineTargetKey(accountId: string, machineId: string): string {
    return `${accountId}\u0000${machineId}`;
}

const admissionStrength: Readonly<Record<AccountAdmissionIntent, number>> = {
    content: 0,
    serializing: 1,
    exclusive: 2,
};

function hasCoveredIntent(
    intents: ReadonlySet<AccountAdmissionIntent>,
    requested: AccountAdmissionIntent,
): boolean {
    const needed = admissionStrength[requested];
    for (const held of intents) {
        if (admissionStrength[held] >= needed) return true;
    }
    return false;
}

function isScopeAlreadyCovered(
    state: AcquiredWorkflowPublicationLocks,
    scope: WorkflowPublicationScope,
    intent: AccountAdmissionIntent,
): boolean {
    if (!hasCoveredIntent(state.intents, intent)) return false;
    if (
        scope.automationWhere !== undefined
        || scope.sourceTriggerWhere !== undefined
        || scope.automationDefinitionWrite !== undefined
        || scope.admission !== undefined
        || scope.watcherMachineIds !== undefined
        || scope.includeSourceWatchers !== undefined
        || scope.includeScheduledComposerCompletion === true
    ) {
        return false;
    }
    if ((scope.includeWatchers ?? true) !== false && !state.includedWatchers) return false;
    if ((scope.includeFollowDestinations ?? true) !== false && !state.includedFollowDestinations) return false;
    if ((scope.includeManagedWakes ?? true) !== false && !state.includedManagedWakes) return false;
    if ((scope.includeLegacyPendingInputSessions ?? true) !== false && !state.includedLegacyPendingInputSessions) return false;
    if ((scope.includeWorkflowRunRecipients ?? true) !== false && !state.includedWorkflowRunRecipients) return false;
    if (scope.discussionId !== undefined && !state.discussionIds.has(scope.discussionId)) return false;
    if (!state.accountIds.has(scope.accountId)) return false;
    for (const id of scope.additionalAccountIds ?? []) {
        if (!state.accountIds.has(id)) return false;
    }
    for (const id of scope.runIds ?? []) {
        if (!state.runIds.has(id)) return false;
    }
    for (const id of scope.sessionIds ?? []) {
        if (!state.sessionIds.has(id)) return false;
    }
    for (const id of scope.automationIds ?? []) {
        if (!state.automationIds.has(id)) return false;
    }
    for (const id of scope.triggerIds ?? []) {
        if (!state.triggerIds.has(id)) return false;
    }
    for (const machineId of scope.machineIds ?? []) {
        if (!state.machineTargets.has(machineTargetKey(scope.accountId, machineId))) return false;
    }
    for (const target of scope.machineTargets ?? []) {
        if (!state.machineTargets.has(machineTargetKey(target.accountId, target.machineId))) return false;
    }
    if (scope.runWhere !== undefined) {
        const key = stableRunWhereKey(scope.runWhere);
        if (key === null || !state.runWhereKeys.has(key)) return false;
    }
    return true;
}

async function lockWorkflowRunRowsInTx(tx: Tx, runIds: readonly string[], dialect: ReturnType<typeof resolveDbSqlDialect>, accountId?: string): Promise<void> {
    if (runIds.length === 0) return;
    const accountArgs = accountId === undefined ? [] : [accountId];
    if (dialect === "postgres") {
        await tx.$queryRawUnsafe(
            `SELECT "id" FROM "AutomationRun" WHERE "id" = ANY($1::text[])${accountArgs.length ? ' AND "accountId" = $2' : ""} ORDER BY "id" FOR NO KEY UPDATE`,
            runIds, ...accountArgs,
        );
    } else {
        await tx.$queryRawUnsafe(
            `SELECT \`id\` FROM \`AutomationRun\` WHERE \`id\` IN (${runIds.map(() => "?").join(", ")})${accountArgs.length ? " AND \`accountId\` = ?" : ""} ORDER BY \`id\` FOR UPDATE`,
            ...runIds, ...accountArgs,
        );
    }
}

/** Run acknowledgements publish to the owner in Account-before-Run order. */
export async function acquireWorkflowRunOwnerPublicationLocksInTx(tx: Tx, scope: Readonly<{ accountId: string; runId: string }>): Promise<void> {
    const provider = getDbProviderFromEnv(process.env, "postgres");
    if (provider === "sqlite") return;
    await acquireAccountChangePublicationLocksInTx(tx, [scope.accountId]);
    await lockWorkflowRunRowsInTx(tx, [scope.runId], resolveDbSqlDialect(provider), scope.accountId);
}

/**
 * Acquire the composed union before any owner mode, Run, trigger or Session write fence.
 * Runs the publication audience census once per transaction and locks Accounts, Sessions,
 * then Runs in order. Any concurrent membership or grant growth discovered at publication
 * replays through the Account admission owner (`acquireAccountSessionOwnerMetadataPublicationFencesInTx`),
 * which never extends its sorted lock set (owner, 2026-10-31).
 */
export async function acquireWorkflowPublicationLocksInTx(
    tx: Tx,
    scope: WorkflowPublicationScope,
    options?: Readonly<{ intent?: AccountAdmissionIntent }>,
): Promise<void> {
    const provider = getDbProviderFromEnv(process.env, "postgres");
    if (provider === "sqlite") {
        if (scope.discussionId) await acquireDiscussionMutationAccountsInTx(tx, { discussionId: scope.discussionId, actorAccountId: scope.accountId });
        return;
    }
    const state = getOrCreateAcquiredLocks(tx);
    if (isScopeAlreadyCovered(state, scope, options?.intent ?? "content")) return;

    // Admitting a Run takes the exclusive intent, so only those writers read which computer its Automation may choose.
    const captured = await getWorkflowPublicationAudienceInTx(tx, options?.intent === "exclusive" ? { ...scope, admitsRuns: true } : scope);
    // Starting a waiting Run locks its Accounts exclusively. Take that lock at entry: it can't be raised
    // later, and every replay would end the same way (as for a Session's waiting Automations).
    const intent: AccountAdmissionIntent = captured.hasLifecycleAdmissionCandidates && !hasManagedAccountAdmissionInTx(tx)
        ? "exclusive" : options?.intent ?? "content";
    if (scope.discussionId) await acquireDiscussionMutationAccountsInTx(tx, {
        discussionId: scope.discussionId, actorAccountId: scope.accountId,
        additionalAccountIds: captured.accountIds, additionalSessionIds: captured.sessionIds,
    });
    const needsCursorLocks = !hasCoveredIntent(state.intents, intent)
        || captured.accountIds.some((id) => !state.accountIds.has(id))
        || captured.sessionIds.some((id) => !state.sessionIds.has(id));
    if (needsCursorLocks) {
        await acquireSessionAccountCursorLocksInTx(tx, captured.sessionIds, captured.accountIds, { intent });
    }
    const uncoveredRunIds = captured.runIds.filter((id) => !state.runIds.has(id));
    if (uncoveredRunIds.length > 0) {
        await lockWorkflowRunRowsInTx(tx, uncoveredRunIds, resolveDbSqlDialect(provider));
    }

    state.intents.add(intent);
    state.accountIds.add(scope.accountId);
    for (const id of captured.accountIds) state.accountIds.add(id);
    for (const id of captured.sessionIds) state.sessionIds.add(id);
    for (const id of captured.runIds) state.runIds.add(id);
    if (scope.discussionId !== undefined) state.discussionIds.add(scope.discussionId);
    for (const id of scope.automationIds ?? []) state.automationIds.add(id);
    for (const id of scope.triggerIds ?? []) state.triggerIds.add(id);
    for (const machineId of scope.machineIds ?? []) state.machineTargets.add(machineTargetKey(scope.accountId, machineId));
    for (const target of scope.machineTargets ?? []) state.machineTargets.add(machineTargetKey(target.accountId, target.machineId));
    if (scope.runWhere !== undefined) {
        const key = stableRunWhereKey(scope.runWhere);
        if (key !== null) state.runWhereKeys.add(key);
    }
    if (captured.includedWatchers ?? true) state.includedWatchers = true;
    if (captured.includedFollowDestinations ?? true) state.includedFollowDestinations = true;
    if (captured.includedManagedWakes ?? true) state.includedManagedWakes = true;
    if (captured.includedLegacyPendingInputSessions ?? true) state.includedLegacyPendingInputSessions = true;
    if (captured.includedWorkflowRunRecipients ?? true) state.includedWorkflowRunRecipients = true;
    if (captured.runRecipientsByAuthority) {
        for (const [authority, recipients] of captured.runRecipientsByAuthority) {
            state.runRecipientsByAuthority.set(authority, recipients);
        }
    }
}

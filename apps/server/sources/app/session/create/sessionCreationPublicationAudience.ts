import { acquireAccountChangePublicationLocksInTx } from "@/app/changes/markAccountChanged";
import { resolveDiscussionAudienceInTx } from "@/app/discussions/access";
import { readManagedWakePublicationAccountIdsInTx } from "@/app/machines/managed/managedWake";
import { readInitialSessionAccessFenceAccountIdsInTx } from "@/app/session/access/sessionAccessGrantService";
import { fenceSessionAccountCursorAudienceInTx, readSessionAccountCursorAudienceInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { getNewbornSessionLifecycleAutomationPublicationAudienceInTx, getSessionLifecycleAutomationPublicationAudienceInTx, getWorkflowPublicationAudienceInTx } from "@/app/workflows/workflowPublicationAudience";
import { inReadSnapshot, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import type { PreparedLayout1SessionCreate } from "./prepareLayout1SessionCreate";
import { projectSessionCreationAuthorizationMachineId, type SessionCreationExecutionAuthorization } from "./apiTokenSessionCreationAuthorization";

export type SessionCreationPublicationInput = Pick<PreparedLayout1SessionCreate,
    "accountId" | "tag" | "initialAccess" | "primaryTeamId" | "manager"
    | "discussionParticipant" | "originSessionId" | "originRunId" | "initialTriggers" | "teamCredentialBindings"
    | "preparedFinalSessionId" | "initialProjectKey" | "launch" | "managedCreation" | "enrolledManagedBirth"> & Readonly<{
        sessionCreationAuthorization?: SessionCreationExecutionAuthorization;
    }>;

export interface SessionCreationPublicationAudience {
    readonly seedSessionIds: readonly string[];
    readonly sessionIds: readonly string[];
    readonly accountIds: readonly string[];
    readonly incumbentSessionId: string | null;
    readonly initialAccessAccountIds: readonly string[];
    readonly requiresExclusiveAdmission: boolean;
}

/** Pure census for ordinary and composed birth, before an Account or resource fence. */
export async function readLayout1SessionCreatePublicationAudienceInTx(tx: Tx, input: SessionCreationPublicationInput): Promise<SessionCreationPublicationAudience> {
    const triggerMachineTargets = (input.initialTriggers ?? []).flatMap(trigger =>
        (trigger.assignments ?? [])
            .filter(assignment => assignment.enabled !== false)
            .map(assignment => ({ accountId: input.accountId, machineId: assignment.machineId })),
    );
    const incumbent = await tx.session.findUnique({
        where: { accountId_tag: { accountId: input.accountId, tag: input.tag } }, select: { id: true, active: true, archivedAt: true },
    });
    const initialAccessAccountIds = ((input.initialAccess?.grants.length ?? 0) > 0 || input.primaryTeamId != null)
        ? await readInitialSessionAccessFenceAccountIdsInTx(tx, input)
        : [];
    const discussionAccountIds = input.discussionParticipant
        ? await resolveDiscussionAudienceInTx(tx, input.discussionParticipant.discussionId)
        : [];
    const wakeAccountIds = triggerMachineTargets.length > 0
        ? await readManagedWakePublicationAccountIdsInTx(tx, { machineTargets: triggerMachineTargets, sessionIds: [] })
        : [];
    // Retaining a Run's produced Session publishes to the Workflow's audience,
    // including viewers of its attached definition, without granting Session access.
    const workflow = input.originRunId
        ? await getWorkflowPublicationAudienceInTx(tx, {
            accountId: input.accountId, runWhere: { id: input.originRunId, accountId: input.accountId },
        })
        : { sessionIds: [] as string[], accountIds: [] as string[] };
    const accounts = new Set([input.accountId, ...initialAccessAccountIds, ...discussionAccountIds, ...wakeAccountIds]);
    const lifecycle = incumbent && (!incumbent.active || incumbent.archivedAt !== null)
        ? await getSessionLifecycleAutomationPublicationAudienceInTx(tx, [incumbent.id])
        : incumbent ? { sessionIds: [], accountIds: [], hasAdmissionCandidates: false }
        : await readNewbornSessionCreationLifecycleAudienceInTx(tx, input);
    const seedSessionIds = [
        ...(incumbent ? [incumbent.id] : []),
        ...(input.manager ? [input.manager.sessionId] : []),
        ...(input.originSessionId ? [input.originSessionId] : []),
        ...lifecycle.sessionIds,
        ...workflow.sessionIds,
    ];
    const audience = await readSessionAccountCursorAudienceInTx(tx, seedSessionIds, [...accounts, ...lifecycle.accountIds, ...workflow.accountIds]);
    return { seedSessionIds, sessionIds: audience.projectionSessionIds, accountIds: audience.accountIds, incumbentSessionId: incumbent?.id ?? null, initialAccessAccountIds,
        requiresExclusiveAdmission: !incumbent && (lifecycle.hasAdmissionCandidates || (input.initialTriggers?.length ?? 0) > 0) };
}

/** Factual prospective sources only; row insertion remains the authority for birth placement. */
export async function readNewbornSessionCreationLifecycleAudienceInTx(tx: Tx, input: SessionCreationPublicationInput) {
    const authorization = input.sessionCreationAuthorization;
    const authorizedMachineId = projectSessionCreationAuthorizationMachineId(authorization);
    const managed = input.managedCreation ? await tx.managedMachine.findUnique({
        where: { id: input.managedCreation.managedId }, select: { enrolledMachineId: true },
    }) : null;
    const machineIds = [managed?.enrolledMachineId, authorizedMachineId, input.enrolledManagedBirth?.machineId,
        input.launch?.machineId].filter((id): id is string => typeof id === 'string');
    return getNewbornSessionLifecycleAutomationPublicationAudienceInTx(tx, {
        accountId: input.accountId, sessionId: input.preparedFinalSessionId,
        // Insertion can clear a managed directory's project, so census may include a candidate
        // it will not admit. It must not miss a candidate before the Account strength is selected.
        projectKey: input.initialProjectKey ?? null, machineIds,
    });
}

async function validateCreationAudienceInTx(tx: Tx, input: SessionCreationPublicationInput, captured: SessionCreationPublicationAudience): Promise<SessionCreationPublicationAudience> {
    const current = await readLayout1SessionCreatePublicationAudienceInTx(tx, input);
    const accounts = new Set(captured.accountIds);
    const sessions = new Set(captured.sessionIds);
    if ((current.requiresExclusiveAdmission && !captured.requiresExclusiveAdmission)
        || current.incumbentSessionId !== captured.incumbentSessionId
        || current.accountIds.some(id => !accounts.has(id))
        || current.sessionIds.some(id => !sessions.has(id))) {
        throw new TransactionReplayRequiredError("session-account-audience-changed");
    }
    return current;
}

async function fenceCreationAudienceInTx(tx: Tx, input: SessionCreationPublicationInput, captured: SessionCreationPublicationAudience): Promise<readonly string[]> {
    // A possible lifecycle Run consumes exclusive admission before any birth write.
    const intent = captured.requiresExclusiveAdmission ? "exclusive" : "content";
    await acquireAccountChangePublicationLocksInTx(tx, captured.accountIds, {
        includeSingleAccount: true,
        intent,
    });
    const validated = await validateCreationAudienceInTx(tx, input, captured);
    await fenceSessionAccountCursorAudienceInTx(tx,
        { projectionSessionIds: captured.sessionIds, accountIds: captured.accountIds },
        captured.seedSessionIds, captured.accountIds, { intent });
    return validated.initialAccessAccountIds;
}

/** Direct composition entry; callers must invoke before their first resource fence. */
export async function acquireLayout1SessionCreatePublicationAdmissionInTx(tx: Tx, input: SessionCreationPublicationInput): Promise<readonly string[] | undefined> {
    if (getDbProviderFromEnv(process.env, "postgres") === "sqlite") return undefined;
    return fenceCreationAudienceInTx(tx, input, await readLayout1SessionCreatePublicationAudienceInTx(tx, input));
}

/** Prepare the complete birth/rejoin audience before a containing transaction starts. */
export async function prepareLayout1SessionCreatePublicationAdmission(
    input: SessionCreationPublicationInput,
    onValidated?: (audience: readonly string[]) => void,
    initialAudience?: SessionCreationPublicationAudience,
): Promise<(tx: Tx) => Promise<void>> {
    if (getDbProviderFromEnv(process.env, "postgres") === "sqlite") return async () => {};
    const captured = initialAudience ?? await inReadSnapshot(tx => readLayout1SessionCreatePublicationAudienceInTx(tx, input));
    return async tx => {
        const audience = await fenceCreationAudienceInTx(tx, input, captured);
        onValidated?.(audience);
    };
}

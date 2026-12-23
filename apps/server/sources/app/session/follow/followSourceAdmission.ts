import type { FollowSourceRefV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { resolveDiscussionContextInTx, resolveDiscussionContextsInTx } from '@/app/discussions/access';
import { resolveReadableWorkflowRunIdsInTx, resolveWorkflowRunAccessInTx } from '@/app/workflows/workflowRunAccess';
import { resolveEffectiveSessionAccess, resolveEffectiveSessionAccessForSessionsInTx } from '@/app/session/access/sessionAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Tx } from '@/storage/inTx';
import { resolveMachineAdmissionInTx, resolveMachineAdmissionsInTx } from '@/app/machines/machineAccess';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { MachineAdmission } from '@happier-dev/protocol/machines/machineAccessV1';
import { sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';

type FollowContentSource = Exclude<FollowSourceRefV1, { kind: 'rule' }>;

/** Keep the source read and its captured Machine custody on one admission. */
export async function readExecutionRunFollowMachineAdmissionInTx(tx: Tx, input: Readonly<{
    accountId: string; machineId: string; authentication: SessionAccessAuthentication;
}>): Promise<Extract<MachineAdmission, { kind: 'admitted' }> | null> {
    if (input.authentication.sessionRuntimePrincipal || input.authentication.apiTokenGrant?.targets != null) return null;
    const admission = await resolveMachineAdmissionInTx(tx, { actorAccountId: input.accountId,
        machineId: input.machineId, rpcMethod: SESSION_RPC_METHODS.EXECUTION_RUN_FOLLOW_FRONTIER });
    return admission.kind === 'admitted' ? admission : null;
}

/** A Follow ref is readable only through its current source owner. */
export async function canReadFollowSourceInTx(tx: Tx, input: Readonly<{
    accountId: string; source: FollowContentSource; authentication: SessionAccessAuthentication;
}>): Promise<boolean> {
    const source = input.source;
    if (source.kind === 'execution_run' && 'machineId' in source) {
        return await readExecutionRunFollowMachineAdmissionInTx(tx, { ...input, machineId: source.machineId }) !== null;
    }
    if (source.kind === 'session' || source.kind === 'execution_run') {
        return (await resolveEffectiveSessionAccess(tx, { accountId: input.accountId,
            sessionId: source.sessionId, authentication: input.authentication }))?.capabilities.readTranscript === true;
    }
    if (source.kind === 'discussion') return await resolveDiscussionContextInTx(tx, {
        discussionId: source.discussionId, accountId: input.accountId,
        authentication: input.authentication }) !== null;
    if (input.authentication.apiTokenGrant?.targets != null) return false;
    return await resolveWorkflowRunAccessInTx(tx, { actorAccountId: input.accountId, runId: source.runId, authentication: input.authentication }) !== null;
}

/** Batched source read admission delegating each kind to its single canonical batch owner. */
export async function canReadFollowSourcesInTx(tx: Tx, input: Readonly<{
    accountId: string; sources: readonly FollowContentSource[]; authentication: SessionAccessAuthentication;
}>): Promise<ReadonlySet<string>> {
    const readableKeys = new Set<string>();
    if (input.sources.length === 0) return readableKeys;

    const sessionIds = new Set<string>();
    const machineIds = new Set<string>();
    const discussionIds = new Set<string>();
    const workflowRunIds = new Set<string>();

    for (const source of input.sources) {
        if (source.kind === 'execution_run' && 'machineId' in source) {
            machineIds.add(source.machineId);
        } else if (source.kind === 'session' || source.kind === 'execution_run') {
            sessionIds.add(source.sessionId);
        } else if (source.kind === 'discussion') {
            discussionIds.add(source.discussionId);
        } else {
            workflowRunIds.add(source.runId);
        }
    }

    const readableSessionIds = new Set<string>();
    if (sessionIds.size > 0) {
        const access = await resolveEffectiveSessionAccessForSessionsInTx(tx, {
            accountId: input.accountId,
            sessionIds: [...sessionIds],
            authentication: input.authentication,
        });
        for (const [sessionId, effective] of access) {
            if (effective.capabilities.readTranscript === true) readableSessionIds.add(sessionId);
        }
    }

    const readableMachineIds = new Set<string>();
    if (machineIds.size > 0 && !input.authentication.sessionRuntimePrincipal && input.authentication.apiTokenGrant?.targets == null) {
        const admissions = await resolveMachineAdmissionsInTx(tx, {
            actorAccountId: input.accountId,
            machineIds: [...machineIds],
            rpcMethod: SESSION_RPC_METHODS.EXECUTION_RUN_FOLLOW_FRONTIER,
        });
        for (const [machineId, admission] of admissions) {
            if (admission.kind === 'admitted') readableMachineIds.add(machineId);
        }
    }

    const readableDiscussionIds = new Set<string>();
    if (discussionIds.size > 0) {
        const contexts = await resolveDiscussionContextsInTx(tx, {
            discussionIds: [...discussionIds],
            accountId: input.accountId,
            authentication: input.authentication,
        });
        for (const discussionId of contexts.keys()) readableDiscussionIds.add(discussionId);
    }

    const readableWorkflowRunIds = new Set<string>();
    if (workflowRunIds.size > 0 && input.authentication.apiTokenGrant?.targets == null) {
        const runSelect = {
            id: true,
            accountId: true,
            workflowCustodyState: true,
            sourceArtifactId: true,
            visibleTeamId: true,
        } as const;
        type RunRow = Parameters<typeof resolveReadableWorkflowRunIdsInTx>[2][number];
        const runRows: RunRow[] = [];
        for (const ids of portableQueryChunks({ values: [...workflowRunIds], bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.automationRun.findMany({
                where: { id: { in: [...ids] } },
                select: runSelect,
            });
            runRows.push(...rows);
        }
        const admittedRuns = await resolveReadableWorkflowRunIdsInTx(tx, input.accountId, runRows, input.authentication);
        for (const runId of admittedRuns) readableWorkflowRunIds.add(runId);
    }

    for (const source of input.sources) {
        const allowed = source.kind === 'execution_run' && 'machineId' in source
            ? readableMachineIds.has(source.machineId)
            : source.kind === 'session' || source.kind === 'execution_run'
                ? readableSessionIds.has(source.sessionId)
                : source.kind === 'discussion'
                    ? readableDiscussionIds.has(source.discussionId)
                    : readableWorkflowRunIds.has(source.runId);
        if (allowed) readableKeys.add(sourceKeyForSessionFollowSourceV1(source));
    }

    return readableKeys;
}

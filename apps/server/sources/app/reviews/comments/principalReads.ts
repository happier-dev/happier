import { db } from "@/storage/db";
import { workflowRunIdentityWhere } from "@/app/workflows/workflowRunService";
import { readCurrentCommittedSessionInputMachineTargetInTx } from "@/app/session/messages/sessionInputAdmission";
import { resolveSessionAccessForOperation, type SessionCapability } from "@/app/session/access/sessionAccess";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { resolveReviewAccessInTx } from "../reviewAccess";
import { readReviewCommentReviewIds } from "./store";

/** Reuse read facts within one HTTP request; proof and item admission stay with the route. */
function reuseRequestRead<Args extends unknown[], Result>(
    read: (...args: Args) => Promise<Result>,
    keyOf: (...args: Args) => string = (...args) => JSON.stringify(args),
) {
    const pending = new Map<string, Promise<Result>>();
    return (...args: Args): Promise<Result> => {
        const key = keyOf(...args);
        let result = pending.get(key);
        if (!result) {
            result = read(...args);
            pending.set(key, result);
        }
        return result;
    };
}

export function createReviewCommentPrincipalReads() {
    const commentReviewIdPending = new Map<string, Promise<string | null | undefined>>();
    return {
        account: reuseRequestRead(async (accountId: string) => db.account.findUnique({
            where: { id: accountId },
            select: { publicKey: true, seq: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
        })),
        workflow: reuseRequestRead(async (accountId: string, runId: string) => db.automationRun.findFirst({
            where: workflowRunIdentityWhere({ runId, accountId }),
            select: {
                originSessionId: true, claimedByMachineId: true, workflowCustodyState: true, state: true,
                assignments: { orderBy: { priority: "asc" }, take: 1,
                    select: { machineId: true, admittedMachineInstallationId: true } },
            },
        })),
        sessionPlacement: reuseRequestRead(async (sessionId: string) => readCurrentCommittedSessionInputMachineTargetInTx(db, sessionId, { admittedWork: true })),
        sessionProjectKey: reuseRequestRead(async (sessionId: string) =>
            (await db.session.findUnique({ where: { id: sessionId }, select: { projectKey: true } }))?.projectKey ?? null),
        machine: reuseRequestRead(async (accountId: string, machineId: string, usesSharedInstallation: boolean) => db.machine.findFirst({
            where: { ...(usesSharedInstallation ? {} : { accountId }), id: machineId },
            select: { installationId: true, installationMlDsa65PublicKey: true, replacedByMachineId: true, revokedAt: true },
        })),
        logicalInvocation: reuseRequestRead(async (runId: string, invocationId: string) => db.workflowRunInvocation.findFirst({
            where: { id: invocationId, runId }, select: { parentRecordId: true, memberOrdinal: true },
        })),
        invocation: reuseRequestRead(async (runId: string, invocationId: string) => db.workflowRunInvocation.findFirst({
            where: { id: invocationId, runId }, select: { parentRecordId: true, memberOrdinal: true, attempt: true, lifecycle: true },
        })),
        reviewAccess: reuseRequestRead(
            async (actorAccountId: string, reviewId: string, authentication: SessionAccessAuthentication) =>
                resolveReviewAccessInTx(db, { actorAccountId, reviewId, authentication }),
            (actorAccountId, reviewId, { env: _env, ...authIdentity }) => JSON.stringify([actorAccountId, reviewId, authIdentity]),
        ),
        sessionAccess: reuseRequestRead(
            async (
                accountId: string,
                sessionId: string,
                capability: SessionCapability,
                authentication: SessionAccessAuthentication,
            ) => resolveSessionAccessForOperation(db, { accountId, sessionId, capability, authentication }),
            (accountId, sessionId, capability, authentication) => {
                const { env: _env, ...authIdentity } = authentication;
                return JSON.stringify([accountId, sessionId, capability, authIdentity]);
            },
        ),
        commentReviewIds: async (commentIds: readonly string[]): Promise<ReadonlyMap<string, string | null>> => {
            if (commentIds.length === 0) return new Map();
            const uniqueIds = [...new Set(commentIds)];
            const missingIds = uniqueIds.filter(id => !commentReviewIdPending.has(id));
            if (missingIds.length > 0) {
                const batch = readReviewCommentReviewIds(missingIds);
                for (const id of missingIds) {
                    commentReviewIdPending.set(id, batch.then(rows => (rows.has(id) ? rows.get(id)! : undefined)));
                }
            }
            const result = new Map<string, string | null>();
            const entries = await Promise.all(uniqueIds.map(async id => [id, await commentReviewIdPending.get(id)!] as const));
            for (const [id, reviewId] of entries) {
                if (reviewId !== undefined) result.set(id, reviewId);
            }
            return result;
        },
    };
}

export type ReviewCommentPrincipalReads = ReturnType<typeof createReviewCommentPrincipalReads>;

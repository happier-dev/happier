import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { parseAutomationRunExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readRetainedAutomationRunExecutionTargetV2 } from './automationStoredContentRead';

/** Only a strict new-Session recipe owns its immutable Automation creation tag. */
export function deriveStrictNewSessionCreationTag(params: {
    originKind: string;
    automationId: string | null;
    runId: string;
    executionInputEnvelope: string | null;
}): string | null {
    if (params.originKind !== "automation" || params.automationId === null) return null;
    const recipe = parseAutomationRunExecutionRecipeV1(params.executionInputEnvelope);
    if (recipe.kind !== "available" || recipe.recipe.target.kind !== "newSession") return null;
    return deriveSessionCreationTagV1({
        callerCreationNamespace: `automation:${params.automationId}`,
        creationKey: `automation-run:${params.runId}`,
    });
}

export async function findStrictNewSessionByRunCreationTagTx(params: {
    tx: Tx;
    accountId: string;
    originKind: string;
    automationId: string | null;
    runId: string;
    executionInputEnvelope: string | null;
}): Promise<{ id: string } | null> {
    const sessionCreationTag = deriveStrictNewSessionCreationTag(params);
    if (!sessionCreationTag) return null;
    return await params.tx.session.findUnique({
        where: {
            accountId_tag: {
                accountId: params.accountId,
                tag: sessionCreationTag,
            },
        },
        select: { id: true },
    });
}

export type AutomationPendingInputSessionTargetRequest = Readonly<{
    accountId: string;
    automationId: string;
    runId: string;
    executionInputEnvelope: string | null;
    accountEncryptionMode: "plain" | "e2ee";
    retainedV2OriginKind: "scheduled" | "manual" | undefined;
}>;

type PendingInputSessionLookup =
    | Readonly<{ kind: "sessionId"; accountId: string; sessionId: string }>
    | Readonly<{ kind: "creationTag"; accountId: string; tag: string }>;

function resolveAutomationPendingInputSessionLookup(
    params: AutomationPendingInputSessionTargetRequest,
): PendingInputSessionLookup | null {
    const recipe = parseAutomationRunExecutionRecipeV1(params.executionInputEnvelope);
    if (recipe.kind === "available") {
        if (recipe.recipe.target.kind === "existingSession") {
            return {
                kind: "sessionId",
                accountId: params.accountId,
                sessionId: recipe.recipe.target.sessionId,
            };
        }
        if (recipe.recipe.target.kind === "newSession") {
            const tag = deriveStrictNewSessionCreationTag({
                originKind: "automation",
                automationId: params.automationId,
                runId: params.runId,
                executionInputEnvelope: params.executionInputEnvelope,
            });
            return tag ? { kind: "creationTag", accountId: params.accountId, tag } : null;
        }
        return null;
    }

    const retainedTarget = params.executionInputEnvelope === null
        || params.retainedV2OriginKind === undefined
        ? null
        : readRetainedAutomationRunExecutionTargetV2({
            raw: params.executionInputEnvelope,
            mode: params.accountEncryptionMode,
            retainedV2OriginKind: params.retainedV2OriginKind,
        });
    if (retainedTarget?.kind === "existingSession") {
        return {
            kind: "sessionId",
            accountId: params.accountId,
            sessionId: retainedTarget.sessionId,
        };
    }
    if (retainedTarget?.kind !== "newSession") return null;
    return {
        kind: "creationTag",
        accountId: params.accountId,
        tag: deriveSessionCreationTagV1({
            callerCreationNamespace: `automation:${params.automationId}`,
            creationKey: `automation-run:${params.runId}`,
        }),
    };
}

/** The pending-input target reader shared by cancellation and its entry census. */
export async function resolveAutomationPendingInputSessionIdTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    automationId: string;
    runId: string;
    executionInputEnvelope: string | null;
    accountEncryptionMode: "plain" | "e2ee";
    retainedV2OriginKind: "scheduled" | "manual" | undefined;
}>): Promise<string | null> {
    const lookup = resolveAutomationPendingInputSessionLookup(params);
    if (!lookup) return null;
    if (lookup.kind === "sessionId") {
        const session = await params.tx.session.findFirst({
            where: { id: lookup.sessionId, accountId: lookup.accountId },
            select: { id: true },
        });
        return session?.id ?? null;
    }
    const session = await params.tx.session.findUnique({
        where: {
            accountId_tag: {
                accountId: lookup.accountId,
                tag: lookup.tag,
            },
        },
        select: { id: true },
    });
    return session?.id ?? null;
}

/** Batched pending-input Session lookup sharing the canonical single-run target resolver. */
export async function resolveAutomationPendingInputSessionIdsBatchTx(
    tx: Tx,
    requests: readonly AutomationPendingInputSessionTargetRequest[],
): Promise<Map<string, string>> {
    const resolvedByRunId = new Map<string, string>();
    if (requests.length === 0) return resolvedByRunId;

    const sessionIdRequestsByAccount = new Map<string, Map<string, string[]>>();
    const tagRequestsByAccount = new Map<string, Map<string, string[]>>();

    for (const request of requests) {
        const lookup = resolveAutomationPendingInputSessionLookup(request);
        if (!lookup) continue;
        if (lookup.kind === "sessionId") {
            let bySessionId = sessionIdRequestsByAccount.get(lookup.accountId);
            if (!bySessionId) {
                bySessionId = new Map();
                sessionIdRequestsByAccount.set(lookup.accountId, bySessionId);
            }
            const runIds = bySessionId.get(lookup.sessionId);
            if (runIds) runIds.push(request.runId);
            else bySessionId.set(lookup.sessionId, [request.runId]);
        } else {
            let byTag = tagRequestsByAccount.get(lookup.accountId);
            if (!byTag) {
                byTag = new Map();
                tagRequestsByAccount.set(lookup.accountId, byTag);
            }
            const runIds = byTag.get(lookup.tag);
            if (runIds) runIds.push(request.runId);
            else byTag.set(lookup.tag, [request.runId]);
        }
    }

    for (const [accountId, bySessionId] of sessionIdRequestsByAccount) {
        const sessionIds = [...bySessionId.keys()];
        for (const chunk of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 2 })) {
            const rows = await tx.session.findMany({
                where: { accountId, id: { in: [...chunk] } },
                select: { id: true },
            });
            for (const row of rows) {
                for (const runId of bySessionId.get(row.id) ?? []) {
                    resolvedByRunId.set(runId, row.id);
                }
            }
        }
    }

    for (const [accountId, byTag] of tagRequestsByAccount) {
        const tags = [...byTag.keys()];
        for (const chunk of portableQueryChunks({ values: tags, bindingsPerValue: 1, fixedBindings: 2 })) {
            const rows = await tx.session.findMany({
                where: { accountId, tag: { in: [...chunk] } },
                select: { id: true, tag: true },
            });
            for (const row of rows) {
                for (const runId of byTag.get(row.tag) ?? []) {
                    resolvedByRunId.set(runId, row.id);
                }
            }
        }
    }

    return resolvedByRunId;
}

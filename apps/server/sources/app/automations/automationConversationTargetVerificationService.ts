import { AutomationConversationTargetsListInputV1Schema, AutomationConversationTargetsListResultV1Schema, AutomationConversationTargetVerifyResultV1Schema, type AutomationConversationTargetsListResultV1, type AutomationConversationTargetVerifyResultV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { AutomationConversationActionHttpRequestSchemasV1 } from '@happier-dev/protocol/automations/event';
import { type AutomationConversationScopedTriggerRefV1 } from '@happier-dev/protocol/automations/result-delivery';
import { openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationPullRequestTriggerSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';

import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { resolveMachineAdmissionInTx } from "@/app/machines/machineAccess";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import type { AutomationTargetType } from "./automationTypes";
import { matchesAutomationKeptStartPlacement, readAutomationKeptConversationRecipient, readAutomationKeptStartGrant } from "./automationKeptStart";
import {
    assertCurrentAutomationEventCallerMaterializationTx,
    AutomationEventCurrentnessError,
    type AutomationEventCallerV1,
} from "./automationEventCurrentness";

/**
 * Any plugin may bind a conversation to an Automation the Account owns, so the
 * only caller question left here is whether the host-stamped materialization is
 * still current for this Account. Which plugin is asking is not an authority
 * input; the ActionSpec declaration and its executor own that decision.
 */
export class AutomationConversationTargetVerificationCallerError extends Error {
    constructor() {
        super("automation_conversation_target_caller_not_current");
        this.name = "AutomationConversationTargetVerificationCallerError";
    }
}

async function assertCurrentAutomationConversationTargetCallerTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    serverIdentityId: string;
    caller: AutomationEventCallerV1;
}>): Promise<void> {
    try {
        await assertCurrentAutomationEventCallerMaterializationTx(params);
    } catch (error) {
        if (error instanceof AutomationEventCurrentnessError) {
            throw new AutomationConversationTargetVerificationCallerError();
        }
        throw error;
    }
}

function readAutomationConversationTargetLabel(row: Readonly<{ id: string; name: string }>): string {
    const name = row.name.trim();
    return name.length >= 1 && name.length <= 128 ? name : row.id;
}

// Hosted Cloud jobs run through their own causes. This predicate is also used
// in the picker query so hosted jobs never consume a page slot.
const conversationCauseTarget = { cloudJobKind: null } as const;

/**
 * Canonical capability decision shared by target verification and the final
 * admission writer. `executionRun` currently has no truthful text-result
 * producer, while both Session targets settle through the exact-turn result
 * owner.
 */
export function classifyAutomationConversationTargetEligibilityV1(params: Readonly<{
    targetType: AutomationTargetType | null;
    cloudJobKind: string | null;
    resultDelivery: "none" | "finalResult";
}>): "eligible" | "targetUnavailable" | "resultDeliveryUnsupported" {
    if (params.cloudJobKind !== conversationCauseTarget.cloudJobKind) return "targetUnavailable";
    return params.resultDelivery === "finalResult" && params.targetType === "execution_run"
        ? "resultDeliveryUnsupported"
        : "eligible";
}

type ScopedAutomationConversationTriggerRefInput =
    | AutomationConversationScopedTriggerRefV1
    | Omit<AutomationConversationScopedTriggerRefV1, 'pullRequest'>
    | undefined;

function evaluateScopedAutomationConversationTriggerMatch(params: Readonly<{
    accountEncryptionMode: string;
    automationId: string;
    ref: NonNullable<ScopedAutomationConversationTriggerRefInput>;
    row: Readonly<{ kind: string; revision: number; sourceSessionId: string | null; definitionEnvelope: string | null }>;
    matchPullRequest?: boolean;
}>): boolean {
    const { ref, row } = params;
    if (row.kind !== ref.triggerKind || row.revision !== ref.triggerRevision || row.sourceSessionId !== ref.sessionId || !row.definitionEnvelope) return false;
    let envelope: unknown;
    try { envelope = JSON.parse(row.definitionEnvelope); } catch { return false; }
    const mode = params.accountEncryptionMode === 'plain' ? 'plain' : 'e2ee';
    const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode, envelope,
        binding: { v: 1, automationId: params.automationId, triggerId: ref.triggerId,
            triggerRevision: row.revision, triggerKind: ref.triggerKind } });
    // E2EE selection is attested by the current authenticated host, which alone
    // can open the private definition. Public row correspondence is still checked here.
    if (mode === 'e2ee') return opened.kind === 'materialUnavailable';
    if (opened.kind !== 'available') return false;
    const definition = AutomationPullRequestTriggerSchema.safeParse(opened.definition);
    return definition.success && definition.data.kind === ref.triggerKind
        && (params.matchPullRequest === false || ('pullRequest' in ref
            && createCanonicalJsonSigningInput(definition.data.pullRequest) === createCanonicalJsonSigningInput(ref.pullRequest)));
}

/** The trigger row and Account-mode envelope remain the correspondence authority. */
export async function matchesScopedAutomationConversationTriggerTx(params: Readonly<{
    tx: Tx; accountId: string; automationId: string; scopeSessionId: string | null;
    scopedTrigger: ScopedAutomationConversationTriggerRefInput;
    requireEnabled?: boolean;
    matchPullRequest?: boolean;
}>): Promise<boolean> {
    const ref = params.scopedTrigger;
    if (!ref) return params.scopeSessionId === null;
    if (params.scopeSessionId !== ref.sessionId) return false;
    const row = await params.tx.automationTrigger.findFirst({
        where: {
            id: ref.triggerId, automationId: params.automationId, ...(params.requireEnabled === false ? {} : { enabled: true }), deletedAt: null,
        },
        select: { kind: true, revision: true, sourceSessionId: true, definitionEnvelope: true },
    });
    if (!row || row.kind !== ref.triggerKind || row.revision !== ref.triggerRevision || row.sourceSessionId !== ref.sessionId || !row.definitionEnvelope) return false;
    const account = await params.tx.account.findUnique({ where: { id: params.accountId }, select: { encryptionMode: true } });
    if (!account) return false;
    return evaluateScopedAutomationConversationTriggerMatch({
        accountEncryptionMode: account.encryptionMode,
        automationId: params.automationId,
        ref,
        row,
        matchPullRequest: params.matchPullRequest,
    });
}

/** Batched correspondence check for multi-admission conversation batches (1 Account read + chunked Trigger read). */
export async function matchScopedAutomationConversationTriggersBatchTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    checks: readonly Readonly<{
        automationId: string;
        scopeSessionId: string | null;
        scopedTrigger: ScopedAutomationConversationTriggerRefInput;
    }>[];
    requireEnabled?: boolean;
    matchPullRequest?: boolean;
}>): Promise<readonly boolean[]> {
    const results = new Array<boolean>(params.checks.length).fill(false);
    const pending: Array<{
        index: number;
        automationId: string;
        ref: NonNullable<ScopedAutomationConversationTriggerRefInput>;
    }> = [];
    for (let index = 0; index < params.checks.length; index += 1) {
        const check = params.checks[index]!;
        const ref = check.scopedTrigger;
        if (!ref) {
            results[index] = check.scopeSessionId === null;
            continue;
        }
        if (check.scopeSessionId !== ref.sessionId) {
            results[index] = false;
            continue;
        }
        pending.push({ index, automationId: check.automationId, ref });
    }
    if (pending.length === 0) return results;

    const triggerIds = [...new Set(pending.map((item) => item.ref.triggerId))];
    const rowsById = new Map<string, {
        id: string;
        automationId: string;
        enabled: boolean;
        kind: string;
        revision: number;
        sourceSessionId: string | null;
        definitionEnvelope: string | null;
    }>();
    for (const chunk of portableQueryChunks({ values: triggerIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await params.tx.automationTrigger.findMany({
            where: { id: { in: [...chunk] }, deletedAt: null },
            select: {
                id: true,
                automationId: true,
                enabled: true,
                kind: true,
                revision: true,
                sourceSessionId: true,
                definitionEnvelope: true,
            },
        });
        for (const row of rows) rowsById.set(row.id, row);
    }
    const account = await params.tx.account.findUnique({
        where: { id: params.accountId },
        select: { encryptionMode: true },
    });
    if (!account) return results;

    for (const item of pending) {
        const row = rowsById.get(item.ref.triggerId);
        if (!row || row.automationId !== item.automationId || (params.requireEnabled !== false && !row.enabled)) {
            results[item.index] = false;
            continue;
        }
        results[item.index] = evaluateScopedAutomationConversationTriggerMatch({
            accountEncryptionMode: account.encryptionMode,
            automationId: item.automationId,
            ref: item.ref,
            row,
            matchPullRequest: params.matchPullRequest,
        });
    }
    return results;
}

/**
 * Side-effect-free target verification for conversation-binding persistence.
 * A conversation binding is an additional invocation source for an Automation
 * the Account already owns that supports the conversation cause, and
 * several bindings may name the same one. The selected result-delivery policy
 * must still be supported by that Automation's execution target.
 * Automation storage and plugin-materialization currentness remain at their
 * incumbent owners; this projection returns no definition bytes or replacement
 * version.
 */
export async function verifyAutomationConversationTargetV1(params: Readonly<{
    accountId: string;
    caller: AutomationEventCallerV1;
    input: unknown;
}>): Promise<AutomationConversationTargetVerifyResultV1> {
    const input = AutomationConversationActionHttpRequestSchemasV1['automation.conversation.target.verify'].shape.input.parse(params.input);
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);

    return await inReadSnapshot(async (tx) => {
        await assertCurrentAutomationConversationTargetCallerTx({
            tx,
            accountId: params.accountId,
            serverIdentityId,
            caller: params.caller,
        });

        const automation = await tx.automation.findFirst({
            where: {
                id: input.automationId,
                accountId: params.accountId,
                deletedAt: null,
            },
            select: {
                id: true,
                scopeSessionId: true,
                targetType: true,
                cloudJobKind: true,
                ...(!input.scopedTrigger ? {
                    armedWorkflowGrant: true,
                    account: { select: { encryptionMode: true } },
                    assignments: { where: { enabled: true }, take: 2, select: { machineId: true } },
                } : {}),
            },
        });
        if (!automation) {
            return AutomationConversationTargetVerifyResultV1Schema.parse({
                kind: "notVerified",
                reason: "notFound",
            });
        }
        if (!await matchesScopedAutomationConversationTriggerTx({ tx, accountId: params.accountId,
            automationId: automation.id, scopeSessionId: automation.scopeSessionId, scopedTrigger: input.scopedTrigger,
            // The host binds the private selection; this read verifies only public row correspondence.
            requireEnabled: false, matchPullRequest: false })) {
            return AutomationConversationTargetVerifyResultV1Schema.parse({ kind: 'notVerified', reason: 'scopedTriggerIdentityMismatch' });
        }
        const eligibility = classifyAutomationConversationTargetEligibilityV1({
            targetType: automation.targetType,
            cloudJobKind: automation.cloudJobKind,
            resultDelivery: input.resultDelivery ?? "none",
        });
        if (eligibility !== "eligible") {
            return AutomationConversationTargetVerifyResultV1Schema.parse({
                kind: "notVerified",
                reason: eligibility === "targetUnavailable" ? "notFound" : eligibility,
            });
        }
        if (!input.scopedTrigger && automation.targetType === null && automation.account.encryptionMode === 'e2ee') {
            const recipient = readAutomationKeptConversationRecipient(automation.armedWorkflowGrant);
            const kept = recipient ? null : readAutomationKeptStartGrant(automation.armedWorkflowGrant);
            const fixedAssignment = automation.assignments.length === 1 ? automation.assignments[0] : undefined;
            const machine = fixedAssignment && (!kept || recipient) ? await resolveMachineAdmissionInTx(tx, {
                actorAccountId: params.accountId, machineId: fixedAssignment.machineId,
                purpose: 'workflow', requesterStart: { kind: 'kept_workflow' },
            }) : null;
            const restricted = machine?.kind === 'admitted' && machine.effectiveAccessClass === 'restricted';
            if ((recipient || kept?.keptMaterial.mode === 'e2ee' || restricted)
                && (!recipient || !restricted || machine.availability !== 'available' || !matchesAutomationKeptStartPlacement(recipient, machine))) {
                return AutomationConversationTargetVerifyResultV1Schema.parse({ kind: 'notVerified', reason: 'encryptedKeptStartUnsupported' });
            }
        }
        return AutomationConversationTargetVerifyResultV1Schema.parse({
            kind: "verified",
        });
    }, { transactionClass: "automation-conversation-target-verify" });
}

/**
 * Current-materialization-scoped selector for conversation-binding
 * composition. This projects Account-owned targets that support conversation
 * admission independently of their automatic triggers. Verification remains
 * the final authority at binding creation.
 */
export async function listAutomationConversationTargetsV1(params: Readonly<{
    accountId: string;
    caller: AutomationEventCallerV1;
    input: unknown;
}>): Promise<AutomationConversationTargetsListResultV1> {
    const input = AutomationConversationTargetsListInputV1Schema.parse(params.input);
    const limit = input.limit ?? 100;
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);

    return await inReadSnapshot(async (tx) => {
        await assertCurrentAutomationConversationTargetCallerTx({
            tx,
            accountId: params.accountId,
            serverIdentityId,
            caller: params.caller,
        });

        const rows = await tx.automation.findMany({
            where: {
                accountId: params.accountId,
                deletedAt: null,
                ...conversationCauseTarget,
                ...(input.cursor === undefined || input.cursor === null
                    ? {}
                    : { id: { gt: input.cursor } }),
            },
            orderBy: { id: "asc" },
            // One lookahead row so the picker's "Show more" affordance appears
            // only when a further Automation really exists, including when the
            // last page exactly fills the requested limit.
            take: limit + 1,
            select: {
                id: true,
                name: true,
                targetType: true,
                enabled: true,
            },
        });
        const page = rows.slice(0, limit);

        return AutomationConversationTargetsListResultV1Schema.parse({
            items: page.map((row) => ({
                automationId: row.id,
                label: readAutomationConversationTargetLabel(row),
                execution: {
                    targetType: row.targetType,
                    enabled: row.enabled,
                },
            })),
            nextCursor: rows.length > limit ? page[page.length - 1]?.id ?? null : null,
        });
    }, { transactionClass: "automation-conversation-target-list" });
}

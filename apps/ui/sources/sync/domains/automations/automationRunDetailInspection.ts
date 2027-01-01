import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { AutomationRunTriggerEvidenceEnvelopeV1ReadSchema, AutomationRunTriggerEvidenceV1Schema, inspectAutomationRunExecutionRecipeOuterV1, matchesCauseEvidence, materializeAutomationRunExecutionRecipeV1, parseAutomationRunExecutionRecipeV1, type AutomationRunExecutionRecipeMaterializationResultV1, type AutomationRunTriggerEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AutomationConversationOccurrenceEvidenceV1Schema, AutomationPluginEventOccurrenceEvidenceV1Schema, type AutomationConversationOccurrenceEvidenceV1, type AutomationPluginEventOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { AutomationStoredContentEnvelopeV1ReadSchema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { BrokerSealedSecretV1Schema } from '@happier-dev/protocol/broker/brokerEntryV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { createAccountScopedStoredContentHistoryReader, openAccountScopedBlobCiphertext, type AccountScopedBlobKind, type AccountScopedContentCryptoMaterial, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { AUTOMATION_RUN_FAILURE_DETAIL_ACCOUNT_SCOPED_BLOB_KIND_V1, openAutomationRunFailureDetailStoredEnvelopeV1, parseAutomationRunFailureDetailStoredEnvelopeV1, type AutomationRunFailureDetailCorrespondenceV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { openAutomationRunResultStoredEnvelopeV1, parseAutomationRunResultStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationReplyHandoffStoredContent';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { AutomationRunResultCorrespondenceV1, AutomationRunResultV1 } from '@happier-dev/protocol/automations/event';
import type { AutomationV3RunDetail } from '@happier-dev/protocol/automations/automationApiV3';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

function toAutomationAccountCurrentnessWitness(
    currentness: AccountEncryptionCurrentnessResponse,
) {
    return {
        mode: currentness.mode,
        version: currentness.version,
        contentKeyFingerprint: currentness.contentKeyFingerprint,
    } as const;
}

type AutomationRunDetailMaterializedTarget = Extract<
    AutomationRunExecutionRecipeMaterializationResultV1,
    Readonly<{ kind: 'available' }>
>['target'];

export type AutomationRunDetailRecipeInspection =
    | Readonly<{
        kind: 'available';
        templateVersion: number;
        evidence: AutomationRunTriggerEvidenceV1 | null;
        target: AutomationRunDetailMaterializedTarget;
    }>
    | Readonly<{ kind: 'absent' }>
    | Readonly<{ kind: 'unavailable'; reason: 'materialUnavailable' | 'currentnessUnavailable' }>
    | Readonly<{ kind: 'invalid'; reason: 'modeMismatch' | 'contentInvalid' }>;

export type AutomationRunDetailResultInspection =
    | Readonly<{
        kind: 'available';
        correspondence: AutomationRunResultCorrespondenceV1;
        result: AutomationRunResultV1;
    }>
    | Readonly<{ kind: 'absent' }>
    | Readonly<{ kind: 'predecessorSummary' }>
    | Readonly<{ kind: 'unavailable'; reason: 'materialUnavailable' | 'currentnessUnavailable' }>
    | Readonly<{ kind: 'invalid'; reason: 'modeMismatch' | 'contentInvalid' }>;

export type AutomationRunDetailFailureDetailInspection =
    | Readonly<{
        kind: 'available';
        correspondence: AutomationRunFailureDetailCorrespondenceV1;
        detail: string;
        failureCause?: ActionFailureCauseV1;
    }>
    | Readonly<{ kind: 'absent' }>
    | Readonly<{ kind: 'unavailable'; reason: 'materialUnavailable' | 'currentnessUnavailable' }>
    | Readonly<{ kind: 'invalid'; reason: 'modeMismatch' | 'contentInvalid' }>;

type AutomationRunDetailRetainedEvidenceInspection<T> =
    | Readonly<{ kind: 'available'; evidence: T }>
    | Readonly<{ kind: 'unavailable'; reason: 'materialUnavailable' | 'currentnessUnavailable' }>
    | Readonly<{ kind: 'invalid'; reason: 'modeMismatch' | 'contentInvalid' }>;

export type AutomationRunDetailEventInspection = AutomationRunDetailRetainedEvidenceInspection<AutomationPluginEventOccurrenceEvidenceV1>
    | Readonly<{ kind: 'unavailable'; reason: 'heldByPrivateService' }>;
export type AutomationRunDetailConversationInspection = AutomationRunDetailRetainedEvidenceInspection<AutomationConversationOccurrenceEvidenceV1>;

export type AutomationRunDetailPrivateContentInspection = Readonly<{
    event?: AutomationRunDetailEventInspection;
    /** A retained Workflow Conversation start, kept apart so Event readers never receive it. */
    conversation?: AutomationRunDetailConversationInspection;
    recipe: AutomationRunDetailRecipeInspection;
    result: AutomationRunDetailResultInspection;
    failureDetail: AutomationRunDetailFailureDetailInspection;
}>;

/** One direct, route-local Run response plus its opened private projection. */
export type AutomationRunDetailRouteInspection = Readonly<{
    detail: AutomationV3RunDetail;
    privateContent: AutomationRunDetailPrivateContentInspection;
}>;

function contentInvalidRecipe(): AutomationRunDetailRecipeInspection {
    return { kind: 'invalid', reason: 'contentInvalid' };
}

function contentInvalidResult(): AutomationRunDetailResultInspection {
    return { kind: 'invalid', reason: 'contentInvalid' };
}

function contentInvalidFailureDetail(): AutomationRunDetailFailureDetailInspection {
    return { kind: 'invalid', reason: 'contentInvalid' };
}

type OpenRunDetailAccountContent = <T extends Readonly<{ kind: string }>>(
    kind: AccountScopedBlobKind,
    content: unknown,
    decode: (predecessorHistory?: RecoverySelectedResealHistory) => T,
) => Promise<T>;

type AutomationRunDetailInspectionInput = Readonly<{
    detail: AutomationV3RunDetail;
    accountCurrentness: AccountEncryptionCurrentnessResponse;
    material?: AccountScopedContentCryptoMaterial;
}>;

type RetainedWorkflowEvidenceEnvelope = Readonly<{ arm: 'event' | 'conversation'; raw: string }>;

function readRetainedWorkflowEvidenceEnvelope(detail: AutomationV3RunDetail): RetainedWorkflowEvidenceEnvelope | null {
    const raw = detail.triggerEvidenceEnvelope;
    if (detail.executionInputEnvelope !== null || raw === null) return null;
    const cause = detail.cause;
    if (cause.kind === 'conversation') return { arm: 'conversation', raw };
    return detail.workflowRun || cause.kind === 'trigger' && cause.triggerKind === 'pluginEvent'
        ? { arm: 'event', raw }
        : null;
}

/** A rented computer's start event is sealed to the private service, never to the Account. */
function isHeldByPrivateService(detail: AutomationV3RunDetail, raw: string): boolean {
    try {
        const envelope = AutomationStoredContentEnvelopeV1ReadSchema.parse(JSON.parse(raw));
        return detail.cause.kind === 'trigger' && envelope.t === 'encrypted'
            && BrokerSealedSecretV1Schema.safeParse(JSON.parse(envelope.c)).success;
    } catch {
        return false;
    }
}

function openEncryptedContent(
    openContent: OpenRunDetailAccountContent,
    material: AccountScopedContentCryptoMaterial,
    kind: AccountScopedBlobKind,
    envelope: Readonly<{ t: 'encrypted'; c: string }>,
) {
    return openContent(kind, envelope, predecessorHistory => {
        const opened = openAccountScopedBlobCiphertext({ kind, material, ciphertext: envelope.c, predecessorHistory });
        return opened ? { kind: 'available' as const, value: opened.value } : { kind: 'contentInvalid' as const };
    });
}

const retainedEventReadSchema = createStoredReadSchema(AutomationPluginEventOccurrenceEvidenceV1Schema);
const retainedConversationReadSchema = createStoredReadSchema(AutomationConversationOccurrenceEvidenceV1Schema);

type RetainedEvidenceReadSchema<T> = Readonly<{
    safeParse: (value: unknown) => Readonly<{ success: true; data: T }> | Readonly<{ success: false }>;
}>;

async function inspectRetainedWorkflowEvidence<T extends AutomationPluginEventOccurrenceEvidenceV1 | AutomationConversationOccurrenceEvidenceV1>(
    raw: string,
    schema: RetainedEvidenceReadSchema<T>,
    params: AutomationRunDetailInspectionInput,
    openContent: OpenRunDetailAccountContent,
): Promise<AutomationRunDetailRetainedEvidenceInspection<T>> {
    const invalid = { kind: 'invalid', reason: 'contentInvalid' } as const;
    let serialized: unknown;
    try {
        serialized = JSON.parse(raw);
    } catch {
        return invalid;
    }
    const envelope = AutomationStoredContentEnvelopeV1ReadSchema.safeParse(serialized);
    if (!envelope.success) return invalid;
    if ((envelope.data.t === 'encrypted') !== (params.accountCurrentness.mode === 'e2ee')) {
        return { kind: 'invalid', reason: 'modeMismatch' };
    }
    let payload: unknown;
    if (envelope.data.t === 'plain') {
        payload = envelope.data.v;
    } else {
        if (!params.material) return { kind: 'unavailable', reason: 'materialUnavailable' };
        const opened = await openEncryptedContent(openContent, params.material,
            AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1, envelope.data);
        if (opened.kind !== 'available') return invalid;
        payload = opened.value;
    }
    const evidence = schema.safeParse(payload);
    return evidence.success && matchesCauseEvidence(params.detail.cause, evidence.data)
        ? { kind: 'available', evidence: evidence.data }
        : invalid;
}

async function inspectRecipe(
    params: AutomationRunDetailInspectionInput,
    openContent: OpenRunDetailAccountContent,
): Promise<AutomationRunDetailRecipeInspection> {
    if (params.detail.executionInputEnvelope === null) {
        return params.detail.triggerEvidenceEnvelope === null
            ? { kind: 'absent' }
            : contentInvalidRecipe();
    }
    const parsed = parseAutomationRunExecutionRecipeV1(params.detail.executionInputEnvelope);
    if (parsed.kind !== 'available') return contentInvalidRecipe();

    const accountCurrentness = toAutomationAccountCurrentnessWitness(params.accountCurrentness);

    const outer = inspectAutomationRunExecutionRecipeOuterV1({
        recipe: parsed.recipe,
        accountCurrentness,
    });
    if (outer.kind === 'modeMismatch') {
        return { kind: 'invalid', reason: 'modeMismatch' };
    }
    if (outer.kind !== 'available') return contentInvalidRecipe();

    const recipe = outer.recipe;
    const expectedTriggerEvidenceEnvelope = recipe.triggerEvidence === null
        ? null
        : createCanonicalJsonSigningInput(recipe.triggerEvidence);
    let normalizedTriggerEvidenceEnvelope: string | null = null;
    if (params.detail.triggerEvidenceEnvelope !== null) {
        try {
            const sibling = AutomationRunTriggerEvidenceEnvelopeV1ReadSchema.safeParse(JSON.parse(params.detail.triggerEvidenceEnvelope));
            if (!sibling.success) return contentInvalidRecipe();
            normalizedTriggerEvidenceEnvelope = createCanonicalJsonSigningInput(sibling.data);
        } catch {
            return contentInvalidRecipe();
        }
    }
    if (normalizedTriggerEvidenceEnvelope !== expectedTriggerEvidenceEnvelope) {
        return contentInvalidRecipe();
    }

    const templateEnvelope = recipe.template;
    const triggerEvidenceEnvelope = recipe.triggerEvidence;
    let openedContent: Readonly<{ template: unknown; triggerEvidence: unknown | null }> | undefined;
    if (templateEnvelope.t === 'encrypted') {
        const material = params.material;
        if (!material) {
            return { kind: 'unavailable', reason: 'materialUnavailable' };
        }
        const template = await openEncryptedContent(openContent, material, 'automation_template_payload', templateEnvelope);
        const triggerEvidence = triggerEvidenceEnvelope?.t === 'encrypted'
            ? await openEncryptedContent(openContent, material, AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1, triggerEvidenceEnvelope)
            : null;
        if (template.kind !== 'available' || (triggerEvidenceEnvelope !== null && triggerEvidence?.kind !== 'available')) {
            return contentInvalidRecipe();
        }
        openedContent = {
            template: template.value,
            triggerEvidence: triggerEvidence?.kind === 'available' ? triggerEvidence.value : null,
        };
    }

    const materialized = materializeAutomationRunExecutionRecipeV1({
        recipe,
        cause: params.detail.cause,
        accountCurrentness,
        runId: params.detail.id,
        ...(openedContent ? { openedContent } : {}),
    });
    if (materialized.kind === 'materialUnavailable') {
        return { kind: 'unavailable', reason: 'materialUnavailable' };
    }
    if (materialized.kind !== 'available') return contentInvalidRecipe();

    const rawEvidence = templateEnvelope.t === 'plain'
        ? (triggerEvidenceEnvelope?.t === 'plain' ? triggerEvidenceEnvelope.v : null)
        : openedContent?.triggerEvidence ?? null;
    const evidence = rawEvidence === null
        ? null
        : createStoredReadSchema(AutomationRunTriggerEvidenceV1Schema).safeParse(rawEvidence);
    if (evidence !== null && !evidence.success) return contentInvalidRecipe();

    return {
        kind: 'available',
        templateVersion: recipe.templateVersion,
        evidence: evidence?.data ?? null,
        target: materialized.target,
    };
}

async function inspectResult(
    params: AutomationRunDetailInspectionInput,
    openContent: OpenRunDetailAccountContent,
): Promise<AutomationRunDetailResultInspection> {
    if (params.detail.resultEnvelope === null) {
        return params.detail.legacySummaryCiphertext === null
            ? { kind: 'absent' }
            : { kind: 'predecessorSummary' };
    }
    const envelope = parseAutomationRunResultStoredEnvelopeV1(params.detail.resultEnvelope);
    if (envelope === null) return contentInvalidResult();
    const opened = await openContent('automation_run_result', envelope, predecessorHistory => openAutomationRunResultStoredEnvelopeV1({
        mode: params.accountCurrentness.mode,
        material: params.material,
        predecessorHistory,
        envelope,
    }));
    if (opened.kind === 'modeMismatch') {
        return { kind: 'invalid', reason: 'modeMismatch' };
    }
    if (opened.kind === 'materialUnavailable') {
        return { kind: 'unavailable', reason: 'materialUnavailable' };
    }
    if (opened.kind !== 'available') return contentInvalidResult();
    if (
        opened.correspondence.automationId !== params.detail.automationId
        || opened.correspondence.runId !== params.detail.id
    ) {
        return contentInvalidResult();
    }
    return {
        kind: 'available',
        correspondence: opened.correspondence,
        result: opened.result,
    };
}

async function inspectFailureDetail(
    params: AutomationRunDetailInspectionInput,
    openContent: OpenRunDetailAccountContent,
): Promise<AutomationRunDetailFailureDetailInspection> {
    const serialized = params.detail.errorDetailEnvelope;
    if (serialized === null || serialized === undefined) return { kind: 'absent' };
    const envelope = parseAutomationRunFailureDetailStoredEnvelopeV1(serialized);
    if (envelope === null) return contentInvalidFailureDetail();
    const opened = await openContent(AUTOMATION_RUN_FAILURE_DETAIL_ACCOUNT_SCOPED_BLOB_KIND_V1, envelope,
        predecessorHistory => openAutomationRunFailureDetailStoredEnvelopeV1({
            mode: params.accountCurrentness.mode,
            material: params.material,
            predecessorHistory,
            envelope,
        }),
    );
    if (opened.kind === 'modeMismatch') {
        return { kind: 'invalid', reason: 'modeMismatch' };
    }
    if (opened.kind === 'materialUnavailable') {
        return { kind: 'unavailable', reason: 'materialUnavailable' };
    }
    if (opened.kind !== 'available') return contentInvalidFailureDetail();
    if (
        opened.correspondence.automationId !== params.detail.automationId
        || opened.correspondence.runId !== params.detail.id
    ) {
        return contentInvalidFailureDetail();
    }
    return {
        kind: 'available',
        correspondence: opened.correspondence,
        detail: opened.detail,
        ...(opened.failureCause === undefined ? {} : { failureCause: opened.failureCause }),
    };
}

/**
 * Opens the exact private Run-detail envelopes only for one routed response.
 * The caller owns currentness acquisition and never persists this projection in
 * the bounded Automation Run cache.
 */
export async function inspectAutomationRunDetailPrivateContent(params: AutomationRunDetailInspectionInput & Readonly<{
    eventOnly?: boolean;
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
    /** Already opened by workflow.run.get under the captured Account's Run key. */
    workflowResult?: Readonly<{ accountId: string; detail: WorkflowRunGetResultV1 }>;
}>): Promise<AutomationRunDetailPrivateContentInspection> {
    const history = createAccountScopedStoredContentHistoryReader(params.readPredecessorHistory);
    const openContent: OpenRunDetailAccountContent = async (kind, content, decode) => {
        const { opened } = await history.open({ kind, mode: params.accountCurrentness.mode, content }, predecessorHistory => {
            const opened = decode(predecessorHistory);
            return { status: opened.kind === 'contentInvalid' ? 'unavailable' : 'settled', opened };
        });
        return opened;
    };
    try {
        const retained = readRetainedWorkflowEvidenceEnvelope(params.detail);
        const event = retained === null ? {}
            : retained.arm === 'conversation'
                ? { conversation: await inspectRetainedWorkflowEvidence(retained.raw, retainedConversationReadSchema, params, openContent) }
                : isHeldByPrivateService(params.detail, retained.raw)
                ? { event: { kind: 'unavailable', reason: 'heldByPrivateService' } as const }
                : { event: await inspectRetainedWorkflowEvidence(retained.raw, retainedEventReadSchema, params, openContent) };
        if (params.eventOnly) {
            return { ...event, recipe: { kind: 'absent' }, result: { kind: 'absent' }, failureDetail: { kind: 'absent' } };
        }
        if (params.detail.workflowRun) {
            const opened = params.workflowResult;
            const origin = opened?.detail.run.origin;
            const matches = opened?.detail.run.id === params.detail.id && origin?.kind === 'automation'
                && origin.automationId === params.detail.automationId;
            const value = opened?.detail.result;
            return {
                ...event,
                recipe: { kind: 'absent' },
                result: params.detail.resultEnvelope === null ? { kind: 'absent' }
                    : !opened ? { kind: 'unavailable', reason: 'materialUnavailable' }
                    : !matches || value === undefined ? contentInvalidResult()
                    : { kind: 'available',
                        correspondence: { accountId: opened.accountId, automationId: params.detail.automationId, runId: params.detail.id },
                        result: { v: 1, kind: 'text', text: typeof value === 'string' ? value : createCanonicalJsonSigningInput(value) } },
                failureDetail: await inspectFailureDetail(params, openContent),
            };
        }
        return {
            ...event,
            recipe: retained === null ? await inspectRecipe(params, openContent) : { kind: 'absent' },
            result: await inspectResult(params, openContent),
            failureDetail: await inspectFailureDetail(params, openContent),
        };
    } finally {
        history.dispose();
    }
}

export function createAutomationRunDetailPrivateContentCurrentnessUnavailable(
    detail: AutomationV3RunDetail,
): AutomationRunDetailPrivateContentInspection {
    const retained = readRetainedWorkflowEvidenceEnvelope(detail);
    const unavailable = { kind: 'unavailable', reason: 'currentnessUnavailable' } as const;
    return {
        ...(retained === null ? {} : retained.arm === 'conversation' ? { conversation: unavailable } : { event: unavailable }),
        recipe: { kind: 'unavailable', reason: 'currentnessUnavailable' },
        result: { kind: 'unavailable', reason: 'currentnessUnavailable' },
        failureDetail: { kind: 'unavailable', reason: 'currentnessUnavailable' },
    };
}

/**
 * The pull request start the Run's own opened Conversation evidence names, from the retained Workflow
 * occurrence or the admitted recipe. Null until that evidence is opened and matches the Run's cause.
 */
export function readAutomationRunDetailConversationTrigger(
    privateContent: AutomationRunDetailPrivateContentInspection | null | undefined,
): NonNullable<AutomationConversationOccurrenceEvidenceV1['hostEvidence']> | null {
    if (!privateContent) return null;
    const evidence = privateContent.conversation?.kind === 'available' ? privateContent.conversation.evidence
        : privateContent.recipe.kind === 'available' && privateContent.recipe.evidence?.kind === 'conversation'
            ? privateContent.recipe.evidence : null;
    return evidence?.hostEvidence ?? null;
}

import { automationTriggerHasPrivateDefinitionV1, AutomationTriggerDefinitionBindingV1Schema, validateAutomationTriggerDefinitionStoredEnvelopeOuterForModeV1, openAutomationTriggerDefinitionStoredEnvelopeV1, type AutomationTriggerDefinitionBindingV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationStoredContentEnvelopeV1ReadSchema, type AutomationStoredContentEnvelopeV1 } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { validateAutomationRunFailureDetailStoredEnvelopeOuterForModeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { normalizeAutomationTemplateEnvelopeStoredRead } from '@happier-dev/protocol/automations/automationTemplateEnvelope';
import { parseAutomationRunExecutionRecipeV1, readPublicHomeMonitorEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { isHomeMonitorTrigger } from '@/app/workers/homeMonitorStorage';
import { isHomeViewCheckTrigger } from './homeViewCheckTrigger';

/** Physical-row adapter for the canonical private-definition discriminator. */
export function automationTriggerHasPrivateDefinition(row: Readonly<{
    kind: string; consentForAutomationId?: string | null; eventPluginId?: string | null; eventLocalId?: string | null;
}>): boolean {
    return !isHomeMonitorTrigger(row) && !isHomeViewCheckTrigger(row) && automationTriggerHasPrivateDefinitionV1({ kind: row.kind,
        ...(row.consentForAutomationId == null ? {} : { consentFor: row.consentForAutomationId }) });
}

export class AutomationStoredContentReadError extends Error {
    constructor(kind: "contentInvalid" | "modeMismatch") {
        super(kind === "modeMismatch"
            ? "Automation stored content mode does not match the Account"
            : "Automation stored content is invalid");
        this.name = "AutomationStoredContentReadError";
    }
}

export type AutomationStoredContentOuterValidation =
    | Readonly<{
        kind: "available";
        envelope: AutomationStoredContentEnvelopeV1;
    }>
    | Readonly<{ kind: "contentInvalid" }>
    | Readonly<{ kind: "modeMismatch" }>;

export type AutomationExecutionInputOuterValidation =
    | Readonly<{
        kind: "available";
        input: RetainedAutomationRunExecutionInputV2;
        templateCiphertext: string | null;
    }>
    | Readonly<{ kind: "contentInvalid" | "modeMismatch" }>;

/**
 * Projects the durable public definition identity into the one private
 * trigger-definition binding. A schedule has no private definition; null also
 * means a malformed Event row so callers must use their trigger
 * kind to distinguish those cases.
 */
export function readAutomationTriggerDefinitionBinding(params: Readonly<{
    automationId: string;
    triggerId: string;
    triggerRevision: number;
    triggerKind: string;
    triggerEventPluginId: string | null;
    triggerEventLocalId: string | null;
    triggerSourceSelectorId: string | null;
}>): AutomationTriggerDefinitionBindingV1 | null {
    const candidate = params.triggerKind === "pluginEvent"
        ? (
            params.triggerEventPluginId !== null
            && params.triggerEventLocalId !== null
            && params.triggerSourceSelectorId !== null
                ? {
                    v: 1,
                    automationId: params.automationId,
                    triggerId: params.triggerId,
                    triggerRevision: params.triggerRevision,
                    triggerKind: "pluginEvent" as const,
                    eventRef: {
                        pluginId: params.triggerEventPluginId,
                        localId: params.triggerEventLocalId,
                    },
                    sourceSelectorId: params.triggerSourceSelectorId,
                }
                : null
        )
        : params.triggerKind === "prComment" || params.triggerKind === "ciFailed" || params.triggerKind === "action" || params.triggerKind === "sessionLifecycle"
            ? { v: 1, automationId: params.automationId, triggerId: params.triggerId,
                triggerRevision: params.triggerRevision, triggerKind: params.triggerKind }
            : null;
    if (candidate === null) return null;
    const parsed = AutomationTriggerDefinitionBindingV1Schema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
}

/**
 * The trigger-definition-specific ciphertext-blind reader. It delegates
 * purpose and plaintext binding validation to Protocol rather than allowing
 * the generic outer-envelope path to accept a cross-field ciphertext.
 */
export function validateAutomationTriggerDefinitionEnvelopeOuterForMode(params: {
    raw: string;
    mode: "plain" | "e2ee";
    binding: AutomationTriggerDefinitionBindingV1;
}) {
    let raw: unknown;
    try {
        raw = JSON.parse(params.raw);
    } catch {
        return { kind: "contentInvalid" } as const;
    }
    return validateAutomationTriggerDefinitionStoredEnvelopeOuterForModeV1({
        mode: params.mode,
        binding: params.binding,
        envelope: raw,
    });
}

export function assertAutomationTriggerDefinitionEnvelopeOuterForMode(params: {
    raw: string | null;
    mode: "plain" | "e2ee";
    binding: AutomationTriggerDefinitionBindingV1;
}): void {
    if (params.raw === null) return;
    const validation = validateAutomationTriggerDefinitionEnvelopeOuterForMode({
        raw: params.raw,
        mode: params.mode,
        binding: params.binding,
    });
    if (validation.kind !== "available") {
        throw new AutomationStoredContentReadError(
            validation.kind === "modeMismatch" ? "modeMismatch" : "contentInvalid",
        );
    }
}

/**
 * The ciphertext-blind server boundary for generic Automation envelopes.
 * It validates known tagged outer fields and Account mode without
 * decrypting or interpreting the private inner payload.
 */
export function validateAutomationStoredContentEnvelopeOuterForMode(params: {
    raw: string;
    mode: "plain" | "e2ee";
}): AutomationStoredContentOuterValidation {
    let raw: unknown;
    try {
        raw = JSON.parse(params.raw);
    } catch {
        return { kind: "contentInvalid" };
    }
    const parsed = AutomationStoredContentEnvelopeV1ReadSchema.safeParse(raw);
    if (!parsed.success) {
        return { kind: "contentInvalid" };
    }
    if (
        (params.mode === "plain" && parsed.data.t !== "plain")
        || (params.mode === "e2ee" && parsed.data.t !== "encrypted")
    ) {
        return { kind: "modeMismatch" };
    }
    return { kind: "available", envelope: parsed.data };
}

export function assertAutomationStoredContentEnvelopeOuterForMode(params: {
    raw: string | null;
    mode: "plain" | "e2ee";
}): void {
    if (params.raw === null) {
        return;
    }
    const validation = validateAutomationStoredContentEnvelopeOuterForMode({
        raw: params.raw,
        mode: params.mode,
    });
    if (validation.kind !== "available") {
        throw new AutomationStoredContentReadError(validation.kind);
    }
}

/**
 * Failure detail has a distinct Account ciphertext purpose. The server admits
 * only the bounded outer envelope and delegates purpose/mode checks to the
 * Protocol owner without opening private Run detail.
 */
export function validateAutomationRunFailureDetailEnvelopeOuterForMode(params: {
    raw: string;
    mode: "plain" | "e2ee";
}) {
    let raw: unknown;
    try {
        raw = JSON.parse(params.raw);
    } catch {
        return { kind: "contentInvalid" } as const;
    }
    return validateAutomationRunFailureDetailStoredEnvelopeOuterForModeV1({
        mode: params.mode,
        envelope: raw,
    });
}

export function assertAutomationRunFailureDetailEnvelopeOuterForMode(params: {
    raw: string | null;
    mode: "plain" | "e2ee";
}): void {
    const raw = params.raw;
    if (raw === null) return;
    const validation = validateAutomationRunFailureDetailEnvelopeOuterForMode({
        raw,
        mode: params.mode,
    });
    if (validation.kind !== "available") {
        throw new AutomationStoredContentReadError(
            validation.kind === "modeMismatch" ? "modeMismatch" : "contentInvalid",
        );
    }
}

/**
 * Run recipes persist a frozen target/template envelope whose nested template
 * envelope carries the Account-mode boundary. Generic stored-content envelopes
 * remain valid for other retained content fields.
 */
/**
 * The one structural V2 predicate for frozen predecessor Run bytes. It admits
 * only the released schedule/manual recipe shape, and when a durable origin is
 * supplied it binds those bytes to that exact Run arm. Current strict recipes
 * are parsed and validated by Protocol instead.
 */
export type RetainedAutomationRunExecutionInputV2 = Readonly<{
    kind: "happier_automation_run_execution_input_v1";
    targetType: "new_session" | "existing_session";
    templateVersion: number;
    templateCiphertext: string;
    origin:
        | Readonly<{ kind: "scheduled"; scheduledFor: number }>
        | Readonly<{ kind: "manual"; invokedAt: number }>;
}>;

export type RetainedAutomationRunExecutionTargetV2 =
    | Readonly<{ kind: "newSession" }>
    | Readonly<{ kind: "existingSession"; sessionId: string }>;

/**
 * Queryable persisted-bytes discriminator for retained V2 frozen input. The
 * sole producer serializes the parsed schema with `JSON.stringify`, whose
 * first field is the `kind` literal; current strict recipes serialize through
 * the canonical-JSON owner with alphabetically sorted keys and can never start
 * with this prefix. Candidate reads may prefilter on it, but the parsed
 * predicate above remains the only admission decision.
 */
export const RETAINED_AUTOMATION_RUN_EXECUTION_INPUT_V2_JSON_PREFIX =
    '{"kind":"happier_automation_run_execution_input_v1"';

function isStoredObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRetainedAutomationRunExecutionInputV2(params: {
    raw: string;
    retainedV2OriginKind?: "scheduled" | "manual";
}) {
    let raw: unknown;
    try {
        raw = JSON.parse(params.raw);
    } catch {
        return null;
    }
    if (!isStoredObject(raw)) return null;
    if (
        raw.kind !== "happier_automation_run_execution_input_v1"
        || (raw.targetType !== "new_session" && raw.targetType !== "existing_session")
        || !Number.isSafeInteger(raw.templateVersion)
        || (raw.templateVersion as number) < 0
        || typeof raw.templateCiphertext !== "string"
        || raw.templateCiphertext.length === 0
    ) return null;

    const origin = raw.origin;
    if (!isStoredObject(origin)) return null;
    const scheduled = origin.kind === "scheduled"
        && Number.isSafeInteger(origin.scheduledFor)
        && (origin.scheduledFor as number) >= 0;
    const manual = origin.kind === "manual"
        && Number.isSafeInteger(origin.invokedAt)
        && (origin.invokedAt as number) >= 0;
    if (!scheduled && !manual) return null;
    if (
        params.retainedV2OriginKind !== undefined
        && params.retainedV2OriginKind !== origin.kind
    ) return null;

    const recipe: RetainedAutomationRunExecutionInputV2 = {
        kind: raw.kind,
        targetType: raw.targetType,
        templateVersion: raw.templateVersion as number,
        templateCiphertext: raw.templateCiphertext,
        origin: scheduled
            ? { kind: "scheduled", scheduledFor: origin.scheduledFor as number }
            : { kind: "manual", invokedAt: origin.invokedAt as number },
    };

    let templateRaw: unknown;
    try {
        templateRaw = JSON.parse(recipe.templateCiphertext);
    } catch {
        return null;
    }
    const template = normalizeAutomationTemplateEnvelopeStoredRead(templateRaw);
    if (!template) {
        return null;
    }
    return { recipe, template };
}

/** Read the exact released-V2 frozen Run shape without Account-mode authority. */
export function readRetainedAutomationRunExecutionInputV2(params: {
    raw: string;
    retainedV2OriginKind?: "scheduled" | "manual";
}): RetainedAutomationRunExecutionInputV2 | null {
    return parseRetainedAutomationRunExecutionInputV2(params)?.recipe ?? null;
}

/**
 * Projects the exact released-V2 target from the predecessor reader's
 * Protocol-normalized template. Current recipes remain owned by the strict V3
 * parser, and encrypted existing-Session input without its released outer
 * target identity stays opaque rather than being guessed from mutable state.
 */
export function readRetainedAutomationRunExecutionTargetV2(params: {
    raw: string;
    mode: "plain" | "e2ee";
    retainedV2OriginKind?: "scheduled" | "manual";
}): RetainedAutomationRunExecutionTargetV2 | null {
    const retained = parseRetainedAutomationRunExecutionInputV2(params);
    if (!retained || !isRetainedAutomationRunExecutionInputV2AvailableForMode({
        retained,
        mode: params.mode,
    })) return null;
    if (retained.recipe.targetType === "new_session") {
        return { kind: "newSession" };
    }
    if (retained.template.envelope.kind === "happier_automation_template_plain_v1") {
        const payload = retained.template.envelope.payload;
        const candidate = payload && typeof payload === "object" && !Array.isArray(payload)
            ? (payload as Record<string, unknown>).existingSessionId
            : null;
        const sessionId = typeof candidate === "string" ? candidate.trim() : "";
        return sessionId ? { kind: "existingSession", sessionId } : null;
    }
    return retained.template.legacyExistingSessionId
        ? { kind: "existingSession", sessionId: retained.template.legacyExistingSessionId }
        : null;
}

function isRetainedAutomationRunExecutionInputV2AvailableForMode(params: {
    retained: NonNullable<ReturnType<typeof parseRetainedAutomationRunExecutionInputV2>>;
    mode: "plain" | "e2ee";
}): boolean {
    return !(
        (
            params.mode === "e2ee"
            && params.retained.template.envelope.kind !== "happier_automation_template_encrypted_v1"
        )
        || (
            params.mode === "plain"
            && params.retained.template.envelope.kind === "happier_automation_template_encrypted_v1"
            && params.retained.recipe.targetType !== "existing_session"
        )
    );
}

/**
 * The narrow persisted-V2 read adapter. It delegates shape and durable-origin
 * admission to the canonical frozen-Run predicate, then checks Account mode.
 */
export function validateRetainedAutomationRunExecutionInputV2OuterForMode(params: {
    raw: string;
    mode: "plain" | "e2ee";
    retainedV2OriginKind?: "scheduled" | "manual";
}): AutomationExecutionInputOuterValidation | null {
    const retained = parseRetainedAutomationRunExecutionInputV2(params);
    if (!retained) return null;
    if (!isRetainedAutomationRunExecutionInputV2AvailableForMode({
        retained,
        mode: params.mode,
    })) {
        return { kind: "modeMismatch" };
    }
    return { kind: "available", input: retained.recipe,
        templateCiphertext: retained.template.envelope.kind === "happier_automation_template_encrypted_v1"
            ? retained.template.envelope.payloadCiphertext : null };
}

/** Read the exact released-V2 frozen Run shape after Account-mode validation. */
export function readRetainedAutomationRunExecutionInputV2ForMode(params: {
    raw: string;
    mode: "plain" | "e2ee";
    retainedV2OriginKind?: "scheduled" | "manual";
}): RetainedAutomationRunExecutionInputV2 | null {
    const validation = validateRetainedAutomationRunExecutionInputV2OuterForMode(params);
    return validation?.kind === "available" ? validation.input : null;
}

/** Unattended Workflow admission has only Account custody, never retained Session keys. */
export function readRetainedAutomationRunExecutionInputForWorkflowAdmission(params: {
    raw: string; mode: "plain" | "e2ee"; retainedV2OriginKind?: "scheduled" | "manual";
}): RetainedAutomationRunExecutionInputV2 | null {
    const retained = parseRetainedAutomationRunExecutionInputV2(params);
    if (!retained || (retained.template.envelope.kind === "happier_automation_template_plain_v1") !== (params.mode === "plain")) return null;
    return retained.recipe;
}

/** A template 0.2 left encrypted can't run unattended once its Account is Plain: the person has to save it again. */
export function isRetainedAutomationRunInputEncryptedInPlainAccount(raw: string | null, mode: "plain" | "e2ee"): boolean {
    return raw !== null && mode === "plain"
        && parseRetainedAutomationRunExecutionInputV2({ raw })?.template.envelope.kind === "happier_automation_template_encrypted_v1";
}

export function assertAutomationExecutionInputEnvelopeOuterForMode(params: {
    raw: string | null;
    mode: "plain" | "e2ee";
    retainedV2OriginKind?: "scheduled" | "manual";
}): Readonly<{ templateCiphertext: string | null; evidenceCiphertext: string | null }> | undefined {
    if (params.raw === null) {
        return;
    }
    const strictRecipe = parseAutomationRunExecutionRecipeV1(params.raw);
    if (strictRecipe.kind === "available") {
        const expectedEnvelopeType = params.mode === "plain" ? "plain" : "encrypted";
        if (
            strictRecipe.recipe.template.t !== expectedEnvelopeType
            || (
                strictRecipe.recipe.triggerEvidence !== null
                && strictRecipe.recipe.triggerEvidence.t !== expectedEnvelopeType
                && !readPublicHomeMonitorEvidenceV1(strictRecipe.recipe.triggerEvidence)
            )
        ) {
            throw new AutomationStoredContentReadError("modeMismatch");
        }
        return {
            templateCiphertext: strictRecipe.recipe.template.t === "encrypted" ? strictRecipe.recipe.template.c : null,
            evidenceCiphertext: strictRecipe.recipe.triggerEvidence?.t === "encrypted" ? strictRecipe.recipe.triggerEvidence.c : null,
        };
    }
    if (params.retainedV2OriginKind === undefined) {
        throw new AutomationStoredContentReadError("contentInvalid");
    }
    const validation = validateRetainedAutomationRunExecutionInputV2OuterForMode({
        raw: params.raw,
        mode: params.mode,
        retainedV2OriginKind: params.retainedV2OriginKind,
    });
    if (validation?.kind !== "available") {
        throw new AutomationStoredContentReadError(validation?.kind ?? "contentInvalid");
    }
    return { templateCiphertext: validation.templateCiphertext, evidenceCiphertext: null };
}

import { AUTOMATION_EVENT_WATCHER_NOT_CURRENT, AUTOMATION_EVENT_WATCHER_NOT_OWNED } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { MachineAdmission } from '@happier-dev/protocol/machines/machineAccessV1';
import { z } from "zod/mini";
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { SERVER_RUNTIME_SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/entries/serverRuntimeEntries';
import { AutomationIntervalDurationMsV1Schema } from '@happier-dev/protocol/automations/automationColumnBoundsV1';
import { HOSTED_DATA_VIEW_MIN_INTERVAL_MS } from '@happier-dev/protocol/automations/automationSchedule';
import { AutomationOnceScheduleSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { AUTOMATION_TEMPLATE_ENCRYPTED_V1_KIND, AUTOMATION_TEMPLATE_PLAIN_V1_KIND, AutomationTemplateEnvelopeSchema, LegacyEncryptedAutomationTemplateEnvelopeSchema, LegacyPlainAutomationTemplateEnvelopeSchema } from '@happier-dev/protocol/automations/automationTemplateEnvelope';
import { type AutomationEventFilterPayloadSchemaValidationIssueV1 } from '@happier-dev/protocol/automations/event';

import { computeNextDueAtForAutomation, parseAutomationCronExpression } from "./automationSchedulingService";

import type {
    AutomationLegacyTemplateEnvelopeAdmission,
    AutomationScheduleInput,
} from "./automationTypes";

export const HOSTED_SQL_CONCURRENCY_UNAVAILABLE = 'hosted_sql_concurrency_unavailable';

export function readHostedSqlConcurrency() {
    return readServerConfig(process.env, SERVER_RUNTIME_SERVER_CONFIG.HAPPIER_HOSTED_SQL_CONCURRENCY);
}

export function readHostedDataViewAdmissionRefusal(sourceKind: string) {
    return sourceKind === 'database_query' && readHostedSqlConcurrency() === undefined
        ? HOSTED_SQL_CONCURRENCY_UNAVAILABLE : null;
}

export class AutomationValidationError extends Error {
    readonly statusCode: number = 400;

    constructor(message: string) {
        super(message);
        this.name = "AutomationValidationError";
    }
}

/** Account or installation currentness of a watcher selected at write admission. */
export class AutomationEventWatcherCurrentnessError extends AutomationValidationError {
    constructor(readonly code: typeof AUTOMATION_EVENT_WATCHER_NOT_CURRENT | typeof AUTOMATION_EVENT_WATCHER_NOT_OWNED
        | Extract<MachineAdmission, { kind: 'denied' }>['code']
        = AUTOMATION_EVENT_WATCHER_NOT_CURRENT) {
        super(code);
        this.name = "AutomationEventWatcherCurrentnessError";
    }
}

/**
 * The Event declaration owns the payload schema; this carries its precise
 * authoring rejection through the server's existing validation boundary.
 */
export class AutomationEventFilterValidationError extends AutomationValidationError {
    readonly code: AutomationEventFilterPayloadSchemaValidationIssueV1["code"];
    readonly issue: AutomationEventFilterPayloadSchemaValidationIssueV1;

    constructor(issue: AutomationEventFilterPayloadSchemaValidationIssueV1) {
        super("Automation Event filter does not match the current payload schema");
        this.name = "AutomationEventFilterValidationError";
        this.code = issue.code;
        this.issue = issue;
    }
}


const ScheduleSchema = z.discriminatedUnion("kind", [
    AutomationOnceScheduleSchema,
    z.strictObject({
        kind: z.literal("interval"),
        everyMs: AutomationIntervalDurationMsV1Schema,
        timezone: z.nullable(z.optional(z.string().check(z.trim(), z.minLength(1)))),
    }),
    z.strictObject({
        kind: z.literal("cron"),
        scheduleExpr: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
        timezone: z.nullable(z.optional(z.string().check(z.trim(), z.minLength(1)))),
    }),
]);


function toMessage(error: z.core.$ZodError): string {
    const issue = error.issues[0];
    if (!issue) return "Invalid automation payload";
    const path = issue.path.join(".") || "payload";
    return `${path}: ${issue.message}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function readLegacyExistingSessionTemplateAdmission(
    templateCiphertext: string,
    targetType: "new_session" | "existing_session" | null,
): AutomationLegacyTemplateEnvelopeAdmission | undefined {
    if (targetType !== "existing_session") {
        return undefined;
    }

    try {
        const parsed = JSON.parse(templateCiphertext);
        const encrypted = LegacyEncryptedAutomationTemplateEnvelopeSchema.safeParse(parsed);
        if (encrypted.success && encrypted.data.existingSessionId) {
            return {
                kind: "legacy-encrypted-existing-session-v1",
                existingSessionId: encrypted.data.existingSessionId,
            };
        }
        const plain = LegacyPlainAutomationTemplateEnvelopeSchema.safeParse(parsed);
        if (!plain.success || !plain.data.existingSessionId || !isPlainRecord(plain.data.payload)) {
            return undefined;
        }
        const payloadExistingSessionId = typeof plain.data.payload.existingSessionId === "string"
            ? plain.data.payload.existingSessionId.trim()
            : "";
        if (payloadExistingSessionId !== plain.data.existingSessionId) return undefined;
        return {
            kind: "legacy-plain-existing-session-v1",
            existingSessionId: plain.data.existingSessionId,
        };
    } catch {
        return undefined;
    }
}

export function assertAutomationTemplateEnvelopeForAccountMode(
    templateCiphertext: string,
    accountMode: "e2ee" | "plain",
    targetType: "new_session" | "existing_session" | null,
    legacyTemplateEnvelopeAdmission?: AutomationLegacyTemplateEnvelopeAdmission,
) {
    let parsed: unknown;
    try {
        parsed = JSON.parse(templateCiphertext);
    } catch {
        throw new AutomationValidationError("templateCiphertext must be valid JSON");
    }

    const currentEnvelope = AutomationTemplateEnvelopeSchema.safeParse(parsed);
    let envelope = currentEnvelope.success ? currentEnvelope.data : null;
    const canReadLegacyEnvelope = targetType === "existing_session";
    if (!envelope && legacyTemplateEnvelopeAdmission && canReadLegacyEnvelope) {
        if (legacyTemplateEnvelopeAdmission.kind === "legacy-encrypted-existing-session-v1") {
            const legacy = LegacyEncryptedAutomationTemplateEnvelopeSchema.safeParse(parsed);
            if (
                legacy.success
                && legacy.data.existingSessionId === legacyTemplateEnvelopeAdmission.existingSessionId
            ) {
                envelope = {
                    kind: legacy.data.kind,
                    payloadCiphertext: legacy.data.payloadCiphertext,
                };
            }
        } else {
            const legacy = LegacyPlainAutomationTemplateEnvelopeSchema.safeParse(parsed);
            if (
                legacy.success
                && legacy.data.existingSessionId === legacyTemplateEnvelopeAdmission.existingSessionId
                && isPlainRecord(legacy.data.payload)
                && typeof legacy.data.payload.existingSessionId === "string"
                && legacy.data.payload.existingSessionId.trim()
                === legacyTemplateEnvelopeAdmission.existingSessionId
            ) {
                envelope = {
                    kind: legacy.data.kind,
                    payload: legacy.data.payload,
                };
            }
        }
    }
    if (!envelope) {
        throw new AutomationValidationError(`templateCiphertext: ${toMessage(currentEnvelope.error!)}`);
    }

    if (accountMode === "e2ee") {
        if (envelope.kind !== AUTOMATION_TEMPLATE_ENCRYPTED_V1_KIND) {
            throw new AutomationValidationError("templateCiphertext: expected encrypted template envelope");
        }
        return envelope;
    }

    if (
        envelope.kind === AUTOMATION_TEMPLATE_ENCRYPTED_V1_KIND
        && !currentEnvelope.success
        && targetType === "existing_session"
        && legacyTemplateEnvelopeAdmission?.kind === "legacy-encrypted-existing-session-v1"
    ) {
        return envelope;
    }
    if (envelope.kind === AUTOMATION_TEMPLATE_ENCRYPTED_V1_KIND) {
        throw new AutomationValidationError(
            "templateCiphertext: encrypted templates in a plain account require an explicit retained existing_session target",
        );
    }
    if (envelope.kind !== AUTOMATION_TEMPLATE_PLAIN_V1_KIND) {
        throw new AutomationValidationError("templateCiphertext: expected plaintext or encrypted template envelope");
    }

    const sessionDekCandidate = isPlainRecord(envelope.payload)
        ? envelope.payload["sessionEncryptionKeyBase64"]
        : null;
    if (typeof sessionDekCandidate === "string" && sessionDekCandidate.trim().length > 0) {
        throw new AutomationValidationError("templateCiphertext: plaintext templates must not include sessionEncryptionKeyBase64");
    }
    return envelope;
}

function assertScheduleIsComputable(schedule: AutomationScheduleInput): void {
    const now = new Date();
    const due = computeNextDueAtForAutomation({
        now,
        scheduleKind: schedule.kind,
        everyMs: schedule.kind === "interval" ? (schedule.everyMs ?? null) : null,
        scheduleExpr: schedule.kind === "cron" ? (schedule.scheduleExpr ?? null) : null,
        timezone: schedule.timezone ?? null,
        scheduledAt: schedule.kind === "once" ? new Date(schedule.scheduledAt) : null,
    });
    if (!due) {
        throw new AutomationValidationError("schedule: unsupported or invalid schedule");
    }
}

/**
 * Canonical Automation schedule admission for every API generation and the
 * persistence owner. Keeping cadence limits and cron computability here
 * prevents V3's discriminated wire shape from becoming a second validator.
 */
export function parseAutomationScheduleInput(raw: unknown): AutomationScheduleInput {
    const parsed = ScheduleSchema.safeParse(raw);
    if (!parsed.success) {
        throw new AutomationValidationError(toMessage(parsed.error));
    }
    assertScheduleIsComputable(parsed.data);
    return parsed.data;
}

export function assertReviewedHostedDataViewStart(schedule: Readonly<{
    kind: string; scheduleExpr?: string | null; timezone?: string | null;
}>, startsAt: number, now: Date): void {
    if (schedule.kind === 'once' || startsAt < now.getTime() || (schedule.kind === 'cron'
        && computeNextDueAtForAutomation({
            now: new Date(startsAt - 1), scheduleKind: 'cron',
            scheduleExpr: schedule.scheduleExpr ?? null, everyMs: null, timezone: schedule.timezone,
        })?.getTime() !== startsAt)) {
        throw new AutomationValidationError('A reviewed start requires a future occurrence of the hosted Data View schedule');
    }
}

/** Proves the hosted minimum from the scheduler's parsed UTC cron fields. Calendar filters can only remove instants. */
export function assertHostedDataViewSchedule(schedule: Readonly<{
    kind: string; everyMs?: number | null; scheduleExpr?: string | null; timezone?: string | null;
}>): void {
    if (schedule.kind === 'once') return;
    if (schedule.kind === 'interval') {
        if ((schedule.everyMs ?? 0) < HOSTED_DATA_VIEW_MIN_INTERVAL_MS) {
            throw new AutomationValidationError('Hosted Data View interval must be at least fifteen minutes');
        }
        return;
    }
    if (schedule.kind !== 'cron' || !schedule.scheduleExpr
        || (schedule.timezone && schedule.timezone !== 'UTC' && schedule.timezone !== 'Etc/UTC')) {
        throw new AutomationValidationError('Hosted Data View cron cadence is unavailable for this timezone');
    }
    let fields;
    try {
        fields = parseAutomationCronExpression(schedule.scheduleExpr, 'UTC').fields;
    } catch {
        throw new AutomationValidationError('Hosted Data View cron schedule is invalid');
    }
    const instants = fields.hour.values.map(Number).flatMap(hour => fields.minute.values.map(Number).flatMap(minute =>
        fields.second.values.map(Number).map(second => ((hour * 60 + minute) * 60 + second) * 1_000)))
        .sort((a, b) => a - b);
    const dayMs = 24 * 60 * 60_000;
    if (instants.some((instant, index) => {
        const next = instants[index + 1] ?? instants[0]! + dayMs;
        return next - instant < HOSTED_DATA_VIEW_MIN_INTERVAL_MS;
    })) {
        throw new AutomationValidationError('Hosted Data View cron interval must be at least fifteen minutes');
    }
}

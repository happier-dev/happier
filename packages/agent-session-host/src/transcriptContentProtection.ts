import { isRecord } from '@happier-dev/protocol/actions/happierActionToolResult';
import type { TranscriptRawAgentEventV1, TranscriptRawAgentRecordV1 } from '@happier-dev/protocol';
import { NativePermissionChoicesV1Schema, type NativePermissionChoicesV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';

import type { ACPMessageData, SessionEventMessage } from './sessionMessageTypes.js';

export type TranscriptTextMask = (value: string) => string;

export function omitUnfinishedSecretTail(text: string, secrets: Iterable<string>): string {
    const unfinished = longestOverlap(secrets, (secret, length) => text.endsWith(secret.slice(0, length)), text.length);
    return text.slice(0, text.length - unfinished);
}

/** The longest proper part of any secret that `matches`. */
export function longestOverlap(
    secrets: Iterable<string>,
    matches: (secret: string, length: number) => boolean,
    textLength = Infinity,
): number {
    let longest = 0;
    for (const secret of secrets) {
        for (let length = Math.min(secret.length - 1, textLength); length > longest; length -= 1) {
            if (matches(secret, length)) longest = length;
        }
    }
    return longest;
}

function mapArray(value: readonly unknown[], project: (entry: unknown) => unknown): readonly unknown[] {
    let next: unknown[] | null = null;
    for (let index = 0; index < value.length; index += 1) {
        const entry = value[index];
        const projected = project(entry);
        if (next !== null) {
            next[index] = projected;
        } else if (projected !== entry) {
            next = value.slice(0, index);
            next.push(projected);
        }
    }
    return next ?? value;
}

function mapRecordValues(
    value: object,
    project: (key: string, entry: unknown) => unknown,
): unknown {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    const record = value as Record<string, unknown>;
    let next: Record<string, unknown> | null = null;
    for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        const entry = record[key];
        const nextEntry = project(key, entry);
        if (next !== null) {
            next[key] = nextEntry;
        } else if (nextEntry !== entry) {
            next = {};
            for (const priorKey in record) {
                if (!Object.prototype.hasOwnProperty.call(record, priorKey)) continue;
                if (priorKey === key) break;
                next[priorKey] = record[priorKey];
            }
            next[key] = nextEntry;
        }
    }
    return next ?? value;
}

/** Apply the current credential mask to decoded, authored string values. */
export function redactTranscriptContent<T>(value: T, mask: TranscriptTextMask): T {
    if (typeof value === 'string') return mask(value) as T;
    if (Array.isArray(value)) return mapArray(value, entry => redactTranscriptContent(entry, mask)) as T;
    if (value === null || typeof value !== 'object') return value;
    return mapRecordValues(value, (_key, entry) => redactTranscriptContent(entry, mask)) as T;
}

export type PermissionGrantFields = Readonly<{ allowedTools?: unknown; updatedPermissions?: unknown; execPolicyAmendment?: unknown }>;

export function readExecPolicyCommand(amendment: unknown): readonly unknown[] | undefined {
    if (amendment === null || typeof amendment !== 'object' || Array.isArray(amendment)) return undefined;
    const command = (amendment as Readonly<Record<string, unknown>>).command;
    return Array.isArray(command) ? command : undefined;
}

export function redactPermissionGrantFields<T extends PermissionGrantFields>(record: T, mask: TranscriptTextMask): T {
    const allowedTools = Array.isArray(record.allowedTools)
        ? mapArray(record.allowedTools, tool => typeof tool === 'string' ? mask(tool) : tool) : record.allowedTools;
    const updatedPermissions = record.updatedPermissions === undefined ? undefined : redactTranscriptContent(record.updatedPermissions, mask);
    const command = readExecPolicyCommand(record.execPolicyAmendment);
    const maskedCommand = command && mapArray(command, part => typeof part === 'string' ? mask(part) : part);
    if (allowedTools === record.allowedTools && updatedPermissions === record.updatedPermissions && maskedCommand === command) return record;
    return {
        ...record,
        ...(allowedTools !== record.allowedTools ? { allowedTools } : {}),
        ...(updatedPermissions !== record.updatedPermissions ? { updatedPermissions } : {}),
        ...(maskedCommand !== command ? { execPolicyAmendment: { ...record.execPolicyAmendment as object, command: maskedCommand } } : {}),
    };
}

export function redactTranscriptPermissionChoiceOffer(value: unknown, mask: TranscriptTextMask): unknown {
    if (value == null) return value;
    const offer = NativePermissionChoicesV1Schema.safeParse(value);
    if (!offer.success) return redactTranscriptContent(value, mask);
    const { origin, choices } = offer.data;
    return {
        ...offer.data,
        ...(origin?.subagentLabel !== undefined ? { origin: { ...origin, subagentLabel: mask(origin.subagentLabel) } } : {}),
        choices: choices.map(choice => ({
            ...choice,
            label: mask(choice.label),
            ...(choice.rulePreview !== undefined ? { rulePreview: mask(choice.rulePreview) } : {}),
            response: redactPermissionGrantFields(choice.response.reason !== undefined
                ? { ...choice.response, reason: mask(choice.response.reason) } : choice.response, mask),
        })),
    } satisfies NativePermissionChoicesV1;
}

export function redactTranscriptContentExcept<T extends object>(record: T, references: readonly (keyof T & string)[], mask: TranscriptTextMask): T {
    return mapRecordValues(record, (key, entry) => ((references as readonly string[]).includes(key)
        ? entry : redactTranscriptContent(entry, mask))) as T;
}

/** The literal `type`s of a union, without a catch-all arm whose `type` is any string. */
type KnownTypes<T> = T extends { type: infer K extends string } ? string extends K ? never : K : never;
type StoredAgentRecord<K extends TranscriptRawAgentRecordV1['type']> = Extract<TranscriptRawAgentRecordV1, { type: K }>;
type Projection = (record: Record<string, unknown>, mask: TranscriptTextMask) => Record<string, unknown>;

/**
 * Agent-authored fields of every body type the transcript schema (ACP and Codex bodies) and the live
 * writer know. Keyed by the schema's own type unions, so a new body type is a compile error here
 * rather than a silent fall into whole masking.
 */
const BODY_CONTENT_FIELDS = {
    message: ['message'],
    reasoning: ['message'],
    thinking: ['text'],
    'tool-call': ['input'],
    'tool-result': ['output'],
    'tool-call-result': ['output'],
    'file-edit': ['description', 'diff', 'oldContent', 'newContent'],
    'terminal-output': ['data'],
    'permission-request': ['description', 'options'],
    'context-compaction': ['sanitizedErrorPreview'],
    'helper-quiet-v1': ['summary', 'quietV1'],
    task_started: [],
    task_complete: [],
    turn_failed: [],
    turn_cancelled: [],
    turn_aborted: [],
    token_count: [],
    'permission-response': [],
    output: [],
    event: [],
} as const satisfies Record<
    KnownTypes<StoredAgentRecord<'acp'>['data']> | KnownTypes<StoredAgentRecord<'codex'>['data']> | ACPMessageData['type'],
    readonly string[]
>;

/** Agent-authored fields of every Session event type, keyed the same way. */
const EVENT_CONTENT_FIELDS = {
    message: ['message'],
    'allowed-action': ['title'],
    'runtime-config-outcome': ['message'],
    'terminal-composer-draft-blocked': ['message'],
    'context-compaction': ['sanitizedErrorPreview'],
    'worker-report': ['summary', 'deliverables', 'deviations', 'nextStep', 'appFeature'],
    'agent-quota-recovered': [],
    'agent-quota-wait': [],
    'agent-state-sharing-degraded': [],
    'connected-service-account-switch': [],
    'connected-service-account-switch-attempt': [],
    'connected-service-account-switch-deferral': [],
    'connected-service-account-switch-deferral-completed': [],
    'connected-service-account-switch-deferral-superseded': [],
    'connected-service-runtime-auth-recovery': [],
    'goal-changed': [],
    'limit-reached': [],
    'mcp-binding-usage': [],
    'permission-mode-changed': [],
    'prompt-composition': [],
    ready: [],
    switch: [],
    'task-lifecycle': [],
    'worker-update': [],
} as const satisfies Record<KnownTypes<TranscriptRawAgentEventV1> | SessionEventMessage['type'], readonly string[]>;

function redactFields(record: Record<string, unknown>, fields: readonly string[], mask: TranscriptTextMask): Record<string, unknown> {
    let next = record;
    for (const field of fields) {
        if (!(field in record)) continue;
        const value = redactTranscriptContent(record[field], mask);
        if (value !== record[field]) next = { ...next, [field]: value };
    }
    return next;
}

function redactData(record: Record<string, unknown>, project: Projection, mask: TranscriptTextMask): Record<string, unknown> {
    if (!isRecord(record.data)) return record;
    const data = project(record.data, mask);
    return data === record.data ? record : { ...record, data };
}

/**
 * A body type this writer does not know (an older or newer peer's) is Agent content, so it can
 * over-mask, never leak; its type and identity fields are routing data and stay exact.
 */
function redactUnknownBody(data: Record<string, unknown>, mask: TranscriptTextMask): Record<string, unknown> {
    return redactTranscriptContentExcept(data, ['type', 'id', 'callId', 'sidechainId'], mask);
}

function readContentFields(fields: Readonly<Record<string, readonly string[]>>, type: unknown): readonly string[] | null {
    return typeof type === 'string' && Object.hasOwn(fields, type) ? fields[type] ?? null : null;
}

function redactEventBody(data: Record<string, unknown>, mask: TranscriptTextMask): Record<string, unknown> {
    if (data.type === 'worker-update' && isRecord(data.update)) {
        const update = redactFields(data.update, ['quietV1'], mask);
        return update === data.update ? data : { ...data, update };
    }
    const fields = readContentFields(EVENT_CONTENT_FIELDS, data.type);
    return fields ? redactFields(data, fields, mask) : redactUnknownBody(data, mask);
}

function redactBody(data: Record<string, unknown>, mask: TranscriptTextMask): Record<string, unknown> {
    const fields = readContentFields(BODY_CONTENT_FIELDS, data.type);
    if (!fields) return redactUnknownBody(data, mask);
    if (data.type === 'event') return redactData(data, redactEventBody, mask);
    const next = redactFields(data, fields, mask);
    const permission = next.permission;
    if (data.type !== 'tool-call' || !isRecord(permission) || !('nativeChoices' in permission)) return next;
    const nativeChoices = redactTranscriptPermissionChoiceOffer(permission.nativeChoices, mask);
    return nativeChoices === permission.nativeChoices ? next : { ...next, permission: { ...permission, nativeChoices } };
}

/** One projection per stored content type: the schema's agent record types plus user text. */
const CONTENT_PROJECTIONS = {
    text: (content, mask) => redactFields(content, ['text'], mask),
    acp: (content, mask) => redactData(content, redactBody, mask),
    codex: (content, mask) => redactData(content, redactBody, mask),
    event: (content, mask) => redactData(content, redactEventBody, mask),
    output: (content, mask) => redactData(content, redactUnknownBody, mask),
} satisfies Record<TranscriptRawAgentRecordV1['type'] | 'text', Projection>;

/**
 * The one projection of a stored Session message onto its Agent-authored content (the field lists
 * above). Role, content and body types, ids, call ids, tool names, provider and meta are host control
 * and stay byte-identical. Shared by the live, durable and historical-import writers.
 */
export function redactSessionMessageContentSecrets(message: unknown, mask: TranscriptTextMask): unknown {
    // A bare value is text; a record without message content (delivery facts) is host control.
    if (!isRecord(message)) return redactTranscriptContent(message, mask);
    if (!isRecord(message.content)) return message;
    const content = message.content;
    const type = content.type;
    const projected = typeof type === 'string' && Object.hasOwn(CONTENT_PROJECTIONS, type)
        ? CONTENT_PROJECTIONS[type as keyof typeof CONTENT_PROJECTIONS](content, mask)
        : redactUnknownBody(content, mask);
    return projected === content ? message : { ...message, content: projected };
}

/** Provider observations can place credential text in dynamic payload keys as well as values. */
export function redactProviderObservation(value: unknown, mask: TranscriptTextMask): unknown {
    if (typeof value === 'string') return mask(value);
    if (Array.isArray(value)) return value.map(item => redactProviderObservation(item, mask));
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [mask(key), redactProviderObservation(item, mask)]));
    }
    return value;
}

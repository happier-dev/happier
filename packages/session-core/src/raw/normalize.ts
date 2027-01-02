import { isStructuredAgentQuestion } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readWorkspaceWriteRefusalReasonV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { TranscriptQuestionFormV1Schema } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { formatClaudeShellOutputMarkdown, readClaudeAssistantModelId, readClaudeRelayedShellRow, readClaudeShellOutputText } from '@happier-dev/protocol/agents/claude';
import { readReleasedOutputNonTranscriptRecordTypes } from '@happier-dev/agents/definitions/released-output-transcript-record-reader';
import { createEmptyCanonicalTurnDiffSuppressionState, rememberSuppressedEmptyCanonicalTurnDiffCallId, shouldSuppressEmptyCanonicalTurnDiffToolResult } from '@happier-dev/protocol/sessions/messages/emptyCanonicalTurnDiffSuppression';
import { resolveTranscriptBodySessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import type { EmptyCanonicalTurnDiffSuppressionState, MessageStructuredPresentationV1, SessionMessageRole } from '@happier-dev/protocol';
import { isSessionToolAnswerDeliveryMeta } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { readEmptyCanonicalTurnDiffToolCallId, shouldSuppressEmptyCanonicalTurnDiffToolCall } from '@happier-dev/protocol/sessions/messages/canonicalTurnDiffTool';
import { SessionForkVisualOriginV1Schema } from '@happier-dev/protocol/sessions/board/forkVisualCopies';
import { readSentSessionInputUserTextV1 } from '@happier-dev/protocol/prompts/systemPromptBaseV1';
import { ACP_REPLAY_IMPORT_LOCAL_ID_PREFIX, EXTERNAL_SESSION_HISTORICAL_IMPORT_LOCAL_ID_PREFIX } from '@happier-dev/protocol/sessions/external/historicalImportIdentity';
import { readSessionStopTranscriptRecordV1 } from '@happier-dev/protocol/machines/guard/sessionGuardStateV1';
import { readMultiProviderPoolSwitchV1, readSessionTransitionDivider } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { SESSION_FOLLOW_WAKE_EVENT_MESSAGE } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { readSessionMessageInvocationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageInvocationV1';
import { isSessionAllowedActionEventLocalId, TranscriptRawAgentEventV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readTranscriptPeerSenderV1, type TranscriptPeerSenderV1 } from '@happier-dev/protocol/sessions/messages/transcriptPeerSenderV1';
import { CHANGED_PLAN_OPENING, NativePermissionChoiceAnswerV1Schema, NativePermissionChoicesV1Schema, NativePermissionChoiceAvailabilityV1Schema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import type { ToolCall } from '../messages/messageTypes.js';
import { z } from 'zod/mini';

import type { MessageMeta } from "../messages/messageMetaTypes.js";
import { markUnsupportedContentMeta } from "../messages/unsupportedContentMeta.js";
import type { TranscriptObservationMetadata } from "../messages/transcriptObservationProvenance.js";
import type { TranscriptAccountActorMetadata } from "../messages/transcriptAccountActor.js";
import {
    hasSyntheticNoResponseMeta,
    markSyntheticNoResponseMeta,
    SYNTHETIC_NO_RESPONSE_TEXT,
} from "../messages/syntheticNoResponseMessageMeta.js";
import { rawRecordSchema, type AgentEvent, type RawAgentContent, type RawRecord, type UsageData } from "./schemas.js";
import { extractUsageDataFromTokenCountRecord } from "./tokenCountUsage.js";

// Normalized types
//

type NormalizedAgentContent =
    {
        type: 'text';
        text: string;
        uuid: string;
        parentUUID: string | null;
        /** Sender when another agent delivered this text into the Agent's conversation. */
        peer?: TranscriptPeerSenderV1;
    } | {
        type: 'thinking';
        thinking: string;
        uuid: string;
        parentUUID: string | null;
    } | {
        type: 'tool-call';
        id: string;
        /** Original native correlation id, when this is an inherited source projection. */
        sourceToolId?: string;
        /** Present on a permission row: it annotates the call with this id and is no call itself. */
        permission?: Pick<NonNullable<ToolCall['permission']>, 'status' | 'decision' | 'reason' | 'toolCallId' | 'turnId' | 'source' | 'nativeChoices' | 'nativeChoiceAvailability' | 'nativeChoice' | 'questionFormV1' | 'revisesPlanRequestId' | 'kind'>;
        name: string;
        input: any;
        description: string | null;
        uuid: string;
        parentUUID: string | null;
    } | {
        type: 'tool-result'
        tool_use_id: string;
        sourceToolId?: string;
        content: any;
        toolUseResult?: unknown;
        tool_use_result?: unknown;
        is_error: boolean;
        uuid: string;
        parentUUID: string | null;
        permissions?: {
            date: number;
            result: 'approved' | 'denied' | 'canceled';
            mode?: string;
            allowedTools?: string[];
            decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
        };
    } | {
        type: 'summary',
        summary: string;
    } | {
        type: 'sidechain'
        uuid: string;
        prompt: string
    };

type ToolResultPermissions = Extract<NormalizedAgentContent, { type: 'tool-result' }>['permissions'];

export type NormalizedMessage = ({
    role: 'user'
    content: {
        type: 'text';
        text: string;
    }
} | {
    role: 'agent'
    content: NormalizedAgentContent[]
} | {
    role: 'event'
    content: AgentEvent
}) & {
    id: string,
    /**
     * Materialized transcript sequence (server ordering cursor).
     * Optional for backwards compatibility with older call sites.
     */
    seq?: number,
    localId: string | null,
    createdAt: number,
    isSidechain: boolean,
    // Provider-emitted identifier linking sidechain messages to their originating tool call.
    // Used to group sub-agent threads (e.g. Claude Task sidechains) in a provider-agnostic way.
    sidechainId?: string,
    meta?: MessageMeta,
    usage?: UsageData,
    /** Validated persisted transcript snapshot; never re-resolved against the current daemon. */
    structuredPresentation?: MessageStructuredPresentationV1,
    /** Set only by canonical ACK and socket readers for a server-declared durable row update. */
    isAuthoritativeUpdate?: true,
    /** Committed tool result revision from the admitted row reader. */
    rowUpdatedAt?: number,
} & TranscriptObservationMetadata & TranscriptAccountActorMetadata;

export type RawMessageNormalizationInput = Readonly<{
    id: string;
    localId?: string | null;
    sidechainId?: string | null;
    createdAt: number;
    raw: unknown;
    seq?: number | null;
    messageRole?: SessionMessageRole | null;
    agentId?: string | null;
}>;

type RawMessageNormalizationOptions = Readonly<{
    seq?: number;
    messageRole?: SessionMessageRole | null;
    agentId?: string | null;
    sidechainId?: string | null;
}>;

let cachedNativePermissionChoiceAvailabilityListSchema: ReturnType<typeof z.array<typeof NativePermissionChoiceAvailabilityV1Schema>> | null = null;
function getNativePermissionChoiceAvailabilityListSchema() {
    return (cachedNativePermissionChoiceAvailabilityListSchema ??= z.array(NativePermissionChoiceAvailabilityV1Schema));
}
const CLAUDE_TASK_NOTIFICATION_RE = /^\s*<task-notification>/i;

function toolResultContentToText(content: unknown): string {
    if (content === null || content === undefined) return '';
    if (typeof content === 'string') return content;

    // Claude sometimes sends tool_result.content as [{ type: 'text', text: '...' }]
    if (Array.isArray(content)) {
        const maybeTextBlocks = content as Array<{ type?: unknown; text?: unknown }>;
        let isTextBlocks = true;
        for (let i = 0; i < maybeTextBlocks.length; i += 1) {
            const b = maybeTextBlocks[i];
            if (!b || typeof b !== 'object' || b.type !== 'text' || typeof b.text !== 'string') {
                isTextBlocks = false;
                break;
            }
        }
        if (isTextBlocks) {
            let out = '';
            for (let i = 0; i < maybeTextBlocks.length; i += 1) {
                out += maybeTextBlocks[i]!.text as string;
            }
            return out;
        }

        try {
            return JSON.stringify(content);
        } catch {
            return String(content);
        }
    }

    try {
        return JSON.stringify(content);
    } catch {
        return String(content);
    }
}

function readPermissionOutcome(value: unknown): 'approved' | 'denied' | 'canceled' | undefined {
    return value === 'approved' || value === 'denied' || value === 'canceled' ? value : undefined;
}

function readPermissionDecision(value: unknown): NonNullable<ToolCall['permission']>['decision'] {
    return value === 'approved'
        || value === 'approved_for_session'
        || value === 'approved_execpolicy_amendment'
        || value === 'denied'
        || value === 'abort'
        ? value : undefined;
}

function normalizeToolResultPermissions(rawPermissions: unknown): ToolResultPermissions {
    if (!rawPermissions || typeof rawPermissions !== 'object') return undefined;
    const record = rawPermissions as Record<string, unknown>;
    const date = typeof record.date === 'number' ? record.date : undefined;
    const result = readPermissionOutcome(record.result);
    const mode = typeof record.mode === 'string' ? record.mode : undefined;
    const allowedTools = Array.isArray(record.allowedTools)
        ? record.allowedTools.filter((tool): tool is string => typeof tool === 'string')
        : undefined;
    const decision = readPermissionDecision(record.decision);

    if (date === undefined || result === undefined) return undefined;
    return {
        date,
        result,
        ...(mode !== undefined ? { mode } : {}),
        ...(allowedTools !== undefined ? { allowedTools } : {}),
        ...(decision !== undefined ? { decision } : {}),
    };
}

function isClaudeTaskNotificationText(text: string): boolean {
    const raw = String(text ?? '');
    // Claude Code emits these as user-text messages; they are redundant with task sidechain transcripts
    // and make the main session transcript unreadable.
    return CLAUDE_TASK_NOTIFICATION_RE.test(raw);
}

function maybeParseJsonString(value: unknown): unknown {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (!trimmed) return value;
    const first = trimmed[0];
    if (first !== '{' && first !== '[') return value;
    try {
        return JSON.parse(trimmed) as unknown;
    } catch {
        return value;
    }
}

function normalizeExplicitSidechainId(sidechainId: string | null | undefined): string | undefined {
    return typeof sidechainId === 'string' && sidechainId.trim().length > 0
        ? sidechainId.trim()
        : undefined;
}

export type RawMessageNormalizationSequenceState = EmptyCanonicalTurnDiffSuppressionState;

type ContextCompactionAgentEvent = Extract<AgentEvent, { type: 'context-compaction' }>;
const storedAgentEventSchema = createStoredReadSchema(TranscriptRawAgentEventV1Schema);

function isContextCompactionPhase(value: unknown): value is ContextCompactionAgentEvent['phase'] {
    return value === 'started' || value === 'progress' || value === 'completed' || value === 'failed' || value === 'cancelled';
}

function isContextCompactionAgentEvent(value: unknown): value is ContextCompactionAgentEvent {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return record.type === 'context-compaction' && isContextCompactionPhase(record.phase);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type RawTranscriptEventEnvelope = {
    role: 'agent';
    content: { type: 'event'; data?: unknown } | { type: 'acp'; data: { type: 'event'; data?: unknown } };
};

export function isRawTranscriptEventRecord(input: unknown): input is RawTranscriptEventEnvelope {
    if (!isPlainRecord(input) || input.role !== 'agent' || !isPlainRecord(input.content)) return false;
    const { content } = input;
    return content.type === 'event'
        || (content.type === 'acp' && isPlainRecord(content.data) && content.data.type === 'event');
}

export function readRawTranscriptEventPayload({ content }: RawTranscriptEventEnvelope): unknown {
    return (content.type === 'event' ? content : content.data).data;
}

type VisitorTranscriptEventVisibility = 'visible' | 'hidden' | 'waiting' | 'settled';

const USAGE_EVIDENCE_EVENT_TYPES = [
    'mcp-binding-usage', 'prompt-composition',
] as const satisfies readonly AgentEvent['type'][];

const HIDDEN_OWNER_EVENT_TYPES = [
    'connected-service-account-switch-attempt', 'connected-service-account-switch-deferral',
    'connected-service-account-switch-deferral-completed', 'connected-service-account-switch-deferral-superseded',
    'agent-state-sharing-degraded',
] as const satisfies readonly AgentEvent['type'][];

const ALWAYS_HIDDEN_VISITOR_EVENT_TYPES: ReadonlySet<string> = new Set([
    ...USAGE_EVIDENCE_EVENT_TYPES, ...HIDDEN_OWNER_EVENT_TYPES,
]);

const OWNER_EVENT_TYPES: ReadonlySet<AgentEvent['type']> = new Set<AgentEvent['type']>([
    ...HIDDEN_OWNER_EVENT_TYPES, 'connected-service-account-switch', 'connected-service-runtime-auth-recovery',
    'agent-quota-wait', 'agent-quota-recovered', 'limit-reached', 'terminal-composer-draft-blocked',
]);

/** This is usable without opening the envelope only for kinds that are always hidden. */
export function isAlwaysHiddenVisitorTranscriptEventLocalId(localId: string | null): boolean {
    if (!localId) return false;
    const separator = localId.indexOf(':');
    return separator > 0 && separator < localId.length - 1
        && ALWAYS_HIDDEN_VISITOR_EVENT_TYPES.has(localId.slice(0, separator));
}

/** A wait before one of these is over: the limit or sign-in is back, or another account took over. */
const SETTLES_WAIT: ReadonlySet<AgentEvent['type']> = new Set<AgentEvent['type']>([
    'agent-quota-recovered', 'connected-service-runtime-auth-recovery', 'connected-service-account-switch',
]);

/**
 * Whether an event row is the owner's alone, so that a visitor's frame doesn't draw it. The computer's own sentences
 * (a missing plugin, a terminal that didn't open, a link to billing) can name anything of the owner's; only the
 * records among them that the App words by itself stay.
 */
export function classifyVisitorTranscriptEvent(event: AgentEvent, localId?: string | null): VisitorTranscriptEventVisibility {
    if (event.type === 'message' && event.message === ''
        && (event.visitorWaitV1 === 'waiting' || event.visitorWaitV1 === 'settled')) return event.visitorWaitV1;
    if (event.type === 'agent-quota-wait' || event.type === 'limit-reached'
        || (event.type === 'terminal-composer-draft-blocked' && event.reason === 'idle_draft_guard')
        || (event.type === 'connected-service-runtime-auth-recovery' && event.status !== 'recovered')) return 'waiting';
    if (SETTLES_WAIT.has(event.type)) return 'settled';
    if (ALWAYS_HIDDEN_VISITOR_EVENT_TYPES.has(event.type)) return 'hidden';
    return isOwnerOnlyEvent(event, localId) ? 'hidden' : 'visible';
}

export function isOwnerOnlyEvent(event: AgentEvent, localId: string | null | undefined): boolean {
    // Without a value for every change the row falls back to the computer's sentence; a launch option can hold a folder.
    if (event.type === 'runtime-config-outcome') return !event.changes?.length
        || event.changes.some(change => change.key === 'launchOption' || (change.effective ?? change.requested ?? null) === null);
    if (event.type !== 'message') return OWNER_EVENT_TYPES.has(event.type);
    const row = { localId: localId ?? null, event };
    if (readSessionTransitionDivider(row)) return readMultiProviderPoolSwitchV1(row) !== null;
    return event.message !== SESSION_FOLLOW_WAKE_EVENT_MESSAGE
        && readSessionStopTranscriptRecordV1(event) === null && readSessionMessageInvocationV1(event) === null;
}

/** Use the same retained-event reader as the raw transcript normalizer. */
export function readStoredRawTranscriptEvent(raw: RawTranscriptEventEnvelope): AgentEvent | null {
    const parsed = storedAgentEventSchema.safeParse(readRawTranscriptEventPayload(raw));
    return parsed.success ? parsed.data : null;
}

function readExplicitAgentEvent(raw: RawRecord) {
    if (!isRawTranscriptEventRecord(raw)) return null;
    const payload = readRawTranscriptEventPayload(raw);
    const parsed = raw.content.type === 'event'
        ? { success: true as const, data: payload as AgentEvent }
        : storedAgentEventSchema.safeParse(payload);
    return { payload, parsed };
}

function readRecordString(value: unknown, key: string): string | null {
    if (!isPlainRecord(value)) return null;
    const raw = value[key];
    return typeof raw === 'string' ? raw : null;
}

/** The canonical parser, not a second kind inventory, decides whether a presentation tag is known. */
function isUnknownPresentationKind(input: unknown, issues: readonly z.core.$ZodIssue[]): boolean {
    return issues.length > 0 && issues.every((issue) => {
        if (issue.code !== 'invalid_union' || issue.discriminator !== 'type' || issue.errors.length > 0) return false;
        let value: unknown = input;
        for (const key of issue.path) {
            if (!isPlainRecord(value) || typeof key !== 'string') return false;
            value = value[key];
        }
        return typeof value === 'string' && value.trim().length > 0;
    });
}

function unparsedRawMessage(input: Readonly<{
    id: string; localId: string | null; createdAt: number; seq?: number;
    role: 'user' | 'agent'; sidechainId?: string; meta?: MessageMeta;
}>): NormalizedMessage {
    const { role, sidechainId, meta, ...identity } = input;
    const kind = role === 'user' ? 'unparsed-user-message' : 'unparsed-agent-message';
    const text = role === 'user' ? '[Unparsed user message]' : '[Unparsed agent message]';
    return role === 'user'
        ? { ...identity, role, ...(sidechainId ? { sidechainId } : {}), isSidechain: Boolean(sidechainId),
            content: { type: 'text', text }, meta: markUnsupportedContentMeta(meta, kind) }
        : { ...identity, role, isSidechain: false,
            content: [{ type: 'text', text, uuid: input.id, parentUUID: null }], meta: markUnsupportedContentMeta(meta, kind) };
}

function readSingleTextContentBlock(value: unknown): string | null {
    if (!Array.isArray(value) || value.length !== 1) return null;
    const block = value[0];
    if (!isPlainRecord(block) || block.type !== 'text') return null;
    return typeof block.text === 'string' ? block.text : null;
}

function isClaudeSyntheticNoResponseOutputData(value: unknown): boolean {
    if (!isPlainRecord(value) || value.type !== 'assistant') return false;
    const message = value.message;
    if (!isPlainRecord(message)) return false;
    const model = readRecordString(value, 'model') ?? readRecordString(message, 'model');
    return model === '<synthetic>'
        && readSingleTextContentBlock(message.content)?.trim() === SYNTHETIC_NO_RESPONSE_TEXT;
}

/**
 * 0.2 CLIs (PR #702, `formatClaudePeerMessageText`) persist Claude peer deliveries as raw `user`
 * output rows with `origin.kind === 'peer'` and a `From <sender>:` label on the body. They are
 * the delivering agent's text, not user input. Current CLIs commit the clean body with a `peer`
 * sidecar instead; remove this reader once 0.2 peer rows are no longer readable history.
 */
function readLegacyClaudePeerOutput(data: unknown): Readonly<{ text: string; peer: TranscriptPeerSenderV1 }> | null {
    if (!isPlainRecord(data) || data.type !== 'user' || !isPlainRecord(data.origin) || data.origin.kind !== 'peer') return null;
    const content = isPlainRecord(data.message) ? data.message.content : undefined;
    if (typeof content !== 'string') return null;
    const name = typeof data.origin.name === 'string' && data.origin.name.trim() ? data.origin.name.trim() : null;
    const label = `From ${name ?? 'Peer'}:\n\n`;
    return {
        text: content.startsWith(label) ? content.slice(label.length) : content,
        peer: { name, handback: data.origin.handback === true },
    };
}

function shouldKeepNormalizedEventRoleOutput(message: NormalizedMessage, messageRole: SessionMessageRole | null | undefined): boolean {
    if (messageRole !== 'event') return true;
    if (message.role !== 'agent') return false;
    if (hasSyntheticNoResponseMeta(message.meta)) return true;
    return message.content.some((content) =>
        content.type === 'thinking'
        || content.type === 'tool-call'
        || content.type === 'tool-result'
    );
}

function filterNormalizedEventRoleOutput(
    message: NormalizedMessage,
    messageRole: SessionMessageRole | null | undefined,
): NormalizedMessage | null {
    return shouldKeepNormalizedEventRoleOutput(message, messageRole) ? message : null;
}

export function createRawMessageNormalizationSequenceState(): RawMessageNormalizationSequenceState {
    return createEmptyCanonicalTurnDiffSuppressionState();
}

function filterSuppressedEmptyCanonicalTurnDiffToolResults(
    message: NormalizedMessage,
    state: RawMessageNormalizationSequenceState,
): NormalizedMessage | null {
    const suppressedEmptyCanonicalTurnDiffCallIds = state.suppressedEmptyCanonicalTurnDiffCallIds;
    if (message.role !== 'agent') {
        return message;
    }

    let didFilter = false;
    const matchedCallIds = new Set<string>();
    const content = message.content.filter((item) => {
        if (item.type !== 'tool-result') {
            return true;
        }
        const shouldFilter = shouldSuppressEmptyCanonicalTurnDiffToolResult(state, item.tool_use_id, item.content, matchedCallIds);
        if (shouldFilter) didFilter = true;
        return !shouldFilter;
    });
    for (const callId of matchedCallIds) {
        suppressedEmptyCanonicalTurnDiffCallIds.delete(callId);
    }
    if (!didFilter) return message;
    if (content.length === 0) return null;
    return {
        ...message,
        content,
    };
}

const ADMITTED_RAW_RECORD_TOKEN = Symbol('AdmittedRawRecord');

let unwrapAdmittedRawRecord!: (admitted: AdmittedRawRecord) => Readonly<{ raw: RawRecord; bodyRole: SessionMessageRole | null }>;

/**
 * Owner-minted handle proving a raw record already passed `rawRecordSchema.safeParse`
 * inside `@happier-dev/session-core/raw`, alongside the pre-parse Codex/ACP body role
 * before schema stripping. Cannot be constructed by callers outside this module.
 */
export class AdmittedRawRecord {
    readonly #raw: RawRecord;
    readonly #bodyRole: SessionMessageRole | null;

    static {
        unwrapAdmittedRawRecord = (admitted) => {
            if (!(admitted instanceof AdmittedRawRecord) || !(#raw in admitted)) {
                throw new TypeError('Expected an AdmittedRawRecord produced by parseAdmittedRawRecord');
            }
            return { raw: admitted.#raw, bodyRole: admitted.#bodyRole };
        };
    }

    constructor(token: symbol, raw: RawRecord, bodyRole: SessionMessageRole | null) {
        if (token !== ADMITTED_RAW_RECORD_TOKEN) {
            throw new TypeError('AdmittedRawRecord must be created via parseAdmittedRawRecord');
        }
        this.#raw = raw;
        this.#bodyRole = bodyRole;
    }

    get record(): RawRecord {
        return this.#raw;
    }
}

function readPreParseBodyRole(rawInput: unknown): SessionMessageRole | null {
    const rawContent = isPlainRecord(rawInput) && isPlainRecord(rawInput.content) ? rawInput.content : null;
    if (!rawContent || (rawContent.type !== 'acp' && rawContent.type !== 'codex')) return null;
    return resolveTranscriptBodySessionMessageRole({ protocol: rawContent.type, body: rawContent.data });
}

/** Validates an unknown candidate once at the session-core owner boundary. */
export function parseAdmittedRawRecord(rawInput: unknown): AdmittedRawRecord | null {
    const parsed = rawRecordSchema.safeParse(rawInput);
    if (!parsed.success) return null;
    return new AdmittedRawRecord(ADMITTED_RAW_RECORD_TOKEN, parsed.data as RawRecord, readPreParseBodyRole(rawInput));
}

export type AdmittedRawMessageNormalizationInput = Omit<RawMessageNormalizationInput, 'raw'> & Readonly<{
    admitted: AdmittedRawRecord;
}>;

export function normalizeAdmittedRawMessageInSequence(
    input: AdmittedRawMessageNormalizationInput,
    state: RawMessageNormalizationSequenceState,
): NormalizedMessage | null {
    const { raw } = unwrapAdmittedRawRecord(input.admitted);
    const emptyTurnDiffCallId = readEmptyCanonicalTurnDiffToolCallId(raw);
    const normalized = normalizeAdmittedRawMessage(
        input.id,
        typeof input.localId === 'string' ? input.localId : null,
        input.createdAt,
        input.admitted,
        {
            seq: typeof input.seq === 'number' ? input.seq : undefined,
            messageRole: input.messageRole ?? undefined,
            agentId: input.agentId,
            sidechainId: input.sidechainId ?? undefined,
        },
    );
    if (!normalized) {
        if (emptyTurnDiffCallId) {
            rememberSuppressedEmptyCanonicalTurnDiffCallId(state, emptyTurnDiffCallId);
        }
        return null;
    }

    return filterSuppressedEmptyCanonicalTurnDiffToolResults(
        normalized,
        state,
    );
}

export function normalizeRawMessageInSequence(
    input: RawMessageNormalizationInput,
    state: RawMessageNormalizationSequenceState,
): NormalizedMessage | null {
    const emptyTurnDiffCallId = readEmptyCanonicalTurnDiffToolCallId(input.raw);
    const normalized = normalizeRawMessage(
        input.id,
        typeof input.localId === 'string' ? input.localId : null,
        input.createdAt,
        input.raw,
        {
            seq: typeof input.seq === 'number' ? input.seq : undefined,
            messageRole: input.messageRole ?? undefined,
            agentId: input.agentId,
            sidechainId: input.sidechainId ?? undefined,
        },
    );
    if (!normalized) {
        if (emptyTurnDiffCallId) {
            rememberSuppressedEmptyCanonicalTurnDiffCallId(state, emptyTurnDiffCallId);
        }
        return null;
    }

    return filterSuppressedEmptyCanonicalTurnDiffToolResults(
        normalized,
        state,
    );
}

export function normalizeRawMessages(items: ReadonlyArray<RawMessageNormalizationInput>): NormalizedMessage[] {
    const state = createRawMessageNormalizationSequenceState();
    const out: NormalizedMessage[] = [];
    for (const item of items) {
        const normalized = normalizeRawMessageInSequence(item, state);
        if (normalized) out.push(normalized);
    }
    return out;
}

/**
 * An Agent's own history holds what Happier sent it, so an imported message shows the person's words. The row keeps
 * what the Agent holds: a repeated import compares it.
 */
function readImportedUserMeta(raw: Extract<RawRecord, { role: 'user' }>, localId: string | null): MessageMeta | undefined {
    if (!localId?.startsWith(ACP_REPLAY_IMPORT_LOCAL_ID_PREFIX)
        && !localId?.startsWith(EXTERNAL_SESSION_HISTORICAL_IMPORT_LOCAL_ID_PREFIX)) return raw.meta;
    const words = readSentSessionInputUserTextV1(raw.content.text);
    return words === raw.content.text || !words.trim() ? raw.meta : { ...raw.meta, displayText: words };
}

function normalizeRawMessageFromRaw(
    id: string,
    localId: string | null,
    createdAt: number,
    rawInput: unknown,
    opts?: RawMessageNormalizationOptions,
): NormalizedMessage | null {
    const seq = typeof opts?.seq === 'number' && Number.isFinite(opts.seq) ? Math.trunc(opts.seq) : undefined;
    const sidechainId = normalizeExplicitSidechainId(opts?.sidechainId);

    if (isSessionAllowedActionEventLocalId(localId)) return null;

    // Zod transform handles normalization during validation
    const parsed = rawRecordSchema.safeParse(rawInput);
    if (!parsed.success) {
        if (isPlainRecord(rawInput) && rawInput.role === 'agent' && isUnknownPresentationKind(rawInput, parsed.error.issues)) return null;
        // Never log full raw messages in production: tool outputs and user text may contain secrets.
        // Keep enough context for debugging in dev builds only.
        console.error(`[typesRaw] Message validation failed (id=${id})`);
        if ((globalThis as { __DEV__?: boolean }).__DEV__) {
            const contentType = (rawInput as any)?.content?.type;
            const dataType = (rawInput as any)?.content?.data?.type;
            const provider = (rawInput as any)?.content?.agentId;
            const toolName =
                contentType === 'codex'
                    ? (rawInput as any)?.content?.data?.name
                    : contentType === 'acp'
                        ? (rawInput as any)?.content?.data?.name
                        : null;
            const callId =
                contentType === 'codex'
                    ? (rawInput as any)?.content?.data?.callId
                    : contentType === 'acp'
                        ? (rawInput as any)?.content?.data?.callId
                        : null;

            console.error('Zod issues:', JSON.stringify(parsed.error.issues, null, 2));
            console.error('Raw summary:', {
                role: (rawInput as any)?.role,
                contentType,
                dataType,
                provider,
                toolName: typeof toolName === 'string' ? toolName : undefined,
                callId: typeof callId === 'string' ? callId : undefined,
            });
        }
        const raw = isPlainRecord(rawInput) ? rawInput : null;
        return unparsedRawMessage({ id, localId, createdAt, ...(seq !== undefined ? { seq } : {}),
            role: raw?.role === 'user' ? 'user' : 'agent', sidechainId,
            // Unparsed metadata is retained only with the existing diagnostic marker at this read boundary.
            meta: raw?.meta as MessageMeta | undefined });
    }
    return normalizeParsedRawRecord(id, localId, createdAt, parsed.data as RawRecord, seq, sidechainId, opts);
}

/** Recognizes rows whose legacy Claude rendering depends on Session identity. */
export function isPossibleClaudeRelayedShellRow(raw: unknown): boolean {
    if (!isPlainRecord(raw) || raw.role !== 'user' || !isPlainRecord(raw.content)) return false;
    if (raw.content.type !== 'text' || typeof raw.content.text !== 'string') return false;
    return readClaudeRelayedShellRow({
        text: raw.content.text,
        agentId: 'claude',
        sentFrom: isPlainRecord(raw.meta) ? raw.meta.sentFrom : undefined,
    }) !== null;
}

function normalizeParsedRawRecord(
    id: string,
    localId: string | null,
    createdAt: number,
    raw: RawRecord,
    seq: number | undefined,
    sidechainId: string | undefined,
    opts?: RawMessageNormalizationOptions,
): NormalizedMessage | null {
    if (isSessionAllowedActionEventLocalId(localId)) return null;
    const event = readExplicitAgentEvent(raw);
    if (event) {
        if (!event.parsed.success) {
            if (isUnknownPresentationKind(event.payload, event.parsed.error.issues)) return null;
            return unparsedRawMessage({ id, localId, createdAt, ...(seq !== undefined ? { seq } : {}),
                role: 'agent', meta: raw.meta });
        }
        if (event.parsed.data.type === 'allowed-action') return null;
        return {
            id,
            ...(seq !== undefined ? { seq } : {}),
            localId,
            createdAt,
            role: 'event',
            isSidechain: false,
            content: event.parsed.data,
            ...(raw.role === 'agent' && raw.content.type === 'acp' ? { meta: raw.meta } : {}),
        } satisfies NormalizedMessage;
    }
    if (raw.role === 'agent' && (raw.content.type === 'codex' || raw.content.type === 'acp')) {
        const data = raw.content.data;
        if (data.type === 'task_complete' || data.type === 'turn_cancelled'
            || data.type === 'turn_failed' || data.type === 'turn_aborted') {
            return {
                id, localId, createdAt, ...(seq !== undefined ? { seq } : {}),
                role: 'event', isSidechain: false,
                ...(typeof data.sidechainId === 'string' ? { sidechainId: data.sidechainId } : {}),
                content: { type: 'task-lifecycle', event: data.type,
                    ...(typeof data.id === 'string' ? { id: data.id } : {}),
                    ...(typeof data.cause === 'string' ? { cause: data.cause } : {}),
                },
                meta: raw.meta,
            } satisfies NormalizedMessage;
        }
    }

    if (raw.role === 'user' && isSessionToolAnswerDeliveryMeta(raw.meta)) return null;

    if (raw.role === 'user') {
        // 0.2 CLIs relayed Claude shell rows verbatim. Current native transcripts are projected at the source.
        const shellRow = readClaudeRelayedShellRow({
            text: raw.content.text,
            agentId: opts?.agentId,
            sentFrom: raw.meta?.sentFrom,
        });
        if (shellRow?.kind === 'output') {
            const output = readClaudeShellOutputText(shellRow);
            if (output === null) return null;
            const text = formatClaudeShellOutputMarkdown(output);
            return {
                id,
                ...(seq !== undefined ? { seq } : {}),
                localId,
                createdAt,
                role: 'agent',
                content: [{ type: 'text', text, uuid: id, parentUUID: null }],
                ...(sidechainId ? { sidechainId } : {}),
                isSidechain: Boolean(sidechainId),
                meta: { ...raw.meta, phase: 'commentary' },
            };
        }
        return {
            id,
            ...(seq !== undefined ? { seq } : {}),
            localId,
            createdAt,
            role: 'user',
            content: shellRow ? { ...raw.content, text: shellRow.command } : raw.content,
            ...(sidechainId ? { sidechainId } : {}),
            isSidechain: Boolean(sidechainId),
            meta: readImportedUserMeta(raw, localId),
        };
    }
    if (raw.role === 'agent') {
        const metaSidechainIdRaw =
            raw.meta && typeof (raw.meta as any).sidechainId === 'string'
                ? (raw.meta as any).sidechainId
                : (
                    raw.meta && typeof (raw.meta as any).sidechain_id === 'string'
                        ? (raw.meta as any).sidechain_id
                        : undefined
                );
        const metaSidechainId =
            typeof metaSidechainIdRaw === 'string' && metaSidechainIdRaw.trim().length > 0
                ? metaSidechainIdRaw.trim()
                : undefined;
        const metaIsSidechain =
            raw.meta && typeof (raw.meta as any).isSidechain === 'boolean'
                ? Boolean((raw.meta as any).isSidechain)
                : (
                    raw.meta && typeof (raw.meta as any).is_sidechain === 'boolean'
                        ? Boolean((raw.meta as any).is_sidechain)
                        : false
                );

        const getOutputSidechainId = (data: any): string | undefined => {
            const rawId =
                typeof data?.sidechainId === 'string'
                    ? data.sidechainId
                    : (typeof data?.sidechain_id === 'string' ? data.sidechain_id : undefined);
            return typeof rawId === 'string' && rawId.trim().length > 0 ? rawId.trim() : undefined;
        };

        const getOutputIsSidechain = (data: any): boolean => {
            if (typeof data?.isSidechain === 'boolean') return Boolean(data.isSidechain);
            if (typeof data?.is_sidechain === 'boolean') return Boolean(data.is_sidechain);
            return false;
        };

        const resolveStructuredContentSidechain = (data: any): Readonly<{
            sidechainId?: string;
            isSidechain: boolean;
        }> => {
            const sidechainId = metaSidechainId ?? getOutputSidechainId(data);
            const legacyIsSidechain = getOutputIsSidechain(data);
            return {
                ...(sidechainId ? { sidechainId } : {}),
                isSidechain: Boolean(sidechainId) || legacyIsSidechain || metaIsSidechain,
            };
        };

        // Retained reasoning and live thinking share one presentation channel.
        // Preserve the content for transcript readers without making it an assistant reply.
        if ((raw.content.type === 'codex' || raw.content.type === 'acp') && raw.content.data.type === 'reasoning') {
            const data = raw.content.data;
            const structuredSidechain = resolveStructuredContentSidechain(data);
            return {
                id, localId, createdAt, ...(seq !== undefined ? { seq } : {}),
                role: 'agent',
                isSidechain: structuredSidechain.isSidechain,
                ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                content: [{ type: 'thinking', thinking: typeof data.message === 'string' ? data.message : '', uuid: id, parentUUID: null }],
                meta: raw.meta,
            } satisfies NormalizedMessage;
        }

        type OutputAssistantData = {
            type: 'assistant';
            uuid?: string | null;
            parentUuid?: string | null;
            message: { content: string | RawAgentContent[]; usage?: UsageData };
        };

        const isOutputAssistantData = (value: unknown): value is OutputAssistantData => {
            if (!value || typeof value !== 'object') return false;
            const v = value as Record<string, unknown>;
            if (v.type !== 'assistant') return false;
            const message = v.message;
            if (!message || typeof message !== 'object') return false;
            const content = (message as Record<string, unknown>).content;
            return typeof content === 'string' || Array.isArray(content);
        };

        type OutputUserData = {
            type: 'user';
            uuid?: string | null;
            parentUuid?: string | null;
            toolUseResult?: unknown | null;
            message: { content: string | RawAgentContent[] };
        };

        const isOutputUserData = (value: unknown): value is OutputUserData => {
            if (!value || typeof value !== 'object') return false;
            const v = value as Record<string, unknown>;
            if (v.type !== 'user') return false;
            const message = v.message;
            if (!message || typeof message !== 'object') return false;
            const content = (message as Record<string, unknown>).content;
            return typeof content === 'string' || Array.isArray(content);
        };

			        if (raw.content.type === 'output') {
            const outputData: unknown = raw.content.data;
            const outputOrigin = isPlainRecord(outputData) ? outputData.origin : null;
            const nativeTaskNotification = isPlainRecord(outputOrigin) && outputOrigin.kind === 'task-notification';
            // cli-v0.2.13 persisted settled native task results with isMeta. Only that
            // single correlated result is compatibility data, not arbitrary metadata.
            const nativeTaskResult = nativeTaskNotification
                && isOutputUserData(raw.content.data) && Array.isArray(raw.content.data.message.content)
                && raw.content.data.message.content.length === 1
                && raw.content.data.message.content.every(block => isPlainRecord(block)
                    && block.type === 'tool_result' && typeof block.tool_use_id === 'string'
                    && typeof outputOrigin.toolUseId === 'string' && outputOrigin.toolUseId === block.tool_use_id);
            if (raw.content.data.isMeta && !nativeTaskResult) {
                return null;
            }

            // Skip compact summary messages
            if (raw.content.data.isCompactSummary) {
                return null;
            }

            if (isClaudeSyntheticNoResponseOutputData(raw.content.data)) {
                const outputUuid = readRecordString(raw.content.data, 'uuid') ?? id;
                return {
                    id,
                    ...(seq !== undefined ? { seq } : {}),
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'text',
                        text: SYNTHETIC_NO_RESPONSE_TEXT,
                        uuid: outputUuid,
                        parentUUID: null,
                    }],
                    meta: markSyntheticNoResponseMeta(raw.meta),
                } satisfies NormalizedMessage;
            }

            // Legacy Claude output rows from predecessor writers use the native plugin's
            // classification. Unknown event types retain their unsupported-content diagnostic.
            if (typeof raw.content.data.type === 'string' && readReleasedOutputNonTranscriptRecordTypes().has(raw.content.data.type)) {
                return null;
            }

            // Progress can carry sidechain data used by native observers, but is not a UI row.
            if (raw.content.data.type === 'progress') {
                return null;
            }

            // Claude Code "system" output payloads (e.g. `stop_hook_summary`, `away_summary`) are
            // informational only and are not part of the agent transcript. Drop them so they don't
            // surface as `[Unsupported agent output]` placeholders.
            if ((raw.content.data as { type?: unknown }).type === 'system') {
                return null;
            }

		            // Handle Assistant messages (including sidechains)
		            if (isOutputAssistantData(raw.content.data)) {
		                const outputUuid = raw.content.data.uuid ?? id;

		                const isRecord = (value: unknown): value is Record<string, unknown> =>
		                    typeof value === 'object' && value !== null;

	                // Claude's streaming API encodes sidechains via parent_tool_use_id.
	                // Map that to the provider-agnostic `sidechainId` so reducer sidechain linking can attach
	                // sub-agent transcripts to the originating tool call and keep them out of the main transcript.
	                const claudeParentToolUseId =
	                    typeof (raw.content.data as any).parent_tool_use_id === 'string'
                        ? String((raw.content.data as any).parent_tool_use_id)
	                        : undefined;
		                let content: NormalizedAgentContent[] = [];
                        const assistantRawContent = raw.content.data.message.content;
                        if (typeof assistantRawContent === 'string') {
                            content.push({
                                type: 'text',
                                text: assistantRawContent,
                                uuid: outputUuid,
                                parentUUID: raw.content.data.parentUuid ?? null,
                            });
                        } else {
		                    for (const cRaw of assistantRawContent) {
			                        if (!isRecord(cRaw) || typeof cRaw.type !== 'string') continue;
			                        if (cRaw.type === 'text') {
			                            content.push({
			                                ...(cRaw as Record<string, unknown>),  // WOLOG: Preserve all fields including unknown ones
			                                uuid: outputUuid,
			                                parentUUID: raw.content.data.parentUuid ?? null
			                            } as NormalizedAgentContent);
			                        } else if (cRaw.type === 'thinking') {
			                            content.push({
			                                ...(cRaw as Record<string, unknown>),  // WOLOG: Preserve all fields including unknown ones (signature, etc.)
			                                uuid: outputUuid,
			                                parentUUID: raw.content.data.parentUuid ?? null
			                            } as NormalizedAgentContent);
			                        } else if (cRaw.type === 'tool_use') {
		                                let description: string | null = null;
		                                const input = cRaw.input;
		                                if (isRecord(input) && typeof input.description === 'string') {
		                                    description = input.description;
			                            }
			                            content.push({
			                                ...(cRaw as Record<string, unknown>),  // WOLOG: Preserve all fields including unknown ones
			                                type: 'tool-call',
			                                description,
			                                uuid: outputUuid,
			                                parentUUID: raw.content.data.parentUuid ?? null
	                                } as NormalizedAgentContent);
	                        }
	                    }
	                }
                    const sidechainId = metaSidechainId ?? getOutputSidechainId(raw.content.data) ?? claudeParentToolUseId;
                    const legacyIsSidechain = getOutputIsSidechain(raw.content.data);
                    const childModelId = sidechainId ? readClaudeAssistantModelId(raw.content.data) : null;
	                  return filterNormalizedEventRoleOutput({
	                        id,
	                        ...(seq !== undefined ? { seq } : {}),
	                        localId,
	                        createdAt,
	                      role: 'agent',
	                      sidechainId,
	                      isSidechain: Boolean(sidechainId) || legacyIsSidechain || metaIsSidechain,
	                      content,
	                      meta: childModelId ? { ...raw.meta, sidechainAssistantModelId: childModelId } : raw.meta,
	                      usage: raw.content.data.message.usage
	                  }, opts?.messageRole);
	            } else if (isOutputUserData(raw.content.data)) {
	                const outputUuid = raw.content.data.uuid ?? id;

                const claudeParentToolUseId =
                    typeof (raw.content.data as any).parent_tool_use_id === 'string'
                        ? String((raw.content.data as any).parent_tool_use_id)
                        : undefined;
                  const sidechainId = metaSidechainId ?? getOutputSidechainId(raw.content.data) ?? claudeParentToolUseId;
                const isSidechain = Boolean(sidechainId) || getOutputIsSidechain(raw.content.data) || metaIsSidechain;

                // Another agent's delivery belongs to the Agent's conversation, not the user's.
                const legacyPeer = readLegacyClaudePeerOutput(raw.content.data);
                if (legacyPeer) {
                    return filterNormalizedEventRoleOutput({
                        id,
                        ...(seq !== undefined ? { seq } : {}),
                        localId,
                        createdAt,
                        role: 'agent',
                        ...(sidechainId ? { sidechainId } : {}),
                        isSidechain,
                        content: [{
                            type: 'text',
                            text: legacyPeer.text,
                            uuid: outputUuid,
                            parentUUID: raw.content.data.parentUuid ?? null,
                            peer: legacyPeer.peer,
                        }],
                    }, opts?.messageRole);
                }

	                // Handle sidechain user messages
	                if (isSidechain && raw.content.data.message && typeof raw.content.data.message.content === 'string') {
	                    // Return as a special agent message with sidechain content
	                      return filterNormalizedEventRoleOutput({
	                          id,
	                          ...(seq !== undefined ? { seq } : {}),
	                          localId,
	                          createdAt,
	                          role: 'agent',
	                          isSidechain: true,
	                          sidechainId,
	                        content: [{
	                            type: 'sidechain',
	                            uuid: outputUuid,
	                            prompt: raw.content.data.message.content
	                        }]
	                    }, opts?.messageRole);
	                }

                // Handle regular user messages
                if (raw.content.data.message && typeof raw.content.data.message.content === 'string') {
                    if (nativeTaskNotification && isClaudeTaskNotificationText(raw.content.data.message.content)) {
                        return null;
                    }
                    return filterNormalizedEventRoleOutput({
                        id,
                        ...(seq !== undefined ? { seq } : {}),
                        localId,
                        createdAt,
                        role: 'user',
                        sidechainId,
                        isSidechain,
                        content: {
                            type: 'text',
                            text: raw.content.data.message.content
                        }
                    }, opts?.messageRole);
                }

                // Handle tool results
	                let content: NormalizedAgentContent[] = [];
	                if (typeof raw.content.data.message.content === 'string') {
	                    content.push({
	                        type: 'text',
	                        text: raw.content.data.message.content,
	                        uuid: outputUuid,
	                        parentUUID: raw.content.data.parentUuid ?? null
	                    });
	                } else {
	                    for (let c of raw.content.data.message.content) {
		                        if (c.type === 'tool_result') {
		                            const rawResultContent = raw.content.data.toolUseResult ?? c.content;
		                            content.push({
		                                ...c,  // WOLOG: Preserve all fields including unknown ones
	                                type: 'tool-result',
	                                content: toolResultContentToText(rawResultContent),
                                is_error: c.is_error || Boolean(raw.content.data.isMeta && nativeTaskResult
                                    && (outputOrigin.status === 'failed' || outputOrigin.status === 'stopped')),
		                                uuid: outputUuid,
		                                parentUUID: raw.content.data.parentUuid ?? null,
		                                permissions: normalizeToolResultPermissions(c.permissions),
		                            } as NormalizedAgentContent);
		                        }
		                    }
		                }
                  return filterNormalizedEventRoleOutput({
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      sidechainId,
                      isSidechain,
                    content,
                    meta: raw.meta
                }, opts?.messageRole);
            }
            // Future provider presentation records are skippable; they are not assistant text.
            return null;
        }
        if (raw.content.type === 'codex') {
            const codexDataRecord = raw.content.data as unknown as Record<string, unknown>;
            const structuredSidechain = resolveStructuredContentSidechain(raw.content.data);
              if (raw.content.data.type === 'message') {
                  // Cast codex messages to agent text messages
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'text',
                        text: raw.content.data.message,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                };
            }
              if (raw.content.data.type === 'tool-call') {
                  const toolName = raw.content.data.name || 'unknown';
                  if (shouldSuppressEmptyCanonicalTurnDiffToolCall({
                      toolName,
                      input: raw.content.data.input,
                  })) {
                      return null;
                  }
                  // Cast tool calls to agent tool-call messages
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'tool-call',
                        id: raw.content.data.callId,
                        name: toolName,
                        input: raw.content.data.input,
                        description: null,
                        uuid: raw.content.data.id ?? id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
              if (raw.content.data.type === 'tool-call-result' || raw.content.data.type === 'tool-result') {
                  // Cast tool call results to agent tool-result messages
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'tool-result',
                        tool_use_id: raw.content.data.callId,
                        content: toolResultContentToText(raw.content.data.output),
                        is_error: typeof codexDataRecord.isError === 'boolean' ? codexDataRecord.isError : false,
                        uuid: raw.content.data.id ?? id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'token_count') {
                const usage = extractUsageDataFromTokenCountRecord(raw.content.data);
                if (!usage) {
                    return null;
                }

                return {
                    id,
                    ...(seq !== undefined ? { seq } : {}),
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [],
                    meta: raw.meta,
                    usage,
                } satisfies NormalizedMessage;
            }
        }
          // ACP (Agent Communication Protocol) - unified format for all agent providers
          if (raw.content.type === 'acp') {
              const structuredSidechain = resolveStructuredContentSidechain(raw.content.data);
              const acpDataRecord = raw.content.data as unknown as Record<string, unknown>;

              if (isContextCompactionAgentEvent(raw.content.data)) {
                  const agentId = typeof raw.content.data.agentId === 'string' && raw.content.data.agentId.trim().length > 0
                      ? raw.content.data.agentId
                      : raw.content.agentId;
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'event',
                      isSidechain: false,
                      content: { ...raw.content.data, agentId },
                      meta: raw.meta,
                  } satisfies NormalizedMessage;
              }

              if (raw.content.data.type === 'text' && typeof acpDataRecord.text === 'string') {
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                      ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                      content: [{
                          type: 'text',
                          text: acpDataRecord.text,
                          uuid: id,
                          parentUUID: null,
                      }],
                      meta: raw.meta,
                  } satisfies NormalizedMessage;
              }

              if (raw.content.data.type === 'message') {
                  const messageText = typeof acpDataRecord.message === 'string' ? acpDataRecord.message : '';
                  const peer = readTranscriptPeerSenderV1(acpDataRecord.peer);
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'text',
                        text: messageText,
                        uuid: id,
                        parentUUID: null,
                        ...(peer ? { peer } : {}),
                    }],
                    meta: raw.content.data.phase === 'commentary' ? { ...raw.meta, phase: 'commentary' } : raw.meta,
                } satisfies NormalizedMessage;
            }
              if (raw.content.data.type === 'tool-call') {
                  let description: string | null = null;
                  const parsedInput = maybeParseJsonString(raw.content.data.input);
                const toolName = typeof acpDataRecord.name === 'string' ? acpDataRecord.name : 'unknown';
                const callId = typeof acpDataRecord.callId === 'string' ? acpDataRecord.callId : '';
                const rawPermission = acpDataRecord.permission;
                const ownPermission = isPlainRecord(rawPermission) && rawPermission.id === callId && callId ? rawPermission : null;
                const outcome = readPermissionOutcome(ownPermission?.status);
                const decision = readPermissionDecision(ownPermission?.decision);
                const pending = ownPermission?.status === 'pending' ? ownPermission : null;
                const choices = ownPermission?.nativeChoices !== undefined
                    ? NativePermissionChoicesV1Schema.safeParse(ownPermission.nativeChoices) : null;
                const questionForm = pending?.questionFormV1 === undefined
                    ? null : TranscriptQuestionFormV1Schema.safeParse(pending.questionFormV1);
                const nativeChoice = outcome && ownPermission?.nativeChoice !== undefined
                    ? NativePermissionChoiceAnswerV1Schema.safeParse(ownPermission.nativeChoice) : null;
                const availability = pending ? getNativePermissionChoiceAvailabilityListSchema().safeParse(pending.nativeChoiceAvailability) : null;
                const turnId = typeof ownPermission?.turnId === 'string' ? ownPermission.turnId : undefined;
                const link = typeof ownPermission?.toolCallId === 'string' && ownPermission.toolCallId
                    && (turnId || structuredSidechain.sidechainId)
                    ? { toolCallId: ownPermission.toolCallId, ...(turnId ? { turnId } : {}) } : {};
                const reason = outcome !== 'denied' ? undefined
                    : ownPermission?.reason === CHANGED_PLAN_OPENING ? CHANGED_PLAN_OPENING
                    : readWorkspaceWriteRefusalReasonV1(ownPermission?.reason);
                const revisesPlanRequestId = ownPermission?.revisesPlanRequestId;
                const revision = typeof revisesPlanRequestId === 'string' && revisesPlanRequestId.length > 0
                    ? { revisesPlanRequestId } : {};
                const structuredQuestion = pending !== null && isStructuredAgentQuestion({ toolName });
                const permission = outcome ? {
                    ...revision, status: outcome, ...(decision ? { decision } : {}), ...(reason ? { reason } : {}), ...link,
                    ...(choices?.success ? { nativeChoices: choices.data } : {}),
                    ...(nativeChoice?.success ? { nativeChoice: nativeChoice.data } : {}),
                } : pending && (choices?.success || structuredQuestion) ? {
                    ...revision, status: 'pending' as const,
                    // A native choice bundle is an ordinary permission offer unless it asks a structured question.
                    ...(choices?.success && !structuredQuestion ? { kind: 'permission' as const } : {}),
                    ...(typeof pending.turnId === 'string' ? { turnId: pending.turnId } : {}),
                    ...(typeof pending.source === 'string' ? { source: pending.source } : {}),
                    ...(choices?.success ? { nativeChoices: choices.data } : {}),
                    ...link,
                    ...(availability?.success ? { nativeChoiceAvailability: availability.data } : {}),
                    ...(questionForm?.success ? { questionFormV1: questionForm.data } : {}),
                } : undefined;
                if (shouldSuppressEmptyCanonicalTurnDiffToolCall({
                    toolName,
                    input: parsedInput,
                })) {
                    return null;
                }
                const inputObj = (parsedInput && typeof parsedInput === 'object' && !Array.isArray(parsedInput))
                    ? (parsedInput as Record<string, unknown>)
                    : null;
                const acpMeta = inputObj && inputObj._acp && typeof inputObj._acp === 'object' && !Array.isArray(inputObj._acp)
                    ? (inputObj._acp as Record<string, unknown>)
                    : null;
                const acpTitle = acpMeta && typeof acpMeta.title === 'string' ? acpMeta.title : null;
                const inputDescription = inputObj && typeof inputObj.description === 'string' ? inputObj.description : null;
                description = acpTitle ?? inputDescription ?? null;
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'tool-call',
                        id: callId,
                        name: toolName,
                        input: parsedInput,
                        ...(permission ? { permission } : {}),
                        description,
                        uuid: typeof acpDataRecord.id === 'string' ? acpDataRecord.id : id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
              if (raw.content.data.type === 'tool-result') {
                  const parsedOutput = maybeParseJsonString(raw.content.data.output);
                  const permissions = normalizeToolResultPermissions(acpDataRecord.permissions);
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'tool-result',
                        tool_use_id: typeof acpDataRecord.callId === 'string' ? acpDataRecord.callId : '',
                        content: parsedOutput,
                        ...(permissions ? { permissions } : {}),
                        is_error: typeof acpDataRecord.isError === 'boolean' ? acpDataRecord.isError : false,
                        uuid: typeof acpDataRecord.id === 'string' ? acpDataRecord.id : id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            // Handle hyphenated tool-call-result (backwards compatibility)
              if (raw.content.data.type === 'tool-call-result') {
                  const parsedOutput = maybeParseJsonString(raw.content.data.output);
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'tool-result',
                        tool_use_id: typeof acpDataRecord.callId === 'string' ? acpDataRecord.callId : '',
                        content: parsedOutput,
                        is_error: false,
                        uuid: typeof acpDataRecord.id === 'string' ? acpDataRecord.id : id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
              if (raw.content.data.type === 'thinking') {
                  const thinkingText = typeof acpDataRecord.text === 'string' ? acpDataRecord.text : '';
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'thinking',
                        thinking: thinkingText,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
              if (raw.content.data.type === 'file-edit') {
                  const fileEditId = typeof acpDataRecord.id === 'string' ? acpDataRecord.id : id;
                  const descriptionText = typeof acpDataRecord.description === 'string' ? acpDataRecord.description : '';
                  const filePathText = typeof acpDataRecord.filePath === 'string' ? acpDataRecord.filePath : '';
                  const diffText = typeof acpDataRecord.diff === 'string' ? acpDataRecord.diff : undefined;
                  const oldContentText = typeof acpDataRecord.oldContent === 'string' ? acpDataRecord.oldContent : undefined;
                  const newContentText = typeof acpDataRecord.newContent === 'string' ? acpDataRecord.newContent : undefined;
                  // Map file-edit to tool-call for UI rendering
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'tool-call',
                        id: fileEditId,
                        name: 'file-edit',
                        input: {
                            filePath: filePathText,
                            description: descriptionText,
                            diff: diffText,
                            oldContent: oldContentText,
                            newContent: newContentText
                        },
                        description: descriptionText,
                        uuid: fileEditId,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
              if (raw.content.data.type === 'terminal-output') {
                  const toolUseId = typeof acpDataRecord.callId === 'string' ? acpDataRecord.callId : '';
                  const toolOutputText = typeof acpDataRecord.data === 'string' ? acpDataRecord.data : '';
                  // Map terminal-output to tool-result
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'tool-result',
                        tool_use_id: toolUseId,
                        content: toolOutputText,
                        is_error: false,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
              if (raw.content.data.type === 'permission-request') {
                  const permissionId = typeof acpDataRecord.permissionId === 'string' ? acpDataRecord.permissionId : '';
                  const toolName = typeof acpDataRecord.toolName === 'string' ? acpDataRecord.toolName : '';
                  const descriptionText = typeof acpDataRecord.description === 'string' ? acpDataRecord.description : '';
                  // Map permission-request to tool-call for UI to show permission dialog
                  const rawOptions = acpDataRecord.options ?? {};
                const input =
                    rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
                        ? { ...(rawOptions as Record<string, unknown>), title: (rawOptions as any).title ?? descriptionText }
                        : rawOptions;
                  return {
                      id,
                      ...(seq !== undefined ? { seq } : {}),
                      localId,
                      createdAt,
                      role: 'agent',
                      isSidechain: structuredSidechain.isSidechain,
                    ...(structuredSidechain.sidechainId ? { sidechainId: structuredSidechain.sidechainId } : {}),
                    content: [{
                        type: 'tool-call',
                        id: permissionId,
                        name: toolName,
                        input,
                        description: descriptionText,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'token_count' || raw.content.data.type === 'token-count') {
                const usage = extractUsageDataFromTokenCountRecord(raw.content.data);
                if (!usage) {
                    return null;
                }

                return {
                    id,
                    ...(seq !== undefined ? { seq } : {}),
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [],
                    meta: raw.meta,
                    usage,
                } satisfies NormalizedMessage;
            }
            // Terminal lifecycle markers were retained above for read activity.
            // Remaining status/metrics records have no transcript presentation.
        }
    }
    // Status/metrics and unknown future presentation records have no visible transcript row.
    return null;
}

function finalizeNormalizedRawMessage(
    normalized: NormalizedMessage | null,
    bodyRole: SessionMessageRole | null,
    opts?: RawMessageNormalizationOptions,
): NormalizedMessage | null {
    if (normalized?.role === 'agent' && bodyRole === 'user') {
        normalized = {
            ...normalized,
            role: 'user',
            content: {
                type: 'text',
                text: normalized.content.flatMap((item) => item.type === 'text' ? [item.text] : []).join('\n'),
            },
        };
    }
    const explicitSidechainId = normalizeExplicitSidechainId(opts?.sidechainId);

    // The public external item owns its validated sidechain identity. Provider raw data remains
    // a legacy fallback only when that explicit carrier is absent.
    if (explicitSidechainId && normalized) {
        normalized = { ...normalized, sidechainId: explicitSidechainId, isSidechain: true };
    }
    const storedOrigin = normalized?.meta?.forkVisualOriginV1;
    if (storedOrigin === undefined || normalized?.role !== 'agent') return normalized;
    const origin = SessionForkVisualOriginV1Schema.safeParse(storedOrigin);
    if (!origin.success) return normalized;
    // Native tool ids are Session-local. Only the projection is scoped; the
    // provider-native stored body and original id remain unchanged for replay.
    const scope = (toolId: string) => JSON.stringify(['forkVisualOriginV1', origin.data.serverId, origin.data.sessionId, toolId]);
    return {
        ...normalized,
        ...(normalized.sidechainId ? { sidechainId: scope(normalized.sidechainId) } : {}),
        content: normalized.content.map(content => content.type === 'tool-call'
            ? { ...content, sourceToolId: content.id, id: scope(content.id) }
            : content.type === 'tool-result'
                ? { ...content, sourceToolId: content.tool_use_id, tool_use_id: scope(content.tool_use_id) }
                : content),
    };
}

/** Normalizes a record already validated by `parseAdmittedRawRecord` without re-running `rawRecordSchema.safeParse`. */
export function normalizeAdmittedRawMessage(
    id: string,
    localId: string | null,
    createdAt: number,
    admitted: AdmittedRawRecord,
    opts?: RawMessageNormalizationOptions,
): NormalizedMessage | null {
    const { raw, bodyRole } = unwrapAdmittedRawRecord(admitted);
    const seq = typeof opts?.seq === 'number' && Number.isFinite(opts.seq) ? Math.trunc(opts.seq) : undefined;
    const sidechainId = normalizeExplicitSidechainId(opts?.sidechainId);
    const normalized = normalizeParsedRawRecord(id, localId, createdAt, raw, seq, sidechainId, opts);
    return finalizeNormalizedRawMessage(normalized, bodyRole, opts);
}

export function normalizeRawMessage(
    id: string,
    localId: string | null,
    createdAt: number,
    rawInput: unknown,
    opts?: RawMessageNormalizationOptions,
): NormalizedMessage | null {
    const normalized = normalizeRawMessageFromRaw(id, localId, createdAt, rawInput, opts);
    // Resolve before the raw schema strips provider-only fields (including Codex's role).
    const bodyRole = normalized?.role === 'agent' ? readPreParseBodyRole(rawInput) : null;
    return finalizeNormalizedRawMessage(normalized, bodyRole, opts);
}

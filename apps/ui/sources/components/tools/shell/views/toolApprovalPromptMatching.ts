import * as React from 'react';
import type { Message, ToolCall } from "@happier-dev/session-core/messages";
import type { AgentState } from '@happier-dev/session-core/state';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';
import { normalizeToolCallForRendering } from '@happier-dev/session-core/tools';
import { isRecord, readHappierActionToolPayload } from '@happier-dev/protocol/actions/happierActionToolResult';
import { bindContextualActionToolInput } from '@happier-dev/protocol/actions/actionToolContext';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import type { DeclinedApprovalDisposition } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { resolveToolCallOutcome } from '@/components/tools/shell/presentation/resolveToolCallOutcome';
import type { PermissionToolCallMessageLocation } from '@/utils/sessions/permissions/permissionToolCallLocationTypes';
import { isHistoricalPublishApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { readHappierActionCallId } from '@/components/sessions/transcript/references/happierActionToolResult';
import { inferToolHeaderName } from '@/components/tools/shell/presentation/resolveToolHeaderTextPresentation';

function canonicalizeForJson(value: unknown, seen?: Set<object>): unknown {
    if (!value || typeof value !== 'object') return value;
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
        return value;
    }
    if (seen?.has(value)) return value;
    if (Array.isArray(value)) {
        let changed = false;
        const nextSeen = seen ?? new Set<object>();
        nextSeen.add(value);
        let result: unknown[] | null = null;
        for (let i = 0; i < value.length; i += 1) {
            const item = value[i];
            const canonical = canonicalizeForJson(item, nextSeen);
            if (!changed && canonical !== item) {
                changed = true;
                result = value.slice(0, i);
            }
            if (result) result.push(canonical);
        }
        nextSeen.delete(value);
        return result ?? value;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    let needsSort = false;
    for (let i = 1; i < keys.length; i += 1) {
        if (keys[i - 1]! > keys[i]!) {
            needsSort = true;
            break;
        }
    }
    const orderedKeys = needsSort ? keys.sort() : keys;
    const nextSeen = seen ?? new Set<object>();
    nextSeen.add(value);
    let changed = needsSort;
    let sorted: Record<string, unknown> | null = changed ? {} : null;
    for (let i = 0; i < orderedKeys.length; i += 1) {
        const key = orderedKeys[i]!;
        const child = record[key];
        const canonical = canonicalizeForJson(child, nextSeen);
        if (!changed && canonical !== child) {
            changed = true;
            sorted = {};
            for (let j = 0; j < i; j += 1) {
                const prevKey = orderedKeys[j]!;
                sorted[prevKey] = record[prevKey];
            }
        }
        if (sorted) sorted[key] = canonical;
    }
    nextSeen.delete(value);
    return sorted ?? value;
}

function stableSerialize(value: unknown): string | null {
    if (typeof value === 'undefined') return null;
    try {
        return JSON.stringify(canonicalizeForJson(value));
    } catch {
        return null;
    }
}

// Approval bodies are immutable admitted snapshots. The reducer retains a ToolCall while replacing
// its input (toolCalls.ts / agentStatePermissions.ts), so tool identity alone is insufficient.
// These weak projections retain no superseded calls or requests and do no work on unchanged inputs.
// Baseline: 1,000 rows × 12 fallback requests serialized 24,000 inputs on each render.
const approvalInputs = new WeakMap<OpenApprovalArtifactForSession['approval'], string | null>();
type InputContext = Readonly<{ actionId: string; sessionId: string; machineId?: string; wrapped: boolean }>;
type FallbackContextEntry = {
    context: InputContext;
    wrappedActionIds: Set<string>;
    allowAnyWrapped: boolean;
    directExpectedKeys: Set<string>;
    allowAnyDirect: boolean;
};
type InputContexts = Map<string, FallbackContextEntry>;
const structuredToolInputs = new WeakMap<object, Map<string, string | null>>();
const primitiveToolInputs = new WeakMap<ToolCall, Readonly<{ input: unknown; values: Map<string, string | null> }>>();
const normalizedToolCalls = new WeakMap<ToolCall, Readonly<{
    name: string;
    input: unknown;
    result: unknown;
    description: string | null | undefined;
    normalized: ToolCall;
}>>();

function normalizeToolCallCached(tool: ToolCall): ToolCall {
    const cached = normalizedToolCalls.get(tool);
    if (
        cached
        && cached.name === tool.name
        && cached.input === tool.input
        && cached.result === tool.result
        && cached.description === tool.description
    ) {
        return cached.normalized;
    }
    const normalized = normalizeToolCallForRendering(tool);
    normalizedToolCalls.set(tool, {
        name: tool.name,
        input: tool.input,
        result: tool.result,
        description: tool.description,
        normalized,
    });
    return normalized;
}

function recordFallbackExpectedShape(entry: FallbackContextEntry, boundExpected: unknown): void {
    if (entry.context.wrapped) {
        if (
            isRecord(boundExpected)
            && typeof boundExpected.actionId === 'string'
            && typeof (boundExpected as { toJSON?: unknown }).toJSON !== 'function'
        ) {
            entry.wrappedActionIds.add(boundExpected.actionId);
        } else {
            entry.allowAnyWrapped = true;
        }
        return;
    }
    if (isRecord(boundExpected) && typeof (boundExpected as { toJSON?: unknown }).toJSON !== 'function') {
        for (const key in boundExpected) {
            if (Object.prototype.hasOwnProperty.call(boundExpected, key) && boundExpected[key] !== undefined) {
                entry.directExpectedKeys.add(key);
            }
        }
    } else {
        entry.allowAnyDirect = true;
    }
}

function canPayloadMatchFallbackEntry(payload: unknown, entry: FallbackContextEntry): boolean {
    if (entry.context.wrapped) {
        if (entry.allowAnyWrapped) return true;
        if (!isRecord(payload)) return false;
        if (typeof (payload as { toJSON?: unknown }).toJSON === 'function') return true;
        return typeof payload.actionId === 'string' && entry.wrappedActionIds.has(payload.actionId);
    }
    if (entry.allowAnyDirect) return true;
    if (!isRecord(payload)) return false;
    if (typeof (payload as { toJSON?: unknown }).toJSON === 'function') return true;
    for (const key in payload) {
        if (!Object.prototype.hasOwnProperty.call(payload, key)) continue;
        if (payload[key] === undefined) continue;
        if (!entry.directExpectedKeys.has(key)) return false;
    }
    return true;
}

function canRawToolSkipFallbackNormalization(tool: ToolCall, contexts: InputContexts): boolean {
    if (!isRecord(tool.input)) return false;
    if (typeof (tool.input as { toJSON?: unknown }).toJSON === 'function') return false;
    // ACP items normalization can reshape input payloads; normalize when present.
    if (Object.prototype.hasOwnProperty.call(tool.input, 'items')) return false;
    const rawActionId = typeof tool.input.actionId === 'string' ? tool.input.actionId : null;
    for (const entry of contexts.values()) {
        if (!entry.context.wrapped || entry.allowAnyWrapped) return false;
        if (rawActionId !== null && entry.wrappedActionIds.has(rawActionId)) return false;
    }
    return true;
}

function approvalInputContext(request: OpenApprovalArtifactForSession): InputContext {
    const { approval } = request;
    const declared = approval.origin?.toolInput;
    const binding = approval.v === 2 && !isHistoricalPublishApprovalRequestV2(approval) ? approval.executionOriginV1.externalActionExecutionAuthorization?.binding : undefined;
    // Execution placement can target another Machine; only admitted originating Session custody
    // establishes its contextual Machine. Never infer that default from the approved operand.
    const machineId = binding && 'sessionActionSource' in binding
        && binding.sessionActionOrigin?.caller.sessionId === approval.origin?.sessionId
        ? binding.sessionActionSource?.machineId : undefined;
    return { actionId: approval.actionId, sessionId: approval.origin?.sessionId ?? '',
        machineId,
        wrapped: approval.origin?.toolName === 'action_execute' || (isRecord(declared) && typeof declared.actionId === 'string' && Object.hasOwn(declared, 'input')) };
}

function inputContextKey(context: InputContext): string {
    // Wrapped calls carry their own exact Action id; direct tools get it from the admitted request.
    return `${context.wrapped ? 'w' : 'd'}${keyPart(context.wrapped ? '' : context.actionId)}${keyPart(context.sessionId)}${keyPart(context.machineId ?? '')}`;
}

function contextualInput(value: unknown, context: InputContext): unknown {
    const binding = { defaultSessionId: context.sessionId, defaultSessionMachineId: context.machineId };
    if (context.wrapped) {
        if (!isRecord(value) || typeof value.actionId !== 'string') return value;
        return { ...value, input: bindContextualActionToolInput({ actionId: value.actionId, input: value.input, context: binding }) };
    }
    return bindContextualActionToolInput({ actionId: context.actionId, input: value, context: binding });
}

function approvalExpectedBoundInput(request: OpenApprovalArtifactForSession, context: InputContext): unknown {
    const approval = request.approval;
    const origin = approval.origin;
    const expected = origin?.toolInput ?? (origin?.toolName === 'action_execute'
        ? { actionId: approval.actionId, input: approval.actionArgs } : approval.actionArgs);
    return contextualInput(expected, context);
}

function approvalInput(request: OpenApprovalArtifactForSession, boundExpected?: unknown): string | null {
    const approval = request.approval;
    if (approvalInputs.has(approval)) return approvalInputs.get(approval)!;
    const bound = boundExpected !== undefined ? boundExpected : approvalExpectedBoundInput(request, approvalInputContext(request));
    const value = stableSerialize(bound);
    approvalInputs.set(approval, value);
    return value;
}

function toolInput(tool: ToolCall, context: InputContext, precomputedPayload?: unknown): string | null {
    // Rendering normalization can project a new ToolCall for an output/name change while keeping
    // the same input. Key structured inputs directly, so the projection neither recomputes nor
    // retains a previous input after the reducer replaces it.
    // The same input object may be displayed in different Session contexts. Never reuse a bound
    // signature across those scopes (or across distinct Session Machines/direct Actions).
    let values: Map<string, string | null>;
    if (tool.input !== null && typeof tool.input === 'object') {
        values = structuredToolInputs.get(tool.input) ?? new Map();
        structuredToolInputs.set(tool.input, values);
    } else {
        const previous = primitiveToolInputs.get(tool);
        values = previous && previous.input === tool.input ? previous.values : new Map();
        primitiveToolInputs.set(tool, { input: tool.input, values });
    }
    const key = inputContextKey(context);
    if (values.has(key)) return values.get(key)!;
    const payload = precomputedPayload !== undefined ? precomputedPayload : readHappierActionToolPayload(tool.input);
    const value = stableSerialize(contextualInput(payload, context));
    values.set(key, value);
    return value;
}

type ToolApprovalMatch = Readonly<{
    sessionId: string | undefined;
    messageId: string | undefined;
    tool: ToolCall;
    normalizedToolName: string;
}>;
type Requests = readonly OpenApprovalArtifactForSession[];
const noRequests: Requests = Object.freeze([]);
type ApprovalIndex = Readonly<{
    buckets: ReadonlyMap<string, Requests>;
    /** Some request names no tool occurrence; only a result that names the request finds it. */
    hasUncorrelated: boolean;
    fallbackNames: ReadonlyMap<string, InputContexts>;
    fallbackSessions: ReadonlyMap<string, InputContexts>;
    selections: Map<string, Requests>;
    order: ReadonlyMap<OpenApprovalArtifactForSession, number>;
}>;
const approvalIndexes = new WeakMap<Requests, ApprovalIndex>();
const keyPart = (value: string) => `${value.length}:${value}`;
const matchKey = (sessionId: string, kind: string, value: string) => `${keyPart(sessionId)}${kind}${keyPart(value)}`;
/** A request without an originating tool occurrence, under the id that a result carries. */
const uncorrelatedKey = (artifactId: string) => matchKey('', 'a', artifactId);
const sameRequests = (a: Requests | undefined, b: Requests) => a?.length === b.length && b.every((request, i) => a[i] === request);

/** One immutable association projection per transcript approval publication, shared by all its rows. */
function prepareToolApprovalRequests(requests: Requests, prior?: ApprovalIndex): ApprovalIndex {
    const existing = approvalIndexes.get(requests);
    if (existing) return existing;
    const buckets = new Map<string, OpenApprovalArtifactForSession[]>();
    let hasUncorrelated = false;
    const fallbackNames = new Map<string, InputContexts>();
    const fallbackSessions = new Map<string, InputContexts>();
    const addContext = (index: Map<string, InputContexts>, key: string, context: InputContext, boundExpected: unknown) => {
        let contexts = index.get(key);
        if (!contexts) {
            contexts = new Map<string, FallbackContextEntry>();
            index.set(key, contexts);
        }
        const ctxKey = inputContextKey(context);
        let entry = contexts.get(ctxKey);
        if (!entry) {
            entry = {
                context,
                wrappedActionIds: new Set<string>(),
                allowAnyWrapped: false,
                directExpectedKeys: new Set<string>(),
                allowAnyDirect: false,
            };
            contexts.set(ctxKey, entry);
        }
        recordFallbackExpectedShape(entry, boundExpected);
    };
    const add = (key: string, request: OpenApprovalArtifactForSession) => {
        const bucket = buckets.get(key);
        if (bucket) { if (bucket[bucket.length - 1] !== request) bucket.push(request); }
        else buckets.set(key, [request]);
    };
    for (const request of requests) {
        const origin = request.approval.origin;
        if (origin?.kind !== 'transcript_tool_call') {
            hasUncorrelated = true;
            add(uncorrelatedKey(request.artifact.id), request);
            continue;
        }
        if (origin.messageId) add(matchKey(origin.sessionId, 'm', origin.messageId), request);
        if (origin.toolCallId) add(matchKey(origin.sessionId, 't', origin.toolCallId), request);
        if (origin.parentMessageId) {
            if (origin.messageId || origin.toolCallId) {
                add(matchKey(origin.sessionId, 'child', origin.parentMessageId), request);
                if (request.approval.status === 'open') add(matchKey(origin.sessionId, 'openChild', origin.parentMessageId), request);
            } else {
                add(matchKey(origin.sessionId, 'm', origin.parentMessageId), request);
            }
        }
        if (origin.messageId || origin.parentMessageId || origin.toolCallId || !origin.toolName) continue;
        const context = approvalInputContext(request);
        const boundExpected = approvalExpectedBoundInput(request, context);
        const input = approvalInput(request, boundExpected);
        if (input === null) continue;
        const nameKey = matchKey(origin.sessionId, 'n', origin.toolName);
        addContext(fallbackNames, nameKey, context, boundExpected);
        addContext(fallbackSessions, origin.sessionId, context, boundExpected);
        add(`${nameKey}${keyPart(input)}`, request);
        add(matchKey(origin.sessionId, 'i', input), request);
        add(matchKey(origin.sessionId, 'a', request.artifact.id), request);
    }
    const projectedBuckets = new Map<string, Requests>(buckets);
    for (const [key, bucket] of buckets) {
        const old = prior?.buckets.get(key);
        if (sameRequests(old, bucket)) projectedBuckets.set(key, old!);
    }
    const order = new Map(requests.map((request, i) => [request, i]));
    const selections = new Map<string, Requests>();
    // Keep only selections whose requests still belong to this publication; revoked/withdrawn rows
    // cannot survive in the projection. Each mounted transcript owns only its current associations.
    for (const [key, value] of prior?.selections ?? []) if (value.every(request => order.has(request))) selections.set(key, value);
    const result: ApprovalIndex = { buckets: projectedBuckets, hasUncorrelated, fallbackNames, fallbackSessions, selections, order };
    approvalIndexes.set(requests, result);
    return result;
}

/** Share unchanged candidate arrays across publications; never replace producer-owned entries. */
export function useToolApprovalRequestsIndex(requests: Requests | undefined): void {
    const previous = React.useRef<ApprovalIndex | undefined>(undefined);
    previous.current = prepareToolApprovalRequests(requests ?? noRequests, previous.current);
}

/** The host result carries the Artifact id for requests without an originating tool occurrence. */
export function selectDeliveredTranscriptApprovalRequest(
    requests: Requests | undefined,
    artifactId: string,
): OpenApprovalArtifactForSession | undefined {
    return requests?.length ? prepareToolApprovalRequests(requests).buckets.get(uncorrelatedKey(artifactId))?.[0] : undefined;
}

/**
 * The requests a call's result line reads: those at the call, else the one its own result names. An Agent that
 * reports no tool-call id leaves its request without an origin, so the result is the only link. It draws no
 * approval card at the call, because that request keeps its own place in the transcript.
 */
export function selectToolResultApprovalRequests(params: Readonly<{
    matching: Requests;
    requests: Requests | undefined;
    tool: ToolCall;
}>): Requests {
    if (params.matching.length > 0 || !params.requests?.length) return params.matching;
    const index = prepareToolApprovalRequests(params.requests);
    const artifactId = index.hasUncorrelated ? readFallbackApprovalArtifactId(params.tool) : null;
    return artifactId === null ? noRequests : index.buckets.get(uncorrelatedKey(artifactId)) ?? noRequests;
}

/** A child approval keeps its own association even while the Script's sidechain is unhydrated. */
export function selectScriptChildApprovalRequest(params: Readonly<{
    requests: Requests | undefined;
    sessionId: string | undefined;
    messageId: string | undefined;
    parentToolCallId: string | undefined;
}>): OpenApprovalArtifactForSession | undefined {
    if (!params.sessionId || !params.requests?.length) return undefined;
    const index = prepareToolApprovalRequests(params.requests);
    const read = (kind: string, id: string | undefined) => id ? index.buckets.get(matchKey(params.sessionId!, kind, id))?.[0] : undefined;
    return read('openChild', params.messageId) ?? read('openChild', params.parentToolCallId)
        ?? read('child', params.messageId) ?? read('child', params.parentToolCallId);
}

type AgentRequests = NonNullable<AgentState['requests']>;
const permissionsBySidechain = new WeakMap<AgentRequests, ReadonlyMap<string, readonly string[]>>();
const noPermissionIds: readonly string[] = Object.freeze([]);

/** Raw agent state owns sidechain attribution before the pending request's tool message arrives. */
export function selectScriptSidechainPermissionIds(requests: AgentState['requests'], sidechainId: string): readonly string[] {
    if (!requests) return noPermissionIds;
    let index = permissionsBySidechain.get(requests);
    if (!index) {
        const buckets = new Map<string, string[]>();
        for (const [id, request] of Object.entries(requests)) {
            if (typeof request.sidechainId !== 'string' || !request.sidechainId) continue;
            const bucket = buckets.get(request.sidechainId);
            if (bucket) bucket.push(id);
            else buckets.set(request.sidechainId, [id]);
        }
        index = buckets;
        permissionsBySidechain.set(requests, index);
    }
    return index.get(sidechainId) ?? noPermissionIds;
}

type PermissionRequests = readonly SessionPendingRequest[];
const pendingPermissionsById = new WeakMap<PermissionRequests, ReadonlyMap<string, SessionPendingRequest>>();

/** Intersect the sidechain association with the pending-request owner's current answerable list. */
export function selectScriptPendingPermission(ids: readonly string[], requests: PermissionRequests): SessionPendingRequest | undefined {
    let index = pendingPermissionsById.get(requests);
    if (!index) {
        index = new Map(requests.map(request => [request.id, request]));
        pendingPermissionsById.set(requests, index);
    }
    for (const id of ids) {
        const request = index.get(id);
        if (request) return request;
    }
    return undefined;
}

function readFallbackApprovalArtifactId(tool: ToolCall): string | null {
    if (tool.state !== 'completed' || tool.result == null) return null;
    const outcome = resolveToolCallOutcome(tool);
    return outcome.kind === 'approval_requested' ? outcome.artifactId : null;
}

/** Exact associations first; fallback input is prepared once per changed ToolCall input. */
export function selectMatchingToolApprovalRequests(params: ToolApprovalMatch & Readonly<{ requests: Requests | undefined }>): Requests {
    if (!params.sessionId || !params.requests?.length) return noRequests;
    const index = prepareToolApprovalRequests(params.requests);
    const keys: string[] = [];
    if (params.messageId) {
        keys.push(matchKey(params.sessionId, 'm', params.messageId));
        if (params.normalizedToolName !== 'Script') keys.push(matchKey(params.sessionId, 'child', params.messageId));
    }
    if (typeof params.tool.id === 'string') keys.push(matchKey(params.sessionId, 't', params.tool.id));
    const nameKeys: string[] = [];
    if (index.fallbackNames.size > 0) {
        const primaryKey = matchKey(params.sessionId, 'n', params.tool.name);
        if (index.fallbackNames.has(primaryKey)) nameKeys.push(primaryKey);
        if (params.normalizedToolName !== params.tool.name) {
            const normKey = matchKey(params.sessionId, 'n', params.normalizedToolName);
            if (index.fallbackNames.has(normKey)) nameKeys.push(normKey);
        }
        if (params.tool.name.startsWith('mcp__happier__')) {
            const stripped = params.tool.name.slice('mcp__happier__'.length);
            if (stripped !== params.normalizedToolName) {
                const strippedKey = matchKey(params.sessionId, 'n', stripped);
                if (index.fallbackNames.has(strippedKey)) nameKeys.push(strippedKey);
            }
        }
    }
    // The call's own result names its request; settlement may have dropped the operands an input could match.
    const artifactId = nameKeys.length > 0 ? readFallbackApprovalArtifactId(params.tool) : null;
    if (artifactId !== null) {
        keys.push(matchKey(params.sessionId, 'a', artifactId));
    } else if (nameKeys.length > 0) {
        const payload = readHappierActionToolPayload(params.tool.input);
        for (const key of nameKeys) {
            for (const entry of index.fallbackNames.get(key)!.values()) {
                if (!canPayloadMatchFallbackEntry(payload, entry)) continue;
                const input = toolInput(params.tool, entry.context, payload);
                if (input !== null) keys.push(`${key}${keyPart(input)}`);
            }
        }
    }
    const buckets = keys.flatMap(key => { const bucket = index.buckets.get(key); return bucket ? [bucket] : []; });
    if (!buckets.length) return noRequests;
    const matches = (request: OpenApprovalArtifactForSession) => doesApprovalMatchToolCall({ ...params, request }, artifactId);
    // The index supplies candidates; the canonical matcher still owns correlation policy.
    if (buckets.length === 1 && buckets[0]!.every(matches)) return buckets[0]!;
    const result = [...new Set(buckets.flat())].filter(matches).sort((a, b) => index.order.get(a)! - index.order.get(b)!);
    if (!result.length) return noRequests;
    const key = keyPart(artifactId ?? '') + keys.map(keyPart).join('');
    const previous = index.selections.get(key);
    if (sameRequests(previous, result)) return previous!;
    index.selections.set(key, result);
    return result;
}

/** Whether hiding a tool would hide a pending approval attached to its row or Script child. */
export function toolCallHasOpenApproval(params: Omit<ToolApprovalMatch, 'normalizedToolName'> & Readonly<{ requests: Requests }>): boolean {
    const tool = normalizeToolCallCached(params.tool);
    const { normalizedToolName } = inferToolHeaderName(tool);
    if (selectMatchingToolApprovalRequests({ ...params, tool, normalizedToolName })
        .some(({ approval }) => approval.status === 'open')) return true;
    return normalizedToolName === 'Script' && selectScriptChildApprovalRequest({
        requests: params.requests,
        sessionId: params.sessionId,
        messageId: params.messageId,
        parentToolCallId: tool.id,
    })?.approval.status === 'open';
}

/** Narrow the list/turn/group's props before they reach memoized message and tool rows. */
export function selectToolApprovalRequestsForMessages(params: Readonly<{
    requests: Requests | undefined;
    sessionId: string;
    rowId: string;
    messages: readonly Message[];
    messageId?: string;
}>): Requests {
    if (!params.requests?.length) return noRequests;
    const index = prepareToolApprovalRequests(params.requests);
    const sessionFallbacks = index.fallbackSessions.get(params.sessionId);
    const selected = new Set<OpenApprovalArtifactForSession>();
    const addBucket = (key: string) => {
        for (const request of index.buckets.get(key) ?? noRequests) selected.add(request);
    };
    const visit = (message: Message) => {
        if (message.kind !== 'tool-call') return;
        // Tool chrome receives the canonical displayed route, which can differ from the reducer id.
        const displayedId = params.messageId ?? message.id;
        addBucket(matchKey(params.sessionId, 'm', message.id));
        addBucket(matchKey(params.sessionId, 'child', message.id));
        if (displayedId !== message.id) {
            addBucket(matchKey(params.sessionId, 'm', displayedId));
            addBucket(matchKey(params.sessionId, 'child', displayedId));
        }
        const rawToolId = typeof message.tool.id === 'string' ? message.tool.id : undefined;
        if (rawToolId) {
            addBucket(matchKey(params.sessionId, 't', rawToolId));
            if (rawToolId !== message.id && rawToolId !== displayedId) {
                const toolIdChildKey = matchKey(params.sessionId, 'child', rawToolId);
                if (index.buckets.has(toolIdChildKey)) {
                    const isScript = message.tool.name === 'Script' || normalizeToolCallCached(message.tool).name === 'Script';
                    if (isScript) addBucket(toolIdChildKey);
                }
            }
        }
        // Header inference may name an old tool differently. This parent projection narrows by the
        // reviewed input and receipt; the leaf still enforces its exact raw/normalized name.
        const fallbacks = sessionFallbacks && !canRawToolSkipFallbackNormalization(message.tool, sessionFallbacks) ? sessionFallbacks : undefined;
        if (fallbacks || (index.hasUncorrelated && message.tool.state === 'completed' && readHappierActionCallId(message.tool.name, message.tool.input))) {
            const tool = normalizeToolCallCached(message.tool);
            const artifactId = readFallbackApprovalArtifactId(tool);
            if (artifactId !== null) {
                addBucket(matchKey(params.sessionId, 'a', artifactId));
                addBucket(uncorrelatedKey(artifactId));
            } else if (fallbacks) {
                const payload = readHappierActionToolPayload(tool.input);
                for (const entry of fallbacks.values()) {
                    if (!canPayloadMatchFallbackEntry(payload, entry)) continue;
                    const input = toolInput(tool, entry.context, payload);
                    if (input !== null) addBucket(matchKey(params.sessionId, 'i', input));
                }
            }
        }
        for (let i = 0; i < message.children.length; i += 1) visit(message.children[i]!);
    };
    for (const message of params.messages) visit(message);
    if (!selected.size) return noRequests;
    const result = [...selected].sort((a, b) => index.order.get(a)! - index.order.get(b)!);
    const key = `g${keyPart(params.sessionId)}${keyPart(params.rowId)}`;
    const previous = index.selections.get(key);
    if (sameRequests(previous, result)) return previous!;
    index.selections.set(key, result);
    return result;
}

export function doesApprovalMatchToolCall(params: Readonly<{
    request: OpenApprovalArtifactForSession;
    sessionId: string | undefined;
    messageId: string | undefined;
    tool: ToolCall;
    normalizedToolName: string;
}>, artifactId?: string | null): boolean {
    const origin = params.request.approval.origin;
    if (origin?.kind !== 'transcript_tool_call') return false;
    if (!params.sessionId || origin.sessionId !== params.sessionId) return false;
    if (origin.messageId || origin.parentMessageId) {
        const belongsToScriptChild = params.normalizedToolName === 'Script' && (origin.messageId || origin.toolCallId);
        if (params.messageId && (origin.messageId === params.messageId || (!belongsToScriptChild && origin.parentMessageId === params.messageId))) {
            return true;
        }
        if (origin.toolCallId) {
            return typeof params.tool.id === 'string' && origin.toolCallId === params.tool.id;
        }
        return false;
    }
    if (origin.toolCallId) {
        return typeof params.tool.id === 'string' && origin.toolCallId === params.tool.id;
    }
    if (!origin.toolName || (origin.toolName !== params.tool.name
        && `mcp__happier__${origin.toolName}` !== params.tool.name
        && origin.toolName !== params.normalizedToolName)) return false;
    const receiptArtifactId = artifactId === undefined ? readFallbackApprovalArtifactId(params.tool) : artifactId;
    if (receiptArtifactId !== null) return params.request.artifact.id === receiptArtifactId;
    // Without native correlation, match the exact reviewed input using the stored Action operands.
    const originInput = approvalInput(params.request);
    return originInput !== null && originInput === toolInput(params.tool, approvalInputContext(params.request));
}

/** A declined request (rejected or canceled) at this call: its card says what was asked and that the person said no. */
export function readDeclinedApprovalAtCall(requests: readonly OpenApprovalArtifactForSession[]): DeclinedApprovalDisposition | null {
    for (const { approval } of requests) {
        if (approval.status === 'rejected' || approval.status === 'canceled') return approval.status;
    }
    return null;
}

/** The declined disposition of the approvals that belong to one transcript call, for surfaces that show no card. */
export function readDeclinedApprovalAtToolCall(params: Readonly<{
    requests: readonly OpenApprovalArtifactForSession[] | undefined;
    sessionId: string | undefined;
    messageId: string | undefined;
    tool: ToolCall;
}>): DeclinedApprovalDisposition | null {
    if (!params.requests || params.requests.length === 0) return null;
    return readDeclinedApprovalAtCall(selectMatchingToolApprovalRequests({
        requests: params.requests,
        sessionId: params.sessionId,
        messageId: params.messageId,
        tool: params.tool,
        normalizedToolName: params.tool.name,
    }));
}

/** The call's raw output as text, for the Technical details of the declined card that replaces it in the row. */
export function readToolOutputText(tool: ToolCall): string | null {
    const result = tool.result;
    if (result === undefined || result === null) return null;
    if (typeof result === 'string') return result.trim() || null;
    try {
        return JSON.stringify(result, null, 2) ?? null;
    } catch {
        return null;
    }
}

export function buildApprovalToolCallLocation(params: Readonly<{
    messageId: string | undefined;
}>): PermissionToolCallMessageLocation | null {
    if (!params.messageId) return null;
    return { kind: 'top', messageId: params.messageId, seq: null };
}

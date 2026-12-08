import { maybeParseJson } from '../../activity/parseJson.js';
import { createHappierActionToolNameIndex, isRecord, readHappierActionExecuteActionId, readHappierActionId, readHappierActionToolName, readHappierActionToolPayload, readHappierActionToolResultCandidates } from '../../actions/happierActionToolResult.js';
import { SESSION_BOARD_ACTION_IDS_V1, SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1 } from './actionIds.js';
import { parseSessionBoardActionExecuteOutcomeV1, parseSessionBoardActionPortResultV1, parseStoredSessionBoardUpsertAcknowledgementV1, SessionBoardItemUpsertInputV1Schema, type SessionBoardMutationActionResultV1 } from './actions.js';
import type { SessionBoardItemWidth } from './layout.js';
import type { ApprovalTranscriptVisualPublicationV1, SessionTranscriptSurfaceItemReferenceReadV1 } from '../messages/transcriptObservationV1.js';
import type { ParsedApprovalArtifactBodyV1 } from '../../approvals/approvalArtifactHeaderV1.js';
import type { ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import type { SessionForkVisualOriginV1 } from './forkVisualCopies.js';
import type { ServerProfileScopeResolver } from '../../features/payload/capabilities/serverIdentityCapabilities.js';

export type TranscriptSessionBoardItemReferenceV1 = Readonly<{
    address: Readonly<{ serverId: string; sessionId: string }>;
    itemId: string;
    itemRevision: string | null;
    outcome: 'created' | 'updated' | 'unchanged';
    destination: Readonly<{ tabId: string; width: SessionBoardItemWidth }> | null;
    itemDestination: 'transcript' | 'board' | 'both';
    approvalRequestArtifactId?: string;
}>;

/** One exact-source acknowledgement recognizer for authenticated, fork and public viewers. */
let sessionBoardActionToolNames: ReadonlyMap<string, (typeof SESSION_BOARD_ACTION_IDS_V1)[number]> | null = null;

/** Built once: these predicates run per transcript row on the groupability and reference paths. */
function readSessionBoardActionToolNames() {
    sessionBoardActionToolNames ??= createHappierActionToolNameIndex(
        SESSION_BOARD_ACTION_IDS_V1.map(actionId => ({ actionId, name: SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1[actionId] })),
    );
    return sessionBoardActionToolNames;
}

function readBoardItemUpsertToolResult(input: Readonly<{ toolName: string; input: unknown; result: unknown }>) {
    const directActionId = readHappierActionId(readHappierActionToolName(input.toolName, input.input), readSessionBoardActionToolNames());
    const executeActionId = directActionId ? null : readHappierActionExecuteActionId(input.toolName, input.input,
        (id): id is 'session.board.item.upsert' => id === 'session.board.item.upsert');
    if ((directActionId ?? executeActionId) !== 'session.board.item.upsert') return null;
    const parsedInput = readHappierActionToolPayload(input.input);
    return {
        toolInput: executeActionId && isRecord(parsedInput) ? maybeParseJson(parsedInput.input) : parsedInput,
        candidates: readHappierActionToolResultCandidates(input.result, input.input),
    };
}

export function resolveTranscriptSessionBoardItemReferenceV1(input: Readonly<{
    toolName: string;
    state: string;
    input: unknown;
    result: unknown;
    address: TranscriptSessionBoardItemReferenceV1['address'] | null;
    resolveServerScopeId?: ServerProfileScopeResolver;
}>): TranscriptSessionBoardItemReferenceV1 | null {
    if (!input.address || input.state !== 'completed') return null;
    const result = readBoardItemUpsertToolResult(input);
    return result ? resolveBoardItemReference(result, input.address, input.resolveServerScopeId) : null;
}

function resolveBoardItemReference(
    { toolInput, candidates }: NonNullable<ReturnType<typeof readBoardItemUpsertToolResult>>,
    address: TranscriptSessionBoardItemReferenceV1['address'],
    resolveServerScopeId?: ServerProfileScopeResolver,
): TranscriptSessionBoardItemReferenceV1 | null {
    const options = { expectedServerId: address.serverId, expectedSessionId: address.sessionId, resolveServerScopeId };
    for (const candidate of candidates) {
        if (!isRecord(candidate)) continue;
        const parsed = Object.hasOwn(candidate, 'ok')
            ? parseSessionBoardActionExecuteOutcomeV1('session.board.item.upsert', toolInput,
                candidate as Parameters<typeof parseSessionBoardActionExecuteOutcomeV1>[2], options)
            : parseSessionBoardActionPortResultV1('session.board.item.upsert', toolInput, candidate, options);
        if (!parsed.success || (parsed.kind !== 'applied' && parsed.kind !== 'success')) continue;
        const data = parsed.data;
        const reference = 'result' in data ? projectBoardItemReference(data, address) : null;
        if (reference) return reference;
    }
    return null;
}

function projectBoardItemReference(
    data: SessionBoardMutationActionResultV1,
    address: TranscriptSessionBoardItemReferenceV1['address'],
): TranscriptSessionBoardItemReferenceV1 | null {
    if (data.result.operation !== 'upsert_item') return null;
    return Object.freeze({
        address, itemId: data.result.itemId,
        itemRevision: data.result.itemRevision ?? null, outcome: data.result.outcome,
        destination: data.destination ? Object.freeze({ tabId: data.destination.tabId, width: data.destination.width }) : null,
        itemDestination: data.itemDestination ?? 'board',
    });
}

export function resolveSettledApprovalTranscriptVisualV1(input: Readonly<{
    request: ApprovalRequest;
    address: TranscriptSessionBoardItemReferenceV1['address'];
    resolveServerScopeId?: ServerProfileScopeResolver;
}>): TranscriptSessionBoardItemReferenceV1 | null {
    const { request, address, resolveServerScopeId } = input;
    if (request.actionId !== 'session.board.item.upsert' || request.origin?.kind !== 'transcript_tool_call'
        || request.status !== 'executed' || request.execution?.ok === false) return null;
    const result = request.execution?.result;
    if (request.v === 2 && request.settledReceiptV1) {
        const binding = request.settledReceiptV1.boardUpsert;
        if (!binding || request.origin.sessionId !== address.sessionId) return null;
        const acknowledgement = parseStoredSessionBoardUpsertAcknowledgementV1(binding, result, {
            expectedSessionId: address.sessionId, expectedServerId: address.serverId, resolveServerScopeId,
        });
        return acknowledgement ? projectBoardItemReference(acknowledgement, address) : null;
    }
    return resolveTranscriptSessionBoardItemReferenceV1({
        toolName: SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1['session.board.item.upsert'],
        state: 'completed', input: request.actionArgs, result, address, resolveServerScopeId,
    });
}

/**
 * Layout only: whether a completed call acknowledged an item shown in the transcript, so its visual stands
 * as the reply rather than inside a tool group. It reads the acknowledgement's own address and is never an
 * authority to show content; the exact-address recognizer above decides that for the viewer's Home.
 */
export function isTranscriptSessionBoardItemReplyCallV1(input: Readonly<{
    toolName: string;
    state: string;
    input: unknown;
    result: unknown;
}>): boolean {
    if (input.state !== 'completed') return false;
    const result = readBoardItemUpsertToolResult(input);
    if (!result) return false;
    // An asked transcript visual's approval becomes that visual at this call once approved (owner amendment
    // 2026-10-26), so it stands where the Allowed reply would, from the request onward.
    if (readBoardItemUpsertApproval(result)) return true;
    for (const candidate of result.candidates) {
        if (!isRecord(candidate)) continue;
        const acknowledgement = Object.hasOwn(candidate, 'ok') ? candidate.result : candidate;
        if (!isRecord(acknowledgement)) continue;
        const { serverId, sessionId } = acknowledgement;
        if (typeof serverId !== 'string' || typeof sessionId !== 'string') continue;
        const reference = resolveBoardItemReference(result, { serverId, sessionId });
        if (reference) return reference.itemDestination !== 'board';
    }
    return false;
}

/** A validated native receipt identifies the private approval, never a published visual grant. */
export function readTranscriptSessionBoardItemApprovalV1(input: Readonly<{ toolName: string; input: unknown; result: unknown }>) {
    const result = readBoardItemUpsertToolResult(input);
    return result ? readBoardItemUpsertApproval(result) : null;
}

function readBoardItemUpsertApproval({ toolInput, candidates }: NonNullable<ReturnType<typeof readBoardItemUpsertToolResult>>) {
    for (const candidate of candidates) {
        if (!isRecord(candidate)) continue;
        // MCP `action_execute` returns the bare outcome; direct tools return the `{ ok, result }` envelope.
        const envelope = Object.hasOwn(candidate, 'ok') ? candidate : { ok: true, result: candidate };
        if (!isRecord(envelope.result) || envelope.result.kind !== 'approval_request_created') continue;
        const parsed = parseSessionBoardActionExecuteOutcomeV1('session.board.item.upsert', toolInput,
            envelope as Parameters<typeof parseSessionBoardActionExecuteOutcomeV1>[2]);
        if (parsed.success && parsed.kind === 'approval_request_created') {
            const normalizedInput = SessionBoardItemUpsertInputV1Schema.safeParse(toolInput);
            if (normalizedInput.success
                && (normalizedInput.data.destination === 'transcript' || normalizedInput.data.destination === 'both')) {
                return { artifactId: parsed.data.artifactId,
                    input: { ...normalizedInput.data, destination: normalizedInput.data.destination } };
            }
        }
    }
    return null;
}

/** The caller admits the actual private body/header before offering its successful settlement. */
export function readApprovalTranscriptVisualPublicationV1(input: Readonly<{
    artifactId: string; approval: ParsedApprovalArtifactBodyV1 | null;
}>): ApprovalTranscriptVisualPublicationV1 | null {
    if (input.approval?.family !== 'built_in') return null;
    const { request } = input.approval;
    if (request.actionId !== 'session.board.item.upsert' || request.origin?.kind !== 'transcript_tool_call'
        || request.status !== 'executed' || request.execution?.ok === false) return null;
    const result = request.execution?.result;
    if (!isRecord(result) || typeof result.serverId !== 'string') return null;
    const reference = resolveSettledApprovalTranscriptVisualV1({ request,
        address: { serverId: result.serverId, sessionId: request.origin.sessionId } });
    if (!reference?.itemRevision || reference.itemDestination === 'board') return null;
    return { v: 1, sessionId: reference.address.sessionId, surfaceItemReference: { v: 1, references: [{
        v: 1, itemId: reference.itemId, itemRevision: reference.itemRevision,
        sourceAddress: reference.address, sourceItemId: reference.itemId, sourceItemRevision: reference.itemRevision,
        approvalRequestArtifactId: input.artifactId,
    }] } };
}

/** The published association is authenticated by its current Session writer, never by origin metadata. */
export function isPublishedTranscriptSessionBoardItemReferenceCorrespondingV1(input: Readonly<{
    acknowledgedReference: TranscriptSessionBoardItemReferenceV1;
    publishedReference: SessionTranscriptSurfaceItemReferenceReadV1;
    publishedSessionId: string;
}>): boolean {
    const acknowledged = input.acknowledgedReference;
    const published = input.publishedReference;
    if (!input.publishedSessionId
        || acknowledged.address.serverId !== published.sourceAddress.serverId
        || acknowledged.address.sessionId !== published.sourceAddress.sessionId) return false;
    if ('sourceItemId' in published) {
        if (published.sourceItemId !== acknowledged.itemId
            || published.sourceItemRevision !== acknowledged.itemRevision) return false;
        // The exact original identity selects a member, not a grant. Only the
        // published Session's admitted child Item/revision can supply content.
        // A copied Board-origin acknowledgement can therefore remain inline.
        if (published.itemId !== published.sourceItemId
            || published.sourceAddress.sessionId !== input.publishedSessionId) return true;
    }
    // Direct singleton reads remain exact. An old child association
    // without original identity cannot identify a sibling by source address alone.
    return published.sourceAddress.sessionId === input.publishedSessionId
        && acknowledged.itemRevision !== null && acknowledged.itemDestination !== 'board'
        && acknowledged.itemId === published.itemId && acknowledged.itemRevision === published.itemRevision;
}

/** Replay consumes the same admitted occurrence; a receipt alone never grants a visual read. */
export function resolvePublishedTranscriptSessionBoardItemReferenceV1(input: Readonly<{
    toolName: string; state: string; input: unknown; result: unknown;
    publishedReference: SessionTranscriptSurfaceItemReferenceReadV1;
    publishedSessionId: string;
    resolveServerScopeId?: ServerProfileScopeResolver;
}>): TranscriptSessionBoardItemReferenceV1 | null {
    const published = input.publishedReference;
    let acknowledged: TranscriptSessionBoardItemReferenceV1 | null = resolveTranscriptSessionBoardItemReferenceV1({ ...input, address: published.sourceAddress });
    if (!acknowledged) {
        const approval = input.state === 'completed' ? readTranscriptSessionBoardItemApprovalV1(input) : null;
        if (!approval || !('sourceItemId' in published)
            || published.approvalRequestArtifactId !== approval.artifactId
            || published.sourceItemRevision === null
            || (approval.input.sessionId && approval.input.sessionId !== published.sourceAddress.sessionId)
            || (approval.input.itemId && approval.input.itemId !== published.sourceItemId)) return null;
        acknowledged = { address: published.sourceAddress, itemId: published.sourceItemId,
            itemRevision: published.sourceItemRevision, outcome: 'created', destination: null,
            itemDestination: approval.input.destination, approvalRequestArtifactId: approval.artifactId };
    }
    return isPublishedTranscriptSessionBoardItemReferenceCorrespondingV1({
        acknowledgedReference: acknowledged, publishedReference: published, publishedSessionId: input.publishedSessionId,
    }) ? acknowledged : null;
}

/** Adapts existing source-only fork lineage to correspondence, never to a child read grant. */
export function resolveForkedTranscriptSessionBoardItemReferenceV1(input: Readonly<{
    toolName: string; state: string; input: unknown; result: unknown;
    origin: SessionForkVisualOriginV1; publishedSessionId: string;
}>): TranscriptSessionBoardItemReferenceV1 | null {
    for (const source of input.origin.settledApprovalReferences ?? []) {
        const reference = resolvePublishedTranscriptSessionBoardItemReferenceV1({ ...input,
            publishedReference: { v: 1, itemId: source.sourceItemId, itemRevision: source.sourceItemRevision,
                sourceAddress: { serverId: input.origin.serverId, sessionId: input.origin.sessionId }, ...source },
        });
        if (reference) return reference;
    }
    return null;
}

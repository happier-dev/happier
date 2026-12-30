import {
    countSessionBoardPlacedItemsV1,
    applySessionBoardItemPlacementV1, applySessionBoardLayoutOperationV1, resolveSessionBoardItemPlacementDestinationV1, removeSessionBoardItemPlacementsV1,
    isSessionSurfaceItemSourceCompatible, bindSessionBoardMutationRequestV1,
    classifySessionBoardMutationTransportResultV1,
    createSessionBoardFailureV1, createSessionBoardOutcomeUnknownFailureV1,
    projectSessionBoardActionFailureV1, projectSessionBoardFeatureGateFailureV1, projectSessionBoardGetResultV1,
    projectSessionBoardAdapterFailureV1, readSessionBoardRequestedItemsV1,
    sessionBoardActionUsesLayoutV1,
    SessionBoardGetInputV1Schema,
    SessionBoardItemRemoveInputV1Schema, SessionBoardLayoutUpdateInputV1Schema,
    SessionBoardItemUpsertInputV1Schema, SessionBoardLayoutV1StoredSchema, SessionBoardMutationV1Schema,
    SessionBoardMutationActionResultV1Schema, SessionSurfaceItemV1Schema, SessionSurfaceItemV1StoredSchema,
    SessionSurfaceItemDestinationV1Schema,
    SessionBoardActionFailureV1Schema,
    type SessionBoardGetResultV1, type SessionBoardItemPlacementParticipantV1,
    type SessionBoardLayoutV1, type SessionBoardReadProjectionEntryV1, type SessionSurfaceItemV1,
} from '@happier-dev/protocol/sessions/board';
import { withSessionSurfaceItemPersonV1 } from '@happier-dev/protocol/sessions/board/itemFromAnotherPersonV1';
import { AUTHORITY_CEILING_HEADER_V1, shouldSendBoardWriteAutomationCeiling } from '@happier-dev/protocol/actions/invocationAuthority';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type {
    HostSessionSystemRecordAddress,
    HostSessionSystemRecordListQuery,
    SessionSystemRecordFetchResult,
    SessionSystemRecordTransportOptions,
} from '@/sync/domains/sessionSystemRecords/transport';
import type { SessionSystemRecordRepository } from '@/sync/domains/sessionSystemRecords/repository';
import { openSessionSystemRecord, type OpenSessionSystemRecordResult } from '@/sync/domains/sessionSystemRecords/codec';
import { sealSessionStoredContent, type SessionStoredContentContext } from '@happier-dev/sync-client';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

function projectRecordOwnerFailure(
    actionId: Parameters<NonNullable<ActionExecutorDeps['sessionBoardAction']>>[0]['actionId'],
    status: Exclude<SessionSystemRecordFetchResult<unknown>, Readonly<{ status: 'ok'; value: unknown }>>['status'],
) {
    return status === 'feature_disabled'
        ? projectSessionBoardFeatureGateFailureV1(actionId)
        : createSessionBoardFailureV1(status);
}

/** UI owns sealing, not the remote Session workspace filesystem. */
export const prepareSessionBoardItemForUi: NonNullable<ActionExecutorDeps['sessionBoardPrepareItem']> = async ({ input, signal }) => {
    if (signal?.aborted) return createSessionBoardFailureV1('cancelled');
    const parsed = SessionBoardItemUpsertInputV1Schema.safeParse(input);
    if (!parsed.success) return createSessionBoardFailureV1('session_board_invalid');
    if (!('item' in parsed.data)) return createSessionBoardFailureV1('session_board_invalid');
    if (parsed.data.item.source.kind === 'hostedHtml' && 'publicationSource' in parsed.data.item.source) {
        return createSessionBoardFailureV1('unsupported_action');
    }
    return parsed.data;
};

export function createSessionBoardActionAdapter(options: SessionSystemRecordTransportOptions & Readonly<{
    session: SessionAddress;
    repository: SessionSystemRecordRepository;
    contentContext: SessionStoredContentContext | null;
    capabilities: SessionBoardGetResultV1['capabilities'];
    boardEnabled?: boolean;
    /** Whether this Account owns the Session: what somebody else writes here is marked as theirs. */
    ownsSession: boolean;
    /** Retain the exact sealed request before dispatch for post-dispatch scope-retirement recovery. */
    onMutationPrepared?: (details: ReturnType<typeof createSessionBoardOutcomeUnknownFailureV1>['details']) => void;
    /** Observe the canonical HTTP issue boundary; preparation alone is not dispatch. */
    onMutationIssued?: () => void;
}>): NonNullable<ActionExecutorDeps['sessionBoardAction']> {
    // A caller may name the Home by its device-local profile id or by its published
    // identity; both name the same Home. Record reads and cache invalidation address
    // the Session by the captured scope's id, which the record repository and
    // transport are keyed by; results and recovery details echo the Home exactly as
    // the caller named it, because the executor binds them to that name.
    const scopedSession: SessionAddress = { serverId: options.scope.serverId, sessionId: options.session.sessionId };
    const records = {
        async read(session: SessionAddress, address: HostSessionSystemRecordAddress) {
            const query = { type: 'read' as const, address };
            const stop = options.repository.subscribe(session, query, () => {});
            try {
                await options.repository.refresh(session, query);
                const snapshot = options.repository.getSnapshot(session, query);
                if (snapshot.lastError) return snapshot.lastError;
                return snapshot.data ? { status: 'ok' as const, value: snapshot.data } : { status: 'not_found' as const };
            } finally {
                stop();
            }
        },
        async list(session: SessionAddress, input: HostSessionSystemRecordListQuery) {
            const query = { type: 'list' as const, ...input };
            const stop = options.repository.subscribe(session, query, () => {});
            try {
                await options.repository.refresh(session, query);
                const snapshot = options.repository.getSnapshot(session, query);
                if (snapshot.lastError) return snapshot.lastError;
                return snapshot.data ? { status: 'ok' as const, value: snapshot.data } : { status: 'invalid_response' as const };
            } finally {
                stop();
            }
        },
    };
    function open<T>(record: Parameters<typeof openSessionSystemRecord<T>>[0]['record'], address: HostSessionSystemRecordAddress, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): Promise<OpenSessionSystemRecordResult<T>> {
        return openSessionSystemRecord<T>({ record, address, context: options.contentContext, decode: (value) => {
            const parsed = schema.safeParse(value);
            return parsed.success ? { status: 'ready' as const, value: parsed.data } : { status: 'malformed' as const };
        } });
    }
    async function readLayout(
        session: SessionAddress,
        actionId: Parameters<NonNullable<ActionExecutorDeps['sessionBoardAction']>>[0]['actionId'],
    ) {
        const stored = await records.read(session, { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' });
        if (stored.status === 'not_found') return { ok: true as const, layout: null };
        if (stored.status !== 'ok') return projectRecordOwnerFailure(actionId, stored.status);
        const opened = await open(stored.value, { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' }, SessionBoardLayoutV1StoredSchema);
        if (opened.status !== 'ready') return createSessionBoardFailureV1(opened.status);
        return { ok: true as const, layout: { revision: stored.value.revision, document: opened.value } };
    }
    async function put(
        actionId: Parameters<NonNullable<ActionExecutorDeps['sessionBoardAction']>>[0]['actionId'],
        sessionId: string, input: unknown, intent: unknown, context: ActionExecutorContext, signal?: AbortSignal,
    ) {
        if (actionId === 'session.board.get') return createSessionBoardFailureV1('unsupported_action');
        const declared = bindSessionBoardMutationRequestV1({ sessionId, mutation: SessionBoardMutationV1Schema.parse(input) });
        const mutation = declared.body;
        const body = JSON.stringify(mutation);
        if (signal?.aborted) return createSessionBoardFailureV1('cancelled');
        const outcomeUnknown = createSessionBoardOutcomeUnknownFailureV1({
            actionId,
            serverId: options.session.serverId,
            sessionId,
            requestBody: body,
            mutationRequest: mutation,
            intent,
        });
        options.onMutationPrepared?.(outcomeUnknown.details);
        // A sent mutation may have committed even when its acknowledgement is lost.
        const invalidate = () => options.repository.invalidate(scopedSession);
        let issued = false;
        let response: Response;
        const automated = shouldSendBoardWriteAutomationCeiling(context);
        try {
            response = await options.request(declared.path, {
                method: declared.method, body, signal, headers: {
                    'Content-Type': 'application/json',
                    ...(automated ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}),
                },
            }, { onIssued: () => {
                issued = true;
                options.onMutationIssued?.();
            } });
        } catch (error) {
            invalidate();
            const disposition = classifyHttpMutationRequestFailure({ error, issued, signal });
            if (disposition === 'outcome_unknown') return outcomeUnknown;
            if (disposition === 'cancelled') return projectSessionBoardAdapterFailureV1({ code: 'cancelled' });
            return projectSessionBoardAdapterFailureV1(error, 'offline');
        }
        invalidate();
        let value: unknown;
        try { value = await response.json(); } catch { value = undefined; }
        const settlement = classifySessionBoardMutationTransportResultV1({
            actionId,
            serverId: options.session.serverId,
            sessionId,
            intent,
            requestBody: body,
            mutationRequest: mutation,
            status: response.status,
            body: value,
        });
        return settlement.kind === 'applied'
            ? { ok: true as const, result: settlement.result }
            : settlement.result;
    }
    const execute: NonNullable<ActionExecutorDeps['sessionBoardAction']> = async ({ actionId, input, context, signal, includeWidgetItems }) => {
        if (!areServerProfileIdentifiersEquivalent(options.session.serverId, options.scope.serverId)
            || (context.serverId && !areServerProfileIdentifiersEquivalent(context.serverId, options.scope.serverId))) {
            return createSessionBoardFailureV1('server_target_mismatch');
        }
        if (signal?.aborted) return createSessionBoardFailureV1('cancelled');
        if (!options.capabilities.readTranscript || (actionId !== 'session.board.get' && !options.capabilities.editSessionRecords)) return createSessionBoardFailureV1('session_board_forbidden');
        if (actionId === 'session.board.get') {
            const parsed = SessionBoardGetInputV1Schema.safeParse(input);
            if (!parsed.success) return createSessionBoardFailureV1('session_board_invalid');
            const args = parsed.data;
            if (sessionBoardActionUsesLayoutV1(actionId, args) && options.boardEnabled !== true) return projectSessionBoardFeatureGateFailureV1(actionId);
            const sessionId = args.sessionId ?? context.defaultSessionId;
            if (!sessionId) return createSessionBoardFailureV1('session_board_invalid');
            if (sessionId !== options.session.sessionId) return createSessionBoardFailureV1('session_board_forbidden');
            const session = { serverId: options.scope.serverId, sessionId };
            if ('projection' in args) {
                const layout = await readLayout(session, actionId);
                if (signal?.aborted) return createSessionBoardFailureV1('cancelled');
                return layout.ok
                    ? { v: 1 as const, serverId: options.session.serverId, sessionId, count: countSessionBoardPlacedItemsV1(layout.layout?.document ?? null) }
                    : layout;
            }
            const layoutPromise = args.itemIds !== undefined && options.boardEnabled !== true
                ? Promise.resolve({ ok: true as const, layout: null })
                : readLayout(session, actionId);
            const listItems = async (query: Pick<HostSessionSystemRecordListQuery, 'limit' | 'cursor'>) => {
                const result = await records.list(session, { namespace: 'surface', kind: 'item.v1', ...query });
                return result.status === 'ok' ? { ok: true as const, value: result.value } : projectRecordOwnerFailure(actionId, result.status);
            };
            const itemsPromise = args.itemIds === undefined
                ? listItems({ limit: args.limit, cursor: args.cursor }).then(result => result.ok
                    ? { ok: true as const, records: result.value.records, page: result.value } : result)
                : readSessionBoardRequestedItemsV1({
                    itemIds: args.itemIds,
                    signal,
                    list: listItems,
                    read: async (localId) => {
                        const result = await records.read(session, { owner: 'host', namespace: 'surface', kind: 'item.v1', localId });
                        if (result.status === 'not_found') return { ok: true, value: null };
                        return result.status === 'ok' ? { ok: true, value: result.value } : projectRecordOwnerFailure(actionId, result.status);
                    },
                }).then(result => result.ok ? { ok: true as const, records: result.value, page: null } : result);
            const [layout, itemsResult] = await Promise.all([layoutPromise, itemsPromise]);
            if (signal?.aborted) return createSessionBoardFailureV1('cancelled');
            if (!layout.ok) return layout;
            if (!itemsResult.ok) return itemsResult;
            const { page, records: itemRecords } = itemsResult;
            const projectedEntries: SessionBoardReadProjectionEntryV1[] = await Promise.all(itemRecords.map(async (record): Promise<SessionBoardReadProjectionEntryV1> => {
                if (!record) return { status: 'unavailable' };
                const opened = await open(record, { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: record.address.localId }, SessionSurfaceItemV1StoredSchema);
                if (opened.status !== 'ready') return { status: 'unavailable' };
                return { status: 'ready', itemId: record.address.localId, revision: record.revision, item: opened.value };
            }));
            return projectSessionBoardGetResultV1({ serverId: options.session.serverId, sessionId, capabilities: options.capabilities,
                layout: layout.layout, entries: projectedEntries, ownsSession: options.ownsSession,
                ...(args.itemIds !== undefined ? { requestedItemIds: args.itemIds } : {}),
                ...(includeWidgetItems ? { includeWidgetItems } : {}),
                incomplete: page?.hasNext === true, page: { cursor: page?.nextCursor ?? null, hasNext: page?.hasNext ?? false },
            });
        }
        if (actionId === 'session.board.layout.update' || actionId === 'session.board.item.remove') {
            const parsed = actionId === 'session.board.layout.update'
                ? SessionBoardLayoutUpdateInputV1Schema.safeParse(input) : SessionBoardItemRemoveInputV1Schema.safeParse(input);
            if (!parsed.success) return createSessionBoardFailureV1('session_board_invalid');
            const args = parsed.data;
            if (sessionBoardActionUsesLayoutV1(actionId, args) && options.boardEnabled !== true) return projectSessionBoardFeatureGateFailureV1(actionId);
            const sessionId = args.sessionId ?? context.defaultSessionId;
            if (!sessionId) return createSessionBoardFailureV1('session_board_invalid');
            if (sessionId !== options.session.sessionId) return createSessionBoardFailureV1('session_board_forbidden');
            if ('itemId' in args && args.expectedLayoutRevision === undefined) {
                const result = await put(actionId, sessionId, { operation: 'remove_item', itemId: args.itemId,
                    expectedItemRevision: args.expectedItemRevision }, args, context, signal);
                if (!result.ok) return result;
                return SessionBoardMutationActionResultV1Schema.parse({ v: 1, serverId: options.session.serverId,
                    sessionId, result: result.result, destination: null });
            }
            const current = await readLayout({ serverId: options.scope.serverId, sessionId }, actionId);
            if (!current.ok) return current;
            if ((current.layout?.revision ?? null) !== args.expectedLayoutRevision) {
                return projectSessionBoardActionFailureV1({
                    error: 'session_board_revision_conflict',
                    currentLayoutRevision: current.layout?.revision ?? null,
                });
            }
            const layout = current.layout?.document ?? { v: 1 as const, tabs: [] };
            const edit = 'operation' in args ? applySessionBoardLayoutOperationV1(layout, args.operation) : removeSessionBoardItemPlacementsV1(layout, args.itemId);
            if (!edit.ok) return createSessionBoardFailureV1(edit.error);
            let itemPlacementParticipant: SessionBoardItemPlacementParticipantV1 | undefined;
            if ('operation' in args && args.operation.op === 'item.place') {
                const participant = await records.read(
                    { serverId: options.scope.serverId, sessionId },
                    { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: args.operation.itemId },
                );
                if (participant.status === 'not_found') return createSessionBoardFailureV1('session_board_item_not_found');
                if (participant.status !== 'ok') return projectRecordOwnerFailure(actionId, participant.status);
                itemPlacementParticipant = {
                    itemId: args.operation.itemId,
                    expectedItemRevision: participant.value.revision,
                };
            }
            const sealed = await sealSessionStoredContent(options.contentContext, edit.layout);
            if (sealed.status !== 'ready') return createSessionBoardFailureV1(sealed.status);
            const result = await put(actionId, sessionId, { operation: 'operation' in args ? 'update_layout' : 'remove_item',
                expectedLayoutRevision: args.expectedLayoutRevision, layoutContent: sealed.content,
                ...(itemPlacementParticipant ? { itemPlacementParticipant } : {}),
                ...('itemId' in args ? { itemId: args.itemId, expectedItemRevision: args.expectedItemRevision } : {}),
            }, args, context, signal);
            if (!result.ok) return result;
            return SessionBoardMutationActionResultV1Schema.parse({ v: 1, serverId: options.session.serverId, sessionId, result: result.result, destination: null });
        }
        const parsed = SessionBoardItemUpsertInputV1Schema.safeParse(input);
        if (!parsed.success) return createSessionBoardFailureV1('session_board_invalid');
        const args = parsed.data;
        if (sessionBoardActionUsesLayoutV1(actionId, args) && options.boardEnabled !== true) return projectSessionBoardFeatureGateFailureV1(actionId);
        const prepared = await prepareSessionBoardItemForUi({ input: args, context, signal });
        if ('ok' in prepared) return SessionBoardActionFailureV1Schema.parse(prepared);
        if (!('item' in prepared)) return createSessionBoardFailureV1('session_board_invalid');
        const authoredItem = SessionSurfaceItemV1Schema.parse(prepared.item);
        const sessionId = args.sessionId ?? context.defaultSessionId;
        if (!sessionId) return createSessionBoardFailureV1('session_board_invalid');
        if (sessionId !== options.session.sessionId) return createSessionBoardFailureV1('session_board_forbidden');
        const session = { serverId: options.scope.serverId, sessionId };
        const current = await records.read(session, { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: args.itemId });
        if (current.status !== 'ok' && current.status !== 'not_found') return projectRecordOwnerFailure(actionId, current.status);
        if ((current.status === 'ok' ? current.value.revision : null) !== args.expectedItemRevision) {
            return projectSessionBoardActionFailureV1({
                error: 'session_board_revision_conflict',
                currentItemRevision: current.status === 'ok' ? current.value.revision : null,
            });
        }
        let itemDestination = args.destination;
        let previous: SessionSurfaceItemV1 | null = null;
        if (current.status === 'ok') {
            const opened = await open(current.value, { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: args.itemId }, SessionSurfaceItemV1StoredSchema);
            if (opened.status !== 'ready') return createSessionBoardFailureV1(opened.status);
            previous = opened.value;
            itemDestination = opened.value.destination;
            if (!isSessionSurfaceItemSourceCompatible(opened.value, { ...authoredItem, destination: itemDestination })) return createSessionBoardFailureV1('session_board_source_conflict');
        }
        let layout: SessionBoardLayoutV1 | null = null;
        let expectedLayoutRevision: string | null = null;
        if (args.placement) {
            const storedLayout = await readLayout(session, actionId);
            if (!storedLayout.ok) return storedLayout;
            layout = storedLayout.layout?.document ?? { v: 1, tabs: [] };
            expectedLayoutRevision = storedLayout.layout?.revision ?? null;
            if (args.expectedLayoutRevision !== undefined && args.expectedLayoutRevision !== expectedLayoutRevision) {
                return projectSessionBoardActionFailureV1({ error: 'session_board_revision_conflict', currentLayoutRevision: expectedLayoutRevision });
            }
            const edited = applySessionBoardItemPlacementV1(layout, { itemId: args.itemId, placement: args.placement });
            if (!edited.ok) return createSessionBoardFailureV1(edited.error);
            layout = edited.layout;
        }
        const item = withSessionSurfaceItemPersonV1({
            item: { ...authoredItem, destination: SessionSurfaceItemDestinationV1Schema.parse(itemDestination) }, previous,
            context: { ...context, runtimeAccountId: options.scope.accountId }, ownsSession: options.ownsSession });
        const itemContent = await sealSessionStoredContent(options.contentContext, item);
        if (itemContent.status !== 'ready') return createSessionBoardFailureV1(itemContent.status);
        const layoutContent = layout ? await sealSessionStoredContent(options.contentContext, layout) : null;
        if (layoutContent && layoutContent.status !== 'ready') return createSessionBoardFailureV1(layoutContent.status);
        const request = SessionBoardMutationV1Schema.parse({
            operation: 'upsert_item', itemId: args.itemId, expectedItemRevision: args.expectedItemRevision,
            destination: itemDestination,
            itemContent: itemContent.content,
            ...(layoutContent?.status === 'ready' ? { placement: { expectedLayoutRevision, layoutContent: layoutContent.content } } : {}),
        });
        const result = await put(actionId, sessionId, request, args,
            args.copySource ? { ...context, authority: 'account_automation' } : context, signal);
        if (!result.ok) return result;
        return SessionBoardMutationActionResultV1Schema.parse({
            v: 1, serverId: options.session.serverId, sessionId, result: result.result,
            itemDestination,
            destination: layout && args.placement
                ? resolveSessionBoardItemPlacementDestinationV1(layout, { itemId: args.itemId, placement: args.placement })
                : null,
        });
    };
    return async (args) => {
        try {
            return await execute(args);
        } catch (error) {
            return projectSessionBoardAdapterFailureV1(error);
        }
    };
}

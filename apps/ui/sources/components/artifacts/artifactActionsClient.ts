import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { ACTION_INVOKE_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { v5 as uuidv5 } from 'uuid';
import type { z } from 'zod/mini';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1, ArtifactActionOutputSchemasV1, STORAGE_INVENTORY_READ_ACTION_ID_V1, type ArtifactActionInputV1, type StorageInventoryInputV1, type StorageInventoryItemV1, type StorageInventoryContinuationV1, type StorageInventoryV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { DocCollaborationActionInputSchemasV1, DocCollaborationActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { ArtifactAccessActionOutputSchemasV1, type ArtifactAccessGrantSetInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';
import type { DiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { WidgetInstanceActionInputSchemasV1, WidgetInstanceActionOutputSchemasV1 } from '@happier-dev/protocol/widgets';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { watchMountedDiscussions } from '@/sync/domains/discussions/discussionChangeWatch';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createFrontDoorActionExecute, type FrontDoorActionExecute, type UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { writeDiscussionSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { buildDiscussionRouteHref } from '@/components/discussions/discussionRoutes';
import type { ComposerStructuredInputMention } from '@/components/sessions/agentInput/structuredInputMentions';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { seedDiscussionDraft } from '@/components/discussions/useDiscussionDraft';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

/**
 * The Artifacts surfaces reach document writes, history, restore and storage through the canonical `artifact.*`
 * Actions (ART-A1), never a second HTTP path: the UI is one more caller of the same spec the CLI,
 * MCP and agents use, with the same approval policy.
 */

export type ArtifactQuota = Readonly<{ budget: 'document' | 'account'; limitBytes: number; usedBytes: number }>;

export type ArtifactActionFailure = Readonly<{
    code: string;
    /** Present when a write was refused for an operator budget (`quota_exceeded`). */
    quota?: ArtifactQuota;
}> & Partial<ActionExecuteFailure>;

export type ArtifactActionOutcome<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; failure: ArtifactActionFailure }>;

type SurfaceMutationActionId = 'artifact.create' | 'artifact.publish_from_file' | 'artifact.access.grants.set'
    | typeof ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1 | 'artifact.update' | 'artifact.revisions.restore' | 'artifact.revisions.trim' | 'artifact.delete' | 'widgets.area.layout.delete' | 'doc.comment.reply' | 'doc.edit.propose' | 'doc.edit.accept' | 'doc.edit.decline';
type SurfaceActionId = 'artifact.get' | 'artifact.export' | 'artifact.revisions.list' | typeof STORAGE_INVENTORY_READ_ACTION_ID_V1 | 'doc.read' | 'artifact.access.grants.list' | SurfaceMutationActionId;
const SURFACE_OUTPUT_SCHEMAS = { ...ArtifactActionOutputSchemasV1, ...DocCollaborationActionOutputSchemasV1,
    ...ArtifactAccessActionOutputSchemasV1, 'widgets.area.layout.delete': WidgetInstanceActionOutputSchemasV1['widgets.area.layout.delete'] };
type SurfaceActionResult<Id extends SurfaceActionId> = z.infer<(typeof SURFACE_OUTPUT_SCHEMAS)[Id]>;
type RestoreRevisionInput = ArtifactActionInputV1<'artifact.revisions.restore'>;
type ArtifactActionOperation = Pick<UiActionOperation, 'confirmed' | 'defaultSessionId' | 'signal' | 'deliverArtifactRevisionHead'>;
type ArtifactRevisionHead = Parameters<NonNullable<UiActionOperation['deliverArtifactRevisionHead']>>[1];
export type ArtifactHistoryRead = SurfaceActionResult<'artifact.revisions.list'> & Readonly<{ currentRevision?: ArtifactRevisionHead }>;

function readRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** The typed refusal of a failed Action result: its code and, for a budget, the named budget. */
export function readArtifactActionFailure(result: unknown): ArtifactActionFailure {
    const record = readRecord(result);
    const code = typeof record.errorCode === 'string' ? record.errorCode
        : typeof record.code === 'string' ? record.code : 'artifact_action_failed';
    // Artifact surfaces use the owner's typed code and the shared recovery copy.
    const failure = { ...readActionFailureEnvelope({ ...record, ok: false, errorCode: code }), code, error: code };
    if (code !== 'quota_exceeded') return failure;
    const details = readRecord(record.details);
    const budget = details.budget === 'document' || details.budget === 'account' ? details.budget : null;
    const limitBytes = typeof details.limitBytes === 'number' ? details.limitBytes : null;
    const usedBytes = typeof details.usedBytes === 'number' ? details.usedBytes : null;
    return budget !== null && limitBytes !== null && usedBytes !== null
        ? { ...failure, quota: { budget, limitBytes, usedBytes } }
        : failure;
}

/** Keep Artifact clients on the existing mounted invocation and its exact approval recipient. */
export function createMountedArtifactActionExecute(execute: ReturnType<typeof useMountedActionExecution>['execute']):
    FrontDoorActionExecute['confirmed'] & Pick<FrontDoorActionExecute, 'confirmed'> {
    const dispatch = (confirmed?: true): FrontDoorActionExecute['confirmed'] => (actionId, input, context) => execute(actionId, input, {
        ...(context?.defaultSessionId ? { defaultSessionId: context.defaultSessionId } : {}),
        ...(context?.signal ? { signal: context.signal } : {}),
        ...(context?.deliverArtifactRevisionHead ? { deliverArtifactRevisionHead: context.deliverArtifactRevisionHead } : {}),
        ...(confirmed ? { confirmed } : {}),
    });
    return Object.assign(dispatch(), { confirmed: dispatch(true) });
}

export function createArtifactActionsClient(scope: ServerAccountScope,
    execute: FrontDoorActionExecute['confirmed'] & Pick<FrontDoorActionExecute, 'confirmed'> = createFrontDoorActionExecute()) {
    const dispatch = (actionId: ActionId, input: unknown, operation?: ArtifactActionOperation) => (operation?.confirmed ? execute.confirmed : execute)(actionId, input, {
        surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId,
        ...(operation?.defaultSessionId ? { defaultSessionId: operation.defaultSessionId } : {}),
        ...(operation?.signal ? { signal: operation.signal } : {}),
        ...(operation?.deliverArtifactRevisionHead ? { deliverArtifactRevisionHead: operation.deliverArtifactRevisionHead } : {}),
    }).catch((error: unknown) => parseActionExecuteFailure(error));
    const readOutcome = <Id extends SurfaceActionId>(actionId: Id, result: Awaited<ReturnType<typeof dispatch>>): ArtifactActionOutcome<SurfaceActionResult<Id>> => {
        if (!result) return { ok: false, failure: { code: 'artifact_action_failed' } };
        if (!result.ok) return { ok: false, failure: readArtifactActionFailure(result) };
        const parsed = SURFACE_OUTPUT_SCHEMAS[actionId].safeParse(result.result);
        return parsed.success
            ? { ok: true, value: parsed.data as SurfaceActionResult<Id> }
            : { ok: false, failure: { code: 'artifact_action_invalid_result' } };
    };
    const run = async <Id extends SurfaceActionId>(actionId: Id, input: unknown, operation?: ArtifactActionOperation): Promise<ArtifactActionOutcome<SurfaceActionResult<Id>>> => {
        return readOutcome(actionId, await dispatch(actionId, input, operation));
    };
    const runMutation = async <Id extends SurfaceMutationActionId | 'artifact.export'>(resultContract: Id, input: unknown,
        operation?: ArtifactActionOperation, actionId: ActionId = resultContract) => {
        const result = await dispatch(actionId, input, operation);
        const pending = result?.ok ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result) : null;
        return pending?.success
            ? { approvalId: pending.data.artifactId } as const
            : readOutcome(resultContract, result);
    };
    // Visible receipts for the same Doc share its in-flight history read. Settled results are not cached.
    const revisionReads = new Map<string, ReturnType<typeof listRevisions>>();
    function listRevisions(artifactId: string): Promise<ArtifactActionOutcome<ArtifactHistoryRead>> {
        const pending = revisionReads.get(artifactId);
        if (pending) return pending;
        let currentRevision: ArtifactRevisionHead | undefined;
        const read = run('artifact.revisions.list', { artifactId }, {
            deliverArtifactRevisionHead: (id, head) => { if (id === artifactId) currentRevision = head; },
        }).then(outcome => outcome.ok && currentRevision
            ? { ok: true as const, value: { ...outcome.value, currentRevision } }
            : outcome);
        revisionReads.set(artifactId, read);
        void read.finally(() => { revisionReads.delete(artifactId); });
        return read;
    }
    /** Seed the existing private Discussion draft from the source's captured Home; one draft per passage. */
    const startPassageComment = (passage: DocPassageRefV1, itemEncryptionMode?: 'plain' | 'e2ee') => {
        const draftId = uuidv5(JSON.stringify(['happier.doc-passage-comment-draft.v1', passage.ref.serverId,
            passage.ref.artifactId, passage.revision.headerVersion, passage.revision.bodyVersion,
            passage.range.start, passage.range.end]), uuidv5.URL);
        writeDiscussionSessionDraft({ scope, address: { kind: 'newDiscussion', draftId }, patch: { passage: { ...passage, ...(itemEncryptionMode ? { itemEncryptionMode } : {}) } } });
        return { draftId, href: buildDiscussionRouteHref({ target: { kind: 'new', address: { serverId: scope.serverId }, draftId } }) };
    };
    return {
        /** Captured alongside every operation; a modal must not rebind this client to the focused Home. */
        scope,
        /** The seeded draft, for a comment written in place (a Doc's margin) or on its own page (`href`). */
        startPassageComment,
        /** Seed the draft and return the new-Discussion page that writes it. */
        beginPassageComment: (passage: DocPassageRefV1, itemEncryptionMode?: 'plain' | 'e2ee') => startPassageComment(passage, itemEncryptionMode).href,
        /**
         * Re-attach an existing passage thread to a fresh basis: the thread's own draft carries the passage
         * captured at the current revision, so the person's next comment is posted into that same thread
         * through `doc.comment.reply`. Nothing is sent and the old comments are not touched.
         */
        beginPassageReattach: (input: Readonly<{ discussionId: string; passage: DocPassageRefV1; returnArtifactId?: string }>) => {
            writeDiscussionSessionDraft({ scope, address: { kind: 'discussion', discussionId: input.discussionId },
                patch: { passage: input.passage, replyTarget: null } });
            return buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId: scope.serverId }, discussionId: input.discussionId },
                ...(input.returnArtifactId ? { returnArtifactId: input.returnArtifactId } : {}) });
        },
        /**
         * Prepare (never send) a reply to a suggested edit in its own thread: the thread's draft gets the
         * addressed request unless it already holds the person's words, and the thread opens replying to it.
         */
        beginProposalReply: (input: Readonly<{ proposalRef: DiscussionMessageRefV1; text: string; mentions: readonly ComposerStructuredInputMention[] }>) => {
            const { discussionId } = input.proposalRef.discussion;
            seedDiscussionDraft({ scope, address: { kind: 'discussion', discussionId }, text: input.text, mentions: input.mentions,
                replyTarget: { kind: 'message', messageId: input.proposalRef.messageId } });
            return buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId: scope.serverId }, discussionId,
                messageId: input.proposalRef.messageId } });
        },
        readDoc: (input: z.infer<typeof DocCollaborationActionInputSchemasV1['doc.read']>) => run('doc.read', input),
        replyToPassage: (input: z.infer<typeof DocCollaborationActionInputSchemasV1['doc.comment.reply']>, operation?: ArtifactActionOperation) => runMutation('doc.comment.reply', input, operation),
        proposeEdit: (input: z.infer<typeof DocCollaborationActionInputSchemasV1['doc.edit.propose']>, operation?: ArtifactActionOperation) => runMutation('doc.edit.propose', input, operation),
        acceptEdit: (input: z.infer<typeof DocCollaborationActionInputSchemasV1['doc.edit.accept']>, operation?: ArtifactActionOperation) => runMutation('doc.edit.accept', input, operation),
        declineEdit: (input: z.infer<typeof DocCollaborationActionInputSchemasV1['doc.edit.decline']>, operation?: ArtifactActionOperation) => runMutation('doc.edit.decline', input, operation),
        createArtifact: (input: ArtifactActionInputV1<'artifact.create'>, operation?: ArtifactActionOperation) => runMutation('artifact.create', input, operation),
        getArtifact: (artifactId: string, operation?: Pick<ArtifactActionOperation, 'signal'>) => run('artifact.get', { artifactId }, operation),
        exportArtifact: (input: ArtifactActionInputV1<'artifact.export'>, operation?: ArtifactActionOperation) => runMutation('artifact.export', input, operation),
        /** An explicit workspace wins; the captured Session remains the legacy source fallback. */
        publishWorkspaceFile: (input: ArtifactActionInputV1<'artifact.publish_from_file'>, source?: Readonly<{ sessionId: string }>, operation?: ArtifactActionOperation) =>
            runMutation('artifact.publish_from_file', input, { ...operation, ...(source ? { defaultSessionId: source.sessionId } : {}) }),
        setAccessGrant: (input: ArtifactAccessGrantSetInputV1, operation?: ArtifactActionOperation) => runMutation('artifact.access.grants.set', input, operation),
        updateArtifact: (input: ArtifactActionInputV1<'artifact.update'>, operation?: ArtifactActionOperation) => runMutation('artifact.update', input, operation),
        storageUsage: (input: StorageInventoryInputV1 = {}) => run(STORAGE_INVENTORY_READ_ACTION_ID_V1, input),
        acceptRevision: (input: ArtifactActionInputV1<typeof ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1>, operation?: ArtifactActionOperation) =>
            runMutation(ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1, input, operation),
        /** Clear a document's retained versions (the current version and its file stay). */
        trimRevisions: (input: ArtifactActionInputV1<'artifact.revisions.trim'>, operation?: ArtifactActionOperation) =>
            runMutation('artifact.revisions.trim', input, operation),
        listRevisions,
        /** Who the document is shared with (its grant roster), for the page's audience line. */
        listAccessGrants: (artifactId: string) => run('artifact.access.grants.list', { artifactId }),
        restoreRevision: (input: RestoreRevisionInput, operation?: ArtifactActionOperation) =>
            runMutation('artifact.revisions.restore', input, operation),
        restoreDesignRevision: ({ artifactId, bodyVersion, expectedRevision }: RestoreRevisionInput) =>
            runMutation('artifact.update', {
                action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.restore },
                input: { ref: { artifactId, serverId: scope.serverId }, bodyVersion, expectedRevision },
            }, undefined, ACTION_INVOKE_ACTION_ID_V1),
        deleteArtifact: (input: Readonly<{ artifactId: string; expectedRevision: Readonly<{ headerVersion: number; bodyVersion: number }> }>,
            operation?: ArtifactActionOperation) =>
            runMutation('artifact.delete', input, operation),
        deleteDashboard: (input: z.infer<typeof WidgetInstanceActionInputSchemasV1['widgets.area.layout.delete']>, operation?: ArtifactActionOperation) =>
            runMutation('widgets.area.layout.delete', input, operation),
    };
}

export type ArtifactActionsClient = ReturnType<typeof createArtifactActionsClient>;

/**
 * The Artifacts client for the active Account, or for `home` when the caller reads one Home's own record (a Discussion
 * on its Home); explicit `null` keeps an unresolved Home unavailable instead of using the active Account.
 */
export function useArtifactActionsClient(home?: ServerAccountScope | null): ArtifactActionsClient | null {
    const active = useActiveServerAccountScope();
    const scope = home === undefined ? active : home;
    const serverId = scope?.serverId ?? null;
    const accountId = scope?.accountId ?? null;
    return React.useMemo(
        () => (serverId !== null && accountId !== null ? createArtifactActionsClient({ serverId, accountId }) : null),
        [serverId, accountId],
    );
}

/** Storage for the current selection, with a summary that consecutive selections in the same scope can share. */
export type StorageInventoryRead = Readonly<{
    /** The first page's summary (totals, per-kind sizes, the limit), as the storage read owner reports it. */
    inventory: StorageInventoryV1 | null;
    /** Every page read so far, in the owner's order (largest first). */
    items: readonly StorageInventoryItemV1[];
    status: 'loading' | 'ready' | 'failed';
    /** The owner's typed refusal while `status` is `failed`; `null` otherwise. */
    failure: ArtifactActionFailure | null;
    retry: () => void;
    /** Reads the next page through the same Action; `null` when the owner reported no further page. */
    more: (() => void) | null;
    loadingMore: boolean;
    /**
     * The owner's typed refusal of the next page: the pages already read stay, and `more` asks for that same page
     * again. `null` once a next page lands, or while none was refused.
     */
    moreFailure: ArtifactActionFailure | null;
}>;

type StorageInventorySelection = Readonly<Pick<StorageInventoryInputV1, 'scope' | 'kinds'> & {
    /** The Home and Account to read; the active Account when absent (a Discussion's scope reads its own Home). */
    home?: ServerAccountScope | null;
}>;

type StorageInventoryPages = readonly [StorageInventoryV1 | StorageInventoryContinuationV1, ...(StorageInventoryV1 | StorageInventoryContinuationV1)[]];
type StorageInventorySnapshot = Readonly<{
    client: ArtifactActionsClient;
    scopeKey: string;
    key: string;
    attempt: number;
    summary: StorageInventoryV1;
    pages: StorageInventoryPages;
    moreFailure: ArtifactActionFailure | null;
}>;
const NO_STORAGE_ITEMS: readonly StorageInventoryItemV1[] = Object.freeze([]);

/**
 * Read the Account's authoritative storage (`storage.inventory.read`, largest first) when presented, after stored
 * Artifact versions change, and on Try again. `more` reads the owner's next page. Retain the
 * last successful pages during refresh. Kind switches can reuse the same scope's settled summary while replacing its
 * pages. The server accounts for storage and revision bytes.
 */
export function useStorageInventoryRead(selection?: StorageInventorySelection): StorageInventoryRead {
    const client = useArtifactActionsClient(selection?.home);
    const presentation = useLayoutPresentationSignal();
    const [attempt, setAttempt] = React.useState(0);
    const discussionId = selection?.scope?.kind === 'discussion' ? selection.scope.discussionId : null;
    React.useEffect(() => {
        if (!client) return;
        const watch = watchMountedDiscussions({
            scope: client.scope,
            address: client.scope,
            onInvalidated: (ids, _revisions, readStateOnlyIds, _docArtifactIds, messageChanges) => {
                // An added message alone starts no read: this one goes over all stored content.
                if (ids.some(id => (discussionId === null || id === discussionId) && !readStateOnlyIds?.has(id)
                    && messageChanges?.get(id)?.appendedSeq === undefined)) {
                    setAttempt(value => value + 1);
                }
            },
        });
        return () => watch.dispose();
    }, [client, discussionId]);
    // Account inventory also follows Artifact changes on its Home. Headers loaded to name a page do not change its bytes.
    const accountServerId = discussionId === null ? client?.scope.serverId ?? null : null;
    React.useEffect(() => {
        if (!accountServerId) return;
        return subscribeHomeAccountChange(event => {
            if (event.changeKinds && !event.changeKinds.includes('artifact')) return;
            setAttempt(value => value + 1);
        }, { serverIds: [accountServerId], includeCatchUpPending: 'recovery' });
    }, [accountServerId]);
    const scopeKey = JSON.stringify(selection?.scope ?? null);
    const key = JSON.stringify([scopeKey, selection?.kinds ?? null]);
    const input = React.useMemo((): StorageInventoryInputV1 => ({
        ...(selection?.scope ? { scope: selection.scope } : {}), ...(selection?.kinds ? { kinds: [...selection.kinds] } : {}), sort: 'size_desc',
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the selection's value, not its identity, keys the read.
    }), [key]);
    const [snapshot, setSnapshot] = React.useState<StorageInventorySnapshot | null>(null);
    const [failed, setFailed] = React.useState<Readonly<{ client: ArtifactActionsClient; key: string; failure: ArtifactActionFailure }> | null>(null);
    const [loadingMorePages, setLoadingMorePages] = React.useState<StorageInventoryPages | null>(null);
    const sameScope = snapshot && snapshot.client === client && snapshot.scopeKey === scopeKey ? snapshot : null;
    const readHeldSummary = React.useEffectEvent(() =>
        input.kinds?.length !== 0 && sameScope && sameScope.attempt === attempt && failed === null ? sameScope.summary : null);
    React.useEffect(() => {
        if (!client) return;
        let current = true;
        const read = () => {
            const held = readHeldSummary();
            void client.storageUsage(held ? { ...input, rowsOnly: true } : input).then((outcome) => {
                if (!current) return;
                if (!outcome.ok) {
                    setFailed({ client, key, failure: outcome.failure });
                    return;
                }
                // An earlier Home returns a full page and can refresh the summary as well.
                const summary = 'totalBytes' in outcome.value ? outcome.value : held;
                if (!summary) {
                    setFailed({ client, key, failure: { code: 'artifact_action_failed' } });
                    return;
                }
                setSnapshot({ client, scopeKey, key, attempt, summary, pages: [outcome.value], moreFailure: null });
                setFailed(null);
            }, () => { if (current) setFailed({ client, key, failure: { code: 'artifact_action_failed' } }); });
        };
        let stopWaiting: (() => void) | undefined;
        if (presentation.get()) {
            read();
        } else {
            // A newer change replaces this waiting effect. A read already issued can still settle.
            stopWaiting = presentation.subscribe(() => {
                if (!presentation.get()) return;
                stopWaiting?.();
                stopWaiting = undefined;
                read();
            });
        }
        return () => {
            current = false;
            stopWaiting?.();
        };
    }, [client, input, key, scopeKey, attempt, presentation]);
    const selected = sameScope?.key === key ? sameScope : null;
    const pages = selected?.pages ?? null;
    const loadingMore = pages !== null && loadingMorePages === pages;
    const nextCursor = pages?.[pages.length - 1]?.page?.nextCursor;
    const more = React.useCallback(() => {
        if (!client || !pages || !nextCursor || loadingMore) return;
        setLoadingMorePages(pages);
        // This cursor belongs to the exact pages that supplied it, even when a refresh returns the same cursor.
        const settle = (next: StorageInventoryPages, moreFailure: ArtifactActionFailure | null) =>
            setSnapshot(previous => previous?.pages === pages ? { ...previous, pages: next, moreFailure } : previous);
        void client.storageUsage({ ...input, cursor: nextCursor, rowsOnly: true }).then(outcome => {
            if (outcome.ok) settle([...pages, outcome.value], null);
            else settle(pages, outcome.failure);
        }, () => settle(pages, { code: 'artifact_action_failed' }))
            .finally(() => setLoadingMorePages(previous => previous === pages ? null : previous));
    }, [client, input, loadingMore, nextCursor, pages]);
    const inventory = sameScope?.summary ?? null;
    const items = React.useMemo(() => pages ? pages.flatMap((page) => page.page?.items ?? []) : NO_STORAGE_ITEMS, [pages]);
    const retry = React.useCallback(() => { setFailed(null); setAttempt((value) => value + 1); }, []);
    const failure = client !== null && failed?.client === client && failed.key === key ? failed.failure : null;
    const status = selected ? 'ready' : failure !== null ? 'failed' : 'loading';
    const moreFailure = selected?.moreFailure ?? null;
    return React.useMemo(() => ({ inventory, items, status, failure, retry, more: nextCursor ? more : null, loadingMore, moreFailure }),
        [inventory, items, status, failure, retry, nextCursor, more, loadingMore, moreFailure]);
}

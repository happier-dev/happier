import { isRetryableTriageSourceFailureV1 } from '../sourceResourceFailure.js';
import { isPluginError, type PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import { renderTaskVerificationInstructionV1 } from '@happier-dev/plugin-sdk/sessions';
import type { SessionInputForgeEvidenceV1 } from '@happier-dev/plugin-sdk/sessions';
import { throwIfAborted } from '@happier-dev/plugin-sdk/async';
import { TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1 } from '../sourceResourceFailure.js';
import {
    describeTriageSourceFailureV1,
    normalizeTriageSingleLineV1,
    type TriageConfiguredSourceInstanceV1,
    type TriageEntryRefV1,
    type TriageEntryLocatorV1,
    type TriageGetInputV1,
    type TriageGetResultV1,
    type TriageRowFactV1,
    type TriageSourceEntrySnapshotV1,
    type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';

import type { TriageAdmittedSourceV1 } from '../actions/listEntries.js';
import type { CorpusCollectionsV1 } from '../corpus/collections/bindCorpusCollections.js';
import { qualifyEntryLocalRef } from '../corpus/fold/qualify.js';
import { renderSourceQualifiedId, sameTriageEntryReference } from '../corpus/identity/components.js';
import { isHostCancellation } from '../hostCancellation.js';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1, isOutsideTaskSubjectV1 } from '../internalTasks/identity.js';
import { internalTaskRef, projectInternalTaskHeadingV1, type TaskList } from '../internalTasks/source.js';
import { reconcileMergedSuccessor } from '../sessions/reconcileMergedSuccessor.js';
import type { createTriageSourceSessionRelations } from '../sessions/sourceSessionRelations.js';
import { deriveTriageComposerEntryAttachmentKey, parseTriageComposerEntryAttachmentValue, readTriageComposerForgeEvidenceV1 } from './attachmentValue.js';

/**
 * Fresh exact resolution immediately before an Agent dispatch
 * (`core/COMPOSER.md` §5).
 *
 * The persisted attachment value carries identity plus the one routing hint and
 * nothing else — no snapshot, no prose — so this is
 * where an attached entry is actually read — under the exact connection the
 * user attached it with, through the currently admitted source contribution,
 * on every dispatch including queued, restarted and retried Messages. Anything
 * remembered from attach time would send the model a pull request as it was
 * hours ago.
 *
 * It resolves; it does not repair. There is no retry loop, no successor
 * following, no account substitution and no queue. A blocked attachment is
 * reported as blocked and the canonical host owns the
 * all-or-none dispatch refusal, because a partially resolved selection is a
 * prompt that quietly omits something the user attached.
 * Resolved attachments are content, not a request to bind the Session to an
 * entry. Only explicit link/work Actions write that relationship and verify
 * its checkout. Evidence may come from another repository or no checkout.
 *
 * One thing it does own, because it is the only place a `merged(successor)`
 * observation is produced: the single durable continuity effect that answer has
 * (`core/CORPUS.md` §3.3). The dispatch outcome is unaffected — a successor is
 * still a different entry and is still blocked — but the user's existing
 * Session links must not be stranded on a predecessor nobody will open again,
 * so the link owner retargets them inside the observation that produced the
 * evidence. It never touches a pin: `corpus/marks/setPinned.ts` is the single
 * `user-marks` writer.
 */

/**
 * The host-created `get` handle, taken from the admitted contribution itself
 * rather than restated from the published schema.
 *
 * Restating it as `AdmittedTargetedOperationExecutionHandle<TriageGetInputV1,
 * ...>` looks equivalent and is not: a composable schema's pre-parse input type
 * and its parse result differ (`binding.account` is `unknown` before parsing),
 * so the restated handle is a *different* type from the one the contribution
 * actually carries. Deriving it removes both the restatement and the mismatch.
 */
export type TriageAdmittedGetOperationV1 = TriageAdmittedSourceV1['operations']['get'];

export type TriageAdmittedGetExecutorV1 = (
    operation: TriageAdmittedGetOperationV1,
    input: TriageGetInputV1,
    options?: PluginCancellationOptions,
) => Promise<TriageGetResultV1>;

export type TriageEntryDispatchDepsV1 = Readonly<{
    /** Shares this invocation's admitted/configured view and relation decisions. */
    sourceRelations: Pick<ReturnType<typeof createTriageSourceSessionRelations>, 'readSources' | 'ownership' | 'write'>;
    /**
     * The `session-links` Collection, passed straight to the link owner. This
     * resolver never reads or writes it itself.
     */
    sessionLinks: CorpusCollectionsV1['sessionLinks'];
    executeGet: TriageAdmittedGetExecutorV1;
    readTasks?: (signal: AbortSignal) => Promise<TaskList | null>;
    signal?: AbortSignal;
}>;

/** One attached record as the canonical resolve request carries it. */
export type TriageEntryDispatchAttachmentV1 = Readonly<{
    instanceId: string;
    key: string;
    value: unknown;
}>;

export type TriageEntryDispatchRequestV1 = Readonly<{
    /** Absent for Execution Run dispatch, which has no Session relationship. */
    sessionId?: string;
    attachments: readonly TriageEntryDispatchAttachmentV1[];
}>;

export type TriageEntryDispatchOutcomeV1 =
    | Readonly<{ instanceId: string; status: 'ready'; context?: string; forgeEvidence?: SessionInputForgeEvidenceV1 }>
    | Readonly<{
        instanceId: string;
        status: 'unavailable' | 'notFound' | 'invalid' | 'failed';
        retryable: boolean;
        message?: string;
        sourceFailureCode?: string;
    }>;

export type TriageEntryDispatchResultV1 = Readonly<{
    attachments: readonly TriageEntryDispatchOutcomeV1[];
}>;

/**
 * The Tier-A projection one resolved entry contributes.
 *
 * Facts only: what the entry is, where it lives, what state it is in and what
 * it says about itself. The snapshot's bounded row facts are the last half of
 * that — a pull request's failing-checks fact is exactly the context a press
 * like "fix CI" needs the model to have, and it arrives resolved fresh at
 * dispatch rather than stringified into a prompt by a launch path. No prompt
 * framing, delimiter fence or instruction wrapper — the host owns escaping and
 * framing, and a resolver that writes its own makes two owners of it. A fresh
 * source-owned public URL is a navigation hint beside the facts, never identity
 * or authority; opaque routing tokens stay out. An already-read body contributes
 * its first paragraph only when the source supplies no row summary.
 */
export function projectTriageDispatchContext(input: Readonly<{
    entryRef: TriageEntryRefV1;
    snapshot: Pick<TriageSourceEntrySnapshotV1, 'state' | 'title' | 'scopeLabel' | 'summary' | 'facts'>;
    locator?: TriageEntryLocatorV1;
    body?: string;
    howTested?: string;
}>): string {
    const { entryRef, snapshot } = input;
    const verification = renderTaskVerificationInstructionV1(input.howTested);
    const state = snapshot.state.nativeLabel ?? snapshot.state.presentation;
    // Exact get may already carry a complete body. Keep its first paragraph as
    // useful context when the source has no row summary, without another read
    // or a second character budget. Later paragraphs remain available to tools.
    const bodyHead = snapshot.summary === undefined ? input.body?.trim().split(/\r?\n[\t ]*\r?\n/u, 1)[0] : undefined;
    const lines = [
        `${entryRef.kindId} ${entryRef.entryId} in ${snapshot.scopeLabel}`,
        `state: ${state}`,
        `title: ${snapshot.title}`,
        ...(input.locator?.webUrl === undefined ? [] : [`url: ${input.locator.webUrl}`]),
        ...(snapshot.summary === undefined
            ? bodyHead ? [`body: ${bodyHead}`] : []
            : [`summary: ${snapshot.summary}`]),
        ...(verification ? [verification] : []),
        ...snapshot.facts.flatMap((fact: TriageRowFactV1): string[] => {
            const line = projectTriageRowFactLine(fact);
            return line === null ? [] : [line];
        }),
    ];
    // Row facts are single-line by contract; a complete body paragraph can span
    // lines. Normalize once so each projected field occupies one context line.
    const projected = lines.map(normalizeTriageSingleLineV1).join('\n');
    return projected;
}

function projectTriageRowFactLine(fact: TriageRowFactV1): string | null {
    switch (fact.value.kind) {
        case 'text':
        case 'actor':
        case 'status':
            return `${fact.id}: ${fact.value.value}`;
        case 'number':
            // An approximate count stays approximate: a `~` is the source's own
            // word, and dropping it would present a sampled number as a total.
            return `${fact.id}: ${fact.value.approximate === true ? '~' : ''}${fact.value.value}`;
        case 'timestamp':
            // Absolute and locale-free. A relative label computed at read time
            // would already be stale by the time the model read it. Protocol
            // admits every safe integer while Date has a narrower range, so
            // preserve the bounded source number instead of throwing there.
            {
                const date = new Date(fact.value.atMs);
                return `${fact.id}: ${Number.isNaN(date.getTime())
                    ? String(fact.value.atMs)
                    : date.toISOString()}`;
            }
        // The source's own statement that this fact is loaded only in its
        // detail surface; projecting it here would contradict the arm.
        case 'detailOnly':
            return null;
    }
}

function blocked(
    instanceId: string,
    status: 'unavailable' | 'notFound' | 'invalid' | 'failed',
    retryable: boolean,
    message?: string,
    sourceFailureCode?: string,
): TriageEntryDispatchOutcomeV1 {
    return { instanceId, status, retryable, ...(message === undefined ? {} : { message }),
        ...(sourceFailureCode === undefined ? {} : { sourceFailureCode }) };
}

function sameLocalRef(
    left: Readonly<{ kindId: string; collisionScope: string; entryId: string }>,
    right: Readonly<{ kindId: string; collisionScope: string; entryId: string }>,
): boolean {
    return left.kindId === right.kindId
        && left.collisionScope === right.collisionScope
        && left.entryId === right.entryId;
}

export async function resolveTriageEntryForDispatch(
    request: TriageEntryDispatchRequestV1,
    deps: TriageEntryDispatchDepsV1,
): Promise<TriageEntryDispatchResultV1> {
    throwIfAborted(deps.signal);
    const invocationController = new AbortController();
    const signal = deps.signal === undefined
        ? invocationController.signal
        : AbortSignal.any([deps.signal, invocationController.signal]);
    const options: PluginCancellationOptions = { signal };
    const invocation = (async (): Promise<TriageEntryDispatchResultV1> => {
        // Only actual entry identities demand a source inventory. Selected text
        // has already crossed its source boundary and is retained data.
        const evidence = request.attachments.map((attachment) => readTriageComposerForgeEvidenceV1(attachment.value));
        const hasEntries = evidence.some((value) => value === null);
        const sourceView = hasEntries ? await deps.sourceRelations.readSources() : null;
        throwIfAborted(signal);
        const configured = new Map(sourceView?.configured.rows.map((row) => [row.configured.instance.sourceInstanceId, row.configured]) ?? []);
        const admittedByQualifiedId = sourceView?.sources ?? new Map<string, TriageAdmittedSourceV1>();

        const attachments = new Array<TriageEntryDispatchOutcomeV1>(request.attachments.length);
        type ReadWork = Readonly<{
            index: number;
            attachment: TriageEntryDispatchAttachmentV1;
            entryRef: TriageEntryRefV1;
            lastKnownLocator: TriageEntryLocatorV1 | undefined;
            contribution: TriageAdmittedSourceV1;
            instance: TriageConfiguredSourceInstanceV1;
        }>;
        type PendingMerge = Readonly<{
            index: number;
            attachment: TriageEntryDispatchAttachmentV1;
            entryRef: TriageEntryRefV1;
            contribution: TriageAdmittedSourceV1;
            successor: Extract<TriageGetResultV1, { kind: 'merged' }>['successor'];
        }>;
        const byConnection = new Map<string, ReadWork[]>();
        const pendingMerges = new Map<number, PendingMerge>();
        const { sessionId } = request;
        const attachedTasks: TriageEntryRefV1[] = [];
        const issueContexts: Array<{
            index: number;
            entryRef: TriageEntryRefV1;
            outcome: Extract<TriageEntryDispatchOutcomeV1, { status: 'ready' }>;
        }> = [];
        for (const [index, attachment] of request.attachments.entries()) {
            throwIfAborted(signal);
            const selectedEvidence = evidence[index];
            if (selectedEvidence != null) {
                attachments[index] = { instanceId: attachment.instanceId, status: 'ready', forgeEvidence: selectedEvidence };
                continue;
            }
            const prepared = prepareOne(attachment, { configured, admittedByQualifiedId });
            if (prepared.kind === 'blocked') {
                attachments[index] = prepared.outcome;
                continue;
            }
            const connectionId = prepared.instance.instance.sourceInstanceId;
            const queue = byConnection.get(connectionId);
            const work: ReadWork = {
                index,
                attachment,
                entryRef: prepared.entryRef,
                lastKnownLocator: prepared.lastKnownLocator,
                contribution: prepared.contribution,
                instance: prepared.instance,
            };
            if (queue === undefined) byConnection.set(connectionId, [work]);
            else queue.push(work);
        }
        // Overlap exact reads across independent source connections while
        // preserving same-connection sequentiality, cancellation, deterministic
        // output order, and ordered merge-effect application.
        await Promise.all([...byConnection.values()].map(async (queue) => {
            for (const work of queue) {
                throwIfAborted(signal);
                const settled = await executeOneRead(work, {
                    executeGet: deps.executeGet,
                    options,
                });
                if (settled.kind === 'merged') {
                    pendingMerges.set(work.index, {
                        index: work.index,
                        attachment: work.attachment,
                        entryRef: work.entryRef,
                        contribution: work.contribution,
                        successor: settled.successor,
                    });
                } else {
                    const { outcome } = settled;
                    attachments[work.index] = outcome;
                    if (sessionId === undefined || outcome.status !== 'ready') continue;
                    if (isInternalTaskReferenceV1(work.entryRef)) {
                        attachedTasks.push(work.entryRef);
                    } else {
                        const kind = work.contribution.descriptor?.kinds.find(kind => kind.id === work.entryRef.kindId);
                        if (isOutsideTaskSubjectV1(kind?.workflowSubject)) {
                            issueContexts.push({ index: work.index, entryRef: work.entryRef, outcome });
                        }
                    }
                }
            }
        }));
        for (let index = 0; index < request.attachments.length; index += 1) {
            const merge = pendingMerges.get(index);
            if (merge === undefined) continue;
            throwIfAborted(signal);
            attachments[index] = await applyMergedOutcome(merge, {
                sessionLinks: deps.sessionLinks,
                sourceRelations: deps.sourceRelations,
                options,
            });
        }
        if (sessionId !== undefined && issueContexts.length > 0 && deps.readTasks !== undefined) {
            throwIfAborted(signal);
            const list = await deps.readTasks(signal).catch((error: unknown) => {
                if (isHostCancellation(error, signal)) throw error;
                return null;
            });
            throwIfAborted(signal);
            if (list !== null) {
                const viewer = list.scope.accountId;
                const attachedTaskKeys = new Set(attachedTasks.map(ref => deriveTriageComposerEntryAttachmentKey(
                    internalTaskRef(ref.entryId, internalTaskOwnerAccountIdV1(ref, viewer) ?? viewer, viewer),
                )));
                const sessionTasks = list.todos.flatMap(task => {
                    if (task.about === undefined || task.done || task.attemptBinding?.sessionId !== sessionId) return [];
                    const ref = internalTaskRef(task.id, task.ownerAccountId ?? viewer, viewer);
                    return attachedTaskKeys.has(deriveTriageComposerEntryAttachmentKey(ref)) ? [] : [{ task, about: task.about, ref }];
                });
                for (const { index, entryRef, outcome } of issueContexts) {
                    const taskContexts = sessionTasks
                        .filter(({ about }) => sameTriageEntryReference(about, entryRef))
                        .map(({ task, ref }) => projectTriageDispatchContext({
                            entryRef: ref,
                            snapshot: projectInternalTaskHeadingV1(task).snapshot,
                        }));
                    if (taskContexts.length > 0) {
                        attachments[index] = { ...outcome, context: [outcome.context, ...taskContexts].join('\n') };
                    }
                }
            }
        }
        return { attachments };
    })();
    try {
        return await invocation;
    } finally {
        invocationController.abort();
    }
}

function prepareOne(
    attachment: TriageEntryDispatchAttachmentV1,
    context: Readonly<{
        configured: ReadonlyMap<string, TriageConfiguredSourceInstanceV1>;
        admittedByQualifiedId: ReadonlyMap<string, TriageAdmittedSourceV1>;
    }>,
):
    | Readonly<{ kind: 'blocked'; outcome: TriageEntryDispatchOutcomeV1 }>
    | Readonly<{
        kind: 'read';
        entryRef: TriageEntryRefV1;
        lastKnownLocator: TriageEntryLocatorV1 | undefined;
        contribution: TriageAdmittedSourceV1;
        instance: TriageConfiguredSourceInstanceV1;
    }> {
    const parsed = parseTriageComposerEntryAttachmentValue(attachment.value);
    if (parsed.status !== 'valid') {
        return {
            kind: 'blocked',
            outcome: blocked(attachment.instanceId, 'invalid', false, parsed.reason === 'sourceMismatch'
                ? 'This entry was attached under a connection to a different source.'
                : 'This attachment can no longer be read.'),
        };
    }
    const { entryRef, sourceInstance, lastKnownLocator } = parsed.value;

    // 1. The current admitted contribution named by the entry itself — never a
    //    Triage-local source registry and never a source-id branch.
    const contribution = context.admittedByQualifiedId.get(renderSourceQualifiedId(entryRef.source));
    if (contribution === undefined) {
        return { kind: 'blocked', outcome: blocked(attachment.instanceId, 'unavailable', false, 'Its source is no longer installed.') };
    }

    // 2. The exact attached connection, reauthorized by the source itself when
    //    it receives the configured record. Another instance that can see the
    //    same entry is NOT a substitute: it dispatches under credentials the
    //    user did not choose.
    const instance = context.configured.get(sourceInstance.sourceInstanceId);
    if (
        instance === undefined
        || instance.instance.source.pluginId !== entryRef.source.pluginId
        || instance.instance.source.localId !== entryRef.source.localId
    ) {
        return { kind: 'blocked', outcome: blocked(attachment.instanceId, 'unavailable', false, 'Its connection is no longer configured.', 'triage_entry_connection_unavailable') };
    }
    return { kind: 'read', entryRef, lastKnownLocator, contribution, instance };
}

async function executeOneRead(
    work: Readonly<{
        attachment: TriageEntryDispatchAttachmentV1;
        entryRef: TriageEntryRefV1;
        lastKnownLocator: TriageEntryLocatorV1 | undefined;
        contribution: TriageAdmittedSourceV1;
        instance: TriageConfiguredSourceInstanceV1;
    }>,
    context: Readonly<{
        executeGet: TriageAdmittedGetExecutorV1;
        options: PluginCancellationOptions | undefined;
    }>,
): Promise<
    | Readonly<{ kind: 'outcome'; outcome: TriageEntryDispatchOutcomeV1 }>
    | Readonly<{ kind: 'merged'; successor: Extract<TriageGetResultV1, { kind: 'merged' }>['successor'] }>
> {
    const { attachment, entryRef, lastKnownLocator, contribution, instance } = work;

    // 3. The source's authoritative read. No handle is retained past this call.
    //
    //    The attached routing hint travels with it, unchanged. It is the only
    //    evidence that can name the provider scope of an entry an ACCOUNT-WIDE
    //    connection discovered — the configured instance names none — and this
    //    resolver is not the parser of a source's own opaque token, so it never
    //    rewrites, shortens or re-derives one. An absent hint stays absent
    //    rather than becoming an empty locator the source would interpret.
    let observation: TriageGetResultV1;
    try {
        observation = await context.executeGet(
            contribution.operations.get,
            {
                v: 1,
                instance,
                localRef: {
                    kindId: entryRef.kindId,
                    collisionScope: entryRef.collisionScope,
                    entryId: entryRef.entryId,
                },
                ...(lastKnownLocator === undefined ? {} : { lastKnownLocator }),
            },
            context.options,
        );
    } catch (error) {
        // Keep the host's typed refusal for its content-free diagnostic
        // projection instead of replacing it with a generic attachment result.
        if (isPluginError(error)) throw error;
        // An invocation that never produced an observation is a failure of the
        // read, not a conclusion about the entry — it is retryable precisely
        // because nothing was learned.
        return { kind: 'outcome', outcome: blocked(attachment.instanceId, 'failed', true, 'This entry could not be read.') };
    }

    // 4. Typed outcomes only. Nothing here rebinds, follows or repairs.
    //
    //    This is also the gate the routing hint rests on. A route is mutable and
    //    an entry number is not unique across provider scopes, so a stale hint
    //    can reach a DIFFERENT entry that answers perfectly well — and acting on
    //    it would run the user's prompt against the wrong pull request. The
    //    immutable identity is compared to what was attached, and a disagreement
    //    is refused with the one remedy that actually repairs it: read the list
    //    again and attach the entry from its current route.
    if (!sameLocalRef(observation.localRef, entryRef)) {
        return {
            kind: 'outcome',
            outcome: blocked(
                attachment.instanceId,
                'invalid',
                false,
                'Its source answered about a different entry. Refresh and attach it again.',
            ),
        };
    }
    switch (observation.kind) {
        case 'present': {
            return {
                kind: 'outcome',
                outcome: {
                    instanceId: attachment.instanceId,
                    status: 'ready',
                    context: projectTriageDispatchContext({ entryRef, snapshot: observation.snapshot, locator: observation.locator,
                        body: observation.taskFields?.body, howTested: observation.taskFields?.howTested }),
                    ...(observation.dispatchEvidence === undefined ? {} : { forgeEvidence: observation.dispatchEvidence }),
                },
            };
        }
        case 'present_content_withheld':
            return { kind: 'outcome', outcome: blocked(attachment.instanceId, 'unavailable', false,
                TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1, observation.reason) };
        case 'absent':
            return { kind: 'outcome', outcome: blocked(attachment.instanceId, 'notFound', false, 'It no longer exists in its source.') };
        case 'merged':
            return { kind: 'merged', successor: observation.successor };
        case 'unresolved': {
            const { failure } = observation;
            // An exact lookup miss cannot establish deletion or a merge.
            if (failure.code === 'posthog/not-found') {
                return { kind: 'outcome', outcome: blocked(attachment.instanceId, 'notFound', false, 'Its source could not find this entry.') };
            }
            const status = failure.class === 'permission' || failure.class === 'authentication' ? 'unavailable' : 'failed';
            return {
                kind: 'outcome',
                outcome: blocked(attachment.instanceId, status, isRetryableTriageSourceFailureV1(failure),
                    describeTriageSourceFailureV1(failure, 'Its source could not confirm this entry.', undefined, 'en'),
                    failure.code),
            };
        }
    }
}

async function applyMergedOutcome(
    merge: Readonly<{
        attachment: TriageEntryDispatchAttachmentV1;
        entryRef: TriageEntryRefV1;
        contribution: TriageAdmittedSourceV1;
        successor: Extract<TriageGetResultV1, { kind: 'merged' }>['successor'];
    }>,
    context: Readonly<{
        sessionLinks: CorpusCollectionsV1['sessionLinks'];
        sourceRelations: TriageEntryDispatchDepsV1['sourceRelations'];
        options: PluginCancellationOptions | undefined;
    }>,
): Promise<TriageEntryDispatchOutcomeV1> {
    const { attachment, entryRef, contribution } = merge;
    // The one durable effect of this answer, run before it is reported
    // so the evidence and its consequence stay in one invocation.
    const successor = qualifyEntryLocalRef({
        source: entryRef.source,
        declaredKindIds: contribution.descriptor?.kinds.map((kind) => kind.id) ?? [],
        localRef: merge.successor,
    });
    // A successor the invoked descriptor does not declare is not a
    // successor this aggregate can address, and a merge nobody can
    // qualify moves nothing. The dispatch answer is the same either way.
    if (successor.status === 'qualified') {
        const moved = await reconcileMergedSuccessor({
            collections: { sessionLinks: context.sessionLinks },
            sourceRelations: context.sourceRelations,
            entryRef,
            successorEntryRef: successor.entryRef,
            ...(context.options?.signal ? { signal: context.options.signal } : {}),
        });
        if (moved.status !== 'reconciled') return blocked(attachment.instanceId, 'failed', moved.status === 'incomplete',
            moved.status === 'unsupported' ? 'Its source does not support moving Session links to the successor.'
                : 'Its Session links could not be moved to the successor.');
    }
    // The successor is a different entry. Resolving it would send the
    // model something the user never attached; the user removes and
    // reattaches deliberately.
    return blocked(attachment.instanceId, 'notFound', false, 'It was merged into another entry.');
}

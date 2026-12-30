import type { ComposerOperationV1, ComposerSnapshotV1 } from '@happier-dev/protocol/plugins/ui/composer';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { isComposerTokenBoundaryChar } from '@/components/autocomplete/composerSuggestionGrammar';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { AutocompleteSuggestion } from '@/components/autocomplete/autocompleteTypes';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';

type ComposerReference = ComposerSnapshotV1['references'][number];
export type ComposerReferenceInsertion = Readonly<{
    label: string;
    ref: string;
    kind: string;
    payload?: Omit<ComposerReference, 'token' | 'start' | 'end'>;
}>;

export type RecentComposerReferenceInsertion = Readonly<{
    reference: ComposerReferenceInsertion;
    suggestion?: Pick<AutocompleteSuggestion, 'kind' | 'key' | 'label' | 'structuredInput' | 'description' | 'component' | 'icon'>;
    workspaceKey?: string;
}>;
type InsertedByHomeEntry = Readonly<{
    serverId: string;
    items: readonly RecentComposerReferenceInsertion[];
}>;
const insertedByHome = new Map<string, InsertedByHomeEntry>();
let unsubscribeCredentials: (() => void) | null = null;

function teardownCredentialSubscriptionIfEmpty(): void {
    if (insertedByHome.size === 0 && unsubscribeCredentials) {
        unsubscribeCredentials();
        unsubscribeCredentials = null;
    }
}

function ensureCredentialSubscription(): void {
    if (unsubscribeCredentials) return;
    unsubscribeCredentials = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!accountLeft) return;
        for (const [entryKey, entry] of [...insertedByHome.entries()]) {
            if (areServerProfileIdentifiersEquivalent(event.serverId, entry.serverId)) {
                insertedByHome.delete(entryKey);
            }
        }
        teardownCredentialSubscriptionIfEmpty();
    });
}

/** Called after the document owner accepts an insertion; planning alone is not a mention. */
export function recordComposerReferenceInsertion(scope: ServerAccountScope, reference: ComposerReferenceInsertion, suggestion?: AutocompleteSuggestion,
    workspace?: WorkspaceScopeBase | null): void {
    const key = serverAccountScopeKeySuffix(scope);
    const workspaceKey = reference.kind === MENTION_KIND_V1.file && workspace ? tryBuildWorkspaceCacheKey(workspace) : null;
    const items = [{ reference, ...(workspaceKey ? { workspaceKey } : {}), ...(suggestion ? { suggestion: { kind: suggestion.kind, key: suggestion.key,
        label: suggestion.label, structuredInput: suggestion.structuredInput,
        ...(suggestion.description ? { description: suggestion.description } : {}),
        ...(suggestion.component ? { component: suggestion.component } : {}),
        ...(suggestion.icon ? { icon: suggestion.icon } : {}) } } : {}) },
        ...(insertedByHome.get(key)?.items ?? []).filter(item => item.reference.ref !== reference.ref || item.workspaceKey !== (workspaceKey ?? undefined))];
    insertedByHome.set(key, { serverId: scope.serverId, items });
    ensureCredentialSubscription();
}

export function readRecentComposerReferenceInsertions(scope: ServerAccountScope, workspace?: WorkspaceScopeBase | null): readonly RecentComposerReferenceInsertion[] {
    const workspaceKey = workspace ? tryBuildWorkspaceCacheKey(workspace) : null;
    return (insertedByHome.get(serverAccountScopeKeySuffix(scope))?.items ?? []).filter(item => item.reference.kind !== MENTION_KIND_V1.file
        || Boolean(workspaceKey && item.workspaceKey === workspaceKey));
}

/** Both editor and Action adapters call this only after publishing the complete document. */
export function recordComposerReferencePublication(input: Readonly<{
    scope: ServerAccountScope;
    next: Pick<ComposerSnapshotV1, 'text' | 'references'>;
    insertedRefs: readonly string[];
    workspace?: WorkspaceScopeBase | null;
    suggestions?: ReadonlyMap<string, AutocompleteSuggestion>;
}>): void {
    if (input.insertedRefs.length === 0 || input.next.references.length === 0) return;
    const insertedSet = new Set(input.insertedRefs);
    const boundByRef = new Map<string, ComposerReference>();
    for (let i = 0; i < input.next.references.length; i += 1) {
        const candidate = input.next.references[i]!;
        if (!insertedSet.has(candidate.ref) || boundByRef.has(candidate.ref)) continue;
        if (input.next.text.slice(candidate.start, candidate.end) === candidate.token) {
            boundByRef.set(candidate.ref, candidate);
            if (boundByRef.size === insertedSet.size) break;
        }
    }
    for (const ref of insertedSet) {
        const reference = boundByRef.get(ref);
        if (!reference) continue;
        const { token: _token, start: _start, end: _end, ...payload } = reference;
        recordComposerReferenceInsertion(input.scope, { kind: reference.kind, ref: reference.ref,
            label: reference.label ?? reference.ref, payload }, input.suggestions?.get(reference.ref), input.workspace);
    }
}

/** Bound reference ranges are atomic in the shared composer-text offset space. */
export function snapComposerReferenceOffset(offset: number, references: readonly Readonly<{ start: number; end: number }>[]): number {
    const reference = references.find(item => offset > item.start && offset < item.end);
    if (!reference) return offset;
    return offset - reference.start <= reference.end - offset ? reference.start : reference.end;
}

type ComposerInsertionTarget = Readonly<{
    snapshot: Pick<ComposerSnapshotV1, 'text' | 'selection' | 'references'>;
    at: Readonly<{ kind: 'activeWord' | 'paste'; range: Readonly<{ start: number; end: number }> }>
        | Readonly<{ kind: 'offset'; offset: number }> | Readonly<{ kind: 'caret' }>;
}>;
type ComposerInsertionEdit = Extract<ComposerOperationV1, { kind: 'text.insert' | 'text.replaceRange' }>;
type ComposerInsertReference = Extract<ComposerOperationV1, { kind: 'reference.insert' }>;

export function planComposerReferenceInsertion(input: ComposerInsertionTarget & Readonly<{ reference: ComposerReferenceInsertion }>)
    : [ComposerInsertionEdit, ComposerInsertReference];
export function planComposerReferenceInsertion(input: ComposerInsertionTarget & Readonly<{ reference: { plainText: string } }>)
    : [ComposerInsertionEdit];
export function planComposerReferenceInsertion(input: ComposerInsertionTarget & Readonly<{
    reference: ComposerReferenceInsertion | { plainText: string };
}>): [ComposerInsertionEdit] | [ComposerInsertionEdit, ComposerInsertReference] {
    const { snapshot, reference, at } = input;
    const clamp = (offset: number) => Math.max(0, Math.min(snapshot.text.length, offset));
    let range = at.kind === 'activeWord' || at.kind === 'paste' ? at.range : at.kind === 'offset'
        ? { start: at.offset, end: at.offset }
        : snapshot.selection ?? { start: snapshot.text.length, end: snapshot.text.length };
    range = { start: clamp(range.start), end: clamp(range.end) };
    const boundReferences = snapshot.references.filter(bound => snapshot.text.slice(bound.start, bound.end) === bound.token);
    if (range.start === range.end) {
        const offset = snapComposerReferenceOffset(range.start, boundReferences);
        range = { start: offset, end: offset };
    }
    for (const bound of boundReferences) {
        if (range.start !== range.end) {
            range = {
                start: range.start > bound.start && range.start < bound.end ? bound.start : range.start,
                end: range.end > bound.start && range.end < bound.end ? bound.end : range.end,
            };
        }
    }
    const token = 'plainText' in reference ? reference.plainText : formatInlineReferenceTokenV1(reference);
    const before = snapshot.text.charAt(range.start - 1);
    const after = snapshot.text.charAt(range.end);
    // A clipboard replacement is reversible at its exact text range.
    const separateWords = at.kind !== 'paste';
    const prefix = separateWords && before && (!isComposerTokenBoundaryChar(before) || boundReferences.some(item => item.end === range.start)) ? ' ' : '';
    // A reference that ends the text leaves the word boundary after it, so the next word typed at the
    // caret is never glued to the chip (its readable marker would otherwise run into that word).
    const suffix = separateWords && (!after || !isComposerTokenBoundaryChar(after) || boundReferences.some(item => item.start === range.end)) ? ' ' : '';
    const start = range.start + prefix.length;
    const text = prefix + token + suffix;
    const edit: ComposerInsertionEdit = range.start === range.end
        ? { kind: 'text.insert', position: { offset: range.start }, text }
        : { kind: 'text.replaceRange', range, text };
    if ('plainText' in reference) return [edit];
    return [
        edit,
        { kind: 'reference.insert', reference: { ...reference.payload, kind: reference.kind, ref: reference.ref,
            label: reference.label, token, start, end: start + token.length } },
    ];
}

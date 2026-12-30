import { mergeThemeProfileDocumentEdit, type ThemeProfileDocument, type ThemeLibraryEntry, type ThemeProfileLibrary, type ThemeLibraryMutationResult, type ThemeLibrarySaveResult, type ThemeProfileMode, type ThemeProfileSource, type ThemeReference, type ThemeUndoContext, type ThemeUndoHandle } from '@happier-dev/protocol/account/settings/themeProfiles';
import type { THEME_ACTION_IDS, ThemeActionOutput } from '@happier-dev/protocol/actions/themeActionFamily';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { getBuiltInThemeLibraryEntries, getBuiltInThemeProfileDocument } from './builtInThemeProfiles';
import { projectThemeLibraryEntries, projectThemeLibraryEntry, projectThemeProfileDocumentPresentation } from './themeProfilePresentation';
import type { ThemePreference } from '@/components/ui/layout/statusBarStyle';

export type ThemeProfileArtifactRecord = Readonly<{ document: ThemeProfileDocument; revision: number; headerVersion: number }>;
export type ThemeProfileArtifactSummary = Readonly<{ entry: ThemeLibraryEntry; revision: number; headerVersion: number }>;
/** Persistence boundary: Artifact supplies CAS, encryption and publication. */
export interface ThemeProfileArtifactAdapter {
    load(): Promise<void>;
    list(): readonly ThemeProfileArtifactSummary[];
    get(id: string): Promise<ThemeProfileArtifactRecord | null>;
    getSummary(id: string): Promise<ThemeProfileArtifactSummary | null>;
    save(document: ThemeProfileDocument, expectedRevision?: ArtifactRevisionV1): Promise<Readonly<{ id: string; revision: number; headerVersion: number; document: ThemeProfileDocument; created?: boolean }>>;
    delete(id: string, expectedRevision?: number): Promise<void>;
}
/** One current operation on this client, retained by the captured Account's Sync owner. */
type ThemeProfileSelectionUndo = ThemeUndoContext & Readonly<{
    preferenceChange?: Readonly<{ previous: ThemePreference; applied: ThemePreference }>;
}>;
type ThemeProfileCard = Readonly<{ cardId: string; optionId: string | null }>;
type ThemeProfileKeptCard = ThemeProfileCard & Readonly<{ kind: 'kept'; output: ThemeActionOutput<typeof THEME_ACTION_IDS.keep> }>;
type ThemeProfileUndoneCard = ThemeProfileCard & Readonly<{ kind: 'undone' }>;
export type ThemeProfileCardOperation = ThemeProfileKeptCard | ThemeProfileUndoneCard;
export type ThemeProfileUndoState = {
    current: Readonly<{ kind: 'undoable'; handle: ThemeUndoHandle; context: ThemeProfileSelectionUndo; card?: ThemeProfileKeptCard }>
        | Readonly<{ kind: 'undone'; handle: ThemeUndoHandle; card?: ThemeProfileUndoneCard }>
        | null;
};

/** The current selection operation can restore its transcript card after a remount. */
export function retainThemeProfileCardOperation(state: ThemeProfileUndoState | null, handle: ThemeUndoHandle, card: ThemeProfileCardOperation): void {
    const operation = state?.current;
    if (!state || operation?.handle !== handle) return;
    if (operation.kind === 'undoable' && card.kind === 'kept') state.current = { ...operation, card };
    if (operation.kind === 'undone' && card.kind === 'undone') state.current = { ...operation, card };
}

export function readThemeProfileCardOperation(state: ThemeProfileUndoState | null, cardId: string): ThemeProfileCardOperation | null {
    const card = state?.current?.card;
    return card?.cardId === cardId ? card : null;
}

export type ThemeProfileLibraryContext = Readonly<{
    artifacts: ThemeProfileArtifactAdapter;
    readSelection(): Readonly<Record<ThemeProfileMode, ThemeReference | null>>;
    readThemePreference?(): ThemePreference;
    writeSelection(mode: ThemeProfileMode, reference: ThemeReference | null, preference?: ThemePreference): void | Promise<void>;
    createId(): string;
    now(): number;
    undoState?: ThemeProfileUndoState;
    pluginProfiles?: Readonly<{ list(): readonly ThemeLibraryEntry[]; get(reference: Extract<ThemeReference, { kind: 'plugin' }>): Promise<ThemeProfileDocument | null> }>;
}>;
function artifactRevision(record: Pick<ThemeProfileArtifactRecord, 'revision' | 'headerVersion'>): ArtifactRevisionV1 {
    return { headerVersion: record.headerVersion, bodyVersion: record.revision };
}
const unchanged = (entry: ThemeLibraryEntry | null = null): ThemeLibraryMutationResult => ({ entry, change: { changedIds: [], removedIds: [], selectionChangedModes: [] } });
function assertYours(source: ThemeProfileSource): void {
    if (source.kind !== 'yours') throw createActionExecuteFailureError({ ok: false, errorCode: 'theme_immutable_source', error: 'Duplicate this theme before editing' });
}
function sameContent(left: ThemeProfileDocument, right: ThemeProfileDocument): boolean {
    const { updatedAt: _left, ...before } = left.raw;
    const { updatedAt: _right, ...after } = right.raw;
    return sameStrictJsonValue(before, after);
}
function assertAcknowledgedContent(requested: ThemeProfileDocument, acknowledged: ThemeProfileDocument): void {
    if (!sameContent(acknowledged, requested)) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'conflict', error: 'Theme already exists; open it before editing' });
    }
}

export type ThemeProfileLibraryWithRead = ThemeProfileLibrary & Readonly<{
    clearSelection(reference: ThemeReference): Promise<void>;
    read(reference: ThemeReference, includeDocument: boolean): Promise<Readonly<{
        entry: ThemeLibraryEntry; document?: ThemeProfileDocument; revision?: ArtifactRevisionV1;
    }> | null>;
}>;

export function createThemeProfileLibrary(context: ThemeProfileLibraryContext): ThemeProfileLibraryWithRead {
    const { artifacts } = context;
    const undoState = context.undoState ?? { current: null };
    const find = (reference: ThemeReference): ThemeLibraryEntry | null => reference.kind === 'artifact'
        ? artifacts.list().find(row => row.entry.id === reference.id)?.entry ?? null
        : reference.kind === 'built-in' ? getBuiltInThemeLibraryEntries().find(entry => entry.source.kind === 'built-in' && entry.source.presetId === reference.presetId) ?? null
            : context.pluginProfiles?.list().find(entry => sameStrictJsonValue(entry.reference, reference)) ?? null;
    const recordUndo = (undo: ThemeProfileSelectionUndo): ThemeUndoHandle => {
        const handle = context.createId();
        undoState.current = { kind: 'undoable', handle, context: undo };
        return handle;
    };
    const select = async (mode: ThemeProfileMode, reference: ThemeReference | null, updateAppearance = true) => {
        const previousSelection = context.readSelection()[mode];
        const previousPreference = updateAppearance ? context.readThemePreference?.() : undefined;
        const preferenceChange = previousPreference && previousPreference !== 'adaptive' && previousPreference !== mode
            ? { previous: previousPreference, applied: mode } : undefined;
        const changed = !sameStrictJsonValue(previousSelection, reference);
        if (changed || preferenceChange) await context.writeSelection(mode, reference, preferenceChange?.applied);
        return { changed, undo: { mode, previousSelection, appliedSelection: reference, ...(preferenceChange ? { preferenceChange } : {}) } };
    };
    const save = async (document: ThemeProfileDocument, operation: 'save' | 'keep', expectedRevision?: ArtifactRevisionV1) => {
        assertYours(document.profile.source ?? { kind: 'yours' });
        const reference: ThemeReference = { kind: 'artifact', id: document.profile.id };
        const summary = find(reference);
        if (summary) assertYours(summary.source);
        const isUpdate = summary !== null || expectedRevision !== undefined;
        const current = isUpdate ? await artifacts.get(document.profile.id) : null;
        if (isUpdate && !current) throw createActionExecuteFailureError({ ok: false, errorCode: 'theme_not_found', error: 'Theme not found' });
        if (current && !summary) assertYours(current.document.profile.source ?? { kind: 'yours' });
        if (current && !expectedRevision && sameContent(current.document, document)) return { result: unchanged(summary), createdRecord: undefined };
        if (current && operation === 'keep') throw createActionExecuteFailureError({ ok: false, errorCode: 'theme_already_saved',
            error: 'This theme is already saved with other content. Save the change with its ref, then apply it.' });
        const id = current || ArtifactCreateIdV1Schema.safeParse(document.profile.id).success ? document.profile.id : context.createId();
        const next = mergeThemeProfileDocumentEdit(document, { id, ...(current ? { updatedAt: new Date(context.now()).toISOString() } : {}) });
        const written = await artifacts.save(next, expectedRevision ?? (current ? artifactRevision(current) : undefined));
        if (!current && operation === 'keep' && written.created === undefined) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'artifact_content_unavailable', error: 'This server did not acknowledge whether the theme was created; open the saved theme before applying it' });
        }
        if (!current) assertAcknowledgedContent(next, written.document);
        const entry = projectThemeLibraryEntry(written.document);
        const result: ThemeLibrarySaveResult = !current && written.created === false ? unchanged(entry)
            : { entry, change: { changedIds: [written.id], removedIds: [], selectionChangedModes: [] },
                ...(expectedRevision ? { revision: artifactRevision(written) } : {}) };
        return { result, createdRecord: !current && written.created === true ? { id: written.id, revision: written.revision } : undefined };
    };
    const library: ThemeProfileLibraryWithRead = {
        list: async () => {
            await artifacts.load();
            const saved = artifacts.list().map(row => row.entry);
            return projectThemeLibraryEntries(saved, context.pluginProfiles?.list() ?? [], getBuiltInThemeLibraryEntries());
        },
        get: async reference => {
            if (reference.kind === 'built-in') return getBuiltInThemeProfileDocument(reference.presetId);
            if (reference.kind === 'plugin') {
                const document = await context.pluginProfiles?.get(reference);
                return document ? projectThemeProfileDocumentPresentation(document) : null;
            }
            return (await artifacts.get(reference.id))?.document ?? null;
        },
        read: async (reference, includeDocument) => {
            if (reference.kind !== 'artifact') {
                const document = await library.get(reference);
                return document ? { entry: projectThemeLibraryEntry(document), ...(includeDocument ? { document } : {}) } : null;
            }
            const record = includeDocument ? await artifacts.get(reference.id) : null;
            if (includeDocument && !record) return null;
            const summary = await artifacts.getSummary(reference.id);
            return summary ? { entry: summary.entry,
                ...(record ? { document: record.document, revision: artifactRevision(record) } : {}) } : null;
        },
        save: async ({ document, expectedRevision }) => (await save(document, 'save', expectedRevision)).result,
        keep: async ({ document, mode }) => {
            const saved = await save(document, 'keep');
            const reference: ThemeReference = { kind: 'artifact', id: saved.result.entry!.id };
            const { changed, undo: selectionUndo } = await select(mode, reference);
            const undo = recordUndo({ ...selectionUndo, ...(saved.createdRecord ? { createdRecord: saved.createdRecord } : {}) });
            return { ...saved.result, change: { ...saved.result.change, selectionChangedModes: changed ? [mode] : [] }, undo };
        },
        delete: async (id, options) => {
            const summary = await artifacts.getSummary(id);
            const entry = summary?.entry;
            if (!entry || !summary) return unchanged();
            if (!entry.deletable || entry.source.kind !== 'yours') throw createActionExecuteFailureError({ ok: false, errorCode: 'theme_immutable_source', error: 'Theme is owned by its source' });
            await artifacts.delete(id, options?.expectedRevision ?? summary.revision);
            // Missing references render the mode's base; deletion never rewrites a preference.
            return { entry: null, change: { changedIds: [], removedIds: [id], selectionChangedModes: [] } };
        },
        duplicate: async ({ reference, name }) => {
            const document = await library.get(reference);
            if (!document) throw createActionExecuteFailureError({ ok: false, errorCode: 'theme_not_found', error: 'Theme not found' });
            const timestamp = new Date(context.now()).toISOString();
            const copy = mergeThemeProfileDocumentEdit(document, { id: context.createId(), name: name ?? document.profile.name,
                createdAt: timestamp, updatedAt: timestamp, source: { kind: 'yours' } });
            return library.save({ document: copy });
        },
        select: async ({ mode, reference }) => {
            let entry = reference ? find(reference) : null;
            if (!entry && reference?.kind === 'artifact') {
                const record = await artifacts.get(reference.id);
                if (record) entry = projectThemeLibraryEntry(record.document);
            }
            if (reference && !entry) throw createActionExecuteFailureError({ ok: false, errorCode: 'theme_not_found', error: 'Theme not found' });
            const { changed, undo } = await select(mode, reference);
            return { entry, change: { changedIds: [], removedIds: [], selectionChangedModes: changed ? [mode] : [] },
                undo: recordUndo(undo) };
        },
        clearSelection: async reference => {
            for (const mode of ['light', 'dark'] as const) {
                if (!sameStrictJsonValue(context.readSelection()[mode], reference)) continue;
                const { undo } = await select(mode, null, false);
                recordUndo(undo);
            }
        },
        lastUndo: () => undoState.current?.kind === 'undoable' ? undoState.current.handle : null,
        undo: async handle => {
            const operation = undoState.current;
            if (operation?.kind !== 'undoable' || operation.handle !== handle) throw createActionExecuteFailureError({ ok: false, errorCode: 'theme_undo_handle_unknown', error: 'Theme Undo is no longer available' });
            const undo = operation.context;
            let result = unchanged();
            if (undo.createdRecord) {
                await artifacts.delete(undo.createdRecord.id, undo.createdRecord.revision);
                result = { entry: null, change: { changedIds: [], removedIds: [undo.createdRecord.id], selectionChangedModes: [] } };
            }
            if (sameStrictJsonValue(context.readSelection()[undo.mode], undo.appliedSelection)) {
                const selectionChanged = !sameStrictJsonValue(undo.previousSelection, undo.appliedSelection);
                const preference = undo.preferenceChange && context.readThemePreference?.() === undo.preferenceChange.applied
                    ? undo.preferenceChange.previous : undefined;
                if (selectionChanged || preference !== undefined) {
                    await context.writeSelection(undo.mode, undo.previousSelection, preference);
                    result = { ...result, entry: undo.previousSelection ? find(undo.previousSelection) : null,
                        change: { ...result.change, selectionChangedModes: selectionChanged ? [undo.mode] : [] } };
                }
            }
            if (undoState.current === operation) {
                const card = operation.card;
                undoState.current = { kind: 'undone', handle,
                    ...(card ? { card: { kind: 'undone', cardId: card.cardId, optionId: card.optionId } } : {}) };
            }
            return result;
        },
    };
    return library;
}

export interface ThemeProfileSourceAdapter {
    list(): Promise<readonly ThemeLibraryEntry[]>;
    save(document: ThemeProfileDocument): Promise<ThemeLibraryMutationResult>;
    delete(id: string): Promise<ThemeLibraryMutationResult>;
}

/** Store's admitted provenance uses these records without granting user save source authority. */
export function createThemeProfileSourceAdapter(context: ThemeProfileLibraryContext): ThemeProfileSourceAdapter {
    const keyOf = (source: Extract<ThemeProfileSource, { kind: 'store' }>) =>
        JSON.stringify([source.provenance.sourceId, source.provenance.itemId, source.contributionId]);
    // The captured source adapter lives for one admitted operation (including its faces).
    // Successful writes update this index so retries in that operation see acknowledged records.
    let sourceIndex: Map<string, ThemeProfileArtifactSummary> | undefined;
    const index = () => sourceIndex ??= new Map(context.artifacts.list().flatMap(summary =>
        summary.entry.source.kind === 'store' ? [[keyOf(summary.entry.source), summary] as const] : []));
    return {
        list: async () => {
            await context.artifacts.load();
            return context.artifacts.list().flatMap(({ entry }) => entry.source.kind === 'store' ? [entry] : []);
        },
        async save(document: ThemeProfileDocument): Promise<ThemeLibraryMutationResult> {
            const source = document.profile.source;
            if (source?.kind !== 'store') throw new Error('Expected admitted Store theme');
            await context.artifacts.load();
            const currentSummary = index().get(keyOf(source));
            const current = currentSummary ? await context.artifacts.get(currentSummary.entry.id) : null;
            if (currentSummary && !current) throw createActionExecuteFailureError({ ok: false, errorCode: 'theme_not_found', error: 'Theme not found' });
            let next = mergeThemeProfileDocumentEdit(document, { id: current?.document.profile.id ?? context.createId(),
                ...(current ? { createdAt: current.document.profile.createdAt } : {}) });
            if (current) {
                const previousSource = current.document.profile.source;
                const comparable = previousSource?.kind === 'store' ? mergeThemeProfileDocumentEdit(next, {
                    source: { ...source, provenance: { ...source.provenance, importedAt: previousSource.provenance.importedAt } },
                }) : next;
                if (sameContent(current.document, comparable)) return unchanged(currentSummary!.entry);
                next = mergeThemeProfileDocumentEdit(next, { updatedAt: new Date(context.now()).toISOString() });
            }
            const result = await context.artifacts.save(next, current ? artifactRevision(current) : undefined);
            if (!current) assertAcknowledgedContent(next, result.document);
            const entry = projectThemeLibraryEntry(result.document);
            index().set(keyOf(source), { entry, revision: result.revision, headerVersion: result.headerVersion });
            return !current && result.created === false ? unchanged(entry)
                : { entry, change: { changedIds: [result.id], removedIds: [], selectionChangedModes: [] } };
        },
        async delete(id: string): Promise<ThemeLibraryMutationResult> {
            await context.artifacts.load();
            const summary = context.artifacts.list().find(row => row.entry.id === id);
            if (!summary) return unchanged();
            if (summary.entry.source.kind !== 'store') throw new Error('Expected installed Store theme');
            await context.artifacts.delete(id, summary.revision);
            sourceIndex?.delete(keyOf(summary.entry.source));
            return { entry: null, change: { changedIds: [], removedIds: [id], selectionChangedModes: [] } };
        },
    };
}

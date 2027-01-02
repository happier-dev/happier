import { computeSha256HexDigest, encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { OpenableContentRef, OpenableContentSaveRequest, OpenableContentSaveResult, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { documentFailureCode, readDocumentBytes } from '../../preview.js';
import { officePlaceKey as keyOf, type OfficePlace } from '../address.js';
import type { OfficeTypedEdit, OfficeTypingAdapter } from '../viewer/adapter.js';
import { readCellInput } from './cellInput.js';
import type { TypedWords } from './typedWords.js';
import type { OfficeDraft, OfficeEditable, OfficeFollowing, OfficeTyping, OfficeTypingState } from './typing.js';

type Edition = Readonly<{ bytes: Uint8Array; revision: string; ref: OpenableContentRef }>;
type Editable = Extract<OfficeEditable, { ok: true }>;
type Entry = { draft: OfficeDraft; base: Editable; value: string | number | boolean | null };
type Comparison = { edition: Edition; places: ReadonlyMap<string, OfficePlace | null> };
type Following = Promise<readonly OfficeFollowing[]>;
type Attempt = {
    request: OpenableContentSaveRequest;
    bytes: Uint8Array;
    before: Edition;
    savedEntries: readonly Entry[];
    following?: Following;
    comparison?: Comparison;
};
type Refusal = { attempt: Attempt; approvalHash?: string };

function saveFailure(error: unknown): OpenableContentSaveResult {
    const code = documentFailureCode(error, '');
    if (code && error && typeof error === 'object') {
        const details = 'details' in error ? error.details : undefined;
        const lostReply = (details && typeof details === 'object' && 'phase' in details && details.phase === 'settlement')
            || ('effectAttempted' in error && error.effectAttempted === true)
            || ['invalid_response_method', 'invalid_payload', 'malformed_response'].includes(code);
        if (!lostReply) return { status: 'refused', errorCode: code };
    }
    return { status: 'unconfirmed', current: 'unknown', canApplyAgain: false };
}

export type CreateOfficeTypingOptions = Edition & {
    adapter: OfficeTypingAdapter;
    host: Pick<PluginUiHostApi, 'statOpenableContent' | 'readOpenableContent' | 'saveOpenableContent'>;
    locale: string;
    signal?: AbortSignal;
    canWrite?: () => boolean;
    /** Nothing in this file can be typed here. */
    viewOnly?: boolean;
    /** A locally adopted edition. The page can reuse these bytes for its quick preview. */
    onOpened?: (edition: Edition, savedFrom?: string) => void;
    replacementNotice?: {
        warns: (before: Edition) => Promise<boolean>;
        prepareReplacement: (before: Edition, after: Uint8Array) => Promise<void>;
    };
    /** What was typed here before and never saved. */
    typedWords?: TypedWords | null;
    /** Every change of the unsaved words; null when none are left. */
    onTyped?: (words: TypedWords | null, whenAnswered: (stored: boolean) => void) => void;
};

function editAt(place: OfficePlace, value: Entry['value']): OfficeTypedEdit {
    return place.format === 'xlsx'
        ? { kind: 'setCells', sheet: place.sheet, cells: [{ ref: place.range, value }] }
        : { kind: 'replaceText', place, text: String(value) };
}

function recoveryNumber(typed: string, locale: string) {
    const { value } = readCellInput(typed, { ok: true, input: 'number', typed: '', shown: '' }, locale);
    return typeof value === 'number' ? value : undefined;
}

function rebaseParagraph(place: Extract<OfficePlace, { format: 'docx' }>, text: string, paragraphs: readonly string[]): OfficePlace | null {
    if (paragraphs[place.paragraph] === text) return { ...place, text };
    const index = paragraphs.indexOf(text);
    return index < 0 || paragraphs.lastIndexOf(text) !== index ? null : { ...place, paragraph: index, text };
}

const ready = { kind: 'ready' } as const;

export function createOfficeTyping({ adapter, host, ref, bytes, revision, locale, signal, canWrite, onOpened, replacementNotice, typedWords, onTyped, viewOnly }: CreateOfficeTypingOptions): OfficeTyping {
    let opened = { bytes, revision, ref };
    /** The version the drafts were typed on: behind `opened` while words from before wait for an answer. */
    let typedOn = revision;
    let originalDraft: { bytes: Uint8Array; from: Edition } | undefined;
    let comparison: Comparison | undefined;
    let conflict: { ref: OpenableContentRef; by?: string } | undefined;
    let pending: Attempt | undefined;
    let refused: Refusal | undefined;
    let active: { place: OfficePlace; base: Editable; label: string; applied?: Entry; latest?: Entry } | undefined;
    let work: Promise<void> = Promise.resolve();
    let tinted = false;
    let following: Following | undefined;
    const entries = new Map<string, Entry>();
    const listeners = new Set<() => void>();
    let state: OfficeTypingState = { canSave: typeof host.saveOpenableContent === 'function', ...viewOnly && { viewOnly }, phase: ready, editing: null, drafts: [], following: [] };

    /** A cell two people typed in is tinted in the newer file, where it stands now, until the person answers. */
    function tintAsked(phase: OfficeTypingState['phase']) {
        const places = phase.kind === 'changed' && phase.reviewing
            ? phase.places.flatMap(({ draft }) => comparison?.places.get(keyOf(draft.place)) ?? []).filter(place => place.format === 'xlsx') : [];
        if (!places.length && !tinted) return;
        tinted = places.length > 0;
        adapter.mark?.(places.map(place => ({ place, kind: 'asked' })));
    }

    function publish(patch: Partial<OfficeTypingState>) {
        if (signal?.aborted) return;
        state = { ...state, ...patch, noCopy: comparison !== undefined && !originalDraft };
        if (patch.drafts) keepWords();
        if (patch.phase) tintAsked(patch.phase);
        for (const listener of listeners) listener();
    }

    function keepWords() {
        if (!comparison) typedOn = opened.revision;
        onTyped?.(entries.size ? { revision: typedOn, words: [...entries.values()].map(({ base, draft: { place, label, typed, shown } }) =>
            ({ place, label, typed, shown, base })) } : null, stored => {
            if (entries.size && state.onlyHere !== !stored) publish({ onlyHere: !stored });
        });
    }

    function enqueue(operation: () => Promise<void>): Promise<void> {
        work = work.then(async () => {
            if (signal?.aborted) return;
            try {
                await operation();
            } catch (error) {
                const errorCode = documentFailureCode(error, 'office_typing_unavailable');
                // Its message can quote the file, so only what it is and where it happened are recorded.
                console.warn(`The file's edit failed: ${errorCode}`, ...(error instanceof Error
                    ? [error.name, error.stack?.split('\n').filter(line => /^\s+at /u.test(line)).join('\n')] : []));
                publish({ phase: { kind: 'refused', result: { status: 'refused', errorCode } } });
            }
        });
        return work;
    }

    function drafts() {
        return [...entries.values()].map(({ draft }) => draft);
    }

    async function readFollowing(edits: readonly OfficeTypedEdit[]): Following {
        try {
            return await adapter.following(edits);
        } catch {
            return [];
        }
    }

    function showFollowing(answer: Following) {
        following = answer;
        void answer.then(effects => {
            if (following === answer && effects.length && entries.size) publish({ following: effects });
        });
    }

    function clearFollowing() {
        following = undefined;
        if (state.following.length) publish({ following: [] });
    }

    function reset(phase: OfficeTypingState['phase']) {
        entries.clear();
        active = undefined;
        following = undefined;
        comparison = undefined;
        conflict = undefined;
        pending = undefined;
        refused = undefined;
        originalDraft = undefined;
        publish({ phase, drafts: [], following: [], editing: null });
    }

    function adopt(edition: Edition, savedFrom?: string) {
        opened = edition;
        onOpened?.(edition, savedFrom);
    }

    function showConflict(latest: OpenableContentRef, by?: string) {
        following = undefined;
        pending = undefined;
        refused = undefined;
        conflict = { ref: latest, by };
        // Keep the last comparison bytes until the latest file replaces them or the person leaves.
        publish({ phase: { kind: 'changed', reviewing: false, ...(by ? { by } : {}) }, following: [] });
        void reviewLatest();
    }

    /** What somebody else saved meanwhile; undefined when it can't be read right now. */
    async function readEdition(latest: OpenableContentRef): Promise<Edition | undefined> {
        const current = await readDocumentBytes(host, latest, signal);
        return current.status === 'ready' ? { ...current, ref: latest } : undefined;
    }

    /** The file as it is now when somebody else saved; undefined while the opened version is still the newest known. */
    async function newestEdition() {
        return (conflict && await readEdition(conflict.ref)) ?? comparison?.edition;
    }

    function reviewLatest() {
        return enqueue(async () => {
            if (state.phase.kind !== 'changed') return;
            const reviewed = conflict;
            const latest = reviewed?.ref ?? opened.ref;
            const current = await readDocumentBytes(host, latest, signal);
            if (current.status !== 'ready') {
                if (current.status !== 'changed') {
                    publish({ phase: { kind: 'refused', result: { status: 'refused', errorCode:
                        current.status === 'unchanged' ? 'office_latest_unavailable' : 'code' in current ? current.code ?? current.status : current.status } } });
                }
                return;
            }
            // Beside a comparison the viewer shows somebody's version, not the one with these words.
            if (!comparison) originalDraft ??= { bytes: await adapter.save(), from: opened };
            await adapter.open(current.bytes);
            const edition = { ...current, ref: latest };
            const unresolved = await findUnresolvedPlaces();
            if (unresolved.length) askWhichIsRight(edition, unresolved, reviewed?.by);
            else {
                adopt(edition);
                reset(ready);
            }
        });
    }

    async function keepEditsAfterApproval(attempt: Attempt) {
        const current = new Map(entries);
        for (const entry of attempt.savedEntries) {
            const key = keyOf(entry.draft.place);
            if (current.get(key) === entry) current.delete(key);
            else if (!current.has(key)) {
                const { base, draft } = entry;
                current.set(key, { base, draft: { ...draft, typed: base.typed, shown: base.shown, words: undefined },
                    value: draft.place.format === 'xlsx' ? base.cellValue ?? null : base.typed });
            }
        }
        const edits = [];
        for (const [key, entry] of current) {
            const { draft, value } = entry;
            const base = await adapter.read(draft.place);
            if (!base.ok) throw new Error('Approved edition no longer has the edited place');
            const edit = editAt(draft.place, value);
            await adapter.edit(edit);
            edits.push(edit);
            const shown = await adapter.read(draft.place, 'current');
            current.set(key, { base, value, draft: { ...draft, before: base.shown, shown: shown.ok ? shown.shown : draft.shown } });
        }
        entries.clear();
        for (const [key, entry] of current) entries.set(key, entry);
        return edits;
    }

    function entryAt(place: OfficePlace, base: Editable, label: string, text: string) {
        const input = place.format === 'xlsx' ? readCellInput(text, base, locale) : { value: text };
        const restored = text === base.typed || input.value === base.cellValue;
        const value = restored && base.cellValue !== undefined ? base.cellValue : input.value;
        const entry: Entry = { base, value,
            draft: { place, label, name: base.name, typed: text, shown: restored ? base.shown : text, before: base.shown, words: input.words } };
        return { entry, restored };
    }

    /** Drop drafts already present in the displayed edition and locate the rest. */
    async function findUnresolvedPlaces() {
        const found = [];
        const paragraphs = await adapter.paragraphs?.();
        for (const [key, { draft, base, value }] of entries) {
            const place = draft.place.format === 'docx'
                ? rebaseParagraph(draft.place, base.typed, paragraphs ?? [])
                : adapter.relocate ? await adapter.relocate(draft.place, base) : draft.place;
            const editable = place ? await adapter.read(place) : undefined;
            const alreadyPresent = draft.place.format === 'docx' ? !place && paragraphs?.[draft.place.paragraph] === draft.typed
                : editable?.ok === true && (editable.typed === draft.typed || editable.cellValue === value);
            if (alreadyPresent) {
                entries.delete(key);
                continue;
            }
            found.push({ key, draft, place, editable: editable?.ok ? editable : undefined });
        }
        return found;
    }

    function askWhichIsRight(edition: Edition, found: Awaited<ReturnType<typeof findUnresolvedPlaces>>, by?: string) {
        comparison = { edition, places: new Map(found.map(({ key, place, editable }) => [key, editable ? place : null])) };
        publish({ phase: { kind: 'changed', reviewing: true, places: found.map(({ draft, editable }) => ({ draft, now: editable?.shown ?? null })),
            ...(by ? { by } : {}) }, drafts: drafts(), editing: null, following: [] });
    }

    /** Words from before a reload, or from the page a phone's turn replaced. */
    async function takeBack({ revision: typedRevision, words }: TypedWords) {
        for (const { place, label, typed, shown, base } of words) {
            const { entry } = entryAt(place, base, label, typed);
            entries.set(keyOf(place), { ...entry, draft: { ...entry.draft, shown } });
        }
        if (typedRevision !== opened.revision) {
            typedOn = typedRevision;
            const unresolved = await findUnresolvedPlaces();
            if (unresolved.length) askWhichIsRight(opened, unresolved);
            else publish({ drafts: [] });
            return;
        }
        const edits = [];
        for (const { draft: { place }, value } of entries.values()) {
            const edit = editAt(place, value);
            await adapter.edit(edit);
            edits.push(edit);
        }
        const last = [...entries.values()].at(-1);
        if (!last) return;
        const { base, draft: { place, label, typed, shown } } = last;
        active = { place, base, label, applied: last };
        showFollowing(readFollowing(edits));
        publish({ drafts: drafts(), editing: { place, editable: { ...base, typed, shown } } });
    }

    function sameDraft(attempt: Attempt) {
        return attempt.savedEntries.length === entries.size
            && attempt.savedEntries.every(entry => entries.get(keyOf(entry.draft.place)) === entry);
    }

    async function finished(attempt: Attempt, revision: string, latest?: OpenableContentRef, copied?: Readonly<{ copyName: string; topFolder?: true }>, approved = false) {
        const { comparison: usedComparison } = attempt;
        if (attempt.request.as === 'copy') {
            const newest = await newestEdition();
            await adapter.open((newest ?? opened).bytes);
            if (newest) adopt(newest);
            reset({ kind: 'saved', ...copied });
            return;
        }

        const edition = { bytes: attempt.bytes, revision, ref: latest ?? attempt.request.ref };
        // The viewer already shows a plain save's words: the answer is said at once, and the file is drawn anew after it.
        const drawn = !approved && !usedComparison && sameDraft(attempt);
        if (!drawn) await adapter.open(edition.bytes);
        adopt(edition, attempt.request.expectedRevision);
        const edits = approved && !usedComparison ? await keepEditsAfterApproval(attempt) : [];
        if (!approved || usedComparison) for (const { draft } of attempt.savedEntries) entries.delete(keyOf(draft.place));
        pending = undefined;
        refused = undefined;
        if (entries.size && usedComparison) {
            comparison = { ...usedComparison, edition };
            publish({ phase: { kind: 'changed', reviewing: true, places: drafts().map(draft => ({ draft, now: null })) },
                drafts: drafts(), editing: null, following: [] });
        } else if (entries.size) {
            active = undefined;
            if (edits.length) showFollowing(readFollowing(edits));
            publish({ phase: ready, drafts: drafts(), editing: null, following: [] });
        } else {
            const saved = { kind: 'saved' } as const;
            reset(saved);
            // The file is saved, whatever the viewer makes of it now.
            if (drawn) await adapter.open(edition.bytes).catch(error => console.warn(`The saved file was not drawn anew: ${documentFailureCode(error, 'office_viewer_unavailable')}`));
            const answer = attempt.following;
            const words = attempt.savedEntries.find(({ draft }) => draft.words)?.draft;
            if (!answer || !words) return;

            // The correction belongs to this save, including while its number preview is loading.
            following = answer;
            const isCurrent = () => following === answer && state.phase === saved && !signal?.aborted;
            void answer.then(async effects => {
                if (!isCurrent() || !effects.some(effect => effect.broken)) return;
                const broken = { ...words, place: usedComparison?.places.get(keyOf(words.place)) ?? words.place };
                const candidate = broken.words?.number;
                if (candidate && adapter.formatNumber) {
                    const value = recoveryNumber(candidate.typed, locale);
                    // A failed preview must leave the already successful save visible.
                    const shown = value === undefined ? undefined : await adapter.formatNumber(broken.place, value).catch(() => undefined);
                    broken.words = { number: shown === undefined ? null : { ...candidate, shown } };
                }
                if (isCurrent()) publish({ phase: { kind: 'saved', broken } });
            });
        }
    }

    async function submit(attempt: Attempt) {
        if (canWrite?.() === false || !host.saveOpenableContent) {
            // The computer went off after the press: the changes stay, ready to be saved when it is back.
            if (state.phase.kind === 'saving') {
                if (attempt.following && sameDraft(attempt)) showFollowing(attempt.following);
                publish({ phase: ready });
            }
            return;
        }
        publish({ phase: { kind: 'saving' } });
        let result: OpenableContentSaveResult;
        try {
            if (attempt.request.as === 'replace' && replacementNotice) {
                const warns = await replacementNotice.warns(attempt.before);
                signal?.throwIfAborted();
                if (warns) await replacementNotice.prepareReplacement(attempt.before, attempt.bytes);
            }
            result = await host.saveOpenableContent(attempt.request, { signal });
        } catch (error) {
            result = saveFailure(error);
        }
        switch (result.status) {
            case 'saved':
                await finished(attempt, result.revision, result.latest, result.name === undefined ? undefined : { copyName: result.name, ...(result.topFolder ? { topFolder: true } : {}) });
                return;
            case 'changed':
                showConflict(result.latest ?? attempt.request.ref, result.by);
                return;
            case 'unconfirmed':
                refused = undefined;
                pending = attempt;
                publish({ phase: { kind: 'unconfirmed', as: attempt.request.as, current: result.current, canApplyAgain: result.canApplyAgain } });
                return;
            default:
                pending = undefined;
                refused = { attempt, approvalHash: result.status === 'refused' && result.approvalArtifactId && attempt.request.as === 'replace'
                    ? computeSha256HexDigest(attempt.bytes) : undefined };
                publish({ phase: { kind: 'refused', result } });
        }
    }

    async function saveEdition(
        as: 'replace' | 'copy', edition: Edition, candidate: Uint8Array, savedEntries: readonly Entry[],
        following?: Following, usedComparison?: Comparison,
    ) {
        await submit({ request: { ref: edition.ref, expectedRevision: edition.revision, base64: encodeBase64(candidate), as },
            bytes: candidate, before: edition, savedEntries, following, comparison: usedComparison });
    }

    async function saveDraft(as: Attempt['request']['as'], answer?: Following) {
        const submitted = [...entries.values()];
        const copy = as === 'copy' ? originalDraft : undefined;
        publish({ phase: { kind: 'saving' } });
        await saveEdition(as, copy?.from ?? opened, copy?.bytes ?? await adapter.save(), submitted, answer);
    }

    /** Puts the person's changes into the edition they were compared with and saves that. */
    async function saveMine(shown: Comparison) {
        const edits = [];
        const savedEntries = [];
        for (const [key, entry] of entries) {
            const place = shown.places.get(key);
            if (!place) continue;
            const edit = editAt(place, entry.value);
            await adapter.edit(edit);
            edits.push(edit);
            savedEntries.push(entry);
        }
        if (!savedEntries.length) return;
        const answer = savedEntries.some(({ draft }) => draft.words) ? readFollowing(edits) : undefined;
        await saveEdition('replace', shown.edition, await adapter.save(), savedEntries, answer, shown);
    }

    function editablePhase() {
        return !['changed', 'saving', 'unconfirmed'].includes(state.phase.kind) && !comparison;
    }

    /** The field closes at the press, before earlier work is through: a later keystroke would miss the saved bytes. */
    function closeField() {
        const typed = editablePhase() && entries.size > 0;
        following = undefined;
        if (typed) publish({ phase: { kind: 'saving' }, following: [] });
        return typed;
    }

    function displayPhase() {
        if (!comparison && state.phase.kind !== 'changed') return ready;
        return state.phase;
    }

    async function checkPendingReplacement() {
        if (!pending || state.phase.kind !== 'unconfirmed') return;
        const attempt = pending;
        if (attempt.request.as !== 'replace') return;
        if (attempt.request.ref.kind !== 'workspaceFile') {
            await submit(attempt);
            return;
        }
        const stat = await host.statOpenableContent(attempt.request.ref, { signal });
        if (stat.status !== 'ready') {
            publish({ phase: { ...state.phase, current: 'unknown', canApplyAgain: false } });
            return;
        }
        if (stat.revision.endsWith(':' + computeSha256HexDigest(attempt.bytes))) {
            await finished(attempt, stat.revision);
        } else if (stat.revision === attempt.request.expectedRevision) {
            publish({ phase: { ...state.phase, current: 'original' } });
        } else {
            showConflict(attempt.request.ref);
        }
    }

    if (typedWords) void enqueue(() => takeBack(typedWords));

    return {
        get: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        begin(place, label) {
            return enqueue(async () => {
                if (canWrite?.() === false || !state.canSave || !editablePhase()) return;
                // What is typed already keeps its field and its Save, whichever sheet shows.
                const cannot = state.editing || entries.size ? null : await adapter.cannotType?.();
                if (cannot) {
                    publish({ cannot });
                    return;
                }
                if (state.phase.kind === 'saved') clearFollowing();
                if (!place) {
                    active = undefined;
                    publish({ editing: { place: null, editable: null }, phase: ready, cannot: undefined });
                    return;
                }
                const key = keyOf(place);
                // Pressed again, an open field keeps what is typed meanwhile. Another place never gets it.
                if (active && keyOf(active.place) !== key) active = undefined;
                const editable = entries.get(key)?.base ?? await adapter.read(place);
                const entry = entries.get(key);
                if (!active || !entry) active = editable.ok ? { place, base: editable, label: label ?? entry?.draft.label ?? '', applied: entry } : undefined;
                publish({ phase: ready, cannot: undefined, editing: { place,
                    editable: entry && editable.ok ? { ...editable, typed: entry.draft.typed, shown: entry.draft.shown } : editable } });
            });
        },
        type(text) {
            if (canWrite?.() === false || !active || !editablePhase() || signal?.aborted) return;
            const target = active;
            const { place, base, label } = target;
            const key = keyOf(place);
            const previous = entries.get(key);
            if (text === (previous?.draft.typed ?? base.typed)) return;
            const { entry, restored } = entryAt(place, base, label, text);
            target.latest = entry;
            if (restored) entries.delete(key);
            else entries.set(key, entry);
            const edit = editAt(place, entry.value);
            const previousAnswer = following;
            let applied = false;
            const edited = enqueue(async () => {
                try {
                    await adapter.edit(edit);
                } catch {
                    if (target.latest === entry) {
                        const applied = target.applied;
                        if (applied) entries.set(key, applied);
                        else entries.delete(key);
                        if (active === target) {
                            publish({ editing: { place, editable: { ...base,
                                typed: applied?.draft.typed ?? base.typed, shown: applied?.draft.shown ?? base.shown } } });
                        }
                    }
                    publish({ drafts: drafts() });
                    return;
                }
                target.applied = restored ? undefined : entry;
                applied = true;
                if (entries.get(key) === entry) {
                    const current = await adapter.read(place, 'current');
                    if (current.ok) entry.draft = { ...entry.draft, shown: current.shown };
                }
                publish({ drafts: drafts() });
            });
            // Start the snapshot after this edit and its current read, without putting the answer in work.
            showFollowing(edited.then(() => applied ? readFollowing([edit]) : previousAnswer ?? []));
            publish({ phase: displayPhase(), drafts: drafts(), following: [],
                editing: { place, editable: { ...base, typed: text, shown: entry.draft.shown } } });
        },
        cancel() {
            clearFollowing();
            return enqueue(async () => {
                if (pending) return;
                const latest = await newestEdition();
                if (latest || entries.size || active) await adapter.open((latest ?? opened).bytes);
                if (latest) adopt(latest);
                reset(ready);
            });
        },
        save() {
            const pressedAt = state.phase;
            // This press belongs to the save that is under way; its answer decides what the next press does.
            if (pressedAt.kind === 'saving') return work;
            const answer = following;
            const typed = closeField();
            return enqueue(async () => {
                if (pending && state.phase.kind === 'unconfirmed' && state.phase.current === 'original' && !state.phase.canApplyAgain) {
                    if (pending.request.as === 'replace' && state.phase === pressedAt) await submit(pending);
                    return;
                }
                if (!entries.size) {
                    if (typed && state.phase.kind === 'saving') publish({ phase: ready });
                    return;
                }
                if (refused) {
                    if (state.phase.kind === 'changed') return;
                    const { attempt } = refused;
                    const sameDraft = attempt.savedEntries.length === entries.size
                        && attempt.savedEntries.every(entry => entries.get(keyOf(entry.draft.place)) === entry);
                    if (comparison || sameDraft) await submit(attempt);
                    else await saveDraft(attempt.request.as, attempt.request.as === 'replace' ? answer : undefined);
                    return;
                }
                // The answer failed before anything was sent: the same press again repeats that answer.
                if (comparison && state.phase.kind === 'refused') return saveMine(comparison);
                if (!typed && !editablePhase()) return;
                await saveDraft('replace', answer);
            });
        },
        saveCopy() {
            const pressedAt = state.phase;
            if (pressedAt.kind === 'saving') return work;
            const typed = closeField();
            return enqueue(async () => {
                if (!entries.size) {
                    if (typed && state.phase.kind === 'saving') publish({ phase: ready });
                    return;
                }
                if (pending) {
                    if (pending.request.as === 'copy' && state.phase === pressedAt) await submit(pending);
                    return;
                }
                await saveDraft('copy');
            });
        },
        reviewLatest,
        useMine() {
            const shown = comparison;
            return enqueue(async () => {
                // The press answers the values it was shown beside, never a version that arrived since.
                if (state.phase.kind !== 'changed' || !state.phase.reviewing || !comparison || comparison !== shown) return;
                await saveMine(comparison);
            });
        },
        useLatest() {
            return enqueue(async () => {
                if (!comparison || pending) return;
                await adapter.open(comparison.edition.bytes);
                adopt(comparison.edition);
                reset(ready);
            });
        },
        applyAgain() {
            return enqueue(async () => {
                if (pending && state.phase.kind === 'unconfirmed' && state.phase.canApplyAgain) await submit(pending);
            });
        },
        checkAgain() {
            return enqueue(checkPendingReplacement);
        },
        useNumber() {
            return enqueue(async () => {
                if (state.phase.kind !== 'saved') return;
                const draft = state.phase.broken;
                const candidate = draft?.words?.number;
                if (!draft || !candidate) return;
                const value = recoveryNumber(candidate.typed, locale);
                if (value === undefined) return;
                const base = await adapter.read(draft.place);
                if (!base.ok) return;
                const entry: Entry = { base, value,
                    draft: { ...draft, typed: candidate.typed, shown: candidate.shown, before: base.shown, words: undefined } };
                publish({ phase: { kind: 'saving' } });
                const edit = editAt(draft.place, value);
                await adapter.edit(edit);
                entries.set(keyOf(draft.place), entry);
                publish({ drafts: drafts() });
                await saveEdition('replace', opened, await adapter.save(), [entry]);
            });
        },
        dismiss() {
            if (state.phase.kind === 'saved' || (state.phase.kind === 'refused' && !comparison)) publish({ phase: ready });
        },
        fileChanged(nextRevision) {
            const awaiting = refused;
            if (awaiting?.approvalHash && nextRevision.endsWith(':' + awaiting.approvalHash)) {
                clearFollowing();
                void enqueue(async () => {
                    if (refused !== awaiting) return;
                    publish({ phase: { kind: 'saving' } });
                    await finished(awaiting.attempt, nextRevision, undefined, undefined, true);
                });
                return true;
            }
            if (!entries.size) {
                if (nextRevision !== opened.revision) clearFollowing();
                return false;
            }
            if (nextRevision !== (comparison?.edition ?? opened).revision && !pending) {
                clearFollowing();
                // Nobody loses the field in the middle of a word: Save meets the newer version, Cancel opens it.
                if (state.phase.kind === 'ready' || state.phase.kind === 'saving') conflict ??= { ref: opened.ref };
                else showConflict(conflict?.ref ?? opened.ref);
            }
            return true;
        },
    };
}

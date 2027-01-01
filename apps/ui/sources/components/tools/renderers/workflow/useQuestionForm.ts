import * as React from 'react';
import { pendingRequestOccurrenceFacts, type PendingRequestOccurrence, type SessionPendingRequest } from '@happier-dev/session-core/pending';

import { homeAccountCredentialScope, subscribeHomeCredentialMutations } from '@/auth/storage/tokenStorage';
import type { AdviceSuggestion } from '@/components/questions/askSomebody/askSomebodyTypes';
import { forgetQuestionConsultationOccurrence, forgetReplacedQuestionConsultationOccurrences } from '@/components/questions/askSomebody/consultationState';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';

import { toggleQuestionOption } from './questionAnswers';
import type { Question } from './askUserQuestionContent';
import {
    applyPageProposal, markPersonEdit, takeHeldProposal,
    type QuestionPageProposal, type QuestionPageProposalField,
} from './questionPageProposal';

export type TellLeadDraft = Readonly<{
    leadSessionId?: string;
    opened?: true;
    text?: string;
    status: 'idle' | 'sending' | 'sent' | 'failed' | 'unconfirmed' | 'closed';
    failureReason?: string;
}>;

export type QuestionFormState = Readonly<{
    selections: ReadonlyMap<number, ReadonlySet<number>>;
    freeformAnswers: ReadonlyMap<number, string>;
    notes: ReadonlyMap<number, string>;
    heldProposal?: ReadonlyMap<number, QuestionPageProposal>;
    personEdits?: ReadonlyMap<number, ReadonlySet<QuestionPageProposalField>>;
    busy: boolean;
    outcome: 'answered' | 'dismissed' | null;
    tellLead?: TellLeadDraft;
}>;

const emptyForm: QuestionFormState = {
    selections: new Map(), freeformAnswers: new Map(), notes: new Map(), busy: false, outcome: null,
};

export type QuestionPresentation = 'transcript' | 'tray' | 'surface' | 'set';

// A focused request surface can take over from the composer. Inline transcript
// copies remain fallbacks, including a pending row that mounts after the tray. Going through several
// questions lies over the list they came from, whose rows may mount again behind it.
const presentationPriority: Record<QuestionPresentation, number> = { transcript: 0, tray: 1, surface: 2, set: 3 };
type QuestionFormPurpose = 'answer' | 'tellLead';
type PresentedCopy = Readonly<{ identity: object; presentation: QuestionPresentation; purpose: QuestionFormPurpose }>;

function createQuestionForm(onOutcome?: () => void) {
    let state = emptyForm;
    const touched = new Set<number>();
    let retainers = 0;
    const editors: Partial<Record<QuestionFormPurpose, PresentedCopy>> = {};
    const copies = new Set<PresentedCopy>();
    const listeners = new Set<() => void>();
    const notify = () => { for (const listener of listeners) listener(); };
    function update(produce: (current: QuestionFormState) => QuestionFormState) {
        const next = produce(state);
        if (next === state) return;
        for (const field of ['selections', 'freeformAnswers', 'notes'] as const) {
            if (next[field] === state[field]) continue;
            for (const [index, value] of next[field]) if (state[field].get(index) !== value) touched.add(index);
            for (const index of state[field].keys()) if (!next[field].has(index)) touched.add(index);
        }
        const settled = next.outcome && !state.outcome;
        state = next;
        if (settled) onOutcome?.();
        notify();
    }
    const selectEditor = (purpose: QuestionFormPurpose) => {
        let editor: PresentedCopy | undefined;
        for (const copy of copies) {
            if (copy.purpose !== purpose) continue;
            if (!editor || presentationPriority[copy.presentation] >= presentationPriority[editor.presentation]) editor = copy;
        }
        const previous = editors[purpose];
        editors[purpose] = editor;
        if (editor !== previous) notify();
    };
    return {
        getState: () => state,
        hasReaders: () => copies.size > 0 || retainers > 0,
        retain(onEmpty: () => void) {
            retainers += 1;
            return () => {
                retainers -= 1;
                if (retainers === 0) onEmpty();
            };
        },
        getEditor: (purpose: QuestionFormPurpose) => editors[purpose],
        isHeld: () => state.busy || (!state.outcome
            && touched.size + (state.personEdits?.size ?? 0) + (state.heldProposal?.size ?? 0) > 0),
        holdsTellLeadDraft: () => state.tellLead?.text !== undefined
            || (state.tellLead?.opened === true && state.tellLead.status !== 'sent'),
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        present(copy: PresentedCopy, onEmpty: () => void) {
            copies.add(copy);
            selectEditor(copy.purpose);
            return () => {
                copies.delete(copy);
                if (editors[copy.purpose] === copy) selectEditor(copy.purpose);
                if (copies.size === 0) onEmpty();
            };
        },
        update,
        tryApplyAdviceDraft(index: number, draft: AdviceSuggestion, options?: { replace?: boolean }): boolean {
            if (state.busy || state.outcome || (touched.has(index) && !options?.replace)) return false;
            update(current => draft.kind === 'choice'
                ? toggleQuestionOption(current, index, draft.optionIndex, false)
                : { ...current, freeformAnswers: new Map(current.freeformAnswers).set(index, draft.text) });
            return true;
        },
        clear() {
            state = emptyForm;
            touched.clear();
            delete editors.answer;
            delete editors.tellLead;
            copies.clear();
            notify();
        },
    };
}

type Form = ReturnType<typeof createQuestionForm>;
const questionScopes = new Map<string, { serverId: string; forms: Map<string, Form> }>();

const subscribeEmpty = () => () => {};
const getEmptyForm = () => emptyForm;

subscribeHomeCredentialMutations(event => {
    if (event.kind === 'credentials_set') {
        const before = homeAccountCredentialScope(event.serverId, event.previousCredentials?.token);
        const after = homeAccountCredentialScope(event.serverId, event.credentials?.token);
        if (before && before.accountId === after?.accountId) return;
    }
    for (const [key, entry] of questionScopes) {
        if (entry.serverId !== event.serverId) continue;
        for (const form of entry.forms.values()) form.clear();
        questionScopes.delete(key);
    }
});

export type QuestionFormRequest = Readonly<{ id: string; turnId?: string; createdAt: number | null; requestCreatedAt?: number | null; createdAtIsTranscriptOnly?: true; handoverLocalId?: string }>;

type QuestionFormOrigin = string | Readonly<{ runId: string }>;

function questionFormFamily(scope: ServerAccountScope, origin: QuestionFormOrigin, request: QuestionFormRequest): string {
    if (typeof origin !== 'string') return serverAccountScopedResourceKey(scope, 'run', origin.runId, request.id);
    return request.handoverLocalId
        ? serverAccountScopedResourceKey(scope, 'handover', origin, request.id, request.handoverLocalId)
        : serverAccountScopedResourceKey(scope, origin, request.id);
}

function questionFormOccurrence(scope: ServerAccountScope, origin: QuestionFormOrigin, request: QuestionFormRequest): PendingRequestOccurrence {
    return { ...scope, ...(typeof origin === 'string' ? { sessionId: origin } : origin),
        requestId: request.id, ...pendingRequestOccurrenceFacts(request) };
}

function acquireQuestionForm(scope: ServerAccountScope, origin: QuestionFormOrigin, request: QuestionFormRequest) {
    const { serverId } = scope;
    const family = questionFormFamily(scope, origin, request);
    const key = questionFormVersion(request);
    const questionScope = questionScopes.get(family) ?? { serverId, forms: new Map<string, Form>() };
    questionScopes.set(family, questionScope);
    const form = questionScope.forms.get(key) ?? createQuestionForm(() =>
        forgetQuestionConsultationOccurrence(scope, questionFormOccurrence(scope, origin, request)));
    questionScope.forms.set(key, form);
    function release() {
        if (form.hasReaders() || form.isHeld() || form.holdsTellLeadDraft()) return;
        if (questionScope.forms.get(key) === form) questionScope.forms.delete(key);
        if (questionScope.forms.size === 0 && questionScopes.get(family) === questionScope) questionScopes.delete(family);
    }
    return { form, forms: questionScope.forms, release };
}

function questionFormVersion(request: QuestionFormRequest): string {
    return JSON.stringify([request.turnId, request.createdAt]);
}

export function retainQuestionForm(scope: ServerAccountScope, sessionId: string, request: QuestionFormRequest) {
    const { form, release } = acquireQuestionForm(scope, sessionId, request);
    return { getState: form.getState, subscribe: form.subscribe, update: form.update,
        tryApplyAdviceDraft: form.tryApplyAdviceDraft, dispose: form.retain(release) };
}

function tellLeadDispositionKey(family: string, key: string): string {
    return `question-form/tell-lead/${encodeURIComponent(JSON.stringify([family, key]))}`;
}

export const PresentedQuestionRequest = React.createContext<Readonly<{
    request: QuestionFormRequest & Pick<SessionPendingRequest, 'deferred'>;
    presentation: QuestionPresentation;
    /** The foot holds a field for the person's own words; dismissing stands in the question's menu. */
    answersInFoot?: boolean;
    /** Why it stands here and wasn't answered for the person. */
    leftToYou?: string | null;
}> | null>(null);

export function matchesQuestionFormRequest(current: QuestionFormRequest, expected: QuestionFormRequest): boolean {
    return current.id === expected.id && current.turnId === expected.turnId && current.createdAt === expected.createdAt;
}

/** Device-local held text for the exact account, Session and outstanding question occurrence. */
export function useQuestionForm(
    scope: ServerAccountScope | null,
    origin: QuestionFormOrigin | undefined,
    request: QuestionFormRequest | undefined,
    eligible: boolean,
    presentation: QuestionPresentation,
    purpose: QuestionFormPurpose = 'answer',
) {
    const sessionId = typeof origin === 'string' ? origin : undefined;
    const runId = typeof origin === 'object' ? origin.runId : undefined;
    const family = scope && origin && request ? questionFormFamily(scope, origin, request) : null;
    const key = request ? questionFormVersion(request) : null;
    const [localForm] = React.useState(createQuestionForm);
    const [copy] = React.useState(() => ({}));
    const [sharedForm, setSharedForm] = React.useState<{ family: string; key: string; form: Form; previous?: Form }>();
    const presented = useLayoutPresentationActive();
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const requestId = request?.id;
    const turnId = request?.turnId;
    const createdAt = request?.createdAt;
    const requestCreatedAt = request?.requestCreatedAt;
    const createdAtIsTranscriptOnly = request?.createdAtIsTranscriptOnly;
    const handoverLocalId = request?.handoverLocalId;
    React.useLayoutEffect(() => {
        if (!family || !key || !serverId || !accountId || !requestId || !eligible || !presented) return;
        const origin = runId ? { runId } : sessionId;
        if (!origin) return;
        const scope = { serverId, accountId };
        const request = { id: requestId, turnId, createdAt: createdAt ?? null, requestCreatedAt, createdAtIsTranscriptOnly, handoverLocalId };
        const { form, forms, release } = acquireQuestionForm(scope, origin, request);
        let previous: Form | undefined;
        if (purpose === 'tellLead') {
            if (!form.getState().tellLead && getPersistenceStorage().getBoolean(tellLeadDispositionKey(family, key))) {
                form.update(state => ({ ...state, tellLead: { status: 'closed' } }));
            }
        } else {
            forgetReplacedQuestionConsultationOccurrences(scope, questionFormOccurrence(scope, origin, request));
            for (const older of forms.values()) {
                if (older === form) break;
                if (older.isHeld()) previous = older;
            }
        }
        setSharedForm({ family, key, form, previous });
        return form.present({ identity: copy, presentation, purpose }, release);
    }, [accountId, copy, createdAt, createdAtIsTranscriptOnly, eligible, family, handoverLocalId, key, presentation, presented, purpose, requestCreatedAt, requestId, runId, serverId, sessionId, turnId]);

    const currentShared = sharedForm?.family === family && sharedForm?.key === key ? sharedForm : undefined;
    const form = currentShared?.form ?? localForm;
    const previous = currentShared?.previous;
    const state = React.useSyncExternalStore(form.subscribe, form.getState, form.getState);
    const getEditor = React.useCallback(() => form.getEditor(purpose), [form, purpose]);
    const editor = React.useSyncExternalStore(form.subscribe, getEditor, getEditor);
    const previousDraft = React.useSyncExternalStore(previous?.subscribe ?? subscribeEmpty, previous?.getState ?? getEmptyForm, getEmptyForm);
    function isEditor(allowDetached = false): boolean {
        const current = form.getState();
        const activeEditor = getEditor();
        return presented && !current.busy && !current.outcome
            && (!family || activeEditor?.identity === copy || (allowDetached && currentShared !== undefined && activeEditor === undefined));
    }

    function updatePageDraft(produce: (current: QuestionFormState) => QuestionFormState | null): boolean {
        if (purpose !== 'answer' || !eligible || !currentShared || !isEditor()) return false;
        const next = produce(form.getState());
        if (!next) return false;
        form.update(() => next);
        return true;
    }

    return {
        state,
        previousDraft,
        update: form.update,
        tryApplyAdviceDraft: (index: number, draft: AdviceSuggestion, options?: { replace?: boolean }) =>
            purpose === 'answer' && presented && eligible && (!family || getEditor()?.identity === copy)
                && form.tryApplyAdviceDraft(index, draft, options),
        tellLeadReady: purpose === 'tellLead' && presented && eligible && editor?.identity === copy,
        rememberTellLeadDisposition: () => {
            if (family && key) getPersistenceStorage().set(tellLeadDispositionKey(family, key), true);
        },
        canEdit: presented && (!family || editor?.identity === copy),
        otherPresentation: editor?.identity === copy ? undefined : editor?.presentation,
        isEditor,
        applyPageProposal: (question: Question, questionIndex: number, proposal: QuestionPageProposal) =>
            updatePageDraft(current => applyPageProposal(current, question, questionIndex, proposal)),
        takeHeldProposal: (question: Question, questionIndex: number) =>
            updatePageDraft(current => takeHeldProposal(current, question, questionIndex)),
        markPersonEdit: (questionIndex: number, field: QuestionPageProposalField) => {
            updatePageDraft(current => markPersonEdit(current, questionIndex, field));
        },
    };
}

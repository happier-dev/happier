import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import {
    BrowserAutomationActionResultV1Schema, serializeBrowserReviewedFormV1,
    type BrowserAutomationControllerStateV1, type BrowserReviewedFormV1,
} from '@happier-dev/protocol/browser/automation/v1';
import type { VoiceVisualSelection } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { t } from '@/text';
import { summarizeReviewedForm } from './voiceReviewedForm';
import { randomUUID } from '@/platform/randomUUID';
import { isVoiceActionApprovalPending, recordActiveVoiceSpokenRequestObserved, reserveActiveVoiceSpokenRequestReadout, type VoiceApprovalAsk, type VoiceApprovalGuidance } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

export type VoiceBrowserStep = Readonly<{
    id: string; actionId: string; input: unknown;
    /** `asked`: the ordinary approval still has to answer it, so nothing happened on the page. */
    status: 'running' | 'asked' | 'done' | 'failed';
    /** The request that answers an `asked` step, for the shared approval presentation on the card. */
    approval?: Readonly<{ artifactId: string; selection: VoiceVisualSelection }>;
}>;

export type VoiceBrowserWorkState = Readonly<{
    steps: readonly VoiceBrowserStep[];
    phase: 'working' | 'review' | 'sending' | 'accepted' | 'refused' | 'unconfirmed' | 'cancelled';
    /** Voice waits before its next step. `taken` once the page confirmed that the person has its controls. */
    hold: 'paused' | 'taken' | null;
    review: Readonly<{
        id: string;
        form: BrowserReviewedFormV1;
        /** The page no longer held what was reviewed, so it is asked again. */
        changed: boolean;
        /** Voice was handed this review and reads it out. */
        spoken: boolean;
    }> | null;
    /** What the page or the refusing owner said about the outcome. */
    messages: readonly string[];
}>;

export type VoiceBrowserActionResult = ActionExecuteResult & VoiceApprovalAsk;
type FormRead = Readonly<{
    signal?: AbortSignal;
    onAsked(artifactId: string): void;
    onAnswered(): void;
    onEnd(result: ActionExecuteResult): void;
}>;
export type VoiceBrowserWorkCall = (actionId: string, payload: Readonly<Record<string, unknown>>,
    stayOnObservedPage?: boolean, formRead?: FormRead) => Promise<ActionExecuteResult>;
type Submit = Readonly<{
    /** What sends the form. A click Voice proposes also names a field it filled. */
    proposal: Readonly<{ locator: string; field?: Readonly<{ locator: string; value: string }> }>;
    call: VoiceBrowserWorkCall;
    reviewId?: string;
    formReviewId?: string;
    reviewedForm?: BrowserReviewedFormV1;
}>;

export type VoiceBrowserWork = Readonly<{
    read(): VoiceBrowserWorkState | null;
    subscribe(listener: () => void): () => void;
    /** Hold before the next step; the step already on its way finishes. */
    pause(by?: 'voice' | 'tap'): boolean;
    /** Whether there was work to resume or hand back. */
    resume(): Promise<boolean>;
    /** Stop before the next effect and keep the result of an effect already on its way. */
    canStop(): boolean;
    cancel(): void;
    /** The person asks for something new, so an earlier Stop no longer holds the next step back. */
    startTurn(): void;
    takeOver(by?: 'voice' | 'tap'): Promise<void>;
    handBack(): Promise<void>;
    /** Settle one review with an admitted decision. `by` says who is told the outcome or asked again. */
    decide(reviewId: string, decision: 'approve' | 'reject', by: 'voice' | 'tap', shownForm?: BrowserReviewedFormV1): Promise<VoiceBrowserActionResult>;
    /** Keep a tap-only call open until the person answers. */
    followReview(reviewId: string, guidance: VoiceApprovalGuidance | undefined, signal: AbortSignal | undefined): Promise<ActionExecuteResult> | null;
    /** The question of the form under review, for an answer that came before it was asked. */
    askAgain(): VoiceBrowserActionResult | null;
    /** The form under review as an open request, for a read of the requests that wait. */
    readRequest(): Readonly<{ artifactId: string; status: 'open'; actionId: 'browser.automation.click'; summary: string; voiceApprovalGuidance: VoiceApprovalGuidance }> | null;
}>;

const REVIEW_ID_PREFIX = 'browser_review:';
/** Whether a decision's request id names a form under review here rather than an approval record. */
export const isVoiceBrowserReviewId = (id: unknown): id is string => typeof id === 'string' && id.startsWith(REVIEW_ID_PREFIX);
const cancelled = { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' } as const;
const takenOver = { ok: false, errorCode: 'human_interrupted', error: 'human_interrupted' } as const;
/** The page was not clicked. Any other failure may have followed a click, so it is never reported as "not sent". */
const NOT_CLICKED: ReadonlySet<string> = new Set([
    'policy_denied', 'selector_ambiguous', 'selector_not_found', 'stale_navigation', 'permission_denied', 'access_denied', 'target_unavailable',
    'invalid_parameters', 'unsupported_action', 'action_disabled', 'view_closed', 'human_interrupted', 'automation_busy',
]);
/** Voice asked to send with something that sends no form, such as a link. The words are for Voice; the card has no draft to describe. */
const NOT_A_FORM = { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action', details: {
    reason: 'Nothing was clicked, because this control does not send a form. For a link or any other button, use browser.automation.tap.' } } as const;
const PAGE_CHANGED: ReadonlySet<string> = new Set(['policy_denied', 'reviewed_form_changed', 'selector_not_found']);

function readPageResult(result: Readonly<Record<string, unknown>>) {
    return BrowserAutomationActionResultV1Schema.safeParse(result.ok ? result.result : result.details).data;
}

export function describeUnconfirmedBrowserInput(result: unknown): string | undefined {
    const envelope = readRecord(result);
    if (envelope.ok === false && readPageResult(envelope)?.resultSummary.completion === 'uncertain') {
        return t('computerUse.presentation.inputUnknown');
    }
}

function readFormReview(result: ActionExecuteResult) {
    const page = readPageResult(result);
    if (page?.interactionResult?.kind !== 'form') return;
    const formReviewId = page.resultSummary.formReviewId;
    return { ...page.interactionResult, formReviewId: typeof formReviewId === 'string' ? formReviewId : undefined };
}

/**
 * What Voice is doing in the shared Browser tab, for the one card that shows it: its steps, a hold, the reviewed draft and
 * what the page showed after Send. It lives with the Voice attempt and decides no permission: a spoken yes is
 * admitted by `executeSpokenAction` before it reaches {@link VoiceBrowserWork.decide}.
 */
export function createVoiceBrowserWork(host: Readonly<{
    signal: AbortSignal;
    control(kind: 'takeControl' | 'handBack', selection: VoiceVisualSelection): Promise<ActionExecuteResult>;
    readController(selection: VoiceVisualSelection): BrowserAutomationControllerStateV1 | undefined;
    subscribeController(listener: () => void): () => void;
    readApprovalGuidance(): VoiceApprovalGuidance;
    repliesAreOff(): boolean;
    interruptReply?(): void;
    announceReview(question: VoiceBrowserActionResult, signal: AbortSignal, isWanted: () => boolean,
        heard: () => void, readByModel: () => void, shownOnCard?: () => void): void;
    reportReview(result: ActionExecuteResult): void;
    /** Bring the card in front of the person. False when they can't see it. */
    present(): boolean;
    /** Takes back the request of a step that waits for the person's own approval. */
    withdraw(artifactId: string): void;
}>) {
    const listeners = new Set<() => void>();
    let state: VoiceBrowserWorkState | null = null;
    let current: Readonly<{ selection: VoiceVisualSelection }> | null = null;
    /** The submit under review, or the one to review again after a hold. */
    let submit: Submit | null = null;
    let answerReview: ((result: ActionExecuteResult, by?: 'voice' | 'tap') => void) | undefined;
    let interrupted: Extract<ActionExecuteResult, { ok: false }> | null = null;
    let unsubscribeController: (() => void) | undefined;
    let recovery: Promise<unknown> | undefined;
    let gateWaiting = false;
    let stopped = false;
    let gate: Readonly<{ opened: Promise<boolean>; open(proceed: boolean): void }> | null = null;

    const publish = (next: VoiceBrowserWorkState | null) => {
        state = next;
        for (const listener of [...listeners]) listener();
    };
    const patch = (change: Partial<VoiceBrowserWorkState>) => { if (state) publish({ ...state, ...change }); };
    const readController = () => current && host.readController(current.selection);
    // A closed tab has no view to read; the hold its taking of control left says it then.
    const humanHasControl = () => {
        const controller = readController();
        return controller ? controller.controller === 'human' : state?.hold === 'taken';
    };
    const openGate = (proceed: boolean) => {
        gate?.open(proceed);
        gate = null;
    };
    const withdrawAsked = (): boolean => {
        const asked = state?.steps.flatMap(step => step.approval ?? []) ?? [];
        for (const { artifactId } of asked) host.withdraw(artifactId);
        return asked.length > 0;
    };
    const holdNextStep = () => {
        if (gate) return;
        let open: (proceed: boolean) => void = () => {};
        const opened = new Promise<boolean>(resolve => { open = resolve; });
        gate = { opened, open };
    };
    const takeAnswer = () => {
        const answer = answerReview;
        answerReview = undefined;
        return answer;
    };
    const clear = () => {
        takeAnswer()?.(cancelled);
        stopped = false;
        submit = null;
        interrupted = null;
        recovery = undefined;
        unsubscribeController?.();
        unsubscribeController = undefined;
        current = null;
        openGate(false);
        if (state) publish(null);
    };
    host.signal.addEventListener('abort', clear, { once: true });

    async function mayProceed(signal: AbortSignal | undefined): Promise<boolean> {
        if (stopped) {
            stopped = false;
            return false;
        }
        while (gate) {
            const { opened } = gate;
            let stop: () => void = () => {};
            const retired = new Promise<boolean>(resolve => { stop = () => resolve(false); });
            signal?.addEventListener('abort', stop, { once: true });
            gateWaiting = true;
            try {
                if (signal?.aborted || !await Promise.race([opened, retired])) return false;
            } finally {
                gateWaiting = false;
                signal?.removeEventListener('abort', stop);
            }
        }
        return !signal?.aborted && !host.signal.aborted;
    }

    /** A new step continues the work on this tab, or starts it again after it ended or another tab was shared. */
    function enter(selection: VoiceVisualSelection): void {
        takeAnswer()?.(cancelled);
        submit = null;
        interrupted = null;
        const continues = state && current?.selection === selection && state.phase !== 'accepted' && state.phase !== 'cancelled';
        if (current?.selection !== selection) {
            unsubscribeController?.();
            unsubscribeController = host.subscribeController(controllerChanged);
            selection.signal.addEventListener('abort', () => { if (current?.selection === selection) clear(); }, { once: true });
        }
        if (!continues) current = { selection };
        publish({ steps: continues ? state!.steps : [], phase: 'working',
            hold: readController()?.controller === 'human' ? 'taken' : null, review: null, messages: [] });
        if (!continues) host.present();
    }

    function ask(next: Submit, form: BrowserReviewedFormV1, changed: boolean, delivery: 'reply' | 'card' | 'announce'): VoiceBrowserActionResult {
        // A handback resumes the same open send, whose id is already in the conversation.
        const id = (delivery === 'announce' ? next.reviewId : undefined) ?? `${REVIEW_ID_PREFIX}${randomUUID()}`;
        const review = { id, form, changed, spoken: false };
        const heard = delivery === 'announce' ? reserveActiveVoiceSpokenRequestReadout(`approval:${id}`, true) : undefined;
        submit = { ...next, reviewId: id, reviewedForm: form };
        patch({ phase: 'review', review, messages: [] });
        const presented = host.present();
        if (heard && current) {
            const question = reviewQuestion(review);
            const isWanted = () => state?.phase === 'review' && state.review === review && state.hold !== 'taken';
            const acknowledge = () => {
                if (!isWanted() || question.voiceApprovalGuidance === 'tap_required') return;
                heard();
                markReviewSpoken(review, question.voiceApprovalGuidance);
            };
            // A tap while the question is still being read is told to the call too.
            reportTap(question.voiceApprovalGuidance);
            host.announceReview(question, current.selection.signal, isWanted, acknowledge, () => {
                if (isWanted() && question.voiceApprovalGuidance !== 'tap_required') handReviewToVoice(review);
            }, presented ? acknowledge : undefined);
        }
        return delivery === 'reply' ? handReviewToVoice(review, presented && host.repliesAreOff()) : { ok: true, result: null };
    }

    /** Voice reads this review out; the ledger admits a yes only in a later turn, once it was heard to its end. */
    function handReviewToVoice(open: Pick<NonNullable<VoiceBrowserWorkState['review']>, 'id' | 'form' | 'changed'>, formOnCard = false): VoiceBrowserActionResult {
        const question = reviewQuestion(open);
        recordActiveVoiceSpokenRequestObserved(`approval:${open.id}`, { created: true, requiresCompletion: true });
        markReviewSpoken(open, question.voiceApprovalGuidance);
        return formOnCard ? { ...question, voiceApprovalFormOnCard: true } : question;
    }

    function markReviewSpoken(
        open: Pick<NonNullable<VoiceBrowserWorkState['review']>, 'id' | 'form' | 'changed'>,
        guidance: VoiceApprovalGuidance | undefined,
    ): void {
        reportTap(guidance);
        patch({ review: { ...open, spoken: true } });
    }

    function reportTap(guidance: VoiceApprovalGuidance | undefined): void {
        if (guidance === 'spoken_decision') answerReview ??= (result, by) => { if (by === 'tap') host.reportReview(result); };
    }

    function reviewQuestion({ id, form, changed }: Pick<NonNullable<VoiceBrowserWorkState['review']>, 'id' | 'form' | 'changed'>): VoiceBrowserActionResult {
        return {
            ok: true,
            result: { kind: 'approval_request_created', artifactId: id, actionId: 'browser.automation.click', browserForm: form },
            voiceApprovalGuidance: host.readApprovalGuidance(),
            ...(changed ? { voiceApprovalQuestion: t('voicePresence.browserWork.changed') } : {}),
        };
    }

    function interruptSubmit(next: Submit, failure: Extract<ActionExecuteResult, { ok: false }>): VoiceBrowserActionResult {
        const reviewId = next.reviewId ?? `${REVIEW_ID_PREFIX}${randomUUID()}`;
        submit = { ...next, reviewId };
        interrupted = failure;
        const controller = readController();
        patch({ phase: 'working', hold: controller?.controller === 'human' ? 'taken' : null, review: null, messages: [] });
        const refused = BrowserAutomationActionResultV1Schema.safeParse(failure.details);
        // Hand back can reach the mounted view before this refusal reaches Voice.
        if (controller && controller.controller !== 'human' && refused.success && controller.controlEpoch > refused.data.controlEpochAfter) {
            resumeBrowserWork();
        }
        return { ...failure, details: { artifactId: reviewId, explanation: t('voicePresence.browserWork.youHaveControl'),
            nextStep: 'When the person hands the page back, the review question is available on the Browser card or read aloud. Pass their answer to approval_request_decide with this artifactId. Another click only asks again.' } };
    }

    /** The mounted Browser publishes every way the Machine hands back control. A form read also refreshes the Machine's view. */
    function controllerChanged(): void {
        if (!state || !current) return;
        const controller = readController();
        if (controller?.controller === 'human') openGate(false);
        if (state.phase === 'sending') return;
        if (state.phase !== 'working' && state.phase !== 'review') {
            if (!controller) return;
            const hold = controller.controller === 'human' ? 'taken' : null;
            if (state.hold !== hold) patch({ hold });
            return;
        }
        if (controller?.controller === 'human') {
            takeAnswer()?.(takenOver);
            if (state.hold !== 'taken') patch({ hold: 'taken' });
            return;
        }
        if (controller && (state.hold === 'taken' || state.phase === 'working' && interrupted && state.hold === null)) resumeBrowserWork();
    }

    function resumeBrowserWork(): void {
        if (!current) return;
        const waiting = submit;
        interrupted = null;
        patch({ phase: 'working', hold: null, review: null, messages: [] });
        if (!waiting) return;
        const resumed = readAndAsk(waiting, false, 'announce');
        recovery = resumed;
        const settled = () => { if (recovery === resumed) recovery = undefined; };
        void resumed.then(settled, settled);
    }

    /** Ask with what the page holds now, never with what was proposed. */
    async function readAndAsk(next: Submit, changed: boolean, delivery: 'reply' | 'card' | 'announce', signal?: AbortSignal): Promise<VoiceBrowserActionResult> {
        const started = current;
        if (!started) return cancelled;
        const actionId = 'browser.automation.queryElements';
        const payload = { locator: next.proposal.locator, form: true };
        let step: VoiceBrowserStep | undefined;
        const removeApproval = () => {
            if (step && state?.steps.includes(step)) patch({ steps: state.steps.filter(entry => entry !== step) });
            step = undefined;
        };
        const read = await next.call(actionId, payload, delivery === 'announce', {
            signal,
            onAsked(artifactId) {
                if (!state || current !== started || state.phase === 'cancelled') return;
                step = { id: artifactId, actionId, input: { payload }, status: 'asked', approval: { artifactId, selection: started.selection } };
                patch({ phase: 'working', review: null, steps: [...state.steps, step] });
                host.present();
            },
            onAnswered: removeApproval,
            onEnd(result) {
                if (current !== started || state?.phase === 'cancelled') return;
                const outcome = finish(result, 'announce');
                if (!outcome.ok && outcome.errorCode !== 'human_interrupted') host.reportReview(outcome);
            },
        });
        if (read.ok && isVoiceActionApprovalPending(read.result)) return read;
        return finish(read, delivery);

        function finish(read: ActionExecuteResult, answerBy: typeof delivery): VoiceBrowserActionResult {
            if (!state || current !== started || state.phase === 'cancelled') return cancelled;
            const proposal = readFormReview(read);
            if (proposal) {
                const changedOnHandBack = delivery === 'announce' && next.reviewedForm !== undefined
                    && (serializeBrowserReviewedFormV1(next.reviewedForm) !== serializeBrowserReviewedFormV1(proposal.form)
                        || next.formReviewId !== undefined && proposal.formReviewId !== next.formReviewId);
                return ask({ ...next, formReviewId: proposal.formReviewId }, proposal.form, changed || changedOnHandBack, answerBy);
            }
            const failure = read.ok ? { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' } as const : read;
            if (failure.errorCode === 'human_interrupted') return interruptSubmit(next, failure);
            // Only a form that was read before has a draft that was not sent.
            if (submit) patch({ phase: 'refused', review: null, messages: describeFailure(failure) });
            else if (failure.errorCode === 'unsupported_action') return NOT_A_FORM;
            else patch({ messages: describeFailure(failure) });
            return failure;
        }
    }

    async function settleOutcome(next: Submit, result: ActionExecuteResult, by: 'voice' | 'tap', allowReview: boolean): Promise<VoiceBrowserActionResult> {
        const page = readPageResult(result);
        const interaction = page?.interactionResult;
        const cause = page?.resultSummary.interruptionCause
            ?? (page?.status === 'canceled' && page.resultSummary.completion === 'uncertain' ? page.errorCode : undefined);
        const interruption = cause ? { interruptionCause: cause } : {};
        if (interaction?.kind === 'submission' && interaction.outcome === 'accepted') {
            submit = null;
            patch({ phase: 'accepted', review: null, messages: interaction.messages });
            // No sign on a page proves a send, so its words are quoted.
            return { ok: true, result: { status: 'page_answered', pageMessages: interaction.messages, ...interruption,
                nextStep: 'Tell the person what the page said. Say it was sent only if the page’s own words say so.' } };
        }
        if (interaction?.kind === 'submission' && interaction.outcome === 'refused') {
            patch({ phase: 'refused', review: null, messages: interaction.messages });
            return { ok: false, errorCode: 'invalid_input', error: 'invalid_input',
                details: { status: 'not_sent', pageMessages: interaction.messages, ...interruption } };
        }
        if (!result.ok && page?.resultSummary.completion !== 'uncertain') {
            if (allowReview && PAGE_CHANGED.has(result.errorCode)) return readAndAsk(next, true, by === 'voice' ? 'reply' : 'card');
            if (allowReview && result.errorCode === 'human_interrupted') return interruptSubmit(next, result);
            if ((page?.status === 'canceled' && page.resultSummary.completion === 'stopped')
                || result.errorCode === 'human_interrupted') {
                submit = null;
                patch({ phase: 'refused', review: null, messages: [] });
                return { ...result, details: { status: 'not_sent' } };
            }
            if (NOT_CLICKED.has(result.errorCode)) {
                patch({ phase: 'refused', review: null, messages: describeFailure(result) });
                return { ...result, details: { ...readRecord(result.details), status: 'not_sent' } };
            }
        }
        const clicked = interaction?.kind === 'submission';
        const pageMessages = clicked ? interaction.messages : [];
        const formEmptied = clicked && page?.resultSummary.formEmptied === true;
        submit = null;
        const messages = clicked
            ? [formEmptied ? t('voicePresence.browserWork.formEmptiedUnconfirmed') : t('browserTool.clickedPage'), ...pageMessages]
            : pageMessages;
        patch({ phase: 'unconfirmed', review: null, messages });
        return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown',
            details: { status: 'unconfirmed', clicked, pageMessages, ...(formEmptied ? { formEmptied } : {}), ...interruption } };
    }

    /** Leave a hold. A draft that was waiting is read and asked again, whatever changed meanwhile. */
    async function proceed(): Promise<void> {
        const waiting = submit;
        openGate(true);
        patch({ hold: null, messages: [] });
        if (waiting) await readAndAsk(waiting, false, 'card');
    }

    const work: VoiceBrowserWork = {
        read: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        pause(by = 'tap') {
            if (state?.phase !== 'working' || state.hold) return false;
            holdNextStep();
            patch({ hold: 'paused' });
            if (by === 'tap') host.interruptReply?.();
            return true;
        },
        async resume() {
            if (state?.hold === 'paused') await proceed();
            else if (humanHasControl()) await work.handBack();
            else return false;
            return true;
        },
        canStop() {
            return state?.phase === 'working' || state?.phase === 'review' || state?.phase === 'refused' || state?.phase === 'sending';
        },
        cancel() {
            if (!state || !work.canStop()) return;
            if (state.phase === 'sending') {
                stopped = true;
                openGate(false);
                return;
            }
            takeAnswer()?.(cancelled);
            submit = null;
            interrupted = null;
            // Voice may be between two steps; its next call learns that the person stopped the work.
            stopped = !withdrawAsked() && state.phase === 'working' && !gateWaiting;
            openGate(false);
            patch({ phase: 'cancelled', hold: null, review: null, messages: [] });
        },
        startTurn() { stopped = false; },
        async takeOver(by = 'tap') {
            const held = current;
            if (!state || !held || humanHasControl()) return;
            const sending = state.phase === 'sending';
            openGate(false);
            holdNextStep();
            withdrawAsked();
            patch(sending ? { hold: 'paused' } : { phase: 'working', hold: 'paused', review: null, messages: [] });
            if (by === 'tap') host.interruptReply?.();
            const result = await host.control('takeControl', held.selection);
            if (current !== held || (!sending && !gate && state?.hold !== 'taken')) return;
            if (!sending) takeAnswer()?.(result.ok ? takenOver : result);
            if (!result.ok) {
                patch(sending ? { hold: null, messages: [...(state?.messages ?? []), ...describeFailure(result)] } : { messages: describeFailure(result) });
                return;
            }
            openGate(false);
            patch({ hold: 'taken' });
        },
        async handBack() {
            const held = current;
            if (!held || !humanHasControl()) return;
            const result = await host.control('handBack', held.selection);
            if (current !== held) return;
            if (!result.ok) {
                patch({ messages: describeFailure(result) });
                return;
            }
            if (!readController() && state?.hold === 'taken') {
                if (state.phase === 'working') resumeBrowserWork();
                else patch({ hold: null });
            }
            await recovery;
        },
        async decide(reviewId, decision, by, shownForm) {
            const next = submit;
            if (!next || !state?.review || state.phase !== 'review') return cancelled;
            const { review } = state;
            // The answer was to an earlier draft: read the present one out and ask again.
            if (review.id !== reviewId) return by === 'voice' ? handReviewToVoice(review) : cancelled;
            // A tap sends only the form its button was drawn with.
            if (shownForm && shownForm !== review.form) return cancelled;
            const answer = takeAnswer();
            if (decision === 'reject') {
                const result = { ok: true, result: { status: 'not_sent' } } as const;
                work.cancel();
                answer?.(result, by);
                return result;
            }
            const alreadyHeld = humanHasControl();
            patch({ phase: 'sending' });
            // Nothing else touches the page until it has answered.
            holdNextStep();
            // The Machine clicks only while the page still holds exactly what was reviewed.
            const result = await next.call('browser.automation.click', { reviewedClick: {
                ...next.proposal, form: review.form, ...(next.formReviewId ? { formReviewId: next.formReviewId } : {}),
            } })
                .catch(() => ({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' } as const));
            if (submit !== next) {
                answer?.(result, by);
                return result;
            }
            const held = humanHasControl();
            const allowReview = gate !== null && (alreadyHeld || (!held && !state?.hold));
            if (state?.hold !== 'paused') openGate(!held || alreadyHeld);
            if (held) patch({ hold: 'taken' });
            const outcome = await settleOutcome(next, result, by, allowReview);
            if (answer && submit?.proposal === next.proposal && state?.review && state.review.id !== reviewId) answerReview ??= answer;
            else answer?.(outcome, by);
            return outcome;
        },
        followReview(reviewId, guidance, signal) {
            if (state?.phase !== 'review' || state.review?.id !== reviewId || signal?.aborted) return Promise.resolve(cancelled);
            if (answerReview || guidance === 'spoken_decision') return null;
            return new Promise(resolve => {
                const abort = () => { if (answerReview === answer) work.cancel(); };
                const answer = (result: ActionExecuteResult) => {
                    signal?.removeEventListener('abort', abort);
                    resolve(result);
                };
                answerReview = answer;
                signal?.addEventListener('abort', abort, { once: true });
            });
        },
        readRequest() {
            const review = state?.phase === 'review' ? state.review : null;
            return review && { artifactId: review.id, status: 'open', actionId: 'browser.automation.click',
                summary: summarizeReviewedForm(review.form), voiceApprovalGuidance: host.readApprovalGuidance() };
        },
        askAgain() {
            const review = state?.phase === 'review' ? state.review : null;
            return review ? handReviewToVoice(review) : null;
        },
    };

    return {
        work,
        async step(input: Readonly<{
            id: string; actionId: string; input: unknown; selection: VoiceVisualSelection; call: VoiceBrowserWorkCall; signal?: AbortSignal;
            /** False once the step was taken back, so its end is no failure to show. */
            isWanted(): boolean;
        }>, run: (onAsked: (artifactId: string) => void, onAnswered: () => void) => Promise<ActionExecuteResult>): Promise<VoiceBrowserActionResult> {
            if (!await mayProceed(input.signal)) return cancelled;
            if (current?.selection === input.selection) {
                if (recovery) await recovery;
                if (input.signal?.aborted || input.selection.signal.aborted) return cancelled;
                if (state?.hold === 'taken') return interrupted ?? takenOver;
            }
            enter(input.selection);
            const running: VoiceBrowserStep = { id: input.id, actionId: input.actionId, input: input.input, status: 'running' };
            let shown = running;
            const update = (next: VoiceBrowserStep, change: Partial<VoiceBrowserWorkState> = {}) => {
                const replaced = shown;
                shown = next;
                if (state?.steps.includes(replaced)) patch({ steps: state.steps.map(entry => entry === replaced ? next : entry), ...change });
            };
            patch({ steps: [...state!.steps, running] });
            const result = await run(artifactId => {
                update({ ...running, status: 'asked', approval: { artifactId, selection: input.selection } });
                host.present();
            }, () => update({ ...running })).catch(() => ({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' } as const));
            const stopped = result.ok ? undefined : readFormReview(result);
            if (stopped?.locator && input.isWanted() && state?.phase === 'working' && state.steps.includes(shown)) {
                // The page did nothing: this step would send the form, so the person reviews that instead.
                patch({ steps: state.steps.filter(entry => entry !== shown) });
                return ask({ proposal: { locator: stopped.locator }, call: input.call, formReviewId: stopped.formReviewId }, stopped.form, false, 'reply');
            }
            const messages = !result.ok && input.isWanted() ? describeFailure(result) : [];
            update({ ...running, status: result.ok ? 'done' : 'failed' }, messages.length ? { messages } : {});
            return !result.ok && result.errorCode === 'selector_ambiguous' && messages[0]
                ? { ...result, error: messages[0] } : result;
        },
        async reviewSubmit(input: Readonly<{ selection: VoiceVisualSelection; signal?: AbortSignal }> & Submit): Promise<VoiceBrowserActionResult> {
            if (!await mayProceed(input.signal)) return cancelled;
            if (current?.selection === input.selection) {
                if (recovery) await recovery;
                if (input.signal?.aborted || input.selection.signal.aborted) return cancelled;
                if (interrupted && humanHasControl()) return interrupted;
                const review = state?.phase === 'review' ? state.review : null;
                if (review && submit?.proposal.locator === input.proposal.locator && !humanHasControl()) {
                    return handReviewToVoice(review);
                }
            }
            enter(input.selection);
            return readAndAsk({ proposal: input.proposal, call: input.call }, false, 'reply', input.signal);
        },
    };
}

function describeFailure(result: Extract<ActionExecuteResult, { ok: false }>): readonly string[] {
    const unconfirmed = describeUnconfirmedBrowserInput(result);
    if (unconfirmed) return [unconfirmed];
    if (result.errorCode === 'selector_not_found' || result.errorCode === 'stale_navigation') return [t('voicePresence.browserWork.changed')];
    if (result.errorCode === 'timed_out') return [t('browserDiagnostics.host.devtools.eval.timedOut')];
    const message = resolveActionExecutionFailureMessage(result, t('common.requestFailed'), {
        outcomeUnknownMessage: t('computerUse.presentation.inputUnknown'),
    });
    return message ? [message] : [];
}

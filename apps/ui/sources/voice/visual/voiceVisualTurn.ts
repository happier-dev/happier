import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import type { VoiceSpokenDecisionLedger } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import type { VoiceVisualFeatureRegistration } from './registerVoiceVisualFeature';

type Feature = Extract<VoiceVisualFeatureRegistration, { available: true }>;

function readSelection(feature: Feature, attemptId: string, scope: ServerAccountScope) {
    const computer = feature.readComputerShare();
    return { feature, scope, browser: feature.readVoiceVisualSelection(attemptId), computer, picture: computer?.marks.read() };
}

export async function captureVisualTools(scope: ServerAccountScope) {
    const { getGlobalVoiceVisualAttemptId, getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
    const attempt = getGlobalVoiceVisualAttemptId(scope);
    if (!attempt) return null;
    const feature = await getRegisteredVoiceVisualFeature(attempt);
    return feature?.available ? readSelection(feature, attempt, scope) : null;
}

// Reverse Action dispatch constructs handlers per call, so the existing conversation ledger keys the admitted selection.
const visualTurns = new WeakMap<VoiceSpokenDecisionLedger, {
    seq: number;
    selection: Promise<ReturnType<typeof readSelection> | null>;
}>();

export function finishVoiceVisualTurn(ledger: VoiceSpokenDecisionLedger, seq: number): void {
    const turn = visualTurns.get(ledger);
    if (turn?.seq !== seq) return;
    visualTurns.delete(ledger);
    void turn.selection.then(held => {
        const answered = held?.picture;
        const marks = held?.computer?.marks;
        const current = marks?.read();
        if (!answered || !marks || current?.person !== answered.person) return;
        const { picture, person } = answered;
        const covers = person.marks.filter(mark => mark.kind === 'blur');
        // A cover holds its picture until the person leaves it.
        if (covers.length) {
            if (covers.length !== person.marks.length) marks.update(picture, 'person', covers);
            marks.update(picture, 'voice', []);
        } else if (person.crop) {
            marks.present(null);
        } else if (person.marks.length) {
            // Keep the picture that the answer points to after clearing the question's marks.
            if (current.voice.marks.length) marks.update(picture, 'person', []);
            else marks.present(null);
        }
    });
}

export function admitVoiceVisualTurn(ledger: VoiceSpokenDecisionLedger, seq: number, scope = getStorage().getState().profileScope) {
    return admit(ledger, seq, () => scope ? captureVisualTools(scope) : Promise.resolve(null));
}

export function admitRealtimeVisualTurn(ledger: VoiceSpokenDecisionLedger, seq: number, binding: Readonly<{
    attemptId: string | null;
    signal: AbortSignal;
    feature: Promise<VoiceVisualFeatureRegistration | null> | null;
}>) {
    return admit(ledger, seq, async () => {
        const feature = await binding.feature;
        if (!binding.attemptId || binding.signal.aborted || !feature?.available) return null;
        const scope = feature.readAccountScope();
        return scope ? readSelection(feature, binding.attemptId, scope) : null;
    });
}

function admit(ledger: VoiceSpokenDecisionLedger, seq: number, select: () => Promise<ReturnType<typeof readSelection> | null>) {
    const previous = visualTurns.get(ledger);
    if (previous?.seq === seq) return previous.selection;
    // Words that follow before the reply finished still refer to the same marks. This turn's end clears them.
    const selection = select().then(held => {
        held?.feature.browserWork.startTurn();
        return held;
    }).catch(() => null);
    visualTurns.set(ledger, { seq, selection });
    return selection;
}

export async function readAdmittedVisualTurn(ledger: VoiceSpokenDecisionLedger, seq: number) {
    const turn = visualTurns.get(ledger);
    if (turn?.seq !== seq) return null;
    const held = await turn.selection;
    return visualTurns.get(ledger) === turn ? held : null;
}

/** Consent replaced exactly this share. Continue with it without resampling a different target. */
export function continueVoiceVisualTurnWithShareUse(
    ledger: VoiceSpokenDecisionLedger,
    previous: NonNullable<ReturnType<typeof readSelection>['browser'] | ReturnType<typeof readSelection>['computer']>,
    next: typeof previous,
): void {
    const turn = visualTurns.get(ledger);
    if (!turn || turn.seq !== ledger.currentPersonTurnSeq()) return;
    turn.selection = turn.selection.then(held => {
        if (!held || (held.browser ?? held.computer) !== previous) return held;
        return 'marks' in next
            ? { ...held, computer: next, picture: undefined }
            : { ...held, browser: next };
    });
}

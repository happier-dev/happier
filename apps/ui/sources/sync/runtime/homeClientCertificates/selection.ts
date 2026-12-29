import type {
    HomeCertificatePasswordInput,
    HomeClientCertificateDisplay,
    HomeClientCertificateBindingRead,
    HomeCertificateChangeFailure,
    HomeClientCertificateFailure,
    HomeClientCertificateNative,
    NativeCertificateChoice,
} from './types';

const attemptScope = Symbol('Home client certificate attempt');

export type HomeCertificateAttempt = Readonly<{
    [attemptScope]: Readonly<{ origin: string; id: string }>;
}>;

export function createHomeCertificateAttempt(origin: string, id: string): HomeCertificateAttempt {
    return { [attemptScope]: { origin, id } };
}

export function readHomeCertificateAttempt(attempt: HomeCertificateAttempt | null | undefined, origin: string): string | null {
    const scope = attempt?.[attemptScope];
    return scope?.origin === origin ? scope.id : null;
}

type Choice = 'selected' | 'cancelled' | 'failed';
type Phase = 'idle' | 'choosing' | 'password_required' | 'checking';
type ReplaceSaved = (attempt: HomeCertificateAttempt, signal: AbortSignal) => Promise<HomeCertificateChangeFailure | null>;
type RemoveSaved = () => Promise<HomeClientCertificateFailure | null>;
export type HomeClientCertificateSelectionSnapshot = Readonly<{
    binding: HomeClientCertificateDisplay | null;
    policyLocked: boolean;
    candidate: HomeClientCertificateDisplay | null;
    phase: Phase;
    failure: HomeCertificateChangeFailure | null;
    certificateAttempt: HomeCertificateAttempt | null;
}>;

type Trial = Readonly<{
    id: string;
    abort: AbortController;
    finish: (result: Choice) => void;
    replaceSaved?: ReplaceSaved;
}>;

export const EMPTY_HOME_CERTIFICATE_SELECTION: HomeClientCertificateSelectionSnapshot = {
    binding: null, policyLocked: false, candidate: null, phase: 'idle', failure: null, certificateAttempt: null,
};
const unavailable = { code: 'client_certificate_unavailable' } as const;

export function createHomeClientCertificateSelection(input: Readonly<{
    origin: string;
    native: HomeClientCertificateNative;
    nextAttemptId: () => string;
    mode: 'connect' | 'saved';
    readBinding?: (origin: string) => Promise<HomeClientCertificateBindingRead>;
    isLocked?: (origin: string) => boolean;
    observePolicy?: (origin: string, listener: (referenceChanged: boolean) => void) => () => void;
    replaceSaved?: ReplaceSaved;
    removeSaved?: RemoveSaved;
}>) {
    const { native, origin } = input;
    const listeners = new Set<() => void>();
    let snapshot = EMPTY_HOME_CERTIFICATE_SELECTION;
    let activeTrial: Trial | null = null;
    let reading: Promise<unknown> | undefined;
    let bindingReadFailure: HomeCertificateChangeFailure | null = null;
    let observers = 0;
    let bindingSubscription: ReturnType<HomeClientCertificateNative['addListener']> | undefined;
    let stopObservingPolicy: (() => void) | undefined;

    function update(patch: Partial<HomeClientCertificateSelectionSnapshot>) {
        const next = { ...snapshot, ...patch };
        if (next.binding === snapshot.binding && next.candidate === snapshot.candidate
            && next.policyLocked === snapshot.policyLocked
            && next.phase === snapshot.phase && next.failure?.code === snapshot.failure?.code
            && next.certificateAttempt === snapshot.certificateAttempt) return snapshot;
        snapshot = next;
        for (const listener of listeners) listener();
        return next;
    }

    async function refresh(): Promise<void> {
        const read = input.readBinding ? input.readBinding(origin) : native.readBinding(origin);
        reading = read;
        const result = await read.catch(() => ({ status: 'failed' as const, ...unavailable }));
        if (read !== reading) return;
        const policyLocked = input.isLocked?.(origin) === true;
        if (policyLocked) discard();
        if (result?.status === 'failed') {
            bindingReadFailure = update({
                ...('binding' in result || snapshot.binding?.managed || policyLocked ? { binding: null } : {}),
                policyLocked,
                failure: { code: result.code },
            }).failure;
            return;
        }
        const previous = snapshot.binding;
        const clearFailure = bindingReadFailure !== null && snapshot.failure === bindingReadFailure;
        bindingReadFailure = null;
        const binding = result && previous && result.label === previous.label && result.issuer === previous.issuer
            && result.expiresAt === previous.expiresAt && result.status === previous.status
            && result.managed === previous.managed && result.locked === previous.locked ? previous : result;
        update({ binding, policyLocked, ...(clearFailure ? { failure: null } : {}) });
    }

    function cancelNativeTrial(id: string, settled?: HomeClientCertificateSelectionSnapshot): void {
        void native.cancel(origin, id).catch(() => {
            if (settled && snapshot === settled) update({ failure: settled.failure ?? unavailable });
            else console.warn('[homeClientCertificate] Could not clear a superseded certificate trial');
        });
    }

    function clearCandidate(): void {
        const id = readHomeCertificateAttempt(snapshot.certificateAttempt, origin);
        if (!id) return;
        const settled = update({ certificateAttempt: null, candidate: null, failure: null });
        cancelNativeTrial(id, settled);
    }

    function end(trial: Trial, result: Choice, failure: HomeCertificateChangeFailure | null = null): void {
        if (activeTrial !== trial) return;
        activeTrial = null;
        trial.abort.abort();
        const previousId = readHomeCertificateAttempt(snapshot.certificateAttempt, origin);
        const keepCandidate = result === 'cancelled' && input.mode === 'connect';
        const settled = update({
            phase: 'idle', failure,
            ...(keepCandidate ? {} : { certificateAttempt: null, candidate: null }),
        });
        trial.finish(result);
        cancelNativeTrial(trial.id, keepCandidate && previousId ? undefined : settled);
        if (!keepCandidate && previousId) cancelNativeTrial(previousId);
    }

    function discard(): void {
        if (activeTrial) end(activeTrial, 'cancelled');
        clearCandidate();
    }

    async function consumeChoice(trial: Trial, choice: NativeCertificateChoice, fromPassword: boolean): Promise<void> {
        if (activeTrial !== trial) return;
        if (choice.status === 'cancelled') {
            end(trial, 'cancelled');
            return;
        }
        if (choice.status === 'password_required') {
            update({ phase: 'password_required' });
            return;
        }
        if (choice.status === 'failed') {
            if (fromPassword && choice.code === 'client_certificate_import_authentication') {
                update({ phase: 'password_required', failure: { code: choice.code } });
            } else {
                end(trial, 'failed', { code: choice.code });
            }
            return;
        }
        if (choice.status !== 'selected') return;
        const certificateAttempt = createHomeCertificateAttempt(origin, trial.id);
        if (input.mode === 'connect') {
            activeTrial = null;
            const previousId = readHomeCertificateAttempt(snapshot.certificateAttempt, origin);
            update({ phase: 'idle', candidate: choice.binding, certificateAttempt, failure: null });
            trial.finish('selected');
            if (previousId) cancelNativeTrial(previousId);
            return;
        }

        update({ phase: 'checking', candidate: choice.binding, failure: null });
        const failure = trial.replaceSaved ? await trial.replaceSaved(certificateAttempt, trial.abort.signal) : unavailable;
        if (activeTrial !== trial) return;
        end(trial, failure ? 'failed' : 'selected', failure);
    }

    function choose(replaceSaved = input.replaceSaved): Promise<Choice> {
        if (input.isLocked?.(origin) || snapshot.binding?.locked || snapshot.phase !== 'idle') return Promise.resolve('failed');
        return new Promise(resolve => {
            const trial: Trial = { id: input.nextAttemptId(), abort: new AbortController(), finish: resolve, replaceSaved };
            activeTrial = trial;
            update({ phase: 'choosing', failure: null });
            void native.choose(origin, trial.id)
                .then(choice => consumeChoice(trial, choice, false))
                .catch(() => end(trial, 'failed', unavailable));
        });
    }

    async function submitImportPassword(view: HomeCertificatePasswordInput | null): Promise<void> {
        const trial = activeTrial;
        if (!trial || snapshot.phase !== 'password_required' || !view) return;
        update({ phase: 'choosing', failure: null });
        try {
            const result = await view.submitImportPassword(origin, trial.id);
            await consumeChoice(trial, result, true);
        } catch {
            end(trial, 'failed', unavailable);
        }
    }

    return {
        getSnapshot: () => snapshot,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        observe() {
            observers += 1;
            if (!bindingSubscription) {
                // Native publishes each committed change for the observed origin.
                bindingSubscription = native.addListener('bindingChanged', event => {
                    if (event.origin === origin) void refresh();
                });
                stopObservingPolicy = input.observePolicy?.(origin, referenceChanged => {
                    const policyLocked = input.isLocked?.(origin) === true;
                    const binding = snapshot.binding;
                    const hidden = binding?.managed ? referenceChanged : policyLocked;
                    if (policyLocked) discard();
                    update({ policyLocked, binding: hidden ? null : binding });
                    void refresh();
                });
                void refresh();
            }
            return () => {
                observers -= 1;
                if (observers > 0) return;
                bindingSubscription?.remove();
                bindingSubscription = undefined;
                stopObservingPolicy?.();
                stopObservingPolicy = undefined;
                reading = undefined;
            };
        },
        refresh,
        choose,
        submitImportPassword,
        takeCertificateAttempt() {
            if (input.mode !== 'connect' || snapshot.phase !== 'idle') return null;
            const candidate = snapshot.certificateAttempt;
            if (candidate) update({ certificateAttempt: null, candidate: null });
            return candidate;
        },
        cancel() {
            if (activeTrial) end(activeTrial, 'cancelled');
            else clearCandidate();
        },
        discard,
        async remove(removeSaved = input.removeSaved) {
            if (input.mode !== 'saved' || input.isLocked?.(origin) || snapshot.binding?.managed || snapshot.binding?.locked || snapshot.phase !== 'idle') return;
            if (!removeSaved) {
                update({ failure: unavailable });
                return;
            }
            update({ phase: 'checking', failure: null });
            try {
                const failure = await removeSaved();
                update({ phase: 'idle', ...(failure ? { failure } : {}) });
            } catch {
                update({ phase: 'idle', failure: unavailable });
            }
        },
    };
}

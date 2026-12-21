import type {
    HomeCertificatePasswordInput,
    HomeClientCertificateDisplay,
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
type ReplaceSaved = (attempt: HomeCertificateAttempt, signal: AbortSignal) => Promise<HomeClientCertificateFailure | null>;
type RemoveSaved = () => Promise<HomeClientCertificateFailure | null>;
export type HomeClientCertificateSelectionSnapshot = Readonly<{
    binding: HomeClientCertificateDisplay | null;
    candidate: HomeClientCertificateDisplay | null;
    phase: Phase;
    failure: HomeClientCertificateFailure | null;
    certificateAttempt: HomeCertificateAttempt | null;
}>;

type Trial = Readonly<{
    id: string;
    abort: AbortController;
    finish: (result: Choice) => void;
    replaceSaved?: ReplaceSaved;
}>;

export const EMPTY_HOME_CERTIFICATE_SELECTION: HomeClientCertificateSelectionSnapshot = {
    binding: null, candidate: null, phase: 'idle', failure: null, certificateAttempt: null,
};
const unavailable = { code: 'client_certificate_unavailable' } as const;

export function createHomeClientCertificateSelection(input: Readonly<{
    origin: string;
    native: HomeClientCertificateNative;
    nextAttemptId: () => string;
    mode: 'connect' | 'saved';
    replaceSaved?: ReplaceSaved;
    removeSaved?: RemoveSaved;
}>) {
    const { native, origin } = input;
    const listeners = new Set<() => void>();
    let snapshot = EMPTY_HOME_CERTIFICATE_SELECTION;
    let activeTrial: Trial | null = null;
    let reading: Promise<unknown> | undefined;
    let observers = 0;
    let bindingSubscription: ReturnType<HomeClientCertificateNative['addListener']> | undefined;

    function update(patch: Partial<HomeClientCertificateSelectionSnapshot>) {
        const next = { ...snapshot, ...patch };
        if (next.binding === snapshot.binding && next.candidate === snapshot.candidate
            && next.phase === snapshot.phase && next.failure?.code === snapshot.failure?.code
            && next.certificateAttempt === snapshot.certificateAttempt) return snapshot;
        snapshot = next;
        for (const listener of listeners) listener();
        return next;
    }

    async function refresh(): Promise<void> {
        const read = native.readBinding(origin);
        reading = read;
        try {
            const result = await read;
            if (read !== reading) return;
            if (result?.status === 'failed') {
                update({ failure: { code: result.code } });
                return;
            }
            const previous = snapshot.binding;
            if (result && previous && result.label === previous.label && result.issuer === previous.issuer
                && result.expiresAt === previous.expiresAt && result.status === previous.status
                && result.managed === previous.managed && result.locked === previous.locked) return;
            update({ binding: result });
        } catch {
            if (read === reading) update({ failure: unavailable });
        }
    }

    function end(trial: Trial, result: Choice, failure: HomeClientCertificateFailure | null = null): void {
        if (activeTrial !== trial) return;
        activeTrial = null;
        trial.abort.abort();
        trial.finish(result);
        const settled = update({ phase: 'idle', certificateAttempt: null, candidate: null, failure });
        // The native registry leaves the saved association in place on cancellation.
        void native.cancel(origin, trial.id).catch(() => {
            if (snapshot === settled) update({ failure: failure ?? unavailable });
            else console.warn('[homeClientCertificate] Could not clear a superseded certificate trial');
        });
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
            update({ phase: 'idle', candidate: choice.binding, certificateAttempt, failure: null });
            trial.finish('selected');
            return;
        }

        update({ phase: 'checking', candidate: choice.binding, failure: null });
        const failure = trial.replaceSaved ? await trial.replaceSaved(certificateAttempt, trial.abort.signal) : unavailable;
        if (activeTrial !== trial) return;
        end(trial, failure ? 'failed' : 'selected', failure);
        if (!failure) await refresh();
    }

    function choose(replaceSaved = input.replaceSaved): Promise<Choice> {
        if (snapshot.binding?.locked || snapshot.phase !== 'idle') return Promise.resolve('failed');
        if (activeTrial) end(activeTrial, 'cancelled');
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
                bindingSubscription = native.addListener('bindingChanged', event => {
                    if (event.origin === origin) void refresh();
                });
                void refresh();
            }
            return () => {
                observers -= 1;
                if (observers > 0) return;
                bindingSubscription?.remove();
                bindingSubscription = undefined;
                reading = undefined;
            };
        },
        refresh,
        choose,
        submitImportPassword,
        cancel() {
            if (activeTrial) end(activeTrial, 'cancelled');
        },
        async remove(removeSaved = input.removeSaved) {
            if (input.mode !== 'saved' || snapshot.binding?.locked || snapshot.phase !== 'idle') return;
            if (!removeSaved) {
                update({ failure: unavailable });
                return;
            }
            update({ phase: 'checking', failure: null });
            try {
                const failure = await removeSaved();
                update({ phase: 'idle', failure });
                if (!failure) await refresh();
            } catch {
                update({ phase: 'idle', failure: unavailable });
            }
        },
    };
}

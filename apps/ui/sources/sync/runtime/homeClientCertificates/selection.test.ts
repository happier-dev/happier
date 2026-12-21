import { describe, expect, it, vi } from 'vitest';

import { createHomeClientCertificateSelection, readHomeCertificateAttempt } from './selection';
import type { HomeClientCertificateDisplay, HomeClientCertificateNative, NativeCertificateChoice } from './types';

const origin = 'https://home.example.test:8443';
const original = { label: 'Original', expiresAt: null, status: 'available', managed: false, locked: false, issuer: null } satisfies HomeClientCertificateDisplay;
const replacement = { ...original, label: 'Replacement' } satisfies HomeClientCertificateDisplay;

function nativeBoundary(overrides: Partial<HomeClientCertificateNative> = {}): HomeClientCertificateNative {
    return {
        async prepareBinding() { return { status: 'ready', bindingId: 'original' }; },
        async readBinding() { return original; },
        async choose() { return { status: 'selected', binding: replacement }; },
        async cancel() {},
        async commitTrial() { return { status: 'committed', binding: replacement, previousBindingId: null }; },
        async removeBinding() { return { status: 'removed', previousBindingId: 'original' }; },
        addListener() { return { remove() {} }; },
        ...overrides,
    };
}

describe('Home certificate selection', () => {
    it('never promotes a canceled late picker result or loses the prior binding', async () => {
        let finishPicker!: (choice: NativeCertificateChoice) => void;
        const native = nativeBoundary({
            choose: () => new Promise(resolve => { finishPicker = resolve; }),
        });
        const selection = createHomeClientCertificateSelection({ origin, native, nextAttemptId: () => 'trial', mode: 'connect' });
        await selection.refresh();
        const choice = selection.choose();
        selection.cancel();
        finishPicker({ status: 'selected', binding: replacement });
        await expect(choice).resolves.toBe('cancelled');
        expect(selection.getSnapshot()).toMatchObject({ binding: original, candidate: null, certificateAttempt: null, phase: 'idle' });
    });

    it.each(['picker', 'password'] as const)('keeps the staged identity when cancelling replacement at the %s step', async (step) => {
        const staged = new Map<string, HomeClientCertificateDisplay>();
        let attempts = 0;
        const native = nativeBoundary({
            async choose(_origin, attempt) {
                if (attempt === '2') return { status: step === 'picker' ? 'cancelled' : 'password_required' };
                const binding = attempt === '1' ? original : replacement;
                staged.set(attempt, binding);
                return { status: 'selected', binding };
            },
            async cancel(_origin, attempt) { staged.delete(attempt); },
            async prepareBinding(_origin, attempt) {
                if (!attempt) return { status: 'unbound' };
                return staged.has(attempt)
                    ? { status: 'ready', bindingId: attempt }
                    : { status: 'failed', code: 'client_certificate_unavailable' };
            },
        });
        const selection = createHomeClientCertificateSelection({ origin, native, nextAttemptId: () => String(++attempts), mode: 'connect' });
        await expect(selection.choose()).resolves.toBe('selected');
        const first = selection.getSnapshot().certificateAttempt;
        const cancelledReplacement = selection.choose();
        if (step === 'password') {
            await vi.waitFor(() => expect(selection.getSnapshot().phase).toBe('password_required'));
            selection.cancel();
        }
        await expect(cancelledReplacement).resolves.toBe('cancelled');
        expect(selection.getSnapshot()).toMatchObject({ candidate: original, phase: 'idle' });
        expect(selection.getSnapshot().certificateAttempt).toBe(first);
        await expect(native.prepareBinding(origin, readHomeCertificateAttempt(first, origin))).resolves.toEqual({ status: 'ready', bindingId: '1' });

        await expect(selection.choose()).resolves.toBe('selected');
        expect(selection.getSnapshot().candidate).toEqual(replacement);
        await expect(native.prepareBinding(origin, readHomeCertificateAttempt(first, origin))).resolves.toEqual({
            status: 'failed', code: 'client_certificate_unavailable',
        });
        selection.cancel();
    });

    it('discards the staged identity and pending replacement when the origin owner is released', async () => {
        const staged = new Set<string>();
        let finishReplacement!: (choice: NativeCertificateChoice) => void;
        let attempts = 0;
        const native = nativeBoundary({
            async choose(_origin, attempt) {
                staged.add(attempt);
                if (attempt === '2') return new Promise<NativeCertificateChoice>(resolve => { finishReplacement = resolve; });
                return { status: 'selected', binding: original };
            },
            async cancel(_origin, attempt) { staged.delete(attempt); },
        });
        const selection = createHomeClientCertificateSelection({ origin, native, nextAttemptId: () => String(++attempts), mode: 'connect' });
        await expect(selection.choose()).resolves.toBe('selected');
        const replacing = selection.choose();
        selection.discard();
        finishReplacement({ status: 'selected', binding: replacement });

        await expect(replacing).resolves.toBe('cancelled');
        expect(selection.getSnapshot()).toMatchObject({ candidate: null, certificateAttempt: null, phase: 'idle' });
        expect(staged.size).toBe(0);
    });

    it('reads the saved binding once per native change, including replace and remove', async () => {
        let binding: HomeClientCertificateDisplay | null = original;
        let bindingChanged: ((event: { origin: string }) => void) | undefined;
        const readBinding = vi.fn(async () => binding);
        const native = nativeBoundary({
            readBinding,
            addListener(_event, listener) {
                bindingChanged = listener as (event: { origin: string }) => void;
                return { remove() { bindingChanged = undefined; } };
            },
            async commitTrial() {
                binding = replacement;
                bindingChanged?.({ origin });
                return { status: 'committed', binding: replacement, previousBindingId: 'original' };
            },
            async removeBinding() {
                binding = null;
                bindingChanged?.({ origin });
                return { status: 'removed', previousBindingId: 'replacement' };
            },
        });
        const selection = createHomeClientCertificateSelection({
            origin, native, nextAttemptId: () => 'trial', mode: 'saved',
            replaceSaved: async () => { await native.commitTrial(origin, 'trial'); return null; },
            removeSaved: async () => { await native.removeBinding(origin); return null; },
        });
        const stopObserving = selection.observe();
        try {
            await vi.waitFor(() => expect(selection.getSnapshot().binding).toEqual(original));
            expect(readBinding).toHaveBeenCalledTimes(1);
            await expect(selection.choose()).resolves.toBe('selected');
            expect(selection.getSnapshot().binding).toEqual(replacement);
            expect(readBinding).toHaveBeenCalledTimes(2);
            await selection.remove();
            expect(selection.getSnapshot().binding).toBeNull();
            expect(readBinding).toHaveBeenCalledTimes(3);
        } finally {
            stopObserving();
        }
    });

    it('can retry an iOS import with the same file and submits no password through JavaScript', async () => {
        const native = nativeBoundary({ async choose() { return { status: 'password_required' }; } });
        const selection = createHomeClientCertificateSelection({ origin, native, nextAttemptId: () => 'trial', mode: 'connect' });
        await selection.refresh();
        const choice = selection.choose();
        await vi.waitFor(() => expect(selection.getSnapshot().phase).toBe('password_required'));

        await selection.submitImportPassword({
            async submitImportPassword(target, attempt) {
                expect([target, attempt]).toEqual([origin, 'trial']);
                return { status: 'failed', code: 'client_certificate_import_authentication' };
            },
        });
        expect(selection.getSnapshot()).toMatchObject({
            binding: original, phase: 'password_required', failure: { code: 'client_certificate_import_authentication' },
        });

        await selection.submitImportPassword({ async submitImportPassword() { return { status: 'selected', binding: replacement }; } });
        await expect(choice).resolves.toBe('selected');
        const { binding, candidate, certificateAttempt } = selection.getSnapshot();
        expect(binding).toEqual(original);
        expect(candidate).toEqual(replacement);
        expect(readHomeCertificateAttempt(certificateAttempt, origin)).toBe('trial');
        expect(readHomeCertificateAttempt(certificateAttempt, 'https://home.example.test:8444')).toBeNull();
    });

    it('does not publish an old picker cancellation failure into a new selection', async () => {
        let failCancellation!: (error: Error) => void;
        const native = nativeBoundary({
            choose: () => new Promise(() => {}),
            cancel: () => new Promise((_resolve, reject) => { failCancellation = reject; }),
        });
        let trial = 0;
        const selection = createHomeClientCertificateSelection({
            origin, native, nextAttemptId: () => String(++trial), mode: 'connect',
        });
        const oldChoice = selection.choose();
        selection.cancel();
        await expect(oldChoice).resolves.toBe('cancelled');

        void selection.choose();
        failCancellation(new Error('old platform picker already closed'));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(selection.getSnapshot()).toMatchObject({ phase: 'choosing', candidate: null, failure: null });
        selection.cancel();
    });
});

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

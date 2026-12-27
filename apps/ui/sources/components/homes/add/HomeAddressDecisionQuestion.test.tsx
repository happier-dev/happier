import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { ModalProvider } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { t } from '@/text';

import { presentHomeCertificateChoice } from './HomeAddressDecisionQuestion';

const device = vi.hoisted(() => ({ staged: new Map<string, string>(), picker: null as Promise<void> | null }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readBinding() { return null; },
        async choose(origin: string, attempt: string) {
            device.staged.set(origin, attempt);
            await device.picker;
            return { status: 'selected', binding: {
                label: 'Selected certificate', issuer: 'Fixture CA', expiresAt: null,
                status: 'available', managed: false, locked: false,
            } };
        },
        async cancel(origin: string, attempt: string) {
            if (device.staged.get(origin) === attempt) device.staged.delete(origin);
        },
        async startEndpoint() { return { handle: 'fixture', capability: 'local-only', port: 49152 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener() { return { remove() {} }; },
    },
}));

const address = 'https://home.example.test:8443';

it('goes on with the chosen certificate at once, also on a device whose Promise has no withResolvers', async () => {
    const withResolvers = Object.getOwnPropertyDescriptor(Promise, 'withResolvers');
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    let answer!: ReturnType<typeof presentHomeCertificateChoice>;
    try {
        Reflect.deleteProperty(Promise, 'withResolvers');
        await act(async () => { answer = presentHomeCertificateChoice({ address }); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        await expect(answer).resolves.not.toBeNull();
    } finally {
        if (withResolvers) Object.defineProperty(Promise, 'withResolvers', withResolvers);
        await screen.unmount();
        device.staged.clear();
    }
});

it('dismisses the certificate question when its Connect attempt is superseded', async () => {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    const attempt = new AbortController();
    let answer!: ReturnType<typeof presentHomeCertificateChoice>;
    try {
        await act(async () => { answer = presentHomeCertificateChoice({ address, signal: attempt.signal }); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        await act(async () => { attempt.abort(); });
        await expect(answer).resolves.toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.choose-certificate')).toBeNull());
    } finally {
        await screen.unmount();
    }
});

it.each(['abort', 'cancel'] as const)('keeps nothing if the device answers after %s', async mode => {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    const attempt = new AbortController();
    let release!: () => void;
    device.picker = new Promise<void>(resolve => { release = resolve; });
    let answer!: ReturnType<typeof presentHomeCertificateChoice>;
    try {
        await act(async () => { answer = presentHomeCertificateChoice({ address, signal: attempt.signal }); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        await vi.waitFor(() => expect(device.staged.has(address)).toBe(true));
        await act(async () => {
            if (mode === 'abort') attempt.abort();
            else screen.findAll(node => node.type === ModalCardFooterActions)[0].props.cancel.onPress();
        });
        await act(async () => { release(); });
        await expect(answer).resolves.toBeNull();
        // The modal keeps its content mounted while the exit animation completes.
        await vi.waitFor(() => expect(device.staged.has(address)).toBe(false));
    } finally {
        await screen.unmount();
        device.staged.clear();
        device.picker = null;
    }
});

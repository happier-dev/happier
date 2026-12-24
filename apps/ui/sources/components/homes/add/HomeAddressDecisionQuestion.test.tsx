import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { ModalProvider } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { t } from '@/text';

import { presentHomeCertificateChoice } from './HomeAddressDecisionQuestion';
import { confirmCanonicalHomeUrl } from './homeConnectPresentation';

const device = vi.hoisted(() => ({ staged: new Map<string, string>() }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readBinding() { return null; },
        async choose(origin: string, attempt: string) {
            device.staged.set(origin, attempt);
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

const enteredUrl = 'https://home.example.test';
const canonicalUrl = 'https://home.example.test:8443';

it('requires selecting the suggested address before continuing at a different port', async () => {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    let answer!: ReturnType<typeof confirmCanonicalHomeUrl>;
    try {
        await act(async () => { answer = confirmCanonicalHomeUrl(undefined, { enteredUrl, canonicalUrl }); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision:suggested')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('server.useCanonicalServerUrlHint'));
        await screen.pressByTestIdAsync('home-address-decision:suggested');
        await screen.pressByTestIdAsync('home-address-decision.continue');
        await expect(answer).resolves.toBe(true);
    } finally {
        await screen.unmount();
    }
});

it('asks on a device whose Promise has no withResolvers', async () => {
    const withResolvers = Object.getOwnPropertyDescriptor(Promise, 'withResolvers');
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    let answer!: ReturnType<typeof confirmCanonicalHomeUrl>;
    try {
        Reflect.deleteProperty(Promise, 'withResolvers');
        await act(async () => { answer = confirmCanonicalHomeUrl(undefined, { enteredUrl, canonicalUrl }); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision:entered')).not.toBeNull());
        await screen.pressByTestIdAsync('home-address-decision:entered');
        await screen.pressByTestIdAsync('home-address-decision.continue');
        await expect(answer).resolves.toBe(false);
    } finally {
        if (withResolvers) Object.defineProperty(Promise, 'withResolvers', withResolvers);
        await screen.unmount();
    }
});

it('dismisses the address decision when its Connect attempt is superseded', async () => {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    const attempt = new AbortController();
    let answer!: ReturnType<typeof confirmCanonicalHomeUrl>;
    try {
        await act(async () => { answer = confirmCanonicalHomeUrl(undefined, { enteredUrl, canonicalUrl }, attempt.signal); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision:suggested')).not.toBeNull());
        await act(async () => { attempt.abort(); });
        await expect(answer).resolves.toBe(false);
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision:suggested')).toBeNull());
    } finally {
        await screen.unmount();
    }
});

it.each(['abort', 'cancel'] as const)('cleans up the certificate if a late press follows %s', async mode => {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    const attempt = new AbortController();
    let answer!: ReturnType<typeof presentHomeCertificateChoice>;
    try {
        await act(async () => { answer = presentHomeCertificateChoice({ address: canonicalUrl, signal: attempt.signal }); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.use-certificate')).not.toBeNull());
        expect(device.staged.has(canonicalUrl)).toBe(true);
        const accept = screen.findByTestId('home-address-decision.use-certificate')!.props.onPress;
        const cancel = screen.findAll(node => node.type === ModalCardFooterActions)[0].props.cancel.onPress;
        await act(async () => {
            if (mode === 'abort') attempt.abort();
            else cancel();
            accept();
        });
        await expect(answer).resolves.toBeNull();
        // The modal keeps its content mounted while the exit animation completes.
        await vi.waitFor(() => expect(device.staged.has(canonicalUrl)).toBe(false));
    } finally {
        await screen.unmount();
        device.staged.clear();
    }
});

it.each([
    ['client_certificate_expired', 'homesJourneys.certificate.expiredTitle'],
    ['client_certificate_required', 'homesJourneys.certificate.requiredTitle'],
] as const)('stops saying %s once another certificate is chosen', async (code, title) => {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
        await act(async () => { void presentHomeCertificateChoice({ address: 'https://home.example.test:8443', failure: { code } }); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t(title));
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.use-certificate')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Selected certificate');
        expect(screen.getTextContent()).not.toContain(t(title));
        expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.use'));
    } finally {
        await screen.unmount();
        device.staged.clear();
    }
});

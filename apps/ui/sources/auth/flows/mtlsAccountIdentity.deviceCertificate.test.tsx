import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { ModalProvider } from '@/modal';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountResponseRequest } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { beginMtlsIdentityConnection } from './mtlsAccountIdentity';

const gateway = 'https://phone-home.example.test:8443';
const accountId = 'account-phone-connect';
const homeId = 'srv_phone_connect';
const admissionHeader = 'x-happier-home-client-certificate-admission';

/** The phone's own certificate store, one certificate per exact address. */
const device = vi.hoisted(() => ({ staged: new Map<string, string>(), saved: new Set<string>() }));
const certificate = { label: 'Maya', issuer: 'Fixture CA', expiresAt: null, status: 'available', managed: false, locked: false } as const;
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readBinding(origin: string) { return device.saved.has(origin) ? certificate : null; },
        async prepareBinding(origin: string, attempt: string | null) {
            return (attempt ? device.staged.get(origin) === attempt : device.saved.has(origin))
                ? { status: 'ready', bindingId: 'maya' } : { status: 'unbound' };
        },
        async choose(origin: string, attempt: string) {
            device.staged.set(origin, attempt);
            return { status: 'selected', binding: certificate };
        },
        async cancel(origin: string, attempt: string) {
            if (device.staged.get(origin) === attempt) device.staged.delete(origin);
        },
        async commitTrial(origin: string, attempt: string) {
            if (device.staged.get(origin) !== attempt) return { status: 'failed', code: 'client_certificate_unavailable' };
            device.staged.delete(origin);
            device.saved.add(origin);
            return { status: 'committed', binding: certificate, previousBindingId: null };
        },
        async startEndpoint() { return { handle: 'maya', capability: 'with-certificate', port: 49_161 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener() { return { remove() {} }; },
    },
}));

let checks: string[];
let answer: () => Response;
beforeEach(() => {
    device.staged.clear();
    device.saved.clear();
    checks = [];
    answer = () => Response.json({ success: true, pending: 'pending-code', intent: 'connect', identity: { displayName: 'Maya' } });
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        const withCertificate = new Headers(init?.headers).get(admissionHeader) === 'with-certificate';
        // The gateway lets nobody in without a certificate.
        if (!withCertificate) return new Response(null, { status: 400 });
        if (url.pathname === '/v1/auth/mtls') { checks.push(url.origin); return answer(); }
        if (url.pathname === '/v1/features') return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
        return Response.json({ serverIdentityId: homeId, accountId });
    });
});
afterEach(resetRuntimeFetch);

async function connect(signal?: AbortSignal, intent: 'connect' | 'replace' = 'connect') {
    const profile = await adoptHomeProfile({
        descriptor: { v: 1, homeServerIdentityId: homeId, revision: 1, canonicalServerUrl: gateway, endpoints: [{ kind: 'https', url: gateway }] },
        source: 'url', descriptorAuthority: 'current_connection_observation',
    });
    const request: ServerAccountResponseRequest = async () => { throw new Error('Nothing is claimed before the person confirms'); };
    return beginMtlsIdentityConnection({
        scope: { serverId: profile.id, accountId }, credentials: { token: createAccountTokenForTests(accountId) },
        request, assertCurrent() {}, intent, signal,
    });
}

it.each(['connect', 'replace'] as const)('names the declared gateway when %s cannot use the kept address', async (intent) => {
    const kept = 'https://alternate-home.example.test';
    const serverIdentityId = 'srv_phone_connect_alternate';
    const profile = await adoptHomeProfile({
        descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: gateway,
            endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] },
                { kind: 'https', url: gateway }] },
        source: 'url', descriptorAuthority: 'current_connection_observation',
        addressSelection: { serverIdentityId, canonicalServerUrl: gateway, enteredUrl: kept, useCanonical: false },
    });
    try {
        await expect(beginMtlsIdentityConnection({
            scope: { serverId: profile.id, accountId }, credentials: { token: createAccountTokenForTests(accountId) },
            request: async () => { throw new Error('The kept-address refusal must precede the identity operation'); },
            assertCurrent() {}, intent,
        })).resolves.toEqual({ kind: 'failed', reason: 'destination_unavailable', gatewayUrl: gateway });
        expect(checks).toEqual([]);
        expect(device.staged.size).toBe(0);
    } finally {
        const { removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
        await removeServerProfile(profile.id);
    }
});

it('asks for a certificate on a device that has none for the address, then goes on with Connect', async () => {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
        let outcome!: ReturnType<typeof connect>;
        await act(async () => { outcome = connect(); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        expect(checks).toEqual([]);
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');

        await expect(outcome).resolves.toMatchObject({ kind: 'confirm', displayName: 'Maya' });
        expect(checks).toHaveLength(1);
        // Kept for that address, so the next Connect doesn't ask again.
        expect([...device.saved]).toEqual([gateway]);
        await expect(connect()).resolves.toMatchObject({ kind: 'confirm' });
        expect(checks).toHaveLength(2);
    } finally {
        await screen.unmount();
    }
});

it('keeps nothing when the Home refuses the chosen certificate, or when the person cancels', async () => {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
        answer = () => Response.json({ error: 'identity-unavailable' }, { status: 409 });
        let outcome!: ReturnType<typeof connect>;
        await act(async () => { outcome = connect(); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        await expect(outcome).resolves.toEqual({ kind: 'failed', reason: 'identity_unavailable' });
        expect(device.saved.size + device.staged.size).toBe(0);

        const cancelled = new AbortController();
        await act(async () => { outcome = connect(cancelled.signal); });
        await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        await act(async () => { cancelled.abort(); });
        await expect(outcome).resolves.toEqual({ kind: 'cancelled' });
        expect(checks).toHaveLength(1);
    } finally {
        await screen.unmount();
    }
});

it.each(['connect', 'replace'] as const)('previews %s with the saved certificate in the installed desktop app', async (intent) => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS');
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: vi.fn() });
    vi.stubGlobal('location', { origin: 'http://tauri.localhost' });
    try {
        answer = () => Response.json({ success: true, pending: 'pending-code', intent, identity: { displayName: 'Maya' } });
        device.saved.add(gateway);
        const preview = await connect(undefined, intent);
        expect(preview).toMatchObject({ kind: 'confirm', intent, displayName: 'Maya' });
        if (preview.kind !== 'confirm') throw new Error('Expected a certificate preview');
        preview.cancel();
        await expect(preview.confirm()).resolves.toEqual({ kind: 'cancelled' });
    } finally {
        if (os) Object.defineProperty(Platform, 'OS', os);
        vi.unstubAllGlobals();
    }
});

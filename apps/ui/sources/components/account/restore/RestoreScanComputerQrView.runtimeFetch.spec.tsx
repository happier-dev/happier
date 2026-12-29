import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { tryWriteServerEnabledBitInPlace} from '@happier-dev/protocol/features/serverEnabledBit';
import { computeHomeQrBindingProofV2, createHomeQrReverseInviteV2, type HomeQrInviteV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';

import { makeAuthorizedHomeQrResponseForTests } from '@/auth/flows/homeQrTokenResponse.testkit';
import { buildHomeQrInviteDeepLink } from '@/auth/pairing/pairingUrl';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { adoptHomeProfile, listServerProfiles } from '@/sync/domains/server/serverProfiles';
import { createHomeClientCertificateSelection } from '@/sync/runtime/homeClientCertificates/selection';
import type { HomeClientCertificateNative } from '@/sync/runtime/homeClientCertificates/types';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { installRestoreScanComputerQrViewCommonModuleMocks } from './restoreScanComputerQrViewTestHelpers';

const modalAlertAsyncSpy = vi.hoisted(() => vi.fn(async () => {}));
const confirmSpy = vi.hoisted(() => vi.fn(async () => false));
const savedCertificate = vi.hoisted(() => ({ address: '', replaced: false }));
const certificateNative = vi.hoisted(() => {
    const binding = { label: 'Test identity', status: 'available', issuer: null, expiresAt: null, managed: false, locked: false } as const;
    return {
        async readBinding(origin) { return origin === savedCertificate.address ? binding : null; },
        async prepareBinding(origin, trial) {
            if (trial) return { status: 'ready', bindingId: trial };
            return origin === savedCertificate.address ? { status: 'ready', bindingId: 'saved' } : { status: 'unbound' };
        },
        async choose() { return { status: 'selected', binding }; },
        async cancel() {},
        async commitTrial(origin) {
            if (origin === savedCertificate.address) savedCertificate.replaced = true;
            return { status: 'committed', binding, previousBindingId: null };
        },
        async removeBinding() { return { status: 'removed', previousBindingId: null }; },
        async startEndpoint() { return { handle: 'qr-trial-listener', port: 49_189, capability: 'local-header' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener() { return { remove() {} }; },
    } satisfies HomeClientCertificateNative;
});
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: certificateNative, HomeClientCertificatePasswordInput: null,
}));
installRestoreScanComputerQrViewCommonModuleMocks({
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.default },
    }),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
        spies: { alertAsync: modalAlertAsyncSpy, confirm: confirmSpy },
    }).module,
});
// Only camera permission/preview and device identification cross native SDKs.
vi.mock('expo-camera', () => ({ CameraView: 'CameraView', useCameraPermissions: () => [
    { granted: false, canAskAgain: false }, async () => ({ granted: false, canAskAgain: false }),
] }));
vi.mock('expo-device', () => ({ isDevice: false }));
vi.mock('expo-constants', () => ({ default: { deviceName: 'Test iPhone' } }));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

// The helper registers its boundary mocks at call time, so load the owner graph after it.
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { RestoreScanComputerQrView } = await import('./RestoreScanComputerQrView');
import type { HomeQrCertificateRepair } from './RestoreScanComputerQrView';

await initializeAuthRouteRuntimeForTests();
afterEach(async () => {
    await standardCleanup();
    resetServerFeaturesClientForTests();
    savedCertificate.address = '';
    savedCertificate.replaced = false;
});

function createBoundQrV2Features(overrides?: Parameters<typeof createRootLayoutFeaturesResponse>[0]) {
    const features = createRootLayoutFeaturesResponse(overrides);
    if (!tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', true)) throw new Error('Expected canonical pairing feature');
    return features;
}

describe('RestoreScanComputerQrView (real runtime fetch boundary)', () => {
    it('keeps certificate gateway feedback and the exact port on the retained QR without sending a pairing request', async () => {
        const address = 'https://certificate-restore.example.test:8443';
        const invite = {
            v: 2, intent: 'home_device', direction: 'trusted_home_displays', pairId: 'pair_certificate',
            home: { v: 1, homeServerIdentityId: 'srv_certificate_restore', canonicalServerUrl: address, revision: 1,
                endpoints: [{ kind: 'https', url: address }] },
            qrSecretBase64Url: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
            issuedAtMs: Date.now() - 1_000, expiresAtMs: Date.now() + 60_000,
        } satisfies HomeQrInviteV2;
        const requests: string[] = [];
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.origin === address) {
                requests.push(url.pathname);
                return new Response(null, { status: 400 });
            }
            return url.pathname === '/v1/features' ? Response.json(createBoundQrV2Features()) : new Response(null, { status: 404 });
        });
        const home = await upsertAndActivateServer({ serverUrl: 'https://retained-before-cert-restore.example.test', source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const renderCertificateRepair = vi.fn(() => null);
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <RestoreScanComputerQrView entryIntent="add_home" initialPairingLink={buildHomeQrInviteDeepLink({ invite })}
                renderCertificateRepair={renderCertificateRepair} />
        </InjectedAuthProvider>);

        await vi.waitFor(() => expect(renderCertificateRepair).toHaveBeenCalledWith(expect.objectContaining({
            address, failure: { code: 'http_bad_request' }, retryWithCertificate: expect.any(Function),
        })));
        expect(requests).toEqual(['/v1/features']);
        expect(listServerProfiles().some(profile => profile.serverUrl === address)).toBe(false);
        await screen.unmount();
    });

    it('sends the forward QR write after repair without asking again', async () => {
        const address = 'https://confirm-certificate-restore.example.test:8443';
        const protectedLoopback = 'http://127.0.0.1:49189';
        const invite = {
            v: 2, intent: 'home_device', direction: 'trusted_home_displays', pairId: 'pair_confirm_certificate',
            home: { v: 1, homeServerIdentityId: 'srv_certificate_confirm', canonicalServerUrl: address, revision: 1,
                endpoints: [{ kind: 'https', url: address }] },
            qrSecretBase64Url: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
            issuedAtMs: Date.now() - 1_000, expiresAtMs: Date.now() + 60_000,
        } satisfies HomeQrInviteV2;
        const writes: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin === address) return new Response(null, { status: 400 });
            if (url.origin === protectedLoopback && init?.method === 'POST') writes.push(url.pathname);
            if (url.pathname === '/v1/features') {
                return Response.json(createBoundQrV2Features({
                    capabilities: { serverIdentity: { serverIdentityId: url.origin === protectedLoopback
                        ? invite.home.homeServerIdentityId : 'srv_retained' } },
                }));
            }
            if (url.pathname === '/v2/auth/account/request') return Response.json({});
            return Response.json({ error: 'already_requested' }, { status: 409 });
        });
        const home = await upsertAndActivateServer({ serverUrl: 'https://retained-before-cert-confirm.example.test', source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const captureRepair = vi.fn((_repair: HomeQrCertificateRepair) => null);
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <RestoreScanComputerQrView entryIntent="add_home" initialPairingLink={buildHomeQrInviteDeepLink({ invite })}
                renderCertificateRepair={captureRepair} />
        </InjectedAuthProvider>);
        confirmSpy.mockClear();
        try {
            await vi.waitFor(() => expect(captureRepair).toHaveBeenCalled());
            const repair = captureRepair.mock.lastCall?.[0];
            if (!repair) throw new Error('Expected certificate repair on the retained QR');
            const selection = createHomeClientCertificateSelection({
                origin: address, native: certificateNative, nextAttemptId: () => 'qr-trial', mode: 'connect',
            });
            expect(await selection.choose()).toBe('selected');
            const candidate = selection.takeCertificateAttempt();
            if (!candidate) throw new Error('Expected selected trial');
            expect(writes).toEqual([]);
            await act(async () => { await repair.retryWithCertificate(candidate); });
            expect(writes).toEqual(['/v2/auth/account/request', '/v1/auth/pairing/request']);
            expect(confirmSpy).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { beforeRepair: 'cancel', afterRepair: 'approve' },
        { beforeRepair: 'approve', afterRepair: 'cancel' },
        { beforeRepair: 'cancel', afterRepair: 'expired' },
    ] as const)('requires a new requester answer after $beforeRepair and certificate repair ($afterRepair)', async ({ beforeRepair, afterRepair }) => {
        const address = 'https://requester-certificate-restore.example.test:8443';
        const protectedLoopback = 'http://127.0.0.1:49189';
        const homeDescriptor = {
            v: 1, homeServerIdentityId: 'srv_requester_certificate', canonicalServerUrl: address, revision: 1,
            endpoints: [{ kind: 'https', url: address }],
        } satisfies HomeQrInviteV2['home'];
        const { invite, requesterPublicKey } = await createHomeQrReverseInviteV2({
            home: homeDescriptor, recipientProfile: 'box-bundle', nowMs: Date.now(), requestedDeviceLabel: 'Marta’s phone',
        });
        const expiresAt = new Date(invite.expiresAtMs).toISOString();
        const credentials = { token: createAccountTokenForTests('trusted-requester-home'), secret: encodeBase64(new Uint8Array(32).fill(11)) };
        const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (init?.method === 'POST' && (url.pathname.startsWith('/v1/auth/pairing/') || url.pathname === '/v1/auth/account/response')) {
                writes.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
            }
            if (url.origin === address) return new Response(null, { status: 400 });
            if (url.pathname === '/v1/features') {
                return Response.json(createBoundQrV2Features({
                    capabilities: { serverIdentity: { serverIdentityId: url.origin === protectedLoopback
                        ? homeDescriptor.homeServerIdentityId : 'srv_retained' } },
                }));
            }
            if (url.origin !== protectedLoopback) return new Response(null, { status: 404 });
            if (url.pathname === '/v1/auth/pairing/start') return Response.json({ pairId: invite.pairId, expiresAt });
            if (url.pathname === '/v1/auth/pairing/status') {
                return Response.json({
                    state: 'requested', pairId: invite.pairId, expiresAt, homeServerIdentityId: homeDescriptor.homeServerIdentityId,
                    requestedPublicKey: encodeBase64(requesterPublicKey), requestedDeviceLabel: invite.requestedDeviceLabel,
                    bindingProof: computeHomeQrBindingProofV2({
                        direction: invite.direction, qrSecret: decodeBase64(invite.qrSecretBase64Url, 'base64url'), pairId: invite.pairId,
                        homeServerIdentityId: homeDescriptor.homeServerIdentityId, requesterPublicKey, expiresAtMs: invite.expiresAtMs,
                    }),
                });
            }
            if (url.pathname === '/v1/account/encryption/currentness') {
                return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            }
            return Response.json({});
        });
        const focusedHome = await upsertAndActivateServer({ serverUrl: 'https://retained-before-requester-repair.example.test', source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: focusedHome.id, force: true })).status).toBe('ready');
        const trustedHome = await adoptHomeProfile({ descriptor: homeDescriptor, source: 'manual', descriptorAuthority: 'current_connection_observation' });
        await TokenStorage.setCredentialsForServerUrl(address, { serverId: trustedHome.id }, credentials);
        const captureRepair = vi.fn((_repair: HomeQrCertificateRepair) => null);
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <RestoreScanComputerQrView entryIntent="add_home" initialPairingLink={buildHomeQrInviteDeepLink({ invite })}
                renderCertificateRepair={captureRepair} />
        </InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId(`restore-enrollment-${beforeRepair}`)).not.toBeNull());
            await screen.pressByTestIdAsync(`restore-enrollment-${beforeRepair}`);
            const repair = captureRepair.mock.lastCall?.[0];
            expect(repair).toMatchObject({ address, failure: { code: 'http_bad_request' } });
            if (!repair) throw new Error('Expected requester certificate repair');
            expect(writes).toEqual([]);
            savedCertificate.address = address;
            const selection = createHomeClientCertificateSelection({
                origin: address, native: certificateNative, nextAttemptId: () => 'requester-trial', mode: 'connect',
            });
            expect(await selection.choose()).toBe('selected');
            const candidate = selection.takeCertificateAttempt();
            if (!candidate) throw new Error('Expected selected trial');
            const clock = afterRepair === 'expired' ? vi.spyOn(Date, 'now').mockReturnValue(invite.expiresAtMs) : undefined;
            try {
                await act(async () => { await repair.retryWithCertificate(candidate); });
            } finally {
                clock?.mockRestore();
            }
            expect(writes).toEqual([]);
            if (afterRepair === 'expired') {
                expect(screen.findByTestId('restore-enrollment-scan-new')).not.toBeNull();
                expect(screen.findByTestId('restore-enrollment-approve')).toBeNull();
                return;
            }
            expect(savedCertificate.replaced).toBe(true);
            expect(screen.findByTestId('restore-enrollment-approve')).not.toBeNull();
            expect(screen.findByTestId('restore-enrollment-cancel')).not.toBeNull();
            await screen.pressByTestIdAsync(`restore-enrollment-${afterRepair}`);
            await vi.waitFor(() => expect(writes).toEqual([
                { path: '/v1/auth/pairing/start', body: expect.objectContaining({ pairId: invite.pairId }) },
                afterRepair === 'approve'
                    ? { path: '/v1/auth/account/response', body: expect.objectContaining({ pairId: invite.pairId }) }
                    : { path: '/v1/auth/pairing/consume', body: { pairId: invite.pairId, intent: 'reject' } },
            ]));
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { refusedAt: 'request', next: 'complete' },
        { refusedAt: 'wait', next: 'complete' },
        { refusedAt: 'wait', next: 'expired' },
        { refusedAt: 'wait', next: 'changed' },
    ] as const)('handles a certificate refusal at $refusedAt when the invitation then is $next', async ({ refusedAt, next }) => {
        const address = 'https://late-certificate-restore.example.test:8443';
        const protectedLoopback = 'http://127.0.0.1:49189';
        savedCertificate.address = address;
        const homeDescriptor = {
            v: 1, homeServerIdentityId: 'srv_late_certificate', canonicalServerUrl: address, revision: 1,
            endpoints: [{ kind: 'https', url: address }],
        } satisfies HomeQrInviteV2['home'];
        const invite = {
            v: 2, intent: 'home_device', direction: 'trusted_home_displays', pairId: 'pair_first',
            home: homeDescriptor, qrSecretBase64Url: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
            issuedAtMs: Date.now() - 1_000, expiresAtMs: Date.now() + 60_000,
        } satisfies HomeQrInviteV2;
        const changedInvite = { ...invite, pairId: 'pair_changed' };
        const requests: string[] = [];
        let refusals = 0;
        const boundPairs: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/features') {
                return Response.json({
                    ...createBoundQrV2Features({
                        capabilities: { serverIdentity: { serverIdentityId: url.origin === protectedLoopback
                            ? homeDescriptor.homeServerIdentityId : 'srv_retained' } },
                    }),
                    ...(url.origin === protectedLoopback ? { homeConnectionDescriptor: homeDescriptor } : {}),
                });
            }
            if (url.origin !== protectedLoopback) return new Response(null, { status: 404 });
            if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return Response.json({});
            const body = JSON.parse(String(init?.body)) as { pairId?: string; publicKey: string };
            if (url.pathname === '/v1/auth/pairing/request') {
                const pairId = body.pairId!;
                requests.push(pairId);
                if (!savedCertificate.replaced && refusedAt === 'request') {
                    refusals += 1;
                    return new Response(null, { status: 502, headers: {
                        'x-happier-home-client-certificate-failure': 'client_certificate_rejected',
                    } });
                }
                if (pairId === changedInvite.pairId || boundPairs.includes(pairId)) return Response.json({ error: 'already_requested' }, { status: 409 });
                boundPairs.push(pairId);
                return Response.json({ state: 'requested' });
            }
            if (url.pathname === '/v2/auth/account/request') {
                if (!savedCertificate.replaced && body.pairId && refusedAt === 'wait') {
                    refusals += 1;
                    return new Response(null, { status: 502, headers: {
                        'x-happier-home-client-certificate-failure': 'client_certificate_rejected',
                    } });
                }
                if (!body.pairId) return Response.json({});
                if (next === 'expired') return new Response(null, { status: 410 });
                return Response.json(await makeAuthorizedHomeQrResponseForTests(invite, body.publicKey, 'late-qr-fixture-token'));
            }
            return new Response(null, { status: 404 });
        });
        const home = await upsertAndActivateServer({ serverUrl: 'https://retained-before-late-refusal.example.test', source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const captureRepair = vi.fn((_repair: HomeQrCertificateRepair) => null);
        const onCredentials = vi.fn(async () => {});
        const view = (code: HomeQrInviteV2) => <InjectedAuthProvider credentials={null}>
            <RestoreScanComputerQrView entryIntent="add_home" initialPairingLink={buildHomeQrInviteDeepLink({ invite: code })}
                expectedHomeServerIdentityId={homeDescriptor.homeServerIdentityId} onCredentials={onCredentials} renderCertificateRepair={captureRepair} />
        </InjectedAuthProvider>;
        const screen = await renderScreen(view(invite));
        try {
            await vi.waitFor(() => expect(refusals).toBeGreaterThan(0));
            await vi.waitFor(() => expect(captureRepair).toHaveBeenCalledWith(expect.objectContaining({
                address, failure: expect.objectContaining({ code: 'client_certificate_rejected' }),
            })));
            expect(refusals).toBe(1);
            expect(onCredentials).not.toHaveBeenCalled();
            const repair = captureRepair.mock.lastCall?.[0];
            if (!repair) throw new Error('Expected retained certificate repair');
            if (next === 'changed') {
                await screen.update(view(changedInvite));
                await vi.waitFor(() => expect(screen.findByTestId('restore-enrollment-scan-new')).not.toBeNull());
                expect(screen.getTextContent()).toContain('connect.pairingAlreadyRequestedBody');
            }
            const selection = createHomeClientCertificateSelection({
                origin: address, native: certificateNative, nextAttemptId: () => 'late-qr-trial', mode: 'connect',
            });
            expect(await selection.choose()).toBe('selected');
            const candidate = selection.takeCertificateAttempt();
            if (!candidate) throw new Error('Expected selected trial');
            await act(async () => { await repair.retryWithCertificate(candidate); });
            if (next === 'complete') {
                await vi.waitFor(() => expect(onCredentials).toHaveBeenCalledWith({
                    homeServerIdentityId: homeDescriptor.homeServerIdentityId, credentials: { token: 'late-qr-fixture-token' },
                }));
                expect(onCredentials).toHaveBeenCalledTimes(1);
            } else {
                expect(screen.findByTestId('restore-enrollment-scan-new')).not.toBeNull();
                expect(onCredentials).not.toHaveBeenCalled();
            }
            expect(boundPairs).toEqual([invite.pairId]);
            expect(requests).toEqual([
                invite.pairId,
                ...(refusedAt === 'request' ? [invite.pairId] : []),
                ...(next === 'changed' ? [changedInvite.pairId] : []),
            ]);
        } finally {
            await screen.unmount();
        }
    });

    it('asks for a new code when the pairing session already has a requested device', async () => {
        const targetUrl = 'https://stack.example.test';
        const invite = {
            v: 2, intent: 'home_device', direction: 'trusted_home_displays', pairId: 'pair_123',
            home: { v: 1, homeServerIdentityId: 'srv_test', canonicalServerUrl: targetUrl, revision: 1,
                endpoints: [{ kind: 'https', url: targetUrl }] },
            qrSecretBase64Url: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
            issuedAtMs: Date.now() - 1_000, expiresAtMs: Date.now() + 60_000,
        } satisfies HomeQrInviteV2;
        const pairingRequests: Array<{ origin: string; init?: RequestInit }> = [];
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/features') {
                const isTarget = url.origin === targetUrl;
                return Response.json(createBoundQrV2Features({
                    capabilities: { serverIdentity: { serverIdentityId: isTarget ? 'srv_test' : 'srv_retained' },
                        server: { canonicalServerUrl: url.origin } },
                    ...(isTarget ? { homeConnectionDescriptor: invite.home } : {}),
                }));
            }
            if (url.origin === targetUrl && url.pathname === '/v2/auth/account/request') return Response.json({});
            if (url.origin === targetUrl && url.pathname === '/v1/auth/pairing/request') {
                pairingRequests.push({ origin: url.origin, init });
                return Response.json({ error: 'already_requested' }, { status: 409 });
            }
            return new Response('{}', { status: 404 });
        });
        const home = await upsertAndActivateServer({ serverUrl: 'https://retained-restore.example.test', source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const focusBefore = getActiveServerSnapshot();
        modalAlertAsyncSpy.mockClear();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <RestoreScanComputerQrView entryIntent="add_home" initialPairingLink={buildHomeQrInviteDeepLink({ invite })} />
        </InjectedAuthProvider>);

        await vi.waitFor(() => expect(screen.findByTestId('restore-enrollment-scan-new')).not.toBeNull());
        expect(screen.getTextContent()).toContain('connect.pairingAlreadyRequestedBody');
        expect(modalAlertAsyncSpy).not.toHaveBeenCalled();
        expect(pairingRequests).toHaveLength(1);
        expect(pairingRequests[0]?.origin).toBe(targetUrl);
        expect(new Headers(pairingRequests[0]?.init?.headers).has('Authorization')).toBe(false);
        expect(JSON.parse(String(pairingRequests[0]?.init?.body))).toMatchObject({
            pairId: invite.pairId, homeServerIdentityId: invite.home.homeServerIdentityId,
            expiresAtMs: invite.expiresAtMs, publicKey: expect.any(String), bindingProof: expect.any(String),
        });
        expect(getActiveServerSnapshot()).toEqual(focusBefore);
        expect(listServerProfiles().some(profile => profile.serverUrl === targetUrl)).toBe(false);
    });

    it('routes the embedded “Show QR instead” footer action to the owner callback', async () => {
        const features = createBoundQrV2Features();
        setRuntimeFetch(async (input) => new URL(String(input)).pathname === '/v1/features'
            ? Response.json(features) : new Response('{}', { status: 404 }));
        const home = await upsertAndActivateServer({ serverUrl: 'https://embedded-restore.example.test', source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const onShowQrInstead = vi.fn();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <RestoreScanComputerQrView entryIntent="add_home" embedded onShowQrInstead={onShowQrInstead} />
        </InjectedAuthProvider>);
        await screen.pressByTestIdAsync('restore-show-qr-instead');
        expect(onShowQrInstead).toHaveBeenCalledOnce();
    });

    it('recognizes the retired V1 link only to show safe Home-QR recovery guidance', async () => {
        const features = createBoundQrV2Features();
        const requests: string[] = [];
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            requests.push(url.href);
            return url.pathname === '/v1/features' ? Response.json(features) : new Response('{}', { status: 404 });
        });
        const home = await upsertAndActivateServer({ serverUrl: 'https://retained-legacy-restore.example.test', source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const focusBefore = getActiveServerSnapshot();
        const profilesBefore = listServerProfiles();
        requests.length = 0;
        modalAlertAsyncSpy.mockClear();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <RestoreScanComputerQrView entryIntent="add_home"
                initialPairingLink="happier:///pair?v=1&pairId=p&secret=s&server=http%3A%2F%2Flocalhost%3A53288" />
        </InjectedAuthProvider>);

        await vi.waitFor(() => expect(screen.getTextContent()).toContain('connect.legacyPairingUpdateRequiredBody'));
        expect(screen.findByTestId('restore-enrollment-scan-new')).not.toBeNull();
        expect(modalAlertAsyncSpy).not.toHaveBeenCalled();
        expect(getActiveServerSnapshot()).toEqual(focusBefore);
        expect(listServerProfiles()).toEqual(profilesBefore);
        expect(requests.some(url => new URL(url).origin === 'http://localhost:53288')).toBe(false);
        expect(requests.some(url => /\/auth\//.test(new URL(url).pathname))).toBe(false);
    });
});

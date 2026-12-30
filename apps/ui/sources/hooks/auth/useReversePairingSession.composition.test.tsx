import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
    deriveHomeQrRendezvousVerifierV2,
} from '@happier-dev/protocol/crypto/qrProvisioningV2';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { renderHook } from '@/dev/testkit';
import type { ServerFetchOptions } from '@/sync/http/client';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { makeAuthorizedHomeQrResponseForTests } from '@/auth/flows/homeQrTokenResponse.testkit';

installTokenStorageWebPlatformMocks();

const boundary = vi.hoisted(() => ({
    createRequest: vi.fn(),
    fetch: vi.fn(),
    probe: vi.fn(),
}));

vi.mock('@/sync/http/client', () => ({
    createServerFetchAtEndpoint: (input: unknown) => {
        boundary.createRequest(input);
        return async <T,>(path: string, init?: RequestInit, options?: ServerFetchOptions,
            consumeResponse?: (response: Response) => Promise<T>) => {
            const response: Response = await boundary.fetch(path, init, options);
            return consumeResponse ? await consumeResponse(response) : response;
        };
    },
    serverFetch: vi.fn(() => {
        throw new Error('Focused Home request must not be used by QR enrollment');
    }),
}));

vi.mock('@/sync/api/capabilities/serverFeaturesClient', () => ({
    probeServerFeaturesAtUrl: (...args: unknown[]) => boundary.probe(...args),
}));

vi.mock('@/track', () => ({ trackAuthEnrollmentTransientRetry: vi.fn() }));

function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

describe('requester-displayed Home QR role composition', () => {
    const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
    let restoreLocalStorage: (() => void) | null = null;

    afterEach(() => {
        restoreLocalStorage?.();
        restoreLocalStorage = null;
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.resetModules();
        boundary.createRequest.mockReset();
        boundary.fetch.mockReset();
        boundary.probe.mockReset();
    });

    it.each([
        { materialKind: 'tokenOnly', refusedAt: null },
        { materialKind: 'dataKey', refusedAt: null },
        { materialKind: 'tokenOnly', refusedAt: 'desktop_notification' },
        { materialKind: 'tokenOnly', refusedAt: 'register' },
        { materialKind: 'tokenOnly', refusedAt: 'scanner_row' },
        { materialKind: 'tokenOnly', refusedAt: 'wait' },
        { materialKind: 'tokenOnly', refusedAt: 'cancel' },
        { materialKind: 'tokenOnly', refusedAt: 'expire' },
        { materialKind: 'tokenOnly', refusedAt: 'network_wait' },
        { materialKind: 'tokenOnly', refusedAt: 'server_trust_wait' },
    ] as const)(
        'completes $materialKind requester QR with a boundary refusal at $refusedAt',
        async ({ materialKind, refusedAt }) => {
        vi.useFakeTimers({ now: new Date('2026-09-06T12:00:00.000Z') });
        vi.spyOn(Math, 'random').mockReturnValue(0);
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `reverse_qr_composition_${Date.now()}`;
        restoreLocalStorage = installLocalStorageMock().restore;

        const vault = createDesktopSecureStorageBoundary();
        const nativeInvoke = vi.fn(async (command: string, args?: Readonly<Record<string, unknown>>) => {
            if (command === 'desktop_app_windows_auth_changed') throw new Error('desktop notification unavailable');
            return await vault.invoke(command, args);
        });
        if (refusedAt === 'desktop_notification') {
            vi.stubGlobal('__TAURI_INTERNALS__', { invoke: nativeInvoke, metadata: { currentWindow: { label: 'main' } } });
        }

        const profiles = await import('@/sync/domains/server/serverProfiles');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
        const { pairingStart, pairingStatus } = await import('@/sync/api/account/apiPairingAuth');
        const { useReversePairingSession } = await import('./useReversePairingSession');
        const { HomeClientCertificateTransportError } = await import('@/sync/runtime/homeClientCertificates/types');

        const homeA = await profiles.upsertServerProfile({ serverUrl: 'https://home-a.test', source: 'manual' });
        await profiles.setActiveServerId(homeA.id);
        const descriptor = {
            v: 1 as const,
            homeServerIdentityId: 'srv_home_b',
            canonicalServerUrl: 'https://home-b.test',
            revision: 4,
            endpoints: [{ kind: 'https' as const, url: 'https://home-b.test' }],
        };
        const homeB = await profiles.adoptHomeProfile({
            descriptor,
            source: 'qr',
            descriptorAuthority: 'current_connection_observation',
        });
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, {
            serverId: descriptor.homeServerIdentityId,
        })).toBeNull();

        if (refusedAt === 'desktop_notification') {
            await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl,
                { serverId: descriptor.homeServerIdentityId }, { token: createAccountTokenForTests('incumbent') });
        }

        boundary.probe.mockResolvedValue({
            status: 'ready',
            serverIdentityId: descriptor.homeServerIdentityId,
            features: FeaturesResponseSchema.parse({
                features: {
                    auth: { pairing: { boundQrV2: { enabled: true } } },
                },
                capabilities: {},
            }),
        });

        let pairingRow: {
            pairId: string;
            expiresAtMs: number;
            request: Record<string, unknown> | null;
        } | null = null;
        let authorizedResponse: Record<string, unknown> | null = null;
        let authorizationReadAtMs = 0;
        let registerCount = 0;
        let repaired = false;
        let refusedPolls = 0;
        boundary.fetch.mockImplementation(async (path: string, init?: RequestInit, options?: { includeAuth?: boolean }) => {
            const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
            if (path === '/v2/auth/account/request' && !('pairId' in body)) {
                registerCount += 1;
                if (refusedAt === 'register' && !repaired) throw new HomeClientCertificateTransportError('client_certificate_rejected');
                return json(200, { state: 'requested' });
            }
            if (path === '/v1/auth/pairing/start') {
                expect(options?.includeAuth).toBe(true);
                expect(body.direction).toBe('requester_displays');
                pairingRow = {
                    pairId: String(body.pairId),
                    expiresAtMs: Number(body.expiresAtMs),
                    request: null,
                };
                return json(200, {
                    pairId: pairingRow.pairId,
                    expiresAt: new Date(pairingRow.expiresAtMs).toISOString(),
                });
            }
            if (path === '/v1/auth/pairing/request') {
                expect(options?.includeAuth).toBe(false);
                if (refusedAt === 'scanner_row' && pairingRow && !repaired) {
                    refusedPolls += 1;
                    throw new HomeClientCertificateTransportError('client_certificate_rejected');
                }
                if (!pairingRow || pairingRow.pairId !== body.pairId || pairingRow.expiresAtMs <= Date.now()) {
                    return json(404, { error: 'not_found' });
                }
                pairingRow.request = body;
                return json(200, { state: 'requested' });
            }
            if (path.startsWith('/v1/auth/pairing/status?')) {
                expect(options?.includeAuth).toBe(true);
                if (!pairingRow) return json(404, { error: 'not_found' });
                if (!pairingRow.request) {
                    return json(200, {
                        state: 'pending',
                        pairId: pairingRow.pairId,
                        expiresAt: new Date(pairingRow.expiresAtMs).toISOString(),
                    });
                }
                return json(200, {
                    state: 'requested',
                    pairId: pairingRow.pairId,
                    expiresAt: new Date(pairingRow.expiresAtMs).toISOString(),
                    requestedPublicKey: pairingRow.request.publicKey,
                    requestedDeviceLabel: null,
                    bindingProof: pairingRow.request.bindingProof,
                    homeServerIdentityId: pairingRow.request.homeServerIdentityId,
                });
            }
            if (path === '/v2/auth/account/request' && 'pairId' in body) {
                if ((refusedAt === 'wait' || refusedAt === 'cancel' || refusedAt === 'expire') && !repaired) {
                    refusedPolls += 1;
                    throw new HomeClientCertificateTransportError('client_certificate_expired');
                }
                if (refusedAt === 'network_wait' && refusedPolls === 0) {
                    refusedPolls += 1;
                    throw new TypeError('Network request failed');
                }
                if (refusedAt === 'server_trust_wait' && refusedPolls === 0) {
                    refusedPolls += 1;
                    throw new HomeClientCertificateTransportError('server_certificate_untrusted');
                }
                if (authorizedResponse) authorizationReadAtMs = Date.now();
                return json(200, authorizedResponse ?? { state: 'requested' });
            }
            throw new Error(`Unexpected QR boundary request: ${path}`);
        });

        const hook = await renderHook(() => useReversePairingSession({
            enabled: true,
            targetProfileId: homeB.id,
        }));
        if (refusedAt === 'register') {
            await vi.waitFor(() => expect(hook.getCurrent().presentation).toMatchObject({
                phase: 'target_failure', certificateFailure: { code: 'client_certificate_rejected' },
            }));
            repaired = true;
            await act(async () => { void hook.getCurrent().start(); });
        }
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('ready'));
        expect(pairingRow).toBeNull();
        expect(hook.getCurrent().canCancel).toBe(true);
        expect(profiles.getActiveServerSnapshot().serverId).toBe(homeA.id);

        const scannerTransport = await resolveHomeEnrollmentTransport(descriptor);
        if (!scannerTransport.ok) throw new Error('Expected HTTPS enrollment transport');
        const scannerTarget = { ...scannerTransport.transport, serverId: homeB.id };

        async function scanReadyCode() {
            const ready = hook.getCurrent().presentation;
            if (ready.phase !== 'ready') throw new Error('Expected requester invite');
            const qrSecret = decodeBase64(ready.invite.qrSecretBase64Url, 'base64url');
            await expect(pairingStart({
                direction: 'requester_displays',
                pairId: ready.invite.pairId,
                expiresAtMs: ready.invite.expiresAtMs,
                secretHash: encodeBase64(deriveHomeQrRendezvousVerifierV2(qrSecret), 'base64url'),
            }, scannerTarget)).resolves.toEqual({
                ok: true,
                data: {
                    pairId: ready.invite.pairId,
                    expiresAt: new Date(ready.invite.expiresAtMs).toISOString(),
                },
            });

            await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
            if (refusedAt === 'scanner_row') {
                await vi.waitFor(() => expect(hook.getCurrent().presentation).toMatchObject({
                    phase: 'target_failure', certificateFailure: { code: 'client_certificate_rejected' },
                }));
                expect(refusedPolls).toBe(1);
                repaired = true;
                await act(async () => { void hook.getCurrent().start(); });
                await vi.waitFor(() => expect(hook.getCurrent().presentation).toMatchObject({
                    phase: 'ready', invite: { pairId: ready.invite.pairId },
                }));
            }
            await vi.waitFor(() => expect(pairingRow?.request).not.toBeNull());
            return ready;
        }

        const ready = await scanReadyCode();
        if (refusedAt === 'wait' || refusedAt === 'cancel' || refusedAt === 'expire') {
            await vi.waitFor(() => expect(hook.getCurrent().presentation).toMatchObject({
                phase: 'target_failure', certificateFailure: { code: 'client_certificate_expired' },
            }));
            expect(refusedPolls).toBe(1);
            if (refusedAt === 'cancel') {
                expect(hook.getCurrent().canCancel).toBe(true);
                await act(async () => { await hook.getCurrent().cancel(); });
            }
            if (refusedAt === 'cancel' || refusedAt === 'expire') {
                await act(async () => {
                    await vi.advanceTimersByTimeAsync(ready.invite.expiresAtMs - Date.now());
                });
                if (refusedAt === 'cancel') {
                    expect(hook.getCurrent().presentation.phase).toBe('cancelled');
                    expect(registerCount).toBe(1);
                } else {
                    await vi.waitFor(() => {
                        const renewed = hook.getCurrent().presentation;
                        expect(renewed.phase).toBe('ready');
                        if (renewed.phase !== 'ready') throw new Error('Expected a renewed invitation');
                        expect(renewed.invite.pairId).not.toBe(ready.invite.pairId);
                        expect(renewed.invite.issuedAtMs).toBeGreaterThanOrEqual(ready.invite.expiresAtMs);
                    });
                    expect(registerCount).toBe(2);
                }
                expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, {
                    serverId: descriptor.homeServerIdentityId,
                })).toBeNull();
                await hook.unmount();
                await scannerTarget.close();
                return;
            }
            repaired = true;
            await act(async () => { void hook.getCurrent().start(); });
            await vi.waitFor(() => expect(hook.getCurrent().presentation).toMatchObject({
                phase: 'ready', invite: ready.invite,
            }));
        }
        expect(hook.getCurrent().presentation.phase).toBe('ready');
        expect(hook.getCurrent().canCancel).toBe(true);

        const scannerStatus = await pairingStatus({ pairId: ready.invite.pairId }, scannerTarget);
        expect(scannerStatus).toMatchObject({
            ok: true,
            data: {
                state: 'requested',
                pairId: ready.invite.pairId,
                homeServerIdentityId: descriptor.homeServerIdentityId,
            },
        });

        if (ready.invite.direction !== 'requester_displays' || scannerStatus.ok === false || scannerStatus.data.state !== 'requested') {
            throw new Error('Expected the Home-admitted requester key');
        }
        const token = refusedAt === 'desktop_notification' ? createAccountTokenForTests('new-home-account')
            : materialKind === 'tokenOnly' ? 'home-b-token' : 'home-b-data-key-token';
        const dataKey = new Uint8Array(Array.from({ length: 32 }, (_, index) => index + 1));
        authorizedResponse = await makeAuthorizedHomeQrResponseForTests(
            ready.invite,
            scannerStatus.data.requestedPublicKey,
            token,
            materialKind === 'tokenOnly'
                ? { type: 'tokenOnly' }
                : { type: 'dataKey', key: dataKey, contentRoot: new Uint8Array(32).fill(91) },
        );

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        await vi.waitFor(() => expect(hook.getCurrent().presentation).toMatchObject({ phase: 'succeeded', profileId: homeB.id }));
        if (refusedAt === 'desktop_notification') {
            expect(nativeInvoke.mock.calls.filter(([command]) => command === 'desktop_app_windows_auth_changed')).toHaveLength(1);
        }
        expect(registerCount).toBe(refusedAt === 'register' ? 2 : 1);
        if (refusedAt === 'server_trust_wait' || refusedAt === 'network_wait') expect(refusedPolls).toBe(1);

        expect(hook.getCurrent().canCancel).toBe(false);
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, {
            serverId: descriptor.homeServerIdentityId,
        })).toEqual(materialKind === 'tokenOnly'
            ? { token }
            : {
                token,
                encryptionOffAtMs: authorizationReadAtMs,
                encryption: {
                    machineKey: encodeBase64(dataKey),
                    contentRoot: encodeBase64(new Uint8Array(32).fill(91)),
                    publicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(dataKey).publicKey),
                },
            });
        expect(profiles.getActiveServerSnapshot().serverId).toBe(homeA.id);
        expect(boundary.createRequest).not.toHaveBeenCalledWith(expect.objectContaining({
            endpointUrl: 'https://home-a.test',
        }));

        await hook.unmount();
        await scannerTarget.close();
        },
    );
});

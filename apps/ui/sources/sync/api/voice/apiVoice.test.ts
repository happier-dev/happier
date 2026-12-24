import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { completeHappierVoiceSession, fetchHappierVoiceBalance, fetchHappierVoiceToken, type VoiceTokenResponse } from './apiVoice';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetServerProfilesRuntimeForTests } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storageStore';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { resetRuntimeFetch, setRuntimeFetch, type RuntimeFetch } from '@/utils/system/runtimeFetch';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createBundledHostedConversationService } from '@/voice/registry/bundledConversationRuntimeHost';
import { classifyVoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';

const credentials = { token: 'test' } satisfies AuthCredentials;
const fetchSpy = vi.fn<RuntimeFetch>();
let credentialWrite: Awaited<ReturnType<typeof TokenStorage.setCredentialsForServerUrlWithRollback>> = null;

describe('apiVoice', () => {
    beforeEach(async () => {
        resetServerProfilesRuntimeForTests();
        fetchSpy.mockReset();
        // Substitute only network I/O; real Home selection and HTTP admission remain active.
        setRuntimeFetch(fetchSpy);
        const home = await upsertAndActivateServer({ serverUrl: 'https://api.example.test', scope: 'device' });
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: home.id, serverUrl: home.serverUrl });
        credentialWrite = await TokenStorage.setCredentialsForServerUrlWithRollback(home.serverUrl, { serverId: home.id }, credentials);
        expect(credentialWrite).not.toBeNull();
    });
    afterEach(async () => {
        await credentialWrite?.rollback();
        credentialWrite = null;
        resetRuntimeFetch();
        resetServerProfilesRuntimeForTests();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    describe('fetchHappierVoiceToken', () => {
        it('returns allowed token payload when response is valid', async () => {
            const payload = {
                allowed: true,
                token: 'voice_token',
                leaseId: 'lease-1',
                bindingNonce: 'nonce-1',
                expiresAtMs: Date.now() + 60_000,
            } satisfies VoiceTokenResponse;
            fetchSpy.mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));

            const res = await fetchHappierVoiceToken(credentials, { sessionId: 'session-1' });
            expect(res).toEqual(payload);
            const [url, init] = fetchSpy.mock.calls[0]!;
            expect(String(url)).toBe('https://api.example.test/v1/voice/token');
            expect(init?.method).toBe('POST');
            const headers = new Headers(init?.headers);
            expect(headers.get('Authorization')).toBe('Bearer test');
            expect(headers.get('Content-Type')).toBe('application/json');
            expect(JSON.parse(String(init?.body))).toEqual({ sessionId: 'session-1' });
        });

        it('omits sessionId from request body when not provided', async () => {
            const payload = {
                allowed: true,
                token: 'voice_token',
                leaseId: 'lease-1',
                bindingNonce: 'nonce-1',
                expiresAtMs: Date.now() + 60_000,
            } satisfies VoiceTokenResponse;
            fetchSpy.mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));

            const res = await fetchHappierVoiceToken(credentials, {});
            expect(res).toEqual(payload);
            const [url, init] = fetchSpy.mock.calls[0]!;
            expect(String(url)).toBe('https://api.example.test/v1/voice/token');
            expect(init?.method).toBe('POST');
            const headers = new Headers(init?.headers);
            expect(headers.get('Authorization')).toBe('Bearer test');
            expect(headers.get('Content-Type')).toBe('application/json');
            expect(JSON.parse(String(init?.body))).toEqual({});
        });

        it('returns denied/upstream_error for 503 responses with invalid payloads', async () => {
            fetchSpy.mockResolvedValue(new Response(JSON.stringify({ malformed: true }), { status: 503 }));

            const res = await fetchHappierVoiceToken(credentials, { sessionId: 'session-1' });
            expect(res).toEqual({ allowed: false, reason: 'upstream_error' });
        });

        it('says that there were too many requests when the Home turns this one away', async () => {
            fetchSpy.mockResolvedValue(new Response(JSON.stringify({ statusCode: 429, error: 'Too Many Requests', message: 'Rate limit exceeded' }), { status: 429 }));

            expect(await fetchHappierVoiceToken(credentials, { sessionId: 'session-1' })).toEqual({ allowed: false, reason: 'rate_limited' });
        });

        it('throws on successful responses with invalid body shape', async () => {
            fetchSpy.mockResolvedValue(new Response(JSON.stringify({
                allowed: true,
                token: 'voice_token',
                leaseId: 'lease-1',
                expiresAtMs: Date.now() + 60_000,
            }), { status: 200 }));

            await expect(fetchHappierVoiceToken(credentials, { sessionId: 'session-1' })).rejects.toThrow(
                'Voice token request returned an invalid response',
            );
        });

        it.each([502, 504])('reports a Home that cannot be reached behind its proxy (%s)', async status => {
            fetchSpy.mockResolvedValue(new Response('<html></html>', { status }));

            const failure: unknown = await fetchHappierVoiceToken(credentials, {}).catch(error => error);
            expect(failure).toMatchObject({ code: 'server_unreachable' });
            // The Voice card names the Home from this reason.
            expect(classifyVoiceMachineError(failure)).toMatchObject({ kind: 'provider_error', reason: 'server_unreachable', recoveryAction: 'retry' });
        });

        it('reports a Home that never answers, and keeps the caller’s own cancel a cancel', async () => {
            fetchSpy.mockImplementation((_input, init) => new Promise((_resolve, reject) => {
                init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
            }));

            await expect(fetchHappierVoiceToken(credentials, { timeoutMs: 1 })).rejects.toMatchObject({ code: 'server_unreachable' });
            const cancelled = new AbortController();
            const request = fetchHappierVoiceToken(credentials, { signal: cancelled.signal });
            cancelled.abort();
            await expect(request).rejects.toMatchObject({ name: 'AbortError' });
        });

        it('throws on unexpected non-OK statuses', async () => {
            fetchSpy.mockResolvedValue(new Response(JSON.stringify({ error: 'internal' }), { status: 500 }));

            await expect(fetchHappierVoiceToken(credentials, { sessionId: 'session-1' })).rejects.toThrow(
                'Voice token request failed: 500',
            );
        });
    });

    it('reads the active Home balance without losing the low-balance status', async () => {
        const balance = { remainingSeconds: 30, monthlyIncludedSeconds: 300, packRemainingSeconds: 0,
            resetsAt: '2027-01-01T00:00:00.000Z', planId: null, canPurchaseTopUp: false, status: 'low' };
        fetchSpy.mockResolvedValue(new Response(JSON.stringify(balance)));
        await expect(fetchHappierVoiceBalance(credentials)).resolves.toEqual(balance);
        const [url, init] = fetchSpy.mock.calls[0]!;
        expect(String(url)).toBe('https://api.example.test/v1/voice/balance');
        expect(init?.method).toBe('GET');
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test');
    });

    describe('completeHappierVoiceSession', () => {
        it.each(['processing', 'transport'])('retries retained hosted lifecycle identity through HTTP after %s failure', async (failure) => {
            const previousHome = getAppliedActiveServerSnapshot();
            const previousHomeAvailable = isAppliedActiveServerRuntimeAvailable();
            const home = getActiveServerSnapshot();
            const storage = getStorage();
            const { settings, settingsScope, profileScope } = storage.getState();
            const scope = { serverId: home.serverId, accountId: 'voice-settlement-account' };
            publishAppliedActiveServerSnapshot(home);
            storage.setState({ settings: { ...settings, voice: acceptHostedVoiceProcessing(settings.voice) }, settingsScope: scope, profileScope: scope });
            onTestFinished(() => {
                storage.setState({ settings, settingsScope, profileScope });
                publishAppliedActiveServerSnapshot(previousHome, previousHomeAvailable);
            });
            let completionAttempts = 0;
            const completedBodies: unknown[] = [];
            fetchSpy.mockImplementation(async (input, init) => {
                const url = String(input);
                if (url.endsWith('/v1/voice/token')) {
                    return new Response(JSON.stringify({
                        allowed: true, token: 'provider-token', leaseId: 'lease-1', bindingNonce: 'nonce-1',
                        expiresAtMs: Date.now() + 12_000, deadlineCause: 'voice_balance_depleted',
                    }));
                }
                expect(url).toBe('https://api.example.test/v1/voice/session/complete');
                expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test');
                completedBodies.push(JSON.parse(String(init?.body)));
                if (++completionAttempts === 1) {
                    if (failure === 'transport') throw new TypeError('network unavailable');
                    return new Response(JSON.stringify({ ok: false, reason: 'upstream_error' }), { status: 503 });
                }
                return new Response(JSON.stringify({ ok: true, durationSeconds: 5 }));
            });
            const service = createBundledHostedConversationService({ signal: new AbortController().signal, isCurrent: () => true });
            await expect(service.start({ sessionId: 'session-1' })).resolves.toMatchObject({
                allowed: true, leaseId: 'lease-1', deadlineCause: 'voice_balance_depleted',
            });
            const identity = { providerConversationId: 'conversation-1' };
            await expect(service.complete(identity)).rejects.toThrow();
            await expect(service.complete({ providerConversationId: 'conversation-2' })).rejects.toMatchObject({
                code: 'hosted_conversation_identity_mismatch',
            });
            await service.complete(identity);
            await service.complete(identity);
            expect(completedBodies).toEqual([
                { leaseId: 'lease-1', ...identity },
                { leaseId: 'lease-1', ...identity },
            ]);
        });

        it('passes an AbortSignal to fetch', async () => {
            fetchSpy.mockResolvedValue(new Response(null, { status: 204 }));

            await completeHappierVoiceSession(credentials, {
                leaseId: 'lease-1',
                providerConversationId: 'conv-1',
            });
            const [url, init] = fetchSpy.mock.calls[0]!;
            expect(String(url)).toBe('https://api.example.test/v1/voice/session/complete');
            expect(init?.method).toBe('POST');
            const headers = new Headers(init?.headers);
            expect(headers.get('Authorization')).toBe('Bearer test');
            expect(headers.get('Content-Type')).toBe('application/json');
            expect(JSON.parse(String(init?.body))).toEqual({ leaseId: 'lease-1', providerConversationId: 'conv-1' });
            expect(init?.signal).toBeInstanceOf(AbortSignal);
        });

        it('throws when the server response is not ok without including response body text', async () => {
            fetchSpy.mockResolvedValue(new Response('upstream down', { status: 503 }));

            try {
                await completeHappierVoiceSession(credentials, {
                    leaseId: 'lease-1',
                    providerConversationId: 'conv-1',
                });
                throw new Error('expected rejection');
            } catch (error) {
                expect(error).toBeInstanceOf(Error);
                if (!(error instanceof Error)) throw error;
                expect(error.message).toBe('Voice session complete failed (503)');
                expect(error.message).not.toContain('upstream down');
            }
        });

        it('throws without suffix when response.text() itself fails', async () => {
            // A failed response-body stream is a genuine fetch boundary failure.
            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.error(new Error('cannot read body'));
                },
            });
            fetchSpy.mockResolvedValue(new Response(body, { status: 500 }));

            await expect(
                completeHappierVoiceSession(credentials, {
                    leaseId: 'lease-1',
                    providerConversationId: 'conv-1',
                }),
            ).rejects.toThrow('Voice session complete failed (500)');
        });

        it('aborts when completion request exceeds timeout', async () => {
            vi.useFakeTimers();

            fetchSpy.mockImplementation((_input, init) => new Promise<Response>((_resolve, reject) => {
                const signal = init?.signal;
                const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                if (signal?.aborted) {
                    abort();
                    return;
                }
                signal?.addEventListener('abort', abort, { once: true });
            }));

            const promise = completeHappierVoiceSession(
                credentials,
                {
                    leaseId: 'lease-1',
                    providerConversationId: 'conv-1',
                },
                { timeoutMs: 5 },
            );
            const rejection = expect(promise).rejects.toMatchObject({ name: 'AbortError' });
            await vi.advanceTimersByTimeAsync(5);
            await rejection;
            expect(fetchSpy.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
        });
    });
});

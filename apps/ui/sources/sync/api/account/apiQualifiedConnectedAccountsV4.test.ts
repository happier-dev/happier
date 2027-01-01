import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    parseQualifiedConnectedAccountV4StructuredQueryValue} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import {
    QualifiedConnectedAccountGroupRefSchema,
    QualifiedConnectedAccountServiceRefSchema,
} from '@happier-dev/protocol/connect/qualified-connected-account-projections';

const credentials: AuthCredentials = { token: 'token', secret: 'secret' };
const service = {
    pluginId: 'acme.connected-accounts-conformance',
    localId: 'vault',
} as const;
const groupRef = { service, groupId: 'primary' } as const;

beforeEach(async () => {
    vi.resetModules();
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://api.example.test', scope: 'device' });
});

function isServerReadinessProbe(pathname: string): boolean {
    return pathname === '/health' || pathname === '/v1/auth/ping';
}

function makeGroup(overrides: Record<string, unknown> = {}) {
    return {
        v: 1,
        ref: groupRef,
        displayName: 'Primary',
        policy: {
            v: 1,
            strategy: 'least_limited',
            autoSwitch: false,
            switchOn: {
                usageLimit: true,
                authExpired: true,
                accountChanged: true,
                refreshFailure: false,
            },
            cooldownMs: 30_000,
            honorProviderResetsAt: true,
            autoRestorePrimaryWhenReset: false,
            softSwitchRemainingPercent: 15,
            probeIfSnapshotOlderThanMs: 300_000,
            preTurnProbeMode: 'when_stale',
            preTurnProbeOrder: 'current_first_then_candidates',
            recoveryMode: 'switch_or_wait',
            resumePromptMode: 'standard',
        },
        activeConnectedAccountId: 'work',
        incarnation: 'qualified-group-row-primary',
        generation: 3,
        runtimeStateRevision: 7,
        state: {},
        createdAt: 1,
        updatedAt: 2,
        members: [{
            v: 1,
            connectedAccountId: 'work',
            priority: 100,
            enabled: true,
            state: {},
            createdAt: 1,
            updatedAt: 2,
        }],
        ...overrides,
    };
}

afterEach(async () => {
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
    await stopAllEndpointSupervisorsForTests();
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe('apiQualifiedConnectedAccountsV4', () => {
    it.each(['late-success', 'late-not-found'] as const)('a retired read leaves the current validator and flight intact (%s)', async (result) => {
        const { forgetQualifiedConnectedAccountReads, listQualifiedConnectedAccountsV4 } = await import('./apiQualifiedConnectedAccountsV4');
        const retired = createDeferred<Response>();
        const replacement = createDeferred<Response>();
        const current = { service, accounts: [] };
        const validators: Array<string | null> = [];
        const request = async (_path: string, init?: RequestInit) => {
            validators.push(new Headers(init?.headers).get('if-none-match'));
            if (validators.length === 1) return retired.promise;
            if (validators.length === 2) return replacement.promise;
            return validators.at(-1) === '"new"'
                ? new Response(null, { status: 304 })
                : Response.json(current);
        };
        const read = () => listQualifiedConnectedAccountsV4(credentials, { service, request, retry: 'none' });
        const old = read().then(value => ({ value }), error => ({ error }));
        forgetQualifiedConnectedAccountReads(credentials);
        const fresh = read();
        if (result === 'late-success') {
            replacement.resolve(Response.json(current, { headers: { etag: '"new"' } }));
            await expect(fresh).resolves.toEqual(current);
            retired.resolve(Response.json(current, { headers: { etag: '"old"' } }));
            expect(await old).toEqual({ value: current });
            await expect(read()).resolves.toEqual(current);
            expect(validators).toEqual([null, null, '"new"']);
        } else {
            retired.resolve(Response.json({ error: 'not_found' }, { status: 404 }));
            expect(await old).toMatchObject({ error: { code: 'not_found' } });
            const joined = read();
            replacement.resolve(Response.json(current, { headers: { etag: '"new"' } }));
            await expect(Promise.all([fresh, joined])).resolves.toEqual([current, current]);
            expect(validators).toEqual([null, null]);
        }
    });

    it('reads the qualified service inventory from a newer Home', async () => {
        const { listQualifiedConnectedAccountsV4 } = await import('./apiQualifiedConnectedAccountsV4');
        const request = async () => Response.json({ service, accounts: [], newerHomeField: true });
        await expect(listQualifiedConnectedAccountsV4(credentials, { service, request, retry: 'none' }))
            .resolves.toEqual({ service, accounts: [] });
    });

    it('lists the qualified service through its captured Home with cancellation and no Machine read', async () => {
        const api = await import('./apiQualifiedConnectedAccountsV4');
        const controller = new AbortController();
        const requests: string[] = [];
        const request = async (path: string, init?: RequestInit) => {
            const url = new URL(path, 'https://captured-home.test');
            requests.push(url.pathname);
            expect(init?.signal).toBe(controller.signal);
            expect(parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountServiceRefSchema,
                url.searchParams.get('service')!)).toEqual(service);
            expect(new Headers(init?.headers).get('X-Happier-Request-Purpose')).toBe('connected-accounts:persistence');
            return Response.json({ service, accounts: [] });
        };
        await expect(api.listQualifiedConnectedAccountsV4(credentials, { service, request, signal: controller.signal,
            requestPurpose: 'connected-accounts:persistence', retry: 'none' })).resolves.toEqual({ service, accounts: [] });
        expect(requests).toEqual(['/v4/connect/qualified/accounts']);
    });

    it('lists groups through the captured Home request instead of the active Home', async () => {
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            if (isServerReadinessProbe(new URL(String(input)).pathname)) return Response.json({ ok: true });
            return Response.json({ groups: [makeGroup()] });
        }));
        const params = { service, request: async () => Response.json({ groups: [] }) };
        const { listQualifiedConnectedAccountGroupsV4 } = await import('./apiQualifiedConnectedAccountsV4');
        await expect(listQualifiedConnectedAccountGroupsV4(credentials, params)).resolves.toEqual({ groups: [] });
    });

    it.each(['credential', 'configuration'] as const)('keeps a captured %s read on its cancellation and persistence purpose', async kind => {
        const { getQualifiedConnectedAccountCredentialV4, getQualifiedConnectedAccountConfigurationV4 } = await import('./apiQualifiedConnectedAccountsV4');
        const ref = { service, accountId: 'work' };
        const controller = new AbortController();
        let observedSignal: AbortSignal | null | undefined;
        let observedPurpose: string | null = null;
        const options = { signal: controller.signal, requestPurpose: 'connected-accounts:persistence' as const,
            request: async (_path: string, init?: RequestInit) => {
                observedSignal = init?.signal;
                observedPurpose = new Headers(init?.headers).get('X-Happier-Request-Purpose');
                const basis = { authenticationModeId: 'token', revisionSemantics: 'revisioned',
                    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'configuration' };
                return Response.json(kind === 'credential' ? { ...basis, ref, content: { t: 'plain', v: {} }, metadata: { scopes: [] } }
                    : { ...basis, target: { kind: 'account', ref }, configurationContent: { t: 'plain', v: {} } });
            } };
        await (kind === 'credential' ? getQualifiedConnectedAccountCredentialV4 : getQualifiedConnectedAccountConfigurationV4)(credentials, ref, options);
        expect(observedSignal).toBe(controller.signal);
        expect(observedPurpose).toBe('connected-accounts:persistence');
    });

    it('refuses unknown credential metadata before Account encryption migration', async () => {
        const { getQualifiedConnectedAccountCredentialV4 } = await import('./apiQualifiedConnectedAccountsV4');
        const ref = { service, accountId: 'work' };
        const credential = { ref, authenticationModeId: 'token', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'configuration',
            content: { t: 'plain', v: { token: 'fixture' } }, metadata: { scopes: [] } };
        const extended = { ...credential, metadata: { ...credential.metadata, issuerTenant: 'tenant-a' } };
        const request = async (_path: string, init?: RequestInit) =>
            new Headers(init?.headers).has('If-None-Match')
                ? new Response(null, { status: 304 })
                : Response.json(extended, { headers: { etag: '"credential"' } });
        const migration = { request, retry: 'none' as const, forEncryptionMigration: true as const };

        await expect(getQualifiedConnectedAccountCredentialV4(credentials, ref, { request })).resolves.toEqual(credential);
        await expect(getQualifiedConnectedAccountCredentialV4(credentials, ref, {
            ...migration, request: async () => Response.json(credential),
        })).resolves.toEqual(credential);
        await expect(getQualifiedConnectedAccountCredentialV4(credentials, ref, migration)).rejects.toMatchObject({
            kind: 'server', status: 200,
        });
    });

    it('settles an explicitly single credential read failure without scheduling hidden retries', async () => {
        const { getQualifiedConnectedAccountCredentialV4 } = await import('./apiQualifiedConnectedAccountsV4');
        vi.useFakeTimers();
        const controller = new AbortController();
        let requests = 0;
        let failure: unknown;
        try {
            const options = { signal: controller.signal, retry: 'none' as const, request: async () => {
                requests += 1;
                return Response.json({ error: 'server_unreachable' }, { status: 503 });
            } };
            void getQualifiedConnectedAccountCredentialV4(credentials, { service, accountId: 'work' }, options).catch(error => { failure = error; });
            await vi.advanceTimersByTimeAsync(0);
            expect(vi.getTimerCount()).toBe(0);
            expect(requests).toBe(1);
            expect(failure).toMatchObject({ code: 'server_unreachable' });
        } finally {
            controller.abort();
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it('preserves observed absence from the quota HTTP boundary as no snapshot', async () => {
        const ref = { service: { pluginId: 'happier.agent.muse', localId: 'muse-account' }, accountId: 'work' };
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const path = new URL(String(input)).pathname;
            if (isServerReadinessProbe(path)) return Response.json({ ok: true });
            expect(path).toBe('/v4/connect/qualified/quotas');
            return Response.json({ error: 'no_usage_observed' }, { status: 404 });
        }));
        const api = await import('./apiQualifiedConnectedAccountsV4');
        await expect(api.getQualifiedConnectedAccountQuotaV4(credentials, ref)).resolves.toBeNull();
    });

    it('attributes credential, configuration and quota reads with existing diagnostic purposes', async () => {
        const ref = { service, accountId: 'work' };
        const credential = { ref, authenticationModeId: 'token', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'configuration',
            content: { t: 'plain', v: { token: 'fixture' } }, metadata: { scopes: [] } };
        const purposes: Array<string | null> = [];
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            if (isServerReadinessProbe(path)) return Response.json({ ok: true });
            purposes.push(new Headers(init?.headers).get('X-Happier-Request-Purpose'));
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
            return path.endsWith('/credential') ? Response.json(credential)
                : path.endsWith('/configuration') ? Response.json({ target: { kind: 'account', ref },
                    authenticationModeId: 'token', revisionSemantics: 'revisioned',
                    credentialRevision: credential.credentialRevision, configurationRevision: 'configuration',
                    configurationContent: { t: 'plain', v: { region: 'eu' } } })
                : Response.json({ error: 'connect_quotas_not_found' }, { status: 404 });
        }));
        const { getQualifiedConnectedAccountCredentialV4, getQualifiedConnectedAccountConfigurationV4,
            getQualifiedConnectedAccountQuotaV4 } = await import('./apiQualifiedConnectedAccountsV4');
        await getQualifiedConnectedAccountCredentialV4(credentials, ref);
        await getQualifiedConnectedAccountConfigurationV4(credentials, ref);
        await expect(getQualifiedConnectedAccountQuotaV4(credentials, ref)).resolves.toBeNull();
        expect(purposes).toEqual(['connected-accounts:qualification', 'connected-accounts:qualification',
            'connected-accounts:quota-qualification']);
    });

    it('deletes a pool and removes its member without declaring an empty JSON body', async () => {
        // Fastify's JSON parser rejects a bodyless DELETE with JSON content-type
        // before the qualified mutation handler can inspect its query parameters.
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input));
            if (isServerReadinessProbe(url.pathname)) {
                return Response.json({ ok: true });
            }
            const contentType = new Headers(init?.headers).get('content-type');
            if (init?.body === undefined && contentType === 'application/json') {
                return Response.json({
                        statusCode: 400,
                        code: 'FST_ERR_CTP_EMPTY_JSON_BODY',
                        error: 'Bad Request',
                }, { status: 400 });
            }
            expect(init?.method).toBe('DELETE');
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
            return Response.json(url.pathname.endsWith('/member')
                    ? { group: makeGroup({ members: [], activeConnectedAccountId: null, generation: 4 }) }
                    : { success: true });
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { deleteQualifiedConnectedAccountGroupV4, removeQualifiedConnectedAccountGroupMemberV4 } = await import('./apiQualifiedConnectedAccountsV4');
        const revision = {
            expectedGeneration: 3,
            expectedIncarnation: 'qualified-group-row-primary',
            expectedRuntimeStateRevision: 7,
        };
        await expect(removeQualifiedConnectedAccountGroupMemberV4(credentials, {
            group: groupRef,
            connectedAccountId: 'work',
            ...revision,
        })).resolves.toMatchObject({ group: { members: [], generation: 4 } });
        await expect(deleteQualifiedConnectedAccountGroupV4(credentials, {
            group: groupRef,
            ...revision,
            expectedGeneration: 4,
        })).resolves.toBe(true);
    });

    it.each([false, true])('lists groups without flattening identity or retaining retired policy fields (predecessor=%s)', async (predecessor) => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input));
            if (isServerReadinessProbe(url.pathname)) {
                return Response.json({ ok: true });
            }
            expect(url.pathname).toBe('/v4/connect/qualified/groups');
            expect(parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountServiceRefSchema,
                url.searchParams.get('service') ?? '',
            )).toEqual(service);
            const group = makeGroup();
            // cli-v0.2.17/current ../0.2 policy output; no legacy mutation is sent.
            return Response.json({ groups: [{ ...group, policy: predecessor
                ? { ...group.policy, maxSwitchesPerTurn: 1, maxSwitchesPerSessionHour: 3 }
                : group.policy }] });
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { listQualifiedConnectedAccountGroupsV4 } = await import('./apiQualifiedConnectedAccountsV4');
        const result = await listQualifiedConnectedAccountGroupsV4(credentials, { service });

        expect(result.groups[0]?.ref).toEqual(groupRef);
        expect(result.groups[0]?.policy).not.toHaveProperty('maxSwitchesPerTurn');
        expect(result.groups[0]?.policy).not.toHaveProperty('maxSwitchesPerSessionHour');
    });

    it('threads the current runtime-state revision through member and policy mutations', async () => {
        const observed: Array<{ path: string; method: string; body: unknown }> = [];
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input));
            if (isServerReadinessProbe(url.pathname)) {
                return Response.json({ ok: true });
            }
            observed.push({
                path: url.pathname,
                method: init?.method ?? 'GET',
                body: init?.body ? JSON.parse(String(init.body)) : null,
            });
            return Response.json({ group: makeGroup({ runtimeStateRevision: 8 }) });
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const {
            addQualifiedConnectedAccountGroupMemberV4,
            patchQualifiedConnectedAccountGroupV4,
        } = await import('./apiQualifiedConnectedAccountsV4');

        await addQualifiedConnectedAccountGroupMemberV4(credentials, {
            group: groupRef,
            connectedAccountId: 'backup',
            priority: 200,
            enabled: true,
            expectedGeneration: 3,
            expectedIncarnation: 'qualified-group-row-primary',
            expectedRuntimeStateRevision: 7,
        });
        await patchQualifiedConnectedAccountGroupV4(credentials, {
            service,
            groupId: 'primary',
            policy: { autoSwitch: true },
            expectedGeneration: 3,
            expectedIncarnation: 'qualified-group-row-primary',
            expectedRuntimeStateRevision: 7,
        });

        expect(observed).toEqual([
            {
                path: '/v4/connect/qualified/group/members',
                method: 'POST',
                body: {
                    group: groupRef,
                    connectedAccountId: 'backup',
                    priority: 200,
                    enabled: true,
                    expectedGeneration: 3,
                    expectedIncarnation: 'qualified-group-row-primary',
                    expectedRuntimeStateRevision: 7,
                },
            },
            expect.objectContaining({
                path: '/v4/connect/qualified/group',
                method: 'PATCH',
                body: expect.objectContaining({
                    service,
                    groupId: 'primary',
                    policy: expect.objectContaining({ autoSwitch: true }),
                    expectedGeneration: 3,
                    expectedIncarnation: 'qualified-group-row-primary',
                    expectedRuntimeStateRevision: 7,
                }),
            }),
        ]);
    });

    it('surfaces revision conflicts and unsupported peers without a legacy mutation fallback', async () => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input));
            if (isServerReadinessProbe(url.pathname)) {
                return Response.json({ ok: true });
            }
            const encoded = url.searchParams.get('group');
            if (encoded) {
                expect(parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedConnectedAccountGroupRefSchema,
                    encoded,
                )).toEqual(groupRef);
                expect(url.searchParams.get('expectedGeneration')).toBe('3');
            }
            return Response.json({
                    error: 'connect_group_runtime_state_revision_conflict',
                    runtimeStateRevision: 9,
            }, { status: 409 });
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { deleteQualifiedConnectedAccountGroupV4 } = await import('./apiQualifiedConnectedAccountsV4');
        await expect(deleteQualifiedConnectedAccountGroupV4(credentials, {
            group: groupRef,
            expectedGeneration: 3,
            expectedIncarnation: 'qualified-group-row-primary',
            expectedRuntimeStateRevision: 7,
        })).rejects.toMatchObject({
            code: 'connect_group_runtime_state_revision_conflict',
            status: 409,
            runtimeStateRevision: 9,
        });
        const groupRequests = fetchMock.mock.calls.filter(([input]) =>
            new URL(String(input)).pathname === '/v4/connect/qualified/group'
        );
        expect(groupRequests).toHaveLength(1);
    });
});

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type {
    RequestAuthHeadersV1,
    QualifiedConnectedAccountPurposeBindingV1,
    QualifiedConnectedAccountPurposeV1,
} from '@happier-dev/protocol';

import {
    ConnectedAccountRequestAuthError,
    createConnectedAccountRequestAuthService,
    type ConnectedAccountRequestAuthResolvedBinding,
    type ConnectedAccountRequestAuthSubject,
    type HeadersMaterial,
} from './ConnectedAccountRequestAuthService';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';

const consumer = {
    pluginId: 'happier.agent.test',
    localId: 'request-auth-consumer',
} as const;
const service = {
    pluginId: 'happier.connected-account.test',
    localId: 'subscription',
} as const;
const purpose: QualifiedConnectedAccountPurposeV1 = {
    consumer,
    purpose: 'model-request',
};
const requestAuthUse = {
    purpose,
    materialization: {
        kind: 'httpHeaders' as const,
        origin: 'https://api.example.test',
        headerNames: ['authorization'] as const,
    },
};
const revision1 = 'csr_0123456789ABCDEFGHJKMNPQRS';
const revision2 = 'csr_1123456789ABCDEFGHJKMNPQRS';
const structuredAuthEvidence = {
    httpStatus: 401,
    limitCategory: 'auth_invalid',
    quotaScope: 'unknown',
    evidenceSource: { kind: 'structured' },
} as const;
const structuredQuotaEvidence = {
    httpStatus: 429,
    limitCategory: 'rate_limit',
    quotaScope: 'unknown',
    evidenceSource: { kind: 'structured' },
} as const;

function groupBinding(): QualifiedConnectedAccountPurposeBindingV1 {
    return {
        purpose,
        target: {
            kind: 'group',
            service,
            groupId: 'fallbacks',
        },
    };
}

function accountBinding(accountId = 'one'): QualifiedConnectedAccountPurposeBindingV1 {
    return {
        purpose,
        target: {
            kind: 'account',
            account: { service, accountId },
        },
    };
}

function subject(
    binding: QualifiedConnectedAccountPurposeBindingV1,
    isCurrent: () => boolean = () => true,
): ConnectedAccountRequestAuthSubject {
    return {
        subjectId: 'session:test',
        isCurrent,
        registerRedaction: () => undefined,
        resolvePurposeUse: (requestedPurpose) => (
            JSON.stringify(requestedPurpose) === JSON.stringify(binding.purpose)
                ? { binding, use: requestAuthUse }
                : null
        ),
        listPurposeUses: () => [{ binding, use: requestAuthUse }],
    };
}

function resolved(input: Readonly<{
    accountId: string;
    revision: string;
    generation?: number;
}>): ConnectedAccountRequestAuthResolvedBinding {
    return {
        account: { service, accountId: input.accountId },
        credentialRevision: input.revision,
        ...(input.generation === undefined
            ? {}
            : { group: { groupId: 'fallbacks', generation: input.generation } }),
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((next) => {
        resolve = next;
    });
    return { promise, resolve };
}

function pendingUntilAborted(signal: AbortSignal | undefined): Promise<never> {
    return new Promise((_resolve, reject) => {
        if (!signal) return;
        if (signal.aborted) {
            reject(signal.reason);
            return;
        }
        signal.addEventListener('abort', () => {
            reject(signal.reason);
        }, { once: true });
    });
}

describe('ConnectedAccountRequestAuthService', () => {
    it('waits for a stable current binding across repeated live credential changes and remains cancellable', async () => {
        let reads = 0;
        const controller = new AbortController();
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({
                accountId: 'one', revision: revision1, generation: Math.min(++reads, 21),
            }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('current-token') }, facts: {},  }),
            refreshAfterAuthFailure: async () => ({ status: 'current_unchanged' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        await expect(owner.lookupRequestAuth({ subject: subject(groupBinding()), purpose, signal: controller.signal }))
            .resolves.toMatchObject({ headers: { authorization: 'Bearer ' + ('current-token') }, facts: {}, credentialContext: { group: { generation: 21 } } });

        reads = 0;
        const retiringOwner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => {
                if (++reads === 25) controller.abort();
                return resolved({ accountId: 'one', revision: revision1, generation: reads });
            },
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('must-not-escape') }, facts: {},  }),
            refreshAfterAuthFailure: async () => ({ status: 'current_unchanged' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        await expect(retiringOwner.lookupRequestAuth({ subject: subject(groupBinding()), purpose, signal: controller.signal }))
            .rejects.toMatchObject({ code: 'request_auth_credential_unavailable' });
        expect(controller.signal.aborted).toBe(true);
    });

    it('uses the longer owner deadline only for authentication recovery', async () => {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        let recoverySignal: AbortSignal | undefined;
        const owner = createConnectedAccountRequestAuthService({
            operationDeadlineMs: 25,
            authFailureOperationDeadlineMs: 100,
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('access') }, facts: {},  }),
            refreshAfterAuthFailure: async (input: Readonly<{ signal?: AbortSignal }>) => {
                recoverySignal = input.signal;
                return await pendingUntilAborted(input.signal);
            },
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());
        const lease = await owner.lookupRequestAuth({ subject: capability, purpose });
        const recovery = owner.refreshAfterAuthFailure({
            subject: capability,
            request: {
                credentialContext: lease.credentialContext,
                normalizedFailure: {
                    class: 'authentication',
                    evidence: structuredAuthEvidence,
                },
            },
        });

        await vi.advanceTimersByTimeAsync(0);
        expect(recoverySignal).toBeDefined();
        await vi.advanceTimersByTimeAsync(40);
        expect(recoverySignal?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(60);
        expect(recoverySignal?.aborted).toBe(true);
        await expect(recovery).resolves.toEqual({ status: 'denied' });
    });

    it.each([
        ['account', accountBinding()],
        ['group', groupBinding()],
    ] as const)('fails currentness validation closed when a snapshotted %s target is removed', async (_kind, binding) => {
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => null,
            materializeHeaders: async () => {
                throw new Error('validation must not materialize a bearer');
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' as const }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' as const }),
        });

        await expect(owner.validateRequestAuth({
            subject: subject(binding),
            purpose,
        })).rejects.toMatchObject({
            code: 'request_auth_binding_unavailable',
        });
    });

    it('authorizes a fixed Account once per request and reuses its credential', async () => {
        let reads = 0;
        let refreshes = 0;
        const validateCurrent = vi.fn(async () => true);
        const resolveCurrentBinding = vi.fn(() => resolved({ accountId: 'one', revision: revision1 }));
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding,
            materializeHeaders: async ({ resolved: { account } }) => {
                reads += 1;
                return { headers: { authorization: 'Bearer ' + (`token-${account.accountId}`) }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => {
                refreshes += 1;
                return { status: 'current_changed' };
            },
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = { ...subject(accountBinding()), validateCurrent };

        const first = await owner.lookupRequestAuth({ subject: capability, purpose });
        expect(validateCurrent).toHaveBeenCalledTimes(1);
        expect(resolveCurrentBinding).toHaveBeenCalledTimes(1);
        const second = await owner.lookupRequestAuth({ subject: capability, purpose });

        expect(first.headers.authorization!.replace(/^Bearer /u, '')).toBe('token-one');
        expect(second.headers.authorization!.replace(/^Bearer /u, '')).toBe('token-one');
        expect(validateCurrent).toHaveBeenCalledTimes(2);
        expect(resolveCurrentBinding).toHaveBeenCalledTimes(2);
        expect(reads).toBe(1);
        expect(refreshes).toBe(0);
    });

    it('registers a served credential with its Session before returning it, and never serves when that fails', async () => {
        const events: string[] = [];
        const registration = deferred<void>();
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer dummy-mid-turn-credential' }, facts: {} }),
            refreshAfterAuthFailure: async () => ({ status: 'current_unchanged' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const registering = {
            ...subject(accountBinding()),
            registerRedaction: async (values: readonly string[]) => {
                events.push(`register:${values.includes('dummy-mid-turn-credential')}`);
                await registration.promise;
                events.push('registered');
            },
        };
        const served = owner.lookupRequestAuth({ subject: registering, purpose }).then((result) => {
            events.push('served');
            return result;
        });
        await new Promise((resolve) => setTimeout(resolve, 5));
        // The helper has nothing until the Session's runner holds the value.
        expect(events).toEqual(['register:true']);
        registration.resolve();
        await expect(served).resolves.toMatchObject({ headers: { authorization: 'Bearer dummy-mid-turn-credential' } });
        expect(events).toEqual(['register:true', 'registered', 'served']);
        const repeated = await owner.lookupRequestAuth({ subject: registering, purpose });
        expect(repeated).toEqual(await served);
        expect(events).toEqual(['register:true', 'registered', 'served']);

        const unreachable = Object.assign(new Error('Local Session host is not listening'), { code: 'local_session_unavailable' });
        const refusing = { ...subject(accountBinding()), registerRedaction: async () => { throw unreachable; } };
        await expect(owner.lookupRequestAuth({ subject: refusing, purpose })).rejects.toBe(unreachable);
    });

    it('does not share one account revision across different materialization authority', async () => {
        let origin = 'https://api.example.test';
        let materializations = 0;
        const binding = accountBinding();
        const capability: ConnectedAccountRequestAuthSubject = {
            subjectId: 'session:materialization-cache',
            isCurrent: () => true,
            registerRedaction: () => undefined,
            resolvePurposeUse: () => ({
                binding,
                use: {
                    purpose,
                    materialization: {
                        kind: 'httpHeaders',
                        origin: origin,
                        headerNames: ['authorization'],
                    },
                },
            }),
            listPurposeUses: () => [{
                binding,
                use: {
                    purpose,
                    materialization: {
                        kind: 'httpHeaders',
                        origin: origin,
                        headerNames: ['authorization'],
                    },
                },
            }],
        };
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + (`token-${++materializations}`) }, facts: {},  }),
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });

        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, ''))
            .toBe('token-1');
        origin = 'https://different.example.test';
        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, ''))
            .toBe('token-2');
        expect(materializations).toBe(2);
    });

    it('does not let a catalog compatibility lease reuse a manifest-qualified bearer for the same account revision', async () => {
        const binding = accountBinding();
        const legacySubject: ConnectedAccountRequestAuthSubject = {
            ...subject(binding),
            subjectId: 'session:legacy-adapter',
            legacyServiceKeyedCompatibility: true,
        };
        const qualifiedSubject: ConnectedAccountRequestAuthSubject = {
            ...subject(binding),
            subjectId: 'session:manifest-qualified',
        };
        let materializations = 0;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: ({ subject: currentSubject }) => ({
                ...resolved({ accountId: 'one', revision: revision1 }),
                ...(currentSubject.legacyServiceKeyedCompatibility === true
                    ? { legacyServiceKeyedCompatibility: true as const }
                    : {}),
            }),
            materializeHeaders: async ({ resolved: currentResolved }) => {
                materializations += 1;
                return { headers: { authorization: 'Bearer ' + (currentResolved.legacyServiceKeyedCompatibility === true
                        ? 'legacy-adapter-token'
                        : 'qualified-owner-token') }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });

        const qualifiedLease = await owner.lookupRequestAuth({
            subject: qualifiedSubject,
            purpose,
        });
        const legacyLease = await owner.lookupRequestAuth({
            subject: legacySubject,
            purpose,
        });
        expect(qualifiedLease.headers.authorization!.replace(/^Bearer /u, '')).toBe('qualified-owner-token');
        expect(legacyLease.headers.authorization!.replace(/^Bearer /u, '')).toBe('legacy-adapter-token');
        for (const lease of [qualifiedLease, legacyLease]) {
            expect(lease).not.toHaveProperty('legacyServiceKeyedCompatibility');
            expect(lease.credentialContext)
                .not.toHaveProperty('legacyServiceKeyedCompatibility');
        }
        expect(materializations).toBe(2);
    });

    it('single-flights one expensive cold fill while every waiter revalidates current projection', async () => {
        const fill = deferred<HeadersMaterial>();
        let materializations = 0;
        let resolutions = 0;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => {
                resolutions += 1;
                return resolved({ accountId: 'one', revision: revision1 });
            },
            materializeHeaders: async () => {
                materializations += 1;
                return await fill.promise;
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());

        const lookups = Array.from({ length: 100 }, () => (
            owner.lookupRequestAuth({ subject: capability, purpose })
        ));
        await vi.waitFor(() => expect(materializations).toBe(1));
        fill.resolve({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  });
        const leases = await Promise.all(lookups);

        expect(new Set(leases.map((lease) => lease.headers.authorization!.replace(/^Bearer /u, '')))).toEqual(new Set(['token-one']));
        expect(materializations).toBe(1);
        expect(resolutions).toBe(lookups.length);
    });

    it('detaches a cancelled lookup waiter without cancelling the shared fill needed by another waiter', async () => {
        const fill = deferred<HeadersMaterial>();
        let materializations = 0;
        let ownerSignal: AbortSignal | undefined;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async (input: Readonly<{ signal?: AbortSignal }>) => {
                materializations += 1;
                ownerSignal = input.signal;
                return await fill.promise;
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());
        const cancelled = new AbortController();
        const needed = new AbortController();
        const cancelledInput = {
            subject: capability,
            purpose,
            signal: cancelled.signal,
        };
        const neededInput = {
            subject: capability,
            purpose,
            signal: needed.signal,
        };

        const cancelledLookup = owner.lookupRequestAuth(cancelledInput);
        const neededLookup = owner.lookupRequestAuth(neededInput);
        const cancelledResult = cancelledLookup.then(
            () => ({ code: 'unexpected_success' }),
            (error: unknown) => error,
        );
        await vi.waitFor(() => expect(materializations).toBe(1));
        cancelled.abort();
        await vi.waitFor(() => {
            expect(ownerSignal).toBeDefined();
            expect(ownerSignal?.aborted).toBe(false);
        }, { timeout: 500 });
        fill.resolve({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  });

        await expect(cancelledResult).resolves.toMatchObject({
            code: 'request_auth_credential_unavailable',
        });
        await expect(neededLookup).resolves.toMatchObject({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  });
        expect(materializations).toBe(1);
    });

    it('aborts a stuck shared fill at its owner deadline, drains it, and permits the next same-key lookup', async () => {
        let materializations = 0;
        let firstOwnerSignal: AbortSignal | undefined;
        const dependencies = {
            operationDeadlineMs: 25,
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async (input: Readonly<{ signal?: AbortSignal }>) => {
                materializations += 1;
                if (materializations === 1) {
                    firstOwnerSignal = input.signal;
                    return await pendingUntilAborted(input.signal);
                }
                return { headers: { authorization: 'Bearer ' + ('token-after-timeout') }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' as const }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' as const }),
        };
        const owner = createConnectedAccountRequestAuthService(dependencies);
        const capability = subject(accountBinding());

        const stuck = owner.lookupRequestAuth({ subject: capability, purpose });
        const stuckResult = stuck.then(
            () => ({ code: 'unexpected_success' }),
            (error: unknown) => error,
        );
        await vi.waitFor(() => expect(materializations).toBe(1));
        await vi.waitFor(() => {
            expect(firstOwnerSignal?.aborted).toBe(true);
        }, { timeout: 500 });

        await expect(stuckResult).resolves.toMatchObject({
            code: 'request_auth_credential_unavailable',
        });
        await expect(owner.lookupRequestAuth({ subject: capability, purpose }))
            .resolves.toMatchObject({ headers: { authorization: 'Bearer ' + ('token-after-timeout') }, facts: {},  });
        expect(materializations).toBe(2);
    });

    it('propagates the bounded lookup lifetime to a stuck binding resolution', async () => {
        let bindingSignal: AbortSignal | undefined;
        const owner = createConnectedAccountRequestAuthService({
            operationDeadlineMs: 25,
            resolveCurrentBinding: async (input) => {
                bindingSignal = input.signal;
                return await pendingUntilAborted(input.signal);
            },
            materializeHeaders: async () => {
                throw new Error('materialization must not begin before binding resolution');
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());
        const lookup = owner.lookupRequestAuth({ subject: capability, purpose });
        const result = lookup.then(
            () => ({ code: 'unexpected_success' }),
            (error: unknown) => error,
        );

        await vi.waitFor(() => expect(bindingSignal?.aborted).toBe(true), { timeout: 500 });
        await expect(result).resolves.toMatchObject({
            code: 'request_auth_credential_unavailable',
        });
    });

    it('aborts an unneeded shared fill after every waiter cancels and starts a fresh owner for the next lookup', async () => {
        let materializations = 0;
        let firstOwnerSignal: AbortSignal | undefined;
        const dependencies = {
            operationDeadlineMs: 1_000,
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async (input: Readonly<{ signal?: AbortSignal }>) => {
                materializations += 1;
                if (materializations === 1) {
                    firstOwnerSignal = input.signal;
                    return await pendingUntilAborted(input.signal);
                }
                return { headers: { authorization: 'Bearer ' + ('token-after-cancellation') }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' as const }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' as const }),
        };
        const owner = createConnectedAccountRequestAuthService(dependencies);
        const capability = subject(accountBinding());
        const firstWaiter = new AbortController();
        const secondWaiter = new AbortController();
        const first = owner.lookupRequestAuth({
            subject: capability,
            purpose,
            signal: firstWaiter.signal,
        });
        const second = owner.lookupRequestAuth({
            subject: capability,
            purpose,
            signal: secondWaiter.signal,
        });
        const firstResult = first.then(
            () => ({ code: 'unexpected_success' }),
            (error: unknown) => error,
        );
        const secondResult = second.then(
            () => ({ code: 'unexpected_success' }),
            (error: unknown) => error,
        );
        await vi.waitFor(() => expect(materializations).toBe(1));

        firstWaiter.abort();
        await vi.waitFor(() => expect(firstOwnerSignal?.aborted).toBe(false), { timeout: 500 });
        secondWaiter.abort();
        await vi.waitFor(() => expect(firstOwnerSignal?.aborted).toBe(true), { timeout: 500 });

        await expect(firstResult).resolves.toMatchObject({
            code: 'request_auth_credential_unavailable',
        });
        await expect(secondResult).resolves.toMatchObject({
            code: 'request_auth_credential_unavailable',
        });
        await expect(owner.lookupRequestAuth({ subject: capability, purpose }))
            .resolves.toMatchObject({ headers: { authorization: 'Bearer ' + ('token-after-cancellation') }, facts: {},  });
        expect(materializations).toBe(2);
    });

    it('does not let an overlapping cold fill return a locally superseded group member', async () => {
        const oldFill = deferred<HeadersMaterial>();
        let current = resolved({ accountId: 'one', revision: revision1, generation: 7 });
        const materializedAccounts: string[] = [];
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => current,
            materializeHeaders: async ({ resolved: { account } }) => {
                materializedAccounts.push(account.accountId);
                if (account.accountId === 'one') return await oldFill.promise;
                return { headers: { authorization: 'Bearer ' + (`token-${account.accountId}`) }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(groupBinding());

        const first = owner.lookupRequestAuth({ subject: capability, purpose });
        const overlappingWaiter = owner.lookupRequestAuth({ subject: capability, purpose });
        await Promise.resolve();
        current = resolved({ accountId: 'two', revision: revision2, generation: 8 });
        oldFill.resolve({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  });

        const leases = await Promise.all([first, overlappingWaiter]);
        expect(leases.map((lease) => lease.headers.authorization!.replace(/^Bearer /u, ''))).toEqual(['token-two', 'token-two']);
        expect(leases.map((lease) => lease.credentialContext.group?.generation)).toEqual([8, 8]);
        expect(materializedAccounts).toEqual(['one', 'two']);
    });

    it.each(['cold', 'cached'] as const)('uses the locally current group member after registering a %s credential', async (cache) => {
        const registrationStarted = deferred<void>();
        const registrationAcknowledged = deferred<void>();
        let current = resolved({ accountId: 'one', revision: revision1, generation: 7 });
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => current,
            materializeHeaders: async ({ resolved: { account } }) => ({
                headers: { authorization: `Bearer fixture-${account.accountId}` },
                facts: {},
            }),
            refreshAfterAuthFailure: async () => ({ status: 'current_unchanged' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        if (cache === 'cached') {
            await owner.lookupRequestAuth({ subject: subject(groupBinding()), purpose });
        }
        const capability = {
            ...subject(groupBinding()),
            registerRedaction: async (values: readonly string[]) => {
                if (!values.includes('fixture-one')) return;
                registrationStarted.resolve();
                await registrationAcknowledged.promise;
            },
        };

        const lookup = owner.lookupRequestAuth({ subject: capability, purpose });
        await registrationStarted.promise;
        current = resolved({ accountId: 'two', revision: revision2, generation: 8 });
        registrationAcknowledged.resolve();

        await expect(lookup).resolves.toMatchObject({
            headers: { authorization: 'Bearer fixture-two' },
            credentialContext: {
                account: { accountId: 'two' },
                credentialRevision: revision2,
                group: { generation: 8 },
            },
        });
    });

    it('restarts an awaited lookup when group generation changes before observing a later member', async () => {
        const oldFill = deferred<HeadersMaterial>();
        let resolutions = 0;
        const materializedAccounts: string[] = [];
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => {
                resolutions += 1;
                if (resolutions === 1) {
                    return resolved({
                        accountId: 'one',
                        revision: revision1,
                        generation: 7,
                    });
                }
                if (resolutions === 2) {
                    return resolved({
                        accountId: 'one',
                        revision: revision1,
                        generation: 8,
                    });
                }
                return resolved({
                    accountId: 'two',
                    revision: revision2,
                    generation: 9,
                });
            },
            materializeHeaders: async ({ resolved: { account } }) => {
                materializedAccounts.push(account.accountId);
                if (account.accountId === 'one') return await oldFill.promise;
                return { headers: { authorization: 'Bearer ' + (`token-${account.accountId}`) }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(groupBinding());

        const lookup = owner.lookupRequestAuth({ subject: capability, purpose });
        await Promise.resolve();
        oldFill.resolve({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  });

        await expect(lookup).resolves.toMatchObject({ headers: { authorization: 'Bearer ' + ('token-two') }, facts: {}, credentialContext: {
                account: { accountId: 'two' },
                group: { generation: 9 },
                credentialRevision: revision2,
            } });
        expect(materializedAccounts).toEqual(['one', 'two']);
    });

    it('uses local observed truth without asserting a pre-observation cross-daemon guarantee', async () => {
        let daemonOneProjection = resolved({ accountId: 'one', revision: revision1, generation: 7 });
        let daemonTwoProjection = daemonOneProjection;
        const createOwner = (readProjection: () => ConnectedAccountRequestAuthResolvedBinding) =>
            createConnectedAccountRequestAuthService({
                resolveCurrentBinding: readProjection,
                materializeHeaders: async ({ resolved: { account } }) => ({ headers: { authorization: 'Bearer ' + (`token-${account.accountId}`) }, facts: {},  }),
                refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
                reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
            });
        const one = createOwner(() => daemonOneProjection);
        const two = createOwner(() => daemonTwoProjection);
        const capability = subject(groupBinding());

        daemonOneProjection = resolved({ accountId: 'two', revision: revision2, generation: 8 });
        expect((await one.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, '')).toBe('token-two');
        expect((await two.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, '')).toBe('token-one');

        daemonTwoProjection = daemonOneProjection;
        expect((await two.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, '')).toBe('token-two');
    });

    it('separates subject invalidation from shared account-lease eviction', async () => {
        let subjectOneCurrent = true;
        let materializations = 0;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => {
                materializations += 1;
                return { headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const firstSubject = subject(accountBinding(), () => subjectOneCurrent);
        const secondSubject = {
            ...subject(accountBinding()),
            subjectId: 'session:other',
        };

        await owner.lookupRequestAuth({ subject: firstSubject, purpose });
        subjectOneCurrent = false;
        await expect(owner.lookupRequestAuth({ subject: firstSubject, purpose }))
            .rejects.toMatchObject({ code: 'request_auth_not_active' });
        expect((await owner.lookupRequestAuth({ subject: secondSubject, purpose })).headers.authorization!.replace(/^Bearer /u, ''))
            .toBe('token-one');
        expect(materializations).toBe(1);
    });

    it('does not let a retiring subject fail a current subject that needs the same cold fill', async () => {
        let retiringSubjectCurrent = true;
        const retiringFill = deferred<HeadersMaterial>();
        const materializingSubjectIds: string[] = [];
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            // Mirrors the daemon materializer, which refuses once the exact subject
            // it runs under stops being current.
            materializeHeaders: async (input) => {
                materializingSubjectIds.push(input.subject.subjectId);
                const material = input.subject.subjectId === 'session:test'
                    ? await retiringFill.promise
                    : { headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  };
                if (!input.subject.isCurrent()) {
                    throw new ConnectedAccountRequestAuthError('request_auth_not_active');
                }
                return material;
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const retiringSubject = subject(accountBinding(), () => retiringSubjectCurrent);
        const currentSubject = {
            ...subject(accountBinding()),
            subjectId: 'session:other',
        };

        const retiringLookup = owner
            .lookupRequestAuth({ subject: retiringSubject, purpose })
            .then(() => ({ code: 'unexpected_success' }), (error: unknown) => error);
        await vi.waitFor(() => expect(materializingSubjectIds).toEqual(['session:test']));
        const currentLookup = owner.lookupRequestAuth({
            subject: currentSubject,
            purpose,
        });
        await vi.waitFor(() => expect(materializingSubjectIds).toEqual([
            'session:test',
            'session:other',
        ]));
        retiringSubjectCurrent = false;
        retiringFill.resolve({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  });

        await expect(currentLookup).resolves.toMatchObject({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  });
        await expect(retiringLookup).resolves.toMatchObject({
            code: 'request_auth_not_active',
        });
    });

    it('keys credential content by revision while health-only truth does not churn the lease', async () => {
        let currentRevision = revision1;
        let health = 'unknown';
        let materializations = 0;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => {
                void health;
                return resolved({ accountId: 'one', revision: currentRevision });
            },
            materializeHeaders: async () => {
                materializations += 1;
                return { headers: { authorization: 'Bearer ' + (`token-${materializations}`) }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());

        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, '')).toBe('token-1');
        health = 'healthy';
        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, '')).toBe('token-1');
        currentRevision = revision2;
        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, '')).toBe('token-2');
        expect(materializations).toBe(2);
    });

    it('retains current bearer leases across more than 64 active accounts', async () => {
        let currentAccountId = 'account-0';
        const materializationsByAccount = new Map<string, number>();
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({
                accountId: currentAccountId,
                revision: revision1,
            }),
            materializeHeaders: async ({ resolved: { account } }) => {
                const materializations =
                    (materializationsByAccount.get(account.accountId) ?? 0) + 1;
                materializationsByAccount.set(account.accountId, materializations);
                return { headers: { authorization: 'Bearer ' + (`token-${account.accountId}-${materializations}`) }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability: ConnectedAccountRequestAuthSubject = {
            subjectId: 'session:bounded-cache',
            isCurrent: () => true,
            registerRedaction: () => undefined,
            resolvePurposeUse: (requestedPurpose) => (
                JSON.stringify(requestedPurpose) === JSON.stringify(purpose)
                    ? { binding: accountBinding(currentAccountId), use: requestAuthUse }
                    : null
            ),
            listPurposeUses: () => [{
                binding: accountBinding(currentAccountId),
                use: requestAuthUse,
            }],
        };

        for (let index = 0; index <= 64; index += 1) {
            currentAccountId = `account-${index}`;
            await owner.lookupRequestAuth({ subject: capability, purpose });
        }
        currentAccountId = 'account-0';
        const rematerialized = await owner.lookupRequestAuth({ subject: capability, purpose });

        expect(rematerialized.headers.authorization!.replace(/^Bearer /u, '')).toBe('token-account-0-1');
        expect(materializationsByAccount.get('account-0')).toBe(1);
    });

    it.each(['account', 'group'] as const)('reads only the selected lease on a warm %s lookup', async (kind) => {
        let accountId = 'account-0';
        let now = 0;
        const resolveCurrentBinding = vi.fn(() => resolved({
            accountId,
            revision: revision1,
            ...(kind === 'group' ? { generation: 7 } : {}),
        }));
        const materializeHeaders = vi.fn(async () => ({
            headers: { authorization: 'Bearer ' + accountId },
            facts: {},
            expiresAt: now + 10,
        }));
        const nowMs = vi.fn(() => now);
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding,
            materializeHeaders,
            refreshAfterAuthFailure: async () => ({ status: 'current_unchanged' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
            nowMs,
        });
        const groupSubject = subject(groupBinding());
        const lookup = () => owner.lookupRequestAuth({
            subject: kind === 'group' ? groupSubject : subject(accountBinding(accountId)),
            purpose,
        });

        for (let index = 0; index <= 64; index += 1) {
            accountId = `account-${index}`;
            await lookup();
        }
        accountId = 'account-0';
        now = 9;
        resolveCurrentBinding.mockClear();
        materializeHeaders.mockClear();
        nowMs.mockClear();

        // Count full cache traversals through the real owner without exposing its cache.
        const enumeration = vi.spyOn(Map.prototype, Symbol.iterator);
        let cacheScans: number;
        try {
            const lease = await lookup();
            cacheScans = enumeration.mock.contexts.filter(
                (context) => context instanceof Map && context.size === 65,
            ).length;
            expect(lease.expiresAt).toBe(10);
        } finally {
            enumeration.mockRestore();
        }
        expect.soft(cacheScans).toBe(0);
        expect.soft(resolveCurrentBinding).toHaveBeenCalledTimes(1);
        expect.soft(nowMs).toHaveBeenCalledTimes(1);
        expect(materializeHeaders).not.toHaveBeenCalled();

        now = 10;
        await expect(lookup()).resolves.toMatchObject({ expiresAt: 20 });
        expect(materializeHeaders).toHaveBeenCalledTimes(1);
    });

    it('reconciles removed credential leases while retaining a current shared account lease', async () => {
        let currentAccountId = 'one';
        const materializationsByAccount = new Map<string, number>();
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({
                accountId: currentAccountId,
                revision: revision1,
            }),
            materializeHeaders: async ({ resolved: { account } }) => {
                const materializations =
                    (materializationsByAccount.get(account.accountId) ?? 0) + 1;
                materializationsByAccount.set(account.accountId, materializations);
                return { headers: { authorization: 'Bearer ' + (`token-${account.accountId}-${materializations}`) }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability: ConnectedAccountRequestAuthSubject = {
            subjectId: 'session:projection-reconciliation',
            isCurrent: () => true,
            registerRedaction: () => undefined,
            resolvePurposeUse: (requestedPurpose) => (
                JSON.stringify(requestedPurpose) === JSON.stringify(purpose)
                    ? { binding: accountBinding(currentAccountId), use: requestAuthUse }
                    : null
            ),
            listPurposeUses: () => [{
                binding: accountBinding(currentAccountId),
                use: requestAuthUse,
            }],
        };

        await owner.lookupRequestAuth({ subject: capability, purpose });
        currentAccountId = 'two';
        await owner.lookupRequestAuth({ subject: capability, purpose });

        owner.reconcileCredentialLeases({
            isCurrent: (account, credentialRevision) => (
                account.accountId === 'two' && credentialRevision === revision1
            ),
        });

        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, ''))
            .toBe('token-two-1');
        owner.reconcileCredentialLeases({
            isCurrent: (_account, credentialRevision) => credentialRevision === revision1,
        });
        currentAccountId = 'one';
        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, ''))
            .toBe('token-one-2');
        expect(materializationsByAccount).toEqual(new Map([
            ['one', 2],
            ['two', 1],
        ]));
    });

    it('does not let a pending fill resurrect a superseded credential lease', async () => {
        const oldFill = deferred<HeadersMaterial>();
        let currentRevision = revision1;
        const materializedRevisions: string[] = [];
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({
                accountId: 'one',
                revision: currentRevision,
            }),
            materializeHeaders: async ({ resolved: current }) => {
                materializedRevisions.push(current.credentialRevision);
                return current.credentialRevision === revision1
                    ? await oldFill.promise
                    : { headers: { authorization: 'Bearer ' + ('token-new') }, facts: {},  };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());

        const oldLookup = owner.lookupRequestAuth({ subject: capability, purpose });
        await Promise.resolve();
        currentRevision = revision2;
        owner.reconcileCredentialLeases({
            isCurrent: (_account, credentialRevision) => credentialRevision === revision2,
        });
        oldFill.resolve({ headers: { authorization: 'Bearer ' + ('token-old') }, facts: {},  });

        await expect(oldLookup).rejects.toMatchObject({
            code: 'request_auth_credential_unavailable',
        });
        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, ''))
            .toBe('token-new');
        expect(materializedRevisions).toEqual([revision1, revision2]);
    });

    it('refills an expired fixed Account credential on the next request', async () => {
        let now = 0;
        let materializations = 0;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => {
                materializations += 1;
                return { headers: { authorization: 'Bearer ' + (`token-${materializations}`) }, facts: {}, expiresAt: materializations === 1 ? 10 : 20 };
            },
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
            nowMs: () => now,
        });
        const capability = subject(accountBinding());

        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, ''))
            .toBe('token-1');
        now = 10;
        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, ''))
            .toBe('token-2');
        expect(materializations).toBe(2);
    });

    it('evicts the exact failed lease and fences concurrent and sequential ABA failure reports', async () => {
        let recoveries = 0;
        const recovery = deferred<Readonly<{ status: 'current_changed' }>>();
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  }),
            refreshAfterAuthFailure: async () => {
                recoveries += 1;
                return await recovery.promise;
            },
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());
        const lease = await owner.lookupRequestAuth({ subject: capability, purpose });
        const report = {
            subject: capability,
            request: {
                credentialContext: lease.credentialContext,
                normalizedFailure: {
                    class: 'authentication' as const,
                    evidence: structuredAuthEvidence,
                },
            },
        };

        const first = owner.refreshAfterAuthFailure(report);
        const overlapping = owner.refreshAfterAuthFailure(report);
        await vi.waitFor(() => expect(recoveries).toBe(1));
        recovery.resolve({ status: 'current_changed' });
        expect(await first).toEqual({ status: 'current_changed' });
        expect(await overlapping).toEqual({ status: 'current_changed' });
        expect(await owner.refreshAfterAuthFailure(report)).toEqual({ status: 'stale_context' });
        expect(recoveries).toBe(1);
    });

    it('coalesces late failures against a replacement without evicting its bearer or changing group authority', async () => {
        const replacementCheck = deferred<void>();
        let current = resolved({ accountId: 'one', revision: revision1, generation: 7 });
        let replacementChecks = 0;
        let forcedRefreshes = 0;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => current,
            materializeHeaders: async ({ resolved: binding }) => ({ headers: { authorization: 'Bearer ' + (`token-${binding.credentialRevision}`) }, facts: {},  }),
            refreshAfterAuthFailure: async () => { forcedRefreshes++; return { status: 'current_changed' }; },
            refreshExpiredReplacement: async () => { replacementChecks++; await replacementCheck.promise; },
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(groupBinding());
        const rejected = await owner.lookupRequestAuth({ subject: capability, purpose });
        current = resolved({ accountId: 'one', revision: revision2, generation: 7 });
        const replacement = await owner.lookupRequestAuth({ subject: capability, purpose });
        const report = { subject: capability, request: { credentialContext: rejected.credentialContext,
            normalizedFailure: { class: 'authentication' as const, evidence: structuredAuthEvidence } } };
        const pending = Promise.all([owner.refreshAfterAuthFailure(report), owner.refreshAfterAuthFailure(report)]);
        await vi.waitFor(() => expect(replacementChecks).toBe(1));
        replacementCheck.resolve();
        expect(await pending).toEqual([{ status: 'stale_context' }, { status: 'stale_context' }]);
        expect((await owner.lookupRequestAuth({ subject: capability, purpose })).headers.authorization!.replace(/^Bearer /u, '')).toBe(replacement.headers.authorization!.replace(/^Bearer /u, ''));
        expect(await owner.refreshAfterAuthFailure({ ...report, request: { ...report.request, credentialContext: {
            ...rejected.credentialContext,
            failingAccessTokenFingerprint: replacement.credentialContext.failingAccessTokenFingerprint,
        } } })).toEqual({ status: 'stale_context' });
        expect(forcedRefreshes).toBe(0);
        current = resolved({ accountId: 'one', revision: revision2, generation: 8 });
        expect(await owner.refreshAfterAuthFailure(report)).toEqual({ status: 'stale_context' });
        current = resolved({ accountId: 'two', revision: revision2, generation: 7 });
        expect(await owner.refreshAfterAuthFailure(report)).toEqual({ status: 'stale_context' });
        expect(replacementChecks).toBe(2);
    });

    it('denies a cancelled freshness waiter and never discloses a lease after its subject retires', async () => {
        const refresh = deferred<void>();
        let revision = revision1;
        let active = true;
        let started = false;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('bearer') }, facts: {},  }),
            refreshExpiredReplacement: async () => { started = true; await refresh.promise; },
            refreshAfterAuthFailure: async () => { throw new Error('A stale rejection cannot force refresh'); },
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding(), () => active);
        const rejected = await owner.lookupRequestAuth({ subject: capability, purpose });
        revision = revision2;
        const controller = new AbortController();
        const pending = owner.refreshAfterAuthFailure({ subject: capability, signal: controller.signal,
            request: { credentialContext: rejected.credentialContext,
                normalizedFailure: { class: 'authentication', evidence: structuredAuthEvidence } } });
        await vi.waitFor(() => expect(started).toBe(true));
        active = false;
        controller.abort();
        await expect(pending).resolves.toEqual({ status: 'denied' });
        refresh.resolve();
        await expect(owner.lookupRequestAuth({ subject: capability, purpose })).rejects.toMatchObject({ code: 'request_auth_not_active' });
    });

    it('recovers a current rejected token while an older revision assesses freshness of the same bearer', async () => {
        const freshnessCheck = deferred<void>();
        let revision = revision1;
        let freshnessStarted = false;
        let forcedRefreshes = 0;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('unchanged-bearer') }, facts: {},  }),
            refreshExpiredReplacement: async () => { freshnessStarted = true; await freshnessCheck.promise; },
            refreshAfterAuthFailure: async () => { forcedRefreshes++; return { status: 'current_unchanged' }; },
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());
        const oldLease = await owner.lookupRequestAuth({ subject: capability, purpose });
        revision = revision2;
        const currentLease = await owner.lookupRequestAuth({ subject: capability, purpose });
        const report = (lease: RequestAuthHeadersV1) => owner.refreshAfterAuthFailure({ subject: capability,
            request: { credentialContext: lease.credentialContext,
                normalizedFailure: { class: 'authentication', evidence: structuredAuthEvidence } } });
        const late = report(oldLease);
        await vi.waitFor(() => expect(freshnessStarted).toBe(true));
        const current = report(currentLease);
        try {
            await vi.waitFor(() => expect(forcedRefreshes).toBe(1));
        } finally {
            freshnessCheck.resolve();
        }
        await expect(late).resolves.toEqual({ status: 'stale_context' });
        await expect(current).resolves.toEqual({ status: 'current_unchanged' });
        expect(forcedRefreshes).toBe(1);
    });

    it('returns denied for recovery deadline and caller cancellation while reserving stale_context for currentness', async () => {
        let materializations = 0;
        const authSignals: AbortSignal[] = [];
        const quotaSignals: AbortSignal[] = [];
        const dependencies = {
            operationDeadlineMs: 25,
            authFailureOperationDeadlineMs: 25,
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + (`token-${++materializations}`) }, facts: {},  }),
            refreshAfterAuthFailure: async (input: Readonly<{ signal?: AbortSignal }>) => {
                if (input.signal) authSignals.push(input.signal);
                if (authSignals.length === 1) {
                    return await pendingUntilAborted(input.signal);
                }
                return { status: 'current_changed' as const };
            },
            reportQuotaFailure: async (input: Readonly<{ signal?: AbortSignal }>) => {
                if (input.signal) quotaSignals.push(input.signal);
                return await pendingUntilAborted(input.signal);
            },
        };
        const owner = createConnectedAccountRequestAuthService(dependencies);
        const capability = subject(accountBinding());
        const firstLease = await owner.lookupRequestAuth({ subject: capability, purpose });
        const firstFailure = owner.refreshAfterAuthFailure({
            subject: capability,
            request: {
                credentialContext: firstLease.credentialContext,
                normalizedFailure: {
                    class: 'authentication',
                    evidence: structuredAuthEvidence,
                },
            },
        });

        await vi.waitFor(() => expect(authSignals.at(0)?.aborted).toBe(true), { timeout: 500 });
        await expect(firstFailure).resolves.toEqual({ status: 'denied' });

        const secondLease = await owner.lookupRequestAuth({ subject: capability, purpose });
        await expect(owner.refreshAfterAuthFailure({
            subject: capability,
            request: {
                credentialContext: secondLease.credentialContext,
                normalizedFailure: {
                    class: 'authentication',
                    evidence: structuredAuthEvidence,
                },
            },
        })).resolves.toEqual({ status: 'current_changed' });

        const thirdLease = await owner.lookupRequestAuth({ subject: capability, purpose });
        const cancelledQuotaReport = new AbortController();
        const quotaInput = {
            subject: capability,
            request: {
                credentialContext: thirdLease.credentialContext,
                normalizedFailure: {
                    class: 'quota' as const,
                    evidence: structuredQuotaEvidence,
                },
            },
            signal: cancelledQuotaReport.signal,
        };
        const quota = owner.reportQuotaFailure(quotaInput);
        await vi.waitFor(() => expect(quotaSignals).toHaveLength(1));
        cancelledQuotaReport.abort();

        await vi.waitFor(() => expect(quotaSignals.at(0)?.aborted).toBe(true), { timeout: 500 });
        await expect(quota).resolves.toEqual({ status: 'denied' });
    });

    it('revalidates each coalesced auth-failure caller after the shared recovery await', async () => {
        const recovery = deferred<Readonly<{ status: 'current_changed' }>>();
        let secondSubjectCurrent = true;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  }),
            refreshAfterAuthFailure: async () => await recovery.promise,
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const firstSubject = subject(accountBinding());
        const secondSubject = {
            ...subject(accountBinding(), () => secondSubjectCurrent),
            subjectId: 'session:second',
        };
        const lease = await owner.lookupRequestAuth({ subject: firstSubject, purpose });
        const request = {
            credentialContext: lease.credentialContext,
            normalizedFailure: {
                class: 'authentication' as const,
                evidence: structuredAuthEvidence,
            },
        };

        const first = owner.refreshAfterAuthFailure({ subject: firstSubject, request });
        const second = owner.refreshAfterAuthFailure({ subject: secondSubject, request });
        secondSubjectCurrent = false;
        recovery.resolve({ status: 'current_changed' });

        expect(await first).toEqual({ status: 'current_changed' });
        expect(await second).toEqual({ status: 'stale_context' });
    });

    it('does not coalesce recoveries across two current generations of the same group member lease', async () => {
        const generationSevenRecovery = deferred<Readonly<{ status: 'current_unchanged' }>>();
        const generationEightRecovery = deferred<Readonly<{ status: 'current_unchanged' }>>();
        let currentGeneration = 7;
        const recoveredGenerations: number[] = [];
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({
                accountId: 'one',
                revision: revision1,
                generation: currentGeneration,
            }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  }),
            refreshAfterAuthFailure: async ({ resolved: current }) => {
                const generation = current.group?.generation;
                if (generation === undefined) throw new Error('expected group binding');
                recoveredGenerations.push(generation);
                return generation === 7
                    ? await generationSevenRecovery.promise
                    : await generationEightRecovery.promise;
            },
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(groupBinding());
        const generationSevenLease = await owner.lookupRequestAuth({
            subject: capability,
            purpose,
        });
        const generationSevenFailure = owner.refreshAfterAuthFailure({
            subject: capability,
            request: {
                credentialContext: generationSevenLease.credentialContext,
                normalizedFailure: {
                    class: 'authentication',
                    evidence: structuredAuthEvidence,
                },
            },
        });

        currentGeneration = 8;
        const generationEightLease = await owner.lookupRequestAuth({
            subject: capability,
            purpose,
        });
        const generationEightFailure = owner.refreshAfterAuthFailure({
            subject: capability,
            request: {
                credentialContext: generationEightLease.credentialContext,
                normalizedFailure: {
                    class: 'authentication',
                    evidence: structuredAuthEvidence,
                },
            },
        });
        await vi.waitFor(() => {
            expect(recoveredGenerations).toEqual([7, 8]);
        });

        generationSevenRecovery.resolve({ status: 'current_unchanged' });
        await expect(generationSevenFailure).resolves.toEqual({ status: 'stale_context' });
        generationEightRecovery.resolve({ status: 'current_unchanged' });
        await expect(generationEightFailure).resolves.toEqual({ status: 'current_unchanged' });
    });

    it('rejects a direct auth recovery result when the bound group generation changes during the await', async () => {
        const recovery = deferred<Readonly<{ status: 'current_changed' }>>();
        let currentGeneration = 7;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({
                accountId: 'one',
                revision: revision1,
                generation: currentGeneration,
            }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  }),
            refreshAfterAuthFailure: async () => await recovery.promise,
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(groupBinding());
        const lease = await owner.lookupRequestAuth({ subject: capability, purpose });
        const result = owner.refreshAfterAuthFailure({
            subject: capability,
            request: {
                credentialContext: lease.credentialContext,
                normalizedFailure: {
                    class: 'authentication',
                    evidence: structuredAuthEvidence,
                },
            },
        });

        currentGeneration = 8;
        recovery.resolve({ status: 'current_changed' });

        await expect(result).resolves.toEqual({ status: 'stale_context' });
    });

    it('rejects a direct auth recovery result when the credential revision changes during the await', async () => {
        const recovery = deferred<Readonly<{ status: 'current_changed' }>>();
        let currentRevision = revision1;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({
                accountId: 'one',
                revision: currentRevision,
            }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  }),
            refreshAfterAuthFailure: async () => await recovery.promise,
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());
        const lease = await owner.lookupRequestAuth({ subject: capability, purpose });
        const result = owner.refreshAfterAuthFailure({
            subject: capability,
            request: {
                credentialContext: lease.credentialContext,
                normalizedFailure: {
                    class: 'authentication',
                    evidence: structuredAuthEvidence,
                },
            },
        });

        currentRevision = revision2;
        recovery.resolve({ status: 'current_changed' });

        await expect(result).resolves.toEqual({ status: 'stale_context' });
    });

    it('rejects an awaited auth result when a different lease replaces the failed cache entry', async () => {
        const recovery = deferred<Readonly<{ status: 'current_changed' }>>();
        let materializations = 0;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + (`token-${++materializations}`) }, facts: {},  }),
            refreshAfterAuthFailure: async () => await recovery.promise,
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability = subject(accountBinding());
        const failedLease = await owner.lookupRequestAuth({ subject: capability, purpose });
        const result = owner.refreshAfterAuthFailure({
            subject: capability,
            request: {
                credentialContext: failedLease.credentialContext,
                normalizedFailure: {
                    class: 'authentication',
                    evidence: structuredAuthEvidence,
                },
            },
        });
        const replacement = await owner.lookupRequestAuth({ subject: capability, purpose });
        expect(replacement.headers.authorization!.replace(/^Bearer /u, '')).toBe('token-2');

        recovery.resolve({ status: 'current_changed' });

        await expect(result).resolves.toEqual({ status: 'stale_context' });
    });

    it('rejects a direct quota result when the credential revision changes during the await', async () => {
        const recovery = deferred<Readonly<{ status: 'current_changed' }>>();
        let currentRevision = revision1;
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({
                accountId: 'one',
                revision: currentRevision,
            }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  }),
            refreshAfterAuthFailure: async () => ({ status: 'current_unchanged' }),
            reportQuotaFailure: async () => await recovery.promise,
        });
        const capability = subject(accountBinding());
        const lease = await owner.lookupRequestAuth({ subject: capability, purpose });
        const result = owner.reportQuotaFailure({
            subject: capability,
            request: {
                credentialContext: lease.credentialContext,
                normalizedFailure: {
                    class: 'quota',
                    evidence: structuredQuotaEvidence,
                },
            },
        });

        currentRevision = revision2;
        recovery.resolve({ status: 'current_changed' });

        await expect(result).resolves.toEqual({ status: 'stale_context' });
    });

    it('names the refused account when its pool moved on while the request ran', async () => {
        const reports: ConnectedAccountRequestAuthResolvedBinding[] = [];
        let current = resolved({ accountId: 'one', revision: revision1, generation: 1 });
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => current,
            materializeHeaders: async ({ resolved: { account } }) => ({ headers: { authorization: `Bearer ${account.accountId}` }, facts: {} }),
            refreshAfterAuthFailure: async () => ({ status: 'current_unchanged' }),
            reportQuotaFailure: async ({ resolved: refused }) => { reports.push(refused); return { status: 'current_unchanged' }; },
        });
        const capability = subject(groupBinding());
        const { credentialContext } = await owner.lookupRequestAuth({ subject: capability, purpose });
        const report = async (context: typeof credentialContext) => await owner.reportQuotaFailure({ subject: capability,
            request: { credentialContext: context, normalizedFailure: { class: 'quota', evidence: structuredQuotaEvidence } } });
        current = resolved({ accountId: 'two', revision: revision2, generation: 2 });

        // What the caller learns stays the same: its credential is no longer the current one.
        await expect(report(credentialContext)).resolves.toEqual({ status: 'stale_context' });
        expect(reports).toEqual([resolved({ accountId: 'one', revision: revision1, generation: 1 })]);
        // Another pool, or a key this owner never handed out, proves nothing.
        await report({ ...credentialContext, group: { groupId: 'another', generation: 1 } });
        await report({ ...credentialContext, failingAccessTokenFingerprint: `sha256:${'0'.repeat(64)}` });
        await report({ ...credentialContext, account: { service, accountId: 'three' } });
        expect(reports).toHaveLength(1);
    });

    it('registers every secret with the exact request subject before returning it', async () => {
        const registered: string[][] = [];
        const capability = {
            ...subject(accountBinding()),
            registerRedaction: (values: readonly string[]) => {
                registered.push([...values]);
            },
        };
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('token-one'), ...({ 'chatgpt-account-id': 'acct_123' }) }, facts: {},  }),
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });

        const lease: RequestAuthHeadersV1 = await owner.lookupRequestAuth({
            subject: capability,
            purpose,
        });
        expect(lease.headers.authorization!.replace(/^Bearer /u, '')).toBe('token-one');
        expect(registered).toEqual([expect.arrayContaining(['Bearer token-one', 'token-one', 'acct_123'])]);
    });

    it('preserves a valid empty required header without registering an empty redaction value', async () => {
        const redactionLease = createProviderRedactionLease({ values: [] });
        const capability = {
            ...subject(accountBinding()),
            registerRedaction: redactionLease.add,
        };
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('token-one'), ...({ 'x-optional-account-context': '' }) }, facts: {},  }),
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });

        await expect(owner.lookupRequestAuth({
            subject: capability,
            purpose,
        })).resolves.toMatchObject({ headers: { authorization: 'Bearer ' + ('token-one'), ...({ 'x-optional-account-context': '' }) }, facts: {},  });
        expect(redactionLease.values()).toEqual(['Bearer token-one', 'token-one']);
    });

    it('sanitizes key-only values and decoded Basic secrets through the canonical redaction owner', async () => {
        const redactionLease = createProviderRedactionLease({ values: [] });
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Basic dXNlcjpmaXh0dXJlLXBhc3M=', 'x-api-key': 'fixture-key' }, facts: { opaqueFact: 'fixture-seed' } }),
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        await owner.lookupRequestAuth({ subject: { ...subject(accountBinding()), registerRedaction: redactionLease.add }, purpose });
        const sanitized = redactionLease.redact('fixture-key Basic dXNlcjpmaXh0dXJlLXBhc3M= user:fixture-pass fixture-pass fixture-seed');
        expect(sanitized).not.toContain('fixture-key');
        expect(sanitized).not.toContain('dXNlcjpmaXh0dXJlLXBhc3M=');
        expect(sanitized).not.toContain('fixture-pass');
        expect(sanitized).not.toContain('fixture-seed');
    });

    it('fails closed when purpose authorization is absent', async () => {
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: () => resolved({ accountId: 'one', revision: revision1 }),
            materializeHeaders: async () => ({ headers: { authorization: 'Bearer ' + ('token-one') }, facts: {},  }),
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const capability: ConnectedAccountRequestAuthSubject = {
            subjectId: 'session:test',
            isCurrent: () => true,
            registerRedaction: () => undefined,
            resolvePurposeUse: () => null,
            listPurposeUses: () => [],
        };

        await expect(owner.lookupRequestAuth({ subject: capability, purpose }))
            .rejects.toBeInstanceOf(ConnectedAccountRequestAuthError);
        await expect(owner.lookupRequestAuth({ subject: capability, purpose }))
            .rejects.toMatchObject({ code: 'request_auth_purpose_forbidden' });
    });

    it('isolates cached headers across distinct bindingAuthority owners while reusing within the same ownerScope', async () => {
        let materializations = 0;
        const ownerScopeA = Object.freeze({});
        const ownerScopeB = Object.freeze({});
        const makeAuthority = (token: string, ownerScope: object) => ({
            ownerScope,
            resolveCurrentBinding: async () => resolved({ accountId: 'default', revision: revision1 }),
            materializeHeaders: async () => {
                materializations += 1;
                return { headers: { authorization: `Bearer ${token}` }, facts: {} };
            },
        });
        const owner = createConnectedAccountRequestAuthService({
            resolveCurrentBinding: async input => input.subject.bindingAuthority!.resolveCurrentBinding(input),
            materializeHeaders: async input => input.subject.bindingAuthority!.materializeHeaders(input),
            refreshAfterAuthFailure: async () => ({ status: 'current_changed' }),
            reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const subjectA1: ConnectedAccountRequestAuthSubject = {
            ...subject(accountBinding('default')),
            subjectId: 'operation:op-a-1',
            bindingAuthority: makeAuthority('token-account-a', ownerScopeA),
        };
        const subjectA2: ConnectedAccountRequestAuthSubject = {
            ...subject(accountBinding('default')),
            subjectId: 'operation:op-a-2',
            bindingAuthority: makeAuthority('token-account-a', ownerScopeA),
        };
        const subjectB: ConnectedAccountRequestAuthSubject = {
            ...subject(accountBinding('default')),
            subjectId: 'operation:op-b-1',
            bindingAuthority: makeAuthority('token-account-b', ownerScopeB),
        };

        const firstA = await owner.lookupRequestAuth({ subject: subjectA1, purpose });
        const secondA = await owner.lookupRequestAuth({ subject: subjectA2, purpose });
        const firstB = await owner.lookupRequestAuth({ subject: subjectB, purpose });

        expect(firstA.headers.authorization).toBe('Bearer token-account-a');
        expect(secondA.headers.authorization).toBe('Bearer token-account-a');
        expect(firstB.headers.authorization).toBe('Bearer token-account-b');
        expect(materializations).toBe(2);
    });
});

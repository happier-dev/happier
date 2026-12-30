import { describe, expect, it, vi } from 'vitest';
import { PluginConnectedAccountAuthenticationModeV2Schema } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';

import { createConnectedAccountAuthenticationAttemptOwner } from './authenticationAttemptOwner.js';
import { createConnectedAccountConfigurationOwner } from './configurationOwner.js';
import { invokeConnectedAccountAuthenticationRuntime } from './authenticationRuntimeDispatcher.js';
import { createConnectedAccountAttemptTransactionAdapters } from './attemptTransactionAdapters.js';
import type {
    ConnectedAccountAttemptTransactionRecord,
    ConnectedAccountAttemptTransactionStoreApi,
} from './attemptTransactionApi.js';
import type {
    ConnectedAccountAuthenticationContext,
    ConnectedAccountAuthenticationModeRuntime,
    ConnectedAccountOAuthBeginRequest,
} from './authenticationTypes.js';
import { createFetchPluginHttpRuntime } from '../plugins/http/fetchTransport.js';

type BrowserFlowKind = 'oauthAuthorizationCode' | 'oauthDeviceCode';

function createBrowserFlowHarness(kind: BrowserFlowKind) {
    const service = { pluginId: 'acme.browser', localId: 'account' };
    const descriptor = PluginConnectedAccountAuthenticationModeV2Schema.parse({
        id: 'browser',
        kind,
        outcomeReconciliation: 'none',
        configuration: {
            scope: 'service',
            changeBehavior: 'reconnect',
            fields: [{
                id: 'tenant',
                title: 'Tenant',
                schema: { type: 'string' },
                required: false,
                secret: false,
            }],
        },
        ...(kind === 'oauthAuthorizationCode'
            ? { pkce: 'required', callbackUrl: 'https://home.example/callback' }
            : {}),
    });
    let networkFailure: 'begin' | 'complete' | null = null;
    let providerHttpStatus = 200;
    let currentOperation: 'begin' | 'complete' = 'begin';
    let attemptSequence = 0;
    let callback: ConnectedAccountOAuthBeginRequest | undefined;
    const transport = createFetchPluginHttpRuntime(async () => {
        if (networkFailure === currentOperation) {
            throw new TypeError('private vendor network failure');
        }
        return new Response('{}', { status: providerHttpStatus });
    });
    const requestVendor = async (operation: 'begin' | 'complete', signal?: AbortSignal) => {
        currentOperation = operation;
        return await transport.request({
            url: 'https://vendor.example.test/oauth',
            method: 'POST',
            redirect: 'error',
        }, { signal });
    };
    const providerRefusal = () => ({
        status: 'unavailable' as const,
        diagnostic: { code: 'vendor_browser_request_refused', severity: 'error' as const },
    });
    const mode: ConnectedAccountAuthenticationModeRuntime<ConnectedAccountAuthenticationContext> =
        kind === 'oauthAuthorizationCode'
            ? {
                kind,
                begin: async (request, _context, options) => {
                    callback = request;
                    const response = await requestVendor('begin', options?.signal);
                    return response.status >= 400
                        ? providerRefusal()
                        : {
                            status: 'awaitingOAuthRedirect' as const,
                            authorizationUrl: 'https://vendor.example.test/authorize',
                        };
                },
                complete: async (_completion, _context, options) => {
                    await requestVendor('complete', options?.signal);
                    return providerRefusal();
                },
                cancel: async () => {},
            }
            : {
                kind,
                begin: async (_context, options) => {
                    const response = await requestVendor('begin', options?.signal);
                    return response.status >= 400
                        ? providerRefusal()
                        : {
                            status: 'awaitingDeviceAuthorization' as const,
                            verificationUri: 'https://vendor.example.test/device',
                            expiresAtMs: 60_000,
                            pollIntervalMs: 1,
                        };
                },
                poll: async () => providerRefusal(),
                cancel: async () => {},
            };

    const records = new Map<string, ConnectedAccountAttemptTransactionRecord>();
    const api: ConnectedAccountAttemptTransactionStoreApi = {
        async read({ attemptId }) {
            return records.get(attemptId) ?? null;
        },
        async create(input) {
            const record = {
                ...input,
                expiresAtMs: input.expiresAtMs ?? 60_000,
                revision: 1,
            };
            records.set(input.attemptId, record);
            return record;
        },
        async replace(input) {
            const record = { ...input, revision: input.expectedRevision + 1 };
            records.set(input.attemptId, record);
            return record;
        },
        async delete({ attemptId }) {
            records.delete(attemptId);
        },
        async listPending() {
            return [];
        },
    };
    const transactions = createConnectedAccountAttemptTransactionAdapters({
        api,
        now: () => 1_000,
        randomBytes: size => new Uint8Array(size),
        generatePkceCodes: async () => ({
            challenge: 'c'.repeat(43),
            verifier: 'v'.repeat(43),
        }),
        seal: async payload => ({ t: 'plain', v: payload }),
        open: async entry => entry.content.t === 'plain' ? entry.content.v : null,
    });
    const configuration = createConnectedAccountConfigurationOwner({
        read: async () => ({ revision: 'configuration-one', values: {}, secretRefs: {} }),
        replace: async () => { throw new Error('No configuration edits'); },
        destroyAttempt: async () => {},
        secrets: {
            admit: async () => {},
            has: async () => false,
            read: async () => null,
        },
        isRuntimeCurrent: () => true,
    });
    const owner = createConnectedAccountAuthenticationAttemptOwner({
        createAttemptId: () => `browser-attempt-${++attemptSequence}`,
        createAccountId: () => 'browser-account',
        now: () => 1_000,
        attemptAddresses: transactions.address,
        oauth: transactions.oauth,
        deviceTransactions: transactions.device,
        configuration,
        accounts: { readExact: async () => null },
        settlement: { settle: async () => { throw new Error('Refused flow must not settle'); } },
        runtime: {
            admit: async () => ({
                service,
                descriptor,
                occurrenceId: 'one',
                sourceCustody: {
                    kind: 'managed',
                    immutableGenerationId: 'artifact-one',
                    installSource: 'archive',
                },
            }),
            isCurrent: () => true,
            invoke: async ({ context, operation }) => invokeConnectedAccountAuthenticationRuntime({
                mode,
                descriptor,
                context,
                operation,
                registerRawForRedaction: () => {},
                invokeCallback: async work => work(),
            }),
        },
    });
    const begin = async () => {
        let response = await owner.beginConnect({ service, modeId: 'browser' });
        if (response.status === 'starting' && response.attemptId) {
            response = await owner.read({ attemptId: response.attemptId, waitForProviderStart: true });
        }
        return response;
    };
    return {
        owner,
        begin,
        readCallback: () => callback,
        setNetworkFailure(value: 'begin' | 'complete' | null) {
            networkFailure = value;
        },
        setProviderHttpStatus(value: number) {
            providerHttpStatus = value;
        },
    };
}

describe('browser provider reachability', () => {
    it.each(['oauthAuthorizationCode', 'oauthDeviceCode'] as const)(
        'ends an unanswered initial %s request with a retryable provider code and permits a fresh attempt',
        async kind => {
            const harness = createBrowserFlowHarness(kind);
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                harness.setNetworkFailure('begin');
                const failed = await harness.begin();
                expect(failed).toMatchObject({
                    status: 'unavailable',
                    code: 'provider_endpoint_unreachable',
                    diagnostic: {
                        code: 'provider_endpoint_unreachable',
                        severity: 'error',
                    },
                });
                expect(warn.mock.calls).toEqual([['provider_endpoint_unreachable']]);
                expect(JSON.stringify({ failed, logs: warn.mock.calls })).not.toContain('private vendor network failure');

                harness.setNetworkFailure(null);
                const restarted = await harness.begin();
                expect(restarted).toMatchObject({
                    status: kind === 'oauthAuthorizationCode'
                        ? 'awaitingOAuth'
                        : 'awaitingDeviceAuthorization',
                });
                expect(restarted.attemptId).not.toBe(failed.attemptId);
            } finally {
                warn.mockRestore();
                await harness.owner.dispose();
            }
        },
    );

    it('keeps a lost token-exchange answer outcome-unknown after OAuth user interaction', async () => {
        const harness = createBrowserFlowHarness('oauthAuthorizationCode');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const awaiting = await harness.begin();
            expect(awaiting).toMatchObject({ status: 'awaitingOAuth' });
            const callback = harness.readCallback();
            expect(callback).toBeDefined();
            harness.setNetworkFailure('complete');
            const failed = await harness.owner.completeOAuth({
                attemptId: awaiting.attemptId!,
                completion: {
                    code: 'user-entered-code',
                    callbackUrl: callback!.callbackUrl,
                    state: callback!.state,
                },
            });
            expect(failed).toMatchObject({
                status: 'reconnectRequired',
                code: 'connected_account_authentication_outcome_unknown',
                diagnostic: { code: 'connected_account_provider_operation_interrupted' },
            });
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
            await harness.owner.dispose();
        }
    });

    it('preserves a provider refusal returned from an initial browser HTTP response', async () => {
        const harness = createBrowserFlowHarness('oauthDeviceCode');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            harness.setProviderHttpStatus(503);
            expect(await harness.begin()).toMatchObject({
                status: 'unavailable',
                code: 'vendor_browser_request_refused',
                diagnostic: { code: 'vendor_browser_request_refused' },
            });
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
            await harness.owner.dispose();
        }
    });
});

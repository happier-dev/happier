import { describe, expect, it } from 'vitest';
import { PluginConnectedAccountAuthenticationModeV2Schema } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createConnectedAccountAuthenticationAttemptOwner } from './authenticationAttemptOwner.js';
import { createConnectedAccountAttemptConfigurationStore, createConnectedAccountConfigurationOwner } from './configurationOwner.js';
import { createConnectedAccountCredentialSettlement } from './credentialSettlement.js';
import { invokeConnectedAccountAuthenticationRuntime } from './authenticationRuntimeDispatcher.js';
import type { ConnectedAccountCompletionObservation } from './authenticationTypes.js';
import { createConnectedAccountAttemptTransactionAdapters } from './attemptTransactionAdapters.js';
import { ConnectedAccountAttemptTransactionApiError, type ConnectedAccountAttemptTransactionRecord,
    type ConnectedAccountAttemptTransactionStoreApi } from './attemptTransactionApi.js';

// Review probes composed through real attempt/configuration/settlement owners;
// only provider and persistence transports are synthetic boundaries.
describe('admitted authentication settlement', () => {
    it('opens a fresh manual configuration draft with one transaction request', async () => {
        const service = { pluginId: 'acme.review', localId: 'account' };
        const descriptor = PluginConnectedAccountAuthenticationModeV2Schema.parse({
            id: 'manual', kind: 'manual', credentialOrigin: 'authentication', outcomeReconciliation: 'none',
            fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
            configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [
                { id: 'team', title: 'Team', schema: { type: 'string' }, required: false, secret: false },
            ] },
        });
        const requests: string[] = [];
        let record: ConnectedAccountAttemptTransactionRecord | null = null;
        const transactions = createConnectedAccountAttemptTransactionAdapters({
            api: {
                async read() { requests.push('GET'); return record; },
                async create(input) {
                    requests.push('POST');
                    if (record) throw new ConnectedAccountAttemptTransactionApiError('connected_account_attempt_transaction_conflict');
                    return record = { ...input, expiresAtMs: 60_000, revision: 1 };
                },
                async replace() { throw new Error('Fresh draft must not replace a transaction'); },
                async delete() { throw new Error('Fresh draft must not delete a transaction'); },
                async listPending() { return []; },
            },
            randomBytes: size => new Uint8Array(size),
            generatePkceCodes: async () => { throw new Error('Manual flow must not request PKCE'); },
            seal: async payload => ({ t: 'plain', v: payload }),
            open: async entry => entry.content.t === 'plain' ? entry.content.v : null,
        });
        const store = createConnectedAccountAttemptConfigurationStore({ createRevision: () => 'configuration-one', transactions });
        const createOwner = () => createConnectedAccountAuthenticationAttemptOwner({
            createAttemptId: () => 'attempt-one', createAccountId: () => 'account-one', now: () => 1000,
            attemptAddresses: transactions.address, accounts: { readExact: async () => null },
            configuration: createConnectedAccountConfigurationOwner({
                read: target => target.kind === 'attempt' ? store.read(target) : Promise.resolve(null),
                replace: async () => { throw new Error('Configuration has not been submitted'); },
                destroyAttempt: store.destroy, secrets: { admit: async () => {}, has: async () => false, read: async () => null },
                isRuntimeCurrent: () => true,
            }),
            runtime: {
                admit: async () => ({ service, descriptor, occurrenceId: 'one',
                    sourceCustody: { kind: 'managed', immutableGenerationId: 'artifact-one', installSource: 'archive' } }),
                isCurrent: () => true,
                invoke: async () => { throw new Error('Draft must not invoke provider'); },
            },
            settlement: { settle: async () => { throw new Error('Draft must not settle credentials'); } },
            oauth: transactions.oauth, deviceTransactions: transactions.device,
        });
        const owner = createOwner();
        const replacement = createOwner();
        const duplicate = createOwner();
        try {
            const begun = await owner.beginConnect({ service, modeId: 'manual' });
            expect(begun).toMatchObject({ status: 'configurationRequired', attemptId: 'attempt-one' });
            expect(requests).toEqual(['POST']);
            owner.dispose();
            const published = record;
            expect(await duplicate.beginConnect({ service, modeId: 'manual' })).toMatchObject({ status: 'unavailable' });
            expect(requests).toEqual(['POST', 'POST']);
            expect(record).toBe(published);
            expect(await replacement.read({ attemptId: 'attempt-one' })).toEqual(begun);
        } finally { owner.dispose(); duplicate.dispose(); replacement.dispose(); }
    });

    it.each(['begin', 'submit', 'restore'] as const)('retains transaction failure causes during %s without disclosing transport data', async stage => {
        const service = { pluginId: 'acme.review', localId: 'account' };
        const descriptor = PluginConnectedAccountAuthenticationModeV2Schema.parse({
            id: 'manual', kind: 'manual', credentialOrigin: 'authentication', outcomeReconciliation: 'none', fields: [],
        });
        let failRead = stage === 'restore';
        const unavailable = () => Object.assign(new Error('private transport body'), {
            response: { status: 503, data: { error: 'database_transaction_timeout', private: 'private transport body' } },
        });
        let record: ConnectedAccountAttemptTransactionRecord | null = null;
        const api: ConnectedAccountAttemptTransactionStoreApi = {
            async read() {
                if (failRead) throw unavailable();
                return record;
            },
            async create(input) {
                if (stage === 'begin') throw unavailable();
                return record = { ...input, expiresAtMs: 60_000, revision: 1 };
            },
            async replace(input) { return record = { ...input, revision: input.expectedRevision + 1 }; },
            async delete() { record = null; }, async listPending() { return []; },
        };
        const transactions = createConnectedAccountAttemptTransactionAdapters({ api,
            now: () => 1000, randomBytes: size => new Uint8Array(size),
            generatePkceCodes: async () => { throw new Error('manual flow must not request PKCE'); },
            seal: async payload => ({ t: 'plain', v: payload }),
            open: async entry => entry.content.t === 'plain' ? entry.content.v : null,
        });
        const configuration = createConnectedAccountConfigurationOwner({
            read: async () => null, replace: async () => { throw new Error('unused'); },
            destroyAttempt: async () => {}, secrets: { admit: async () => {}, has: async () => false, read: async () => null },
            isRuntimeCurrent: () => true,
        });
        const owner = createConnectedAccountAuthenticationAttemptOwner({
            createAttemptId: () => 'attempt-one', createAccountId: () => 'account-one', now: () => 1000,
            attemptAddresses: transactions.address, configuration, accounts: { readExact: async () => null },
            runtime: {
                admit: async () => ({ service, descriptor, occurrenceId: 'one',
                    sourceCustody: { kind: 'managed', immutableGenerationId: 'artifact-one', installSource: 'archive' } }),
                isCurrent: () => true,
                invoke: async () => { throw new Error('failed custody must not invoke provider'); },
            },
            settlement: { settle: async () => { throw new Error('failed custody must not settle credentials'); } },
            oauth: { create: async () => { throw new Error('manual flow must not create OAuth'); } },
        });
        try {
            let response;
            if (stage === 'restore') response = await owner.ensureRestored({ attemptId: 'attempt-one' });
            else {
                response = await owner.beginConnect({ service, modeId: 'manual' });
                if (stage === 'submit') {
                    expect(response.status).toBe('awaitingManual');
                    failRead = true;
                    response = await owner.submitManual({ attemptId: 'attempt-one', fields: {} });
                }
            }
            expect(response).toMatchObject({ status: 'unavailable', diagnostic: { details: {
                failureCause: { httpStatus: 503, errorCode: 'database_transaction_timeout' },
            } } });
            expect(JSON.stringify(response)).not.toContain('private transport body');
        } finally { owner.dispose(); }
    });

    it('publishes service-neutral legacy refusals while retaining the private diagnostic', async () => {
        const service = { pluginId: 'acme.review', localId: 'account' };
        const descriptor = PluginConnectedAccountAuthenticationModeV2Schema.parse({
            id: 'manual', kind: 'manual', credentialOrigin: 'authentication', outcomeReconciliation: 'none', fields: [],
        });
        for (const [legacy, current] of [
            ['claude_subscription_oauth_identity_mismatch', 'connected_account_reconnect_provider_identity_mismatch'],
            ['claude_subscription_refresh_token_unavailable', 'connect_reconnect_required'],
            ['current_plugin_diagnostic', 'current_plugin_diagnostic'],
        ] as const) {
            const diagnostic = { code: legacy, severity: 'error' as const };
            const settlement = createConnectedAccountCredentialSettlement({
                now: () => 1000, resolveAccountMode: async () => 'plain',
                seal: (_kind, _mode, payload) => ({ t: 'plain', v: payload }),
                open: (_kind, _mode, envelope) => envelope.t === 'plain' ? envelope.v : null,
                parseConfigurationContent: value => value,
                mutateCredential: async () => { throw new Error('refused authentication must not write'); },
                mutateCredentialHealth: async () => {}, readCredential: async () => null,
                readConfiguration: async () => null, readHttpStatus: () => null, readFailureCode: () => null,
            });
            const configuration = createConnectedAccountConfigurationOwner({
                read: async () => null, replace: async () => { throw new Error('unused'); },
                destroyAttempt: async () => {}, secrets: { admit: async () => {}, has: async () => false, read: async () => null },
                isRuntimeCurrent: () => true,
            });
            const owner = createConnectedAccountAuthenticationAttemptOwner({
                createAttemptId: () => 'attempt-one', createAccountId: () => 'account-one', now: () => 1000,
                attemptAddresses: { acknowledge: async () => ({ expiresAtMs: 60000 }), read: async () => null, clear: async () => {} },
                accounts: { readExact: async () => null }, configuration, settlement,
                runtime: {
                    admit: async () => ({ service, descriptor, occurrenceId: 'one',
                        sourceCustody: { kind: 'managed', immutableGenerationId: 'artifact-one', installSource: 'archive' } }),
                    isCurrent: () => true,
                    invoke: async ({ context, operation }) => invokeConnectedAccountAuthenticationRuntime({
                        descriptor, operation, context, registerRawForRedaction: () => {},
                        invokeCallback: async work => await work(),
                        mode: { kind: 'manual', complete: async () => ({ status: 'rejected', diagnostic }) },
                    }),
                },
                oauth: { create: async () => { throw new Error('unused'); } },
            });
            try {
                expect((await owner.beginConnect({ service, modeId: 'manual' })).status).toEqual('awaitingManual');
                const result = await owner.submitManual({ attemptId: 'attempt-one', fields: {} });
                if (result.status !== 'rejected') throw new Error(`Expected rejected, received ${result.status}`);
                expect(result.code).toEqual(current);
                expect(result.diagnostic).toEqual(diagnostic);
            } finally { await owner.dispose(); }
        }
    });
    it.each(([
        ['connect', 'none'], ['reconnect', 'none'], ['connect', 'lost-write-ack'],
        ['reconnect', 'lost-write-ack'], ['reconnect', 'lost-health-ack'], ['connect', 'configuration-offline'],
        ['reconnect', 'credential-replaced'], ['connect', 'publication-failed'],
    ] as const).flatMap(([intent, fault]) => (['token', 'oauth'] as const).map(credentialKind => [intent, fault, credentialKind] as const)))('%s recovers %s without replaying provider work (%s)', async (intent, fault, credentialKind) => {
        const service = { pluginId: 'acme.review', localId: 'account' };
        const account = { service, accountId: 'account-one' };
        const before = 'csr_0123456789ABCDEFGHJKMNPQRS';
        const after = 'csr_123456789ABCDEFGHJKMNPQRST';
        const completionObservation: ConnectedAccountCompletionObservation = { v: 1, providerId: 'acme.review/account',
            observedAtMs: 1000, fetchedAtMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_empty', meters: [] };
        const publications: Parameters<NonNullable<Parameters<typeof createConnectedAccountCredentialSettlement>[0]['onSettled']>>[0][] = [];
        const descriptor = PluginConnectedAccountAuthenticationModeV2Schema.parse({
            id: 'manual', kind: 'manual', credentialOrigin: 'authentication', outcomeReconciliation: 'none',
            ...(credentialKind === 'oauth' ? { accessOnlyExport: {
                contractVersion: 'happier.team-credential-access-only-connected-account-direct.v1',
                accessTokenKey: 'token', expiresAtMsKey: 'expiresAtMs', metadataKeys: [],
            } } : { directExport: { contractVersion: 'happier.team-credential-manual-connected-account-direct.v1' } }),
            fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: false }],
            configuration: { scope: 'service', changeBehavior: 'reconnect', fields: [
                { id: 'tenant', title: 'Tenant', schema: { type: 'string' }, required: true, secret: false },
            ] },
        });
        let stored: ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse> | null = intent === 'reconnect'
            ? QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account, authenticationModeId: 'manual',
                revisionSemantics: 'revisioned', credentialRevision: before, configurationRevision: null,
                content: { t: 'plain', v: { v: 1, values: { token: 'old' } } }, metadata: { displayName: 'Review', scopes: [] } }) : null;
        let faultActive = false;
        const counts = { configurationReads: 0, credentialReads: 0, providerCalls: 0, writes: 0 };
        const settlement = createConnectedAccountCredentialSettlement({
            now: () => 1000, resolveAccountMode: async () => 'plain',
            seal: (_kind, _mode, payload) => ({ t: 'plain', v: payload }),
            open: (_kind, _mode, envelope) => {
                if (envelope.t !== 'plain') throw new Error('wrong envelope mode');
                return envelope.v;
            },
            parseConfigurationContent: value => value,
            mutateCredential: async mutation => {
                counts.writes++;
                expect(mutation.directExportContract).toBe(credentialKind === 'oauth'
                    ? 'happier.team-credential-access-only-connected-account-direct.v1'
                    : 'happier.team-credential-manual-connected-account-direct.v1');
                if (stored && mutation.expectedCredentialRevision !== stored.credentialRevision) {
                    throw Object.assign(new Error('superseded'), { status: 409, code: 'connect_credential_mutation_superseded' });
                }
                stored = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account, authenticationModeId: 'manual',
                    revisionSemantics: 'revisioned', credentialRevision: after, configurationRevision: null,
                    content: mutation.content, metadata: mutation.metadata });
                if (fault === 'lost-write-ack' && faultActive) throw new Error('lost-write-ack');
                return { success: true, credentialRevision: after, configurationRevision: null };
            },
            mutateCredentialHealth: async () => {
                if (fault === 'lost-health-ack' && faultActive) throw new Error('lost-health-ack');
            },
            readCredential: async () => {
                if (faultActive) throw new Error('read-offline');
                return stored;
            },
            readConfiguration: async () => null,
            readHttpStatus: error => error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : null,
            readFailureCode: error => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : null,
            onSettled: async input => {
                publications.push(input);
                if (fault === 'publication-failed') throw new Error('publication-failed');
            },
        });
        const configuration = createConnectedAccountConfigurationOwner({
            read: async () => {
                counts.configurationReads++;
                if (fault === 'configuration-offline' && faultActive) throw new Error('read-offline');
                return { revision: 'configuration-one', values: { tenant: 'review' }, secretRefs: {} };
            },
            replace: async () => { throw new Error('unused'); }, destroyAttempt: async () => {},
            secrets: { admit: async () => {}, has: async () => false, read: async () => null }, isRuntimeCurrent: () => true,
        });
        const owner = createConnectedAccountAuthenticationAttemptOwner({
            createAttemptId: () => 'attempt-one', createAccountId: () => account.accountId, now: () => 1000,
            attemptAddresses: { acknowledge: async () => ({ expiresAtMs: 60000 }), read: async () => null, clear: async () => {} },
            accounts: { readExact: async () => {
                counts.credentialReads++;
                return stored?.revisionSemantics === 'revisioned' ? { account, authenticationModeId: 'manual', credentialRevision: stored.credentialRevision,
                    configurationRevision: null } : null;
            } }, configuration,
            runtime: {
                admit: async () => ({ service, descriptor, occurrenceId: 'one', sourceCustody: {
                    kind: 'managed', immutableGenerationId: 'artifact-one', installSource: 'archive' } }),
                isCurrent: () => true,
                invoke: async ({ context, operation }) => invokeConnectedAccountAuthenticationRuntime({
                    descriptor, operation, context, registerRawForRedaction: () => {}, invokeCallback: async work => await work(),
                    mode: { kind: 'manual', complete: async (_input, callbackContext) => {
                        counts.providerCalls++;
                        await callbackContext.attemptCredentials.set('token', 'verified');
                        return { status: 'connected', credentialKind, accountId: account.accountId,
                            displayName: 'Review', scopes: [], completionObservation,
                            rawResponse: { access_token: 'private-provider-response' } };
                    } },
                }),
            },
            oauth: { create: async () => { throw new Error('unused'); } }, settlement,
        });
        try {
            expect((intent === 'connect' ? await owner.beginConnect({ service, modeId: 'manual' })
                : await owner.beginReconnect({ account })).status).toBe('awaitingManual');
            const admittedReads = { configuration: counts.configurationReads, credential: counts.credentialReads };
            if (fault === 'credential-replaced' && stored?.revisionSemantics === 'revisioned') stored = { ...stored, credentialRevision: after };
            faultActive = fault !== 'none';
            const first = await owner.submitManual({ attemptId: 'attempt-one', fields: { token: 'verified' } });
            expect(first.status).toBe(fault === 'credential-replaced' ? 'conflict'
                : fault === 'none' || fault === 'configuration-offline' || fault === 'publication-failed' ? 'connected' : 'outcomeUnknown');
            faultActive = false;
            expect(await owner.reconcile({ attemptId: 'attempt-one' })).toMatchObject(fault === 'credential-replaced'
                ? { status: 'conflict', code: 'connect_credential_mutation_superseded' } : { status: 'connected', account });
            if (fault === 'credential-replaced') expect(stored?.content).toEqual({ t: 'plain', v: { v: 1, values: { token: 'old' } } });
            else expect(stored?.metadata).toMatchObject({ kind: credentialKind });
            expect(counts.providerCalls).toBe(1);
            expect(counts.writes).toBe(1);
            expect(counts.configurationReads).toBe(admittedReads.configuration);
            expect(counts.credentialReads).toBe(admittedReads.credential);
            expect(publications).toEqual(fault === 'credential-replaced' ? [] : [{ account, accountMode: 'plain',
                credentialRevision: after, configurationRevision: null,
                completionObservation: { snapshot: completionObservation, acquiredAtMs: 1000 } }]);
            expect(JSON.stringify(stored)).not.toContain('completionObservation');
            expect(JSON.stringify(stored)).not.toContain('private-provider-response');
            expect(JSON.stringify(publications)).not.toContain('private-provider-response');
        } finally { await owner.dispose(); }
    });
});

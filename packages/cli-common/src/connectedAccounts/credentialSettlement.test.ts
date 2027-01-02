import { describe, expect, it } from 'vitest';
import { sealQualifiedConnectedAccountContentEnvelope, openQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { parseQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { createConnectedAccountCredentialSettlement } from './credentialSettlement.js';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountCredentialHealthPatchV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

describe('Connected Account credential settlement', () => {
    it.each(['subscription', 'apiKey', undefined] as const)('stores the reported access mode and leaves unknown mode absent (%s)', async accessMode => {
        type Mutation = Parameters<Parameters<typeof createConnectedAccountCredentialSettlement>[0]['mutateCredential']>[0];
        let written: Mutation | undefined;
        const owner = createConnectedAccountCredentialSettlement({
            now: () => 1, resolveAccountMode: async () => 'plain',
            seal: (kind, _mode, payload) => sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', payload,
                randomBytes: length => new Uint8Array(length) }),
            open: (kind, _mode, envelope) => openQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', envelope }),
            parseConfigurationContent: value => value,
            mutateCredential: async mutation => { written = mutation; return { success: true,
                credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null }; },
            mutateCredentialHealth: async () => {}, readCredential: async () => null, readConfiguration: async () => null,
            readHttpStatus: () => null, readFailureCode: () => null,
        });
        const request = { intent: 'connect' as const, service: { pluginId: 'acme.cloud', localId: 'api' }, accountId: 'selected',
            authenticationModeId: 'device', expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null,
            expectedConfigurationRevision: 'unconfigured', credentialKind: 'oauth' as const,
            sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'artifact-1', installSource: 'archive' as const },
            stagedCredentials: { token: 'synthetic-token' }, displayName: 'Cloud', scopes: [],
            ...(accessMode ? { accessMode } : {}),
        };
        expect(await owner.settle(request)).toMatchObject({ status: 'connected' });
        if (accessMode) expect(written?.metadata).toMatchObject({ accessMode });
        else expect(written?.metadata).not.toHaveProperty('accessMode');
    });
    it.each([true, false])('stores the observed additional-key fact without inferring it from credential material (%s)', async includesApiKey => {
        type Mutation = Parameters<Parameters<typeof createConnectedAccountCredentialSettlement>[0]['mutateCredential']>[0];
        let written: Mutation | undefined;
        const owner = createConnectedAccountCredentialSettlement({
            now: () => 1, resolveAccountMode: async () => 'plain',
            seal: (kind, _mode, payload) => sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', payload,
                randomBytes: length => new Uint8Array(length) }),
            open: (kind, _mode, envelope) => openQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', envelope }),
            parseConfigurationContent: value => value,
            mutateCredential: async mutation => { written = mutation; return { success: true,
                credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null }; },
            mutateCredentialHealth: async () => {}, readCredential: async () => null, readConfiguration: async () => null,
            readHttpStatus: () => null, readFailureCode: () => null,
        });
        const request = { intent: 'connect' as const, service: { pluginId: 'acme.cloud', localId: 'api' }, accountId: 'selected',
            authenticationModeId: 'device', expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null,
            expectedConfigurationRevision: 'unconfigured',
            sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'artifact-1', installSource: 'archive' as const },
            stagedCredentials: { accountToken: 'synthetic-token', inferenceKey: 'synthetic-key' }, displayName: 'Cloud', scopes: [],
            ...(includesApiKey ? { includesApiKey: true as const } : {}),
        };
        expect(await owner.settle(request)).toMatchObject({ status: 'connected' });
        if (includesApiKey) expect(written?.metadata).toMatchObject({ includesApiKey: true });
        else expect(written?.metadata).not.toHaveProperty('includesApiKey');
    });
    it.each(['acknowledged', 'reconciled', 'reconciled-oauth-metadata', 'health-conflict', 'health-unknown', 'credential-conflict'] as const)('settles reconnect health before reporting a recovered Account (%s)', async outcome => {
        const oauth = outcome === 'reconciled-oauth-metadata';
        const service = oauth ? { pluginId: 'happier.agent.codex', localId: 'openai-codex' }
            : { pluginId: 'acme.cloud', localId: 'api' };
        const authenticationModeId = oauth ? 'oauth' : 'api-key';
        const account = { service, accountId: 'selected' };
        const beforeRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
        const afterRevision = 'csr_123456789ABCDEFGHJKMNPQRST';
        let credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account,
            authenticationModeId, revisionSemantics: 'revisioned', credentialRevision: beforeRevision,
            configurationRevision: null, content: { t: 'plain', v: { v: 1, values: { token: 'old' } } },
            metadata: { displayName: 'Cloud', scopes: [] },
            health: { v: 1, status: 'needs_reauth', reconnectRequired: true, providerErrorCode: 'login_failed' } });
        let published = false;
        let reads = 0;
        const healthPatches: ReturnType<typeof QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse>[] = [];
        // These adapters model credential/health HTTP CAS: replacing credential
        // bytes retains server health until the separate fenced health effect.
        const persistence = {
            now: () => 1, resolveAccountMode: async () => 'plain' as const,
            seal: (kind: 'credential' | 'configuration', _accountMode: 'plain' | 'e2ee', payload: unknown) =>
                sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', payload, randomBytes: length => new Uint8Array(length) }),
            open: (kind: 'credential' | 'configuration', _accountMode: 'plain' | 'e2ee', envelope: typeof credential.content) =>
                openQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', envelope }),
            parseConfigurationContent: (value: unknown) => value,
            mutateCredential: async (mutation: Parameters<Parameters<typeof createConnectedAccountCredentialSettlement>[0]['mutateCredential']>[0]) => {
                if (outcome === 'credential-conflict') throw Object.assign(new Error('private response body'), {
                    status: 409, code: 'connect_credential_mutation_superseded', reason: 'credential_revision_mismatch',
                });
                credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...credential,
                    credentialRevision: afterRevision, content: mutation.content, metadata: mutation.metadata });
                if (outcome === 'reconciled' || oauth) throw new Error('credential_ack_lost');
                return { success: true as const, credentialRevision: afterRevision, configurationRevision: null };
            },
            mutateCredentialHealth: async (patch: ReturnType<typeof QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse>) => {
                healthPatches.push(patch);
                expect(patch).toEqual({ ref: account, expectedCredentialRevision: afterRevision,
                    expectedConfigurationRevision: null, health: { v: 1, status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: 1 } });
                if (outcome === 'health-conflict') throw Object.assign(new Error('health_revision_conflict'), { code: 'revision_conflict' });
                if (outcome === 'health-unknown') throw new Error('health_ack_lost');
                credential = { ...credential, health: patch.health };
            },
            readCredential: async () => { reads += 1; return credential; }, readConfiguration: async () => null,
            readHttpStatus: (error: unknown) => error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : null,
            readFailureReason: (error: unknown) => error && typeof error === 'object' && 'reason' in error ? error.reason : null,
            readFailureCode: (error: unknown) => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : null,
            onSettled: async () => { expect(credential.health?.status).toBe('connected'); published = true; },
        };
        const owner = createConnectedAccountCredentialSettlement(persistence);
        const settlement = owner.settle({ intent: 'reconnect', service, accountId: account.accountId, authenticationModeId,
            expectedCredentialRevision: beforeRevision, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
            sourceCustody: { kind: 'managed', immutableGenerationId: 'artifact-1', installSource: 'archive' },
            ...(oauth ? { credentialKind: 'oauth', providerIdentity: { accountId: 'provider-account' },
                stagedCredentials: { accessToken: 'new-access', refreshToken: 'new-refresh', providerAccountId: '' } }
                : { stagedCredentials: { token: 'verified-new' } }),
            displayName: 'Cloud', scopes: [] });
        if (outcome === 'health-unknown') {
            await expect(settlement).rejects.toThrow('health_ack_lost');
            expect(healthPatches).toHaveLength(1);
            expect(reads).toBe(0);
            expect(published).toBe(false);
            return;
        }
        if (outcome === 'credential-conflict') {
            expect(await settlement).toEqual({ status: 'conflict', code: 'connect_credential_mutation_superseded.credential_revision_mismatch' });
            expect(healthPatches).toEqual([]);
            expect(published).toBe(false);
            return;
        }
        const result = await settlement;
        expect(result).toEqual(outcome === 'health-conflict'
            ? { status: 'conflict', code: 'connected_account_settlement_conflict' } : { status: 'connected', account });
        expect(healthPatches).toHaveLength(1);
        expect(credential.health?.status).toBe(outcome === 'health-conflict' ? 'needs_reauth' : 'connected');
        expect(published).toBe(outcome !== 'health-conflict');
    });
    it.each(['applied', 'revision_conflict', 'unavailable', 'read_failed', 'unconfigured'] as const)('rotates the held key in the credential write itself (%s)', async status => {
        const service = { pluginId: 'acme.cloud', localId: 'api' };
        const account = { service, accountId: 'held' };
        const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
        const rotations: (readonly Readonly<{ resourceId: string; value: string }>[])[] = [];
        // The resource owner seals the new value; settlement only carries it.
        const sealedRotation = { t: 'encrypted' as const, c: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH' };
        const writes: Parameters<Parameters<typeof createConnectedAccountCredentialSettlement>[0]['mutateCredential']>[0][] = [];
        const held = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account,
            authenticationModeId: 'api-key', revisionSemantics: 'revisioned', credentialRevision, configurationRevision: null,
            content: { t: 'plain', v: { v: 1, values: { organization: 'old-org' },
                secretRefs: { token: formatSharedSavedSecretRefV1('held-key') } } }, metadata: { displayName: 'Old', scopes: [] } });
        const owner = createConnectedAccountCredentialSettlement({
            now: () => 1, resolveAccountMode: async () => 'plain',
            seal: (kind, _accountMode, payload) => sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', payload,
                randomBytes: length => new Uint8Array(length) }),
            open: (kind, _accountMode, envelope) => openQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', envelope }),
            parseConfigurationContent: value => value,
            mutateCredentialHealth: async () => {},
            prepareCredentialSecretRotations: status === 'unconfigured' ? undefined : async ({ secrets }: Readonly<{ secrets: readonly Readonly<{ resourceId: string; value: string }>[] }>) => {
                rotations.push(secrets);
                if (status === 'revision_conflict' || status === 'read_failed') throw Object.assign(new Error(status), { code: status });
                if (status === 'unavailable') return { status };
                return { status: 'prepared' as const, updates: secrets.map(secret => ({ resourceId: secret.resourceId, expectedRevision: 2,
                    displayName: 'Cloud key', kind: 'apiKey' as const, storedContent: sealedRotation })) };
            },
            promoteCredentialSecrets: async () => { throw new Error('held_resource_replaced'); },
            mutateCredential: async mutation => { writes.push(mutation); return { success: true,
                credentialRevision: 'csr_123456789ABCDEFGHJKMNPQRST', configurationRevision: null }; },
            readCredential: async () => {
                if (status === 'read_failed') throw new TypeError('private credential read detail');
                return held;
            },
            readConfiguration: async () => null,
            readHttpStatus: () => null, readFailureCode: error => error && typeof error === 'object' && 'code' in error
                && typeof error.code === 'string' ? error.code : null,
        });
        const request = { intent: 'reconnect' as const, service, accountId: account.accountId, authenticationModeId: 'api-key',
            expectedCredentialRevision: credentialRevision, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
            sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'artifact-1', installSource: 'archive' as const },
            stagedCredentials: { token: 'rotated-key', organization: 'new-org' },
            credentialSecretResources: { token: { resourceId: 'unused-new-key', displayName: 'Cloud key' } }, displayName: 'Cloud', scopes: [] };
        if (status === 'applied') {
            expect(await owner.settle(request)).toEqual({ status: 'connected', account });
            expect(writes).toHaveLength(1);
            expect(writes[0]).toMatchObject({ savedSecretResourceIds: ['held-key'], metadata: { displayName: 'Cloud' },
                expectedCredentialRevision: credentialRevision,
                savedSecretResourceUpdates: [{ resourceId: 'held-key', expectedRevision: 2, storedContent: sealedRotation }],
                content: { t: 'plain', v: { values: { organization: 'new-org' }, secretRefs: { token: formatSharedSavedSecretRefV1('held-key') } } } });
            expect(JSON.stringify(writes)).not.toContain('rotated-key');
        } else if (status === 'unconfigured') {
            await expect(owner.settle(request)).resolves.toEqual({ status: 'unavailable', code: 'connected_account_credential_secret_rotation_unavailable' });
            expect(writes).toEqual([]);
            expect(rotations).toEqual([]);
            return;
        } else if (status === 'read_failed') {
            const result = await owner.settle(request);
            expect(result).toMatchObject({ status: 'unavailable', code: 'connected_account_credential_persistence_unavailable',
                diagnostic: { details: { failureCause: { phase: 'connected_account.credential.held_credential_read', errorClass: 'TypeError' } } } });
            expect(JSON.stringify(result)).not.toContain('private credential read detail');
            expect(writes).toEqual([]);
            expect(rotations).toEqual([]);
            return;
        } else {
            expect(await owner.settle(request)).toEqual(status === 'unavailable'
                ? { status: 'unavailable', code: 'connected_account_credential_secret_rotation_unavailable' }
                : { status: 'conflict', code: 'connected_account_settlement_conflict' });
            expect(writes).toEqual([]);
        }
        expect(rotations).toEqual([[{ resourceId: 'held-key', value: 'rotated-key' }]]);
    });
    it('stores a verified selected key as its reference, with the exact selected revision only on the write', async () => {
        type Mutation = Parameters<Parameters<typeof createConnectedAccountCredentialSettlement>[0]['mutateCredential']>[0];
        const writes: Mutation[] = [];
        const service = { pluginId: 'acme.cloud', localId: 'api' };
        const account = { service, accountId: 'selected' };
        const selection = { ref: formatSharedSavedSecretRefV1('held-key'), resourceRevision: 4 };
        const owner = createConnectedAccountCredentialSettlement({
            now: () => 1, resolveAccountMode: async () => 'plain',
            seal: (kind, _accountMode, payload) => sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', payload,
                randomBytes: length => new Uint8Array(length) }),
            open: (kind, _accountMode, envelope) => openQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', envelope }),
            parseConfigurationContent: value => value,
            mutateCredentialHealth: async () => {},
            mutateCredential: async mutation => { writes.push(mutation); return { success: true,
                credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null }; },
            readCredential: async () => null, readConfiguration: async () => null,
            readHttpStatus: () => null, readFailureCode: () => null,
        });
        expect(await owner.settle({ intent: 'connect', service, accountId: account.accountId, authenticationModeId: 'api-key',
            expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
            sourceCustody: { kind: 'managed', immutableGenerationId: 'artifact-1', installSource: 'archive' },
            stagedCredentials: { token: 'verified-selected-key' }, credentialSecretRefs: { token: selection },
            displayName: 'Cloud', scopes: [] })).toEqual({ status: 'connected', account });
        expect(writes).toHaveLength(1);
        const written = writes[0]!;
        expect(JSON.stringify(written)).not.toContain('verified-selected-key');
        expect(written).toMatchObject({ savedSecretResourceIds: ['held-key'], savedSecretRevisions: [{ resourceId: 'held-key', expectedRevision: 4 }] });
        const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: account, authenticationModeId: 'api-key',
            plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: written.content }) });
        expect(payload).toEqual({ v: 1, values: {}, secretRefs: { token: selection.ref } });
    });
    it.each([
        ['refused write', true], ['refused key promotion', true], ['refused write', false],
    ] as const)('names the account that is already connected when it is added again (%s, exists: %s)', async (path, exists) => {
        const account = { service: { pluginId: 'acme.cloud', localId: 'api' }, accountId: 'bot-1' };
        const held = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account, authenticationModeId: 'api-key',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
            content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
                payload: { v: 1, values: { token: 'first-key' } }, randomBytes: length => new Uint8Array(length) }),
            metadata: { kind: 'token', displayName: 'Bot', scopes: [] }, health: { v: 1, status: 'connected', reconnectRequired: false } });
        const owner = createConnectedAccountCredentialSettlement({
            now: () => 1, resolveAccountMode: async () => 'plain',
            seal: (kind, _accountMode, payload) => sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', payload,
                randomBytes: length => new Uint8Array(length) }),
            open: (kind, _accountMode, envelope) => openQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', envelope }),
            parseConfigurationContent: value => value,
            mutateCredentialHealth: async () => {},
            mutateCredential: async () => { throw new Error('refused'); },
            promoteCredentialSecrets: async () => ({ status: 'conflict' }),
            readCredential: async () => exists ? held : null, readConfiguration: async () => null,
            readHttpStatus: () => 409, readFailureCode: () => 'connect_credential_mutation_superseded',
            readFailureReason: () => 'credential_revision_mismatch',
        });
        expect(await owner.settle({ intent: 'connect', service: account.service, accountId: account.accountId, authenticationModeId: 'api-key',
            expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
            sourceCustody: { kind: 'managed', immutableGenerationId: 'artifact-1', installSource: 'archive' },
            stagedCredentials: { token: 'second-key' },
            ...(path === 'refused key promotion' ? { credentialSecretResources: { token: { resourceId: 'one-key', displayName: 'Key' } } } : {}),
            displayName: 'Bot', scopes: [] })).toEqual(exists ? { status: 'conflict', code: 'connected_account_already_connected',
            diagnostic: { code: 'connected_account_already_connected', severity: 'info', details: { accountId: 'bot-1' } } }
            : { status: 'conflict', code: 'connect_credential_mutation_superseded.credential_revision_mismatch' });
    });
    it.each(['applied', 'missing', 'invalid', 'unavailable'] as const)(
        'settles entered keys atomically or reports the promotion failure (%s)', async status => {
        const writes: unknown[] = [];
        const promotions: Parameters<NonNullable<Parameters<typeof createConnectedAccountCredentialSettlement>[0]['promoteCredentialSecrets']>>[0][] = [];
        const service = { pluginId: 'acme.cloud', localId: 'api' };
        const account = { service, accountId: 'account-one' };
        const owner = createConnectedAccountCredentialSettlement({
            now: () => 1, resolveAccountMode: async () => 'plain',
            seal: (kind, _accountMode, payload) => sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', payload,
                randomBytes: length => new Uint8Array(length) }),
            open: (kind, _accountMode, envelope) => openQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', envelope }),
            parseConfigurationContent: value => value,
            mutateCredentialHealth: async () => {},
            mutateCredential: async mutation => { writes.push(mutation); throw new Error('raw_credential_write'); },
            promoteCredentialSecrets: status === 'missing' ? undefined : async input => {
                promotions.push(input);
                if (status !== 'applied') return { status };
                return { status: 'applied' as const, credential: { success: true as const,
                    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null } };
            },
            readCredential: async () => null, readConfiguration: async () => null,
            readHttpStatus: () => null, readFailureCode: () => null,
        });
        const result = await owner.settle({ intent: 'connect', service, accountId: account.accountId, authenticationModeId: 'api-key',
            expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
            sourceCustody: { kind: 'managed', immutableGenerationId: 'artifact-1', installSource: 'archive' },
            stagedCredentials: { token: 'entered-key', organization: 'org-one' },
            credentialSecretResources: { token: { resourceId: 'one-key', displayName: 'Cloud key' } },
            displayName: 'Cloud', scopes: [] });
        expect(writes).toEqual([]);
        if (status !== 'applied') {
            expect(result).toMatchObject({ status: 'unavailable', code: status === 'missing'
                ? 'connected_account_credential_secret_promotion_unconfigured'
                : 'connected_account_credential_secret_promotion_refused' });
            if (status !== 'missing') expect(result).toMatchObject({ diagnostic: { details: {
                failureCause: { phase: 'connected_account.credential.secret_promotion', errorCode: status },
            } } });
            return;
        }
        expect(result).toEqual({ status: 'connected', account });
        expect(promotions).toHaveLength(1);
        const promotion = promotions[0]!;
        expect(promotion.secrets).toEqual([{ resourceId: 'one-key', displayName: 'Cloud key', kind: 'apiKey', value: 'entered-key' }]);
        expect(promotion.credential.savedSecretResourceIds).toEqual(['one-key']);
        expect(JSON.stringify(promotion.credential)).not.toContain('entered-key');
        const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: account, authenticationModeId: 'api-key',
            plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: promotion.credential.content }) });
        expect(payload).toEqual({ v: 1, values: { organization: 'org-one' },
            secretRefs: { token: formatSharedSavedSecretRefV1('one-key') } });
    });
});

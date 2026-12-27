import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionIdsV1';
import { type SavedSecretResourceMaterialV1, SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { SharedSavedSecretCreateInputV1Schema, SharedSavedSecretPromoteInputV1Schema, SharedSavedSecretUpdateInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { withTempDir } from '@/testkit/fs/tempDir';
import { logger } from '@/ui/logger';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ONEPASSWORD_PLUGIN } from '../../../../../packages/plugins/onepassword/src/manifest';
import { createInvocationSavedSecretOperationContextV1 } from './savedSecretOperationContext';
import { createCliPersonalSavedSecretActionExecute } from './personalSavedSecretActionHost';

// The HTTP transport and native vault are boundaries; Action admission and resource sealing remain real.
vi.mock('axios', async importOriginal => {
    const actual = await importOriginal<typeof import('axios')>();
    return { ...actual, default: Object.assign(actual.default.create(), { get: vi.fn(), post: vi.fn(), request: vi.fn() }) };
});
afterEach(() => { vi.mocked(axios.get).mockReset(); vi.unstubAllGlobals(); });
const accountId = 'vault-owner';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
const credentials = { token, encryption: null };
function boundary(resources: readonly SavedSecretResourceMaterialV1[] = []) {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }))));
    vi.mocked(axios.get).mockImplementation(async rawUrl => {
        const path = new URL(String(rawUrl)).pathname;
        if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 0,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path.endsWith('/resources/materials')) return { status: 200, data: { resources } };
        throw new Error(`Unexpected boundary request ${path}`);
    });
}
function snapshot() {
    return { source: 'network' as const, settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 0,
        loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKeyForToken(token), settingsSecretsReadKeys: [] };
}

describe('Saved Secret vault Actions', () => {
    it('verifies a linked vault for the admitted Agent requester with one native metadata call', async () => {
        await withTempDir('saved-secret-verify-', async root => {
            const executablePath = join(root, 'vault-command.cjs');
            const captured = join(root, 'argv.jsonl');
            await writeFile(captured, '');
            await writeFile(executablePath, `
                const args = process.argv.slice(2);
                require('node:fs').appendFileSync(${JSON.stringify(captured)}, JSON.stringify(args) + '\\n');
                process.stderr.write('private-diagnostic-canary');
                process.stdout.write(JSON.stringify({ id: 'linked-vault', value: 'private-value-canary' }));
            `);
            const output: string[] = [];
            const services = createUnavailablePluginServices();
            let serviceAccountToken: string | null = null;
            const source = await createSecretSourceHostFixture({ plugin: ONEPASSWORD_PLUGIN, services: {
                ...services,
                secrets: { ...services.secrets,
                    async status() { return { state: serviceAccountToken ? 'configured' : 'missing', revision: 'fixture' }; },
                    async get() { return serviceAccountToken!; } },
                exec: createStablePluginExecService({
                    signal: new AbortController().signal, isOccurrenceCurrent: () => true,
                    resolveExecutable: async () => ({ command: process.execPath, args: [executablePath], env: {} }),
                    resolvePath: async () => root,
                    observeProcessOutput: event => { output.push(new TextDecoder().decode(event.data)); },
                }),
            } });
            try {
                boundary([{ resourceId: 'linked', encryptionMode: 'plain', recipientEnvelope: null,
                    storedContent: { t: 'plain', storage: { kind: 'external', provider: source.contribution },
                        v: { v: 2, name: 'Cloud token', kind: 'token', source: { kind: 'external',
                            contribution: source.contribution, account: 'work', reference: 'op://linked-vault/private-item/private-field',
                            metadata: { vault: { id: 'old-vault', name: 'Old name' },
                                item: { id: 'old-item', title: 'Old item' },
                                field: { id: 'old-field', title: 'Old field', kind: 'CONCEALED' } } } } },
                    entry: SavedSecretCatalogEntryV1Schema.parse({ ref: 'happier:shared-secret:v1:linked',
                        source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId,
                        name: 'Cloud token', kind: 'token', revision: 3, materialStatus: 'ready',
                        audience: { accounts: [], teams: [], groups: [] },
                        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }) }]);
                const invoke = async (role: 'use' | 'manage', machineId = 'installed-machine', revision = 3) => {
                    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: snapshot(),
                        serverHttpBaseUrl: 'https://vault.example.test', isCurrent: async () => true, secretSources: source.host,
                        machineAdmission: { actorAccountId: accountId, custodianAccountId: 'machine-custodian', role } });
                    const executor = createActionExecutor({
                        personalSavedSecretActionExecute: createCliPersonalSavedSecretActionExecute({
                            credentials, operationContext, readingMachineId: 'installed-machine',
                            home: async () => { throw new Error('Verification must not mutate'); },
                        }),
                    });
                    return executor.execute(VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1,
                        { machineId, subject: { kind: 'saved', secretId: 'linked', revision } },
                        { surface: 'agent', authority: 'account_automation',
                            actionCaller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 } });
                };
                expect(await invoke('use')).toMatchObject({ ok: false, errorCode: 'reference_forbidden' });
                expect(await invoke('manage', 'other-machine')).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
                expect(await invoke('manage', 'installed-machine', 2)).toMatchObject({ ok: false, errorCode: 'revision_conflict' });
                expect(await readFile(captured, 'utf8')).toBe('');
                // The computer's own 1Password session belongs to its Account, not to this requester.
                expect(await invoke('manage')).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
                expect(await readFile(captured, 'utf8')).toBe('');
                serviceAccountToken = 'private-service-token';
                const result = await invoke('manage');
                expect(result).toMatchObject({ ok: true, result: { ok: true, scope: 'vault' } });
                expect(JSON.stringify(result)).not.toMatch(/private-|linked-vault/);
                expect(output).toEqual([]);
                expect((await readFile(captured, 'utf8')).trim()).toBe(JSON.stringify(
                    ['vault', 'get', '--cache=false', '--format=json', '--', 'linked-vault'],
                ));
            } finally { await source.dispose(); }
        });
    });

    it('preserves a typed verification refusal when the owned trusted plugin runtime fails to dispose', async () => {
        boundary();
        const privateDiagnostic = 'private-plugin-disposal-canary';
        const plugin = definePlugin({
            id: 'fixture.vault', version: '1.0.0', displayName: 'Fixture vault', entrypoints: { daemon: './daemon.mjs' },
            setup: () => async () => { throw new Error(privateDiagnostic); },
            secretSources: { vault: { declaration: { title: 'Vault' }, runtime: {
                async acquire() { throw new Error('Verification must not acquire values'); },
                async verify() { return { ok: false, code: 'authentication_required', repair: 'unlock' }; },
            } } },
        });
        let disposePlugin: Awaited<ReturnType<typeof plugin.activate>>;
        const source = await createSecretSourceHostFixture({ plugin: { manifest: plugin.manifest, async activate(api) {
            disposePlugin = await plugin.activate(api);
        } } });
        const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        try {
            const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: snapshot(),
                serverHttpBaseUrl: 'https://vault.example.test', isCurrent: async () => true });
            const executor = createActionExecutor({ personalSavedSecretActionExecute: createCliPersonalSavedSecretActionExecute({
                credentials, operationContext, readingMachineId: 'machine',
                home: async () => { throw new Error('Verification must not mutate'); },
                resolveNativeSecretSourceRuntime: async () => ({ secretSources: source.host, async dispose() {
                    await source.dispose();
                    await disposePlugin?.();
                } }),
            }) });
            const result = await executor.execute(VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1,
                { machineId: 'machine', subject: { kind: 'source', contribution: source.contribution, account: 'work' } },
                { surface: 'cli', authority: 'account_automation' });
            expect(result).toMatchObject({ ok: false, errorCode: 'authentication_required', details: { ok: false, code: 'authentication_required', repair: 'unlock' } });
            expect(warning).toHaveBeenCalled();
            expect(JSON.stringify({ result, warnings: warning.mock.calls })).not.toContain(privateDiagnostic);
        } finally { warning.mockRestore(); await source.dispose(); }
    });

    it('returns empty vault destinations through native list and the personal list Action without acquiring values', async () => {
        boundary();
        const vaults = [{ id: 'empty-vault', name: 'Empty' }];
        const source = await createSecretSourceHostFixture({ runtime: {
            async acquire() { throw new Error('Metadata must not acquire values'); },
            async list() { return { ok: true, vaults, fields: [] }; },
        } });
        try {
            const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: snapshot(),
                serverHttpBaseUrl: 'https://vault.example.test', isCurrent: async () => true, secretSources: source.host });
            const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext,
                home: async () => { throw new Error('Metadata must not mutate'); } });
            await expect(execute({ actionId: 'secrets.list', input: { source: { contribution: source.contribution,
                account: 'selected-account' } }, context: { surface: 'cli' } }))
                .resolves.toMatchObject({ secrets: [], vaults, fields: [] });
        } finally { await source.dispose(); }
    });

    it('browses and links selected item fields in one resource transaction without reading native values', async () => {
        boundary();
        let acquisitions = 0;
        const fields = ['token', 'password'].map(id => ({ account: 'selected-account', reference: `op://vault/item/${id}`,
            vault: { id: 'vault', name: 'Work' }, item: { id: 'item', title: 'Cloud' }, field: { id, title: id, kind: 'CONCEALED' } }));
        const source = await createSecretSourceHostFixture({ runtime: {
            async acquire() { acquisitions += 1; return { ok: true, value: 'private' }; },
            async list() { return { ok: true, fields: [...fields, { ...fields[0]!, item: { id: 'other', title: 'Other' } }] }; },
        } });
        try {
            const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: snapshot(),
                serverHttpBaseUrl: 'https://vault.example.test', isCurrent: async () => true, secretSources: source.host });
            const submitted: unknown[] = [];
            const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext, home: async ({ actionId, input }) => {
                expect(actionId).toBe('secrets.shared.promote');
                const request = SharedSavedSecretPromoteInputV1Schema.parse(input); submitted.push(request);
                return { resourceId: request.resourceId, settingsVersion: 0 };
            } });
            const query = { contribution: source.contribution, account: 'selected-account', vaultId: 'vault' };
            await expect(execute({ actionId: 'secrets.list', input: { source: query }, context: { surface: 'cli' } }))
                .resolves.toMatchObject({ fields: [...fields, expect.objectContaining({ item: { id: 'other', title: 'Other' } })] });
            await expect(execute({ actionId: 'secrets.link', input: { source: query, itemIds: ['item', 'removed'] },
                context: { surface: 'cli' } })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
            expect(submitted).toHaveLength(0);
            const result = await execute({ actionId: 'secrets.link', input: { source: query, itemIds: ['item'] }, context: { surface: 'cli' } });
            expect(result).toMatchObject({ secrets: [{ secretId: expect.any(String), secretRef: expect.any(String) },
                { secretId: expect.any(String), secretRef: expect.any(String) }] });
            expect(submitted).toHaveLength(1);
            const request = SharedSavedSecretPromoteInputV1Schema.parse(submitted[0]);
            expect(request).toMatchObject({ nextSettings: null, profileMutations: [], referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: {} } });
            const resources = [request, ...request.additionalSavedSecretResources ?? []];
            expect(resources.map(resource => resource.storedContent)).toEqual(fields.map(field => expect.objectContaining({ t: 'plain', v: {
                v: 2, name: `Cloud / ${field.field.title}`, kind: 'other', source: { kind: 'external', contribution: source.contribution,
                    account: field.account, reference: field.reference, metadata: { vault: field.vault, item: field.item, field: field.field } },
            } })));
            boundary(resources.map((resource, index) => ({ resourceId: resource.resourceId, encryptionMode: 'plain',
                recipientEnvelope: null, storedContent: resource.storedContent,
                entry: SavedSecretCatalogEntryV1Schema.parse({ ref: `happier:shared-secret:v1:${resource.resourceId}`,
                    source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId,
                    name: `Cloud / ${fields[index]!.field.title}`, kind: 'other', revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }) })));
            await expect(execute({ actionId: 'secrets.list', input: {}, context: { surface: 'cli' } })).resolves.toMatchObject({
                secrets: fields.map(field => ({ name: `Cloud / ${field.field.title}`, source: { kind: 'external',
                    metadata: { vault: field.vault, item: field.item, field: field.field } } })),
            });
            expect(acquisitions).toBe(0);
        } finally { await source.dispose(); }
    });

    it('resumes Store-in after a refused Happier write using only its external locator', async () => {
        boundary();
        const stored: unknown[] = [];
        const source = await createSecretSourceHostFixture({ runtime: {
            async acquire() { return { ok: true, value: 'private' }; },
            async store(input) { stored.push(input); return { ok: true, account: input.account, reference: 'op://vault/created/token' }; },
        } });
        try {
            const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: snapshot(),
                serverHttpBaseUrl: 'https://vault.example.test', isCurrent: async () => true, secretSources: source.host });
            const submitted: unknown[] = [];
            const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext, home: async ({ actionId, input }) => {
                expect(actionId).toBe('secrets.shared.create');
                const request = SharedSavedSecretCreateInputV1Schema.parse(input); submitted.push(request);
                if (submitted.length === 1) return { ok: false, errorCode: 'forbidden', error: 'forbidden' };
                return { resourceId: request.resourceId, revision: 1 };
            } });
            const storedSource = { kind: 'external', contribution: source.contribution,
                account: 'chosen-account', reference: 'op://vault/created/token' };
            const failed = await execute({ actionId: 'secrets.create', input: { name: 'Cloud token', kind: 'token', value: 'new-private-token',
                storeIn: { contribution: source.contribution, account: 'chosen-account', vaultId: 'vault' } }, context: { surface: 'cli' } });
            expect(failed).toMatchObject({ ok: false, errorCode: 'forbidden', details: { storedSource } });
            expect(JSON.stringify(failed)).not.toContain('new-private-token');
            await expect(execute({ actionId: 'secrets.create', input: { name: 'Cloud token', kind: 'token',
                source: storedSource }, context: { surface: 'cli' } })).resolves.toMatchObject({ secretRef: expect.any(String) });
            expect(stored).toEqual([{ account: 'chosen-account', vaultId: 'vault', title: 'Cloud token', value: 'new-private-token' }]);
            expect(SharedSavedSecretCreateInputV1Schema.parse(submitted[0]).storedContent).toMatchObject({ t: 'plain', v: {
                v: 2, name: 'Cloud token', kind: 'token', source: { kind: 'external', contribution: source.contribution,
                    account: 'chosen-account', reference: 'op://vault/created/token' },
            } });
        } finally { await source.dispose(); }
    });

    it.each([1, 2])('resumes export after a refused Happier write or refuses an older revision (%i)', async revision => {
        let writes = 0;
        const source = await createSecretSourceHostFixture({ runtime: {
            async acquire() { return { ok: true, value: 'private' }; },
            async store(input) { writes += 1; return { ok: true, account: input.account, reference: 'op://vault/created/token' }; },
        } });
        try {
            const resourceId = 'changed-meanwhile';
            boundary([{ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Cloud token', kind: 'token', value: 'private' } },
                entry: SavedSecretCatalogEntryV1Schema.parse({ ref: `happier:shared-secret:v1:${resourceId}`,
                    source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId,
                    name: 'Cloud token', kind: 'token', revision: 2, materialStatus: 'ready',
                    audience: { accounts: [], teams: [], groups: [] },
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }) }]);
            const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: snapshot(),
                serverHttpBaseUrl: 'https://vault.example.test', isCurrent: async () => true, secretSources: source.host });
            const target = { contribution: source.contribution, account: 'chosen-account', vaultId: 'vault' };
            const storedSource = { kind: 'external', contribution: source.contribution,
                account: target.account, reference: 'op://vault/created/token' };
            let attempts = 0;
            const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext, home: async ({ actionId, input }) => {
                expect(actionId).toBe('secrets.shared.update');
                const update = SharedSavedSecretUpdateInputV1Schema.parse(input);
                expect(update.storedContent).toMatchObject({ t: 'plain', v: { v: 2, source: storedSource } });
                if (++attempts === 1) return { ok: false, errorCode: 'forbidden', error: 'forbidden' };
                return { resourceId, revision: 3 };
            } });
            const result = await execute({ actionId: 'secrets.export', input: { target, secrets: [
                { secretId: resourceId, expectedUpdatedAt: revision },
            ] }, context: { surface: 'cli' } });
            if (revision === 1) {
                expect(result).toMatchObject({ results: [{ status: 'failed', code: 'revision_conflict' }] });
                expect(attempts).toBe(0);
                expect(writes).toBe(0);
            } else {
                expect(result).toMatchObject({ results: [{ status: 'failed', code: 'forbidden', storedSource }] });
                expect(JSON.stringify(result)).not.toContain('"value"');
                await expect(execute({ actionId: 'secrets.update', input: {
                    secretId: resourceId, expectedUpdatedAt: revision, source: storedSource,
                }, context: { surface: 'cli' } })).resolves.toMatchObject({ secretId: resourceId, updatedAt: 3 });
                expect(writes).toBe(1);
            }
        } finally { await source.dispose(); }
    });

    it('keeps native unlock repair typed and denies a shared Machine use grant before browsing', async () => {
        boundary();
        let calls = 0;
        const source = await createSecretSourceHostFixture({ runtime: {
            async acquire() { return { ok: false, code: 'authentication_required', repair: 'unlock' }; },
            async list() { calls += 1; return { ok: false, code: 'authentication_required', repair: 'unlock' }; },
        } });
        try {
            const context = (shared: boolean) => createInvocationSavedSecretOperationContextV1({ credentials, snapshot: snapshot(),
                serverHttpBaseUrl: 'https://vault.example.test', isCurrent: async () => true, secretSources: source.host,
                ...(shared ? { machineAdmission: { actorAccountId: accountId, custodianAccountId: 'machine-owner', role: 'use' as const } } : {}) });
            const home = async () => { throw new Error('Browse must not mutate'); };
            const input = { source: { contribution: source.contribution, account: 'selected-account' } };
            await expect(createCliPersonalSavedSecretActionExecute({ credentials, operationContext: context(false), home })(
                { actionId: 'secrets.list', input, context: { surface: 'cli' } })).resolves.toMatchObject({
                    ok: false, errorCode: 'authentication_required', details: { sourceFailure: { code: 'authentication_required', repair: 'unlock' } },
                });
            await expect(createCliPersonalSavedSecretActionExecute({ credentials, operationContext: context(true), home })(
                { actionId: 'secrets.list', input, context: { surface: 'cli' } })).resolves.toMatchObject({ ok: false, errorCode: 'reference_forbidden' });
            expect(calls).toBe(1);
        } finally { await source.dispose(); }
    });
});

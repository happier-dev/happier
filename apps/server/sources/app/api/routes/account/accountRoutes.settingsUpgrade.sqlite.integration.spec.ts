import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { prepareAcpCatalogTransferV2 } from '@happier-dev/protocol/acp/catalog/transferAcpCatalogV2';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION }
    from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { expect, it } from 'vitest';

import type { Fastify } from '@/app/api/types';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { accountRoutes } from './accountRoutes';

it('converts an Account with Profiles and zero Saved Secrets once even when two Apps open together or retry', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'settings-upgrade', initEncrypt: true });
    try {
        const definition = AIBackendProfileSchema.parse({
            id: 'release-profile', name: 'Work', environmentVariables: [],
            compatibility: { claude: true, codex: true, gemini: true }, isBuiltIn: false,
            createdAt: 1, updatedAt: 1, version: '1.0.0',
        });
        const profile = { v: 1, id: definition.id, enabled: true, promptStack: [], secretBindings: {},
            definition: { kind: 'legacy', profile: definition } };
        const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4,
            settings: JSON.stringify({ t: 'plain', v: { profiles: [definition], futureSibling: { preserve: true } } }) } });
        await withAuthenticatedTestApp(app => accountRoutes(app as Fastify), async app => {
            const headers = { 'x-test-user-id': account.id };
            const getRows = async () => (await app.inject({ method: 'GET', url: PROFILE_ROWS_ROUTE_V1, headers })).json();
            const getSettings = async () => (await app.inject({ method: 'GET', url: '/v2/account/settings', headers })).json();
            const post = (payload: Record<string, unknown>) => app.inject({
                method: 'POST', url: '/v1/account/saved-secrets/resources/promote', headers, payload,
            });
            const mutation = { operation: 'settings-upgrade', expectedSettingsVersion: 4,
                nextSettings: { t: 'plain', v: { futureSibling: { preserve: true } } },
                savedSecrets: [], expectedProfileReferenceGuardRevision: 'absent',
                profileMutations: [{ operation: 'import', id: profile.id, expectedRevision: 'absent',
                    content: { t: 'plain', v: profile }, referencedSavedSecretIds: [] }] };
            const malformed = await post({ ...mutation, expectedSettingsVersion: '4' });
            expect(malformed.statusCode).toBe(400);
            expect(malformed.json()).toMatchObject({ error: 'invalid-params' });

            const before = await getSettings();
            expect(await getRows()).toMatchObject({ rows: [] });
            expect((await post({ ...mutation, expectedSettingsVersion: 3 })).json()).toEqual({ error: 'settings_conflict' });
            expect(await getSettings()).toEqual(before);
            expect(await getRows()).toMatchObject({ rows: [] });

            const attempts = await Promise.all([post(mutation), post(mutation)]);
            expect(attempts.map(result => result.statusCode).sort()).toEqual([200, 409]);
            expect(attempts.find(result => result.statusCode === 200)?.json()).toEqual({ settingsVersion: 5 });
            expect((await post(mutation)).json()).toEqual({ error: 'settings_conflict' });
            expect(await getSettings()).toMatchObject({ version: 5, content: mutation.nextSettings });
            expect(await getRows()).toMatchObject({
                rows: [{ id: profile.id, revision: 0, content: { t: 'plain', v: profile } }],
                transferControl: { status: 'absent' },
            });
        });
    } finally { await harness.close(); }
}, 120_000);

it('retires the released Machine reach restriction without overwriting an existing Account rule', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'settings-upgrade-machine-reach', initEncrypt: true });
    try {
        await withAuthenticatedTestApp(app => accountRoutes(app as Fastify), async app => {
            for (const existing of [null, { kind: 'any' }] as const) {
                const nextPolicy = { v: 1, allowEnvironmentVariables: false };
                const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4,
                    ...(existing ? { machineDriveReach: existing } : {}),
                    settings: JSON.stringify({ t: 'plain', v: { sessionAgentSpawnPolicyV1: {
                        ...nextPolicy, allowCrossMachine: false,
                    } } }) } });
                const headers = { 'x-test-user-id': account.id };
                const post = (expectedSettingsVersion: number) => app.inject({
                    method: 'POST', url: '/v1/account/saved-secrets/resources/promote', headers,
                    payload: { operation: 'settings-upgrade', expectedSettingsVersion, savedSecrets: [],
                        expectedProfileReferenceGuardRevision: 'absent', profileMutations: [],
                        machineDriveReach: { kind: 'own_machine' },
                        nextSettings: { t: 'plain', v: { sessionAgentSpawnPolicyV1: nextPolicy } } },
                });
                expect((await post(3)).json()).toEqual({ error: 'settings_conflict' });
                const afterRefusal = await db.account.findUniqueOrThrow({ where: { id: account.id } });
                expect(afterRefusal).toMatchObject({ machineDriveReach: existing, settingsVersion: 4 });
                expect((await post(4)).json()).toEqual({ settingsVersion: 5 });
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({
                    machineDriveReach: existing ?? { kind: 'own_machine' }, settingsVersion: 5,
                });
                expect((await app.inject({ method: 'GET', url: '/v2/account/settings', headers })).json())
                    .toMatchObject({ content: { t: 'plain', v: { sessionAgentSpawnPolicyV1: nextPolicy } } });
            }
        });
    } finally { await harness.close(); }
}, 120_000);

it('commits the good MCP server and preserves the exact bytes of its unreadable neighbor', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'settings-upgrade-partial', initEncrypt: true });
    try {
        const good = { id: 'good', name: 'good', transport: 'stdio',
            stdio: { command: 'echo', args: [] }, env: {}, createdAt: 1, updatedAt: 1 };
        const bad = { ...good, id: 'bad', name: 'bad', env: { TOKEN: { t: 'savedSecret', secretId: 'missing' } } };
        const other = { ...bad, id: 'other', name: 'other' };
        const root = { v: 1, strictMode: false, servers: [good, bad, other], bindings: [] };
        const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4,
            settings: JSON.stringify({ t: 'plain', v: { mcpServersSettingsV1: root } }) } });
        await withAuthenticatedTestApp(app => accountRoutes(app as Fastify), async app => {
            const headers = { 'x-test-user-id': account.id };
            const post = (retained: unknown) => app.inject({
                method: 'POST', url: '/v1/account/saved-secrets/resources/promote', headers,
                payload: { operation: 'settings-upgrade', expectedSettingsVersion: 4, savedSecrets: [],
                    expectedProfileReferenceGuardRevision: 'absent', profileMutations: [],
                    catalogMutations: { mcp: { expectedRevision: 'absent', sourceSettingsVersion: 4,
                        referencedSavedSecretIds: [], content: { t: 'plain', v: { v: 1, servers: [good], bindings: [] } } } },
                    nextSettings: { t: 'plain', v: { mcpServersSettingsV1: { ...root, servers: [retained, other] } } },
                },
            });
            const rows = () => app.inject({ method: 'GET', url: MCP_SERVER_CATALOG_ROWS_ROUTE_V1, headers });
            const settings = () => app.inject({ method: 'GET', url: '/v2/account/settings', headers });
            const before = (await settings()).json();
            expect((await post({ ...bad, name: 'changed' })).json()).toEqual({ error: 'settings_invalid' });
            expect((await settings()).json()).toEqual(before);
            expect((await rows()).json()).toEqual({ status: 'absent' });
            expect((await post(bad)).json()).toEqual({ settingsVersion: 5 });
            expect((await settings()).json()).toMatchObject({
                version: 5, content: { t: 'plain', v: { mcpServersSettingsV1: { ...root, servers: [bad, other] } } },
            });
            const repair = (servers: unknown[]) => app.inject({ method: 'POST', url: '/v2/account/settings',
                headers: { ...headers, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
                payload: { expectedVersion: 5, content: { t: 'plain', v: { mcpServersSettingsV1: { ...root, servers } } } } });
            expect((await repair([{ ...other, name: 'changed' }])).statusCode).toBe(400);
            expect((await repair([other])).statusCode).toBe(200);
            expect((await settings()).json()).toMatchObject({
                version: 6, content: { t: 'plain', v: { mcpServersSettingsV1: { ...root, servers: [other] } } },
            });
            expect((await rows()).json()).toMatchObject({
                status: 'present', content: { t: 'plain', v: { servers: [good] } },
            });
        });
    } finally { await harness.close(); }
}, 120_000);

it('commits resource-linked Profiles and MCP together in the same number of SQL statements for 2 and 20', async () => {
    let statements = 0;
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'settings-upgrade-count', initEncrypt: true,
        onSqliteStatementAttempt: () => { statements++; } });
    try {
        await withAuthenticatedTestApp(app => accountRoutes(app as Fastify), async app => {
            const counts: number[] = [];
            for (const size of [2, 20]) {
                const secret = (index: number) => ({ id: `legacy-${index}`, name: 'Token', kind: 'token' as const,
                    createdAt: 1, updatedAt: 1, encryptedValue: { _isSecretValue: true, value: 'fixture' } });
                const definition = (index: number) => AIBackendProfileSchema.parse({ id: `profile-${index}`, name: 'Work',
                    isBuiltIn: false, createdAt: 1, updatedAt: 1, envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }] });
                const server = (index: number, ref: string) => ({ id: `mcp-${index}`, name: `mcp-${index}`, transport: 'stdio',
                    stdio: { command: 'echo', args: [] }, env: { TOKEN: { t: 'savedSecret', secretId: ref } }, createdAt: 1, updatedAt: 1 });
                const items = Array.from({ length: size }, (_, index) => {
                    const local = secret(index);
                    const profile = definition(index);
                    const resourceId = `converted-${size}-${index}`;
                    return { local, profile, resourceId, ref: formatSharedSavedSecretRefV1(resourceId),
                        sourceServer: server(index, local.id), destinationServer: server(index, formatSharedSavedSecretRefV1(resourceId)) };
                });
                const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4,
                    settings: JSON.stringify({ t: 'plain', v: {
                        profiles: items.map(item => item.profile), secrets: items.map(item => item.local),
                        secretBindingsByProfileId: Object.fromEntries(items.map(item => [item.profile.id, { TOKEN: item.local.id }])),
                        mcpServersSettingsV1: { v: 1, servers: items.map(item => item.sourceServer), bindings: [] },
                    } }) } });
                const headers = { 'x-test-user-id': account.id };
                const payload = {
                    operation: 'settings-upgrade', expectedSettingsVersion: 4, nextSettings: { t: 'plain', v: {} },
                    expectedProfileReferenceGuardRevision: 'absent',
                    savedSecrets: items.map(item => ({ resourceId: item.resourceId, displayName: item.local.name,
                        kind: item.local.kind, encryptionMode: 'plain',
                        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: item.resourceId, mode: 'plain',
                            content: { v: 1, name: item.local.name, kind: item.local.kind, value: item.local.encryptedValue.value } }) })),
                    profileMutations: items.map(item => ({ id: item.profile.id, operation: 'import', expectedRevision: 'absent',
                        content: { t: 'plain', v: { v: 1, id: item.profile.id, enabled: true, promptStack: [],
                            secretBindings: { TOKEN: item.ref }, definition: { kind: 'legacy', profile: item.profile } } },
                        referencedSavedSecretIds: [item.ref], savedSecretRevisions: [{ resourceId: item.resourceId, expectedRevision: 1 }] })),
                    catalogMutations: { mcp: { expectedRevision: 'absent', sourceSettingsVersion: 4,
                        content: { t: 'plain', v: { v: 1, servers: items.map(item => item.destinationServer), bindings: [] } },
                        referencedSavedSecretIds: items.map(item => item.ref),
                        savedSecretRevisions: items.map(item => ({ resourceId: item.resourceId, expectedRevision: 1 })) } },
                };
                const post = (body: typeof payload, caller: Record<string, string> = headers) => app.inject({
                    method: 'POST', url: '/v1/account/saved-secrets/resources/promote', headers: caller, payload: body,
                });
                if (size === 2) {
                    const forbidden = await post(payload, { ...headers, 'x-test-auth-token-kind': 'terminal' });
                    expect(forbidden.statusCode).toBe(403);
                    const [badProfile, ...otherProfiles] = payload.profileMutations;
                    const invalid = await post({ ...payload, profileMutations: [
                        { ...badProfile!, savedSecretRevisions: [{ resourceId: items[0]!.resourceId, expectedRevision: 2 }] }, ...otherProfiles,
                    ] });
                    expect(invalid.json()).toEqual({ error: 'references_invalid' });
                    expect(await db.savedSecretResource.count({ where: { ownerAccountId: account.id } })).toBe(0);
                    const row = await app.inject({ method: 'GET', url: MCP_SERVER_CATALOG_ROWS_ROUTE_V1, headers });
                    expect(row.json()).toEqual({ status: 'absent' });
                }
                const before = statements;
                const result = await post(payload);
                counts.push(statements - before);
                expect(result.json()).toEqual({ settingsVersion: 5 });
                const profiles = await app.inject({ method: 'GET', url: PROFILE_ROWS_ROUTE_V1, headers });
                expect(profiles.json().rows).toHaveLength(size);
                const mcp = await app.inject({ method: 'GET', url: MCP_SERVER_CATALOG_ROWS_ROUTE_V1, headers });
                expect(mcp.json().content.v.servers).toHaveLength(size);
                expect(await db.savedSecretResource.count({ where: { ownerAccountId: account.id } })).toBe(size);
            }
            expect(counts[0]).toBeGreaterThan(0);
            expect(counts[1]).toBe(counts[0]);
            console.info(`Settings upgrade SQL statements (2 and 20 items): ${counts.join(', ')}`);
        });
    } finally { await harness.close(); }
}, 120_000);

it('commits custom ACP with its imported secret and retires both sources with one Settings CAS', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'settings-upgrade-acp', initEncrypt: true });
    try {
        const definition = { id: 'my-acp', name: 'my-acp', title: 'My ACP', command: 'my-acp', args: [],
            env: { TOKEN: { t: 'savedSecret', secretId: 'legacy-token' } }, createdAt: 1, updatedAt: 1 };
        const secret = { id: 'legacy-token', name: 'Token', kind: 'token' as const,
            createdAt: 1, updatedAt: 1, encryptedValue: { _isSecretValue: true, value: 'fixture' } };
        const rawSettings = { acpCatalogSettingsV1: { v: 2, backends: [definition] }, secrets: [secret] };
        const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4,
            settings: JSON.stringify({ t: 'plain', v: rawSettings }) } });
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: account.id, source: { kind: 'personal-saved-secret', secretId: secret.id } });
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const acp = prepareAcpCatalogTransferV2({ rawSettings, sourceSettingsVersion: 4, savedSecretRefs: new Map([[secret.id, ref]]) });
        if (acp.status !== 'ready') throw new Error(`Invalid released ACP fixture: ${acp.status}`);
        await withAuthenticatedTestApp(app => accountRoutes(app as Fastify), async app => {
            const headers = { 'x-test-user-id': account.id };
            const result = await app.inject({ method: 'POST', url: '/v1/account/saved-secrets/resources/promote', headers,
                payload: { operation: 'settings-upgrade', expectedSettingsVersion: 4, nextSettings: { t: 'plain', v: {} },
                    expectedProfileReferenceGuardRevision: 'absent', profileMutations: [],
                    savedSecrets: [{ resourceId, displayName: secret.name, kind: secret.kind, encryptionMode: 'plain',
                        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
                            content: { v: 1, name: secret.name, kind: secret.kind, value: secret.encryptedValue.value } }) }],
                    catalogMutations: { acp: { expectedRevision: 'absent', source: 'predecessor', sourceSettingsVersion: 4,
                        settingsCleanup: { expectedSettingsVersion: 4, nextSettings: { t: 'plain', v: { secrets: [secret] } } },
                        content: { t: 'plain', v: acp.record }, referencedSavedSecretIds: [ref],
                        savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] } },
                },
            });
            expect(result.json()).toEqual({ settingsVersion: 5 });
            const row = await app.inject({ method: 'GET', url: ACP_CATALOG_ROWS_ROUTE_V1, headers });
            expect(row.json()).toMatchObject({ status: 'present', content: { t: 'plain', v: { definitions: [{ id: 'my-acp', env: { TOKEN: { secretId: ref } } }] } } });
            const settings = await app.inject({ method: 'GET', url: '/v2/account/settings', headers });
            expect(settings.json()).toMatchObject({ version: 5, content: { t: 'plain', v: {} } });
        });
    } finally { await harness.close(); }
}, 120_000);

it('takes a converted secret out of 2 and 20 earlier Settings versions with the same number of SQL statements', async () => {
    let statements = 0;
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'settings-upgrade-history', initEncrypt: true,
        onSqliteStatementAttempt: () => { statements++; } });
    try {
        await withAuthenticatedTestApp(app => accountRoutes(app as Fastify), async app => {
            const counts: number[] = [];
            for (const size of [2, 20]) {
                const secret = { id: `legacy-${size}`, name: 'Token', kind: 'token' as const, createdAt: 1, updatedAt: 1,
                    encryptedValue: { _isSecretValue: true, value: 'fixture' } };
                const other = { ...secret, id: `kept-${size}` };
                // Every version differs around the same webhook, so its proof must not cost one read per version.
                const hook = { v: 1, id: `hook-${size}`, kind: 'webhook', enabled: true, url: 'https://hook.example.test/',
                    topics: { ready: true, permissionRequest: true, userActionRequest: true }, signingSecret: { _isSecretValue: true, value: 'signing-fixture' } };
                const document = (version: number) => ({ secrets: [secret, other], notificationChannelsV1: [hook], futureSibling: { version } });
                const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: size + 1,
                    settings: JSON.stringify({ t: 'plain', v: document(size + 1) }) } });
                const versions = Array.from({ length: size }, (_, index) => index + 1);
                await db.accountSettingsSnapshot.createMany({ data: versions.map(version => ({ accountId: account.id, version,
                    encryptionMode: 'plain', contentKind: 'plain', settingsDbValue: JSON.stringify({ t: 'plain', v: document(version) }) })) });
                const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: account.id, source: { kind: 'personal-saved-secret', secretId: secret.id } });
                const signingSource = { kind: 'notification-channel-signing-secret' as const, channelId: hook.id };
                const signingId = deriveSavedSecretImportResourceIdV1({ accountId: account.id, source: signingSource });
                const headers = { 'x-test-user-id': account.id };
                const currentness = (await app.inject({ method: 'GET', url: '/v1/account/encryption/currentness', headers })).json();
                const before = statements;
                const result = await app.inject({ method: 'POST', url: '/v1/account/saved-secrets/resources/promote', headers, payload: {
                    operation: 'settings-upgrade', expectedSettingsVersion: size + 1, expectedProfileReferenceGuardRevision: 'absent',
                    profileMutations: [], nextSettings: { t: 'plain', v: { ...document(size + 1), secrets: [other] } },
                    savedSecrets: [{ resourceId, displayName: secret.name, kind: secret.kind, encryptionMode: 'plain',
                        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
                            content: { v: 1, name: secret.name, kind: secret.kind, value: 'fixture' } }) }, { resourceId: signingId, displayName: 'Signing', kind: 'token', encryptionMode: 'plain',
                        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: signingId, mode: 'plain',
                            content: { v: 1, name: 'Signing', kind: 'token', value: 'signing-fixture' } }) }],
                    settingsHistory: { mutations: [...versions, size + 1].map(version => ({ version, mutation: {
                        expectedSettingsVersion: size + 1, expectedProfileTransferRevision: 'absent',
                        expectedEncryptionCurrentness: { mode: currentness.mode, signingKeyFingerprint: currentness.signingKeyFingerprint,
                            contentKeyFingerprint: currentness.contentKeyFingerprint },
                        expectedContent: { t: 'plain', v: document(version) },
                        operation: { kind: 'normalize', removedRoots: [], content: { t: 'plain', v: { ...document(version), secrets: [other] } },
                            savedSecretTransfers: [{ savedSecretId: secret.id, resourceId, expectedRevision: 1 },
                                { source: signingSource, resourceId: signingId, expectedRevision: 1 }] } } })) },
                } });
                counts.push(statements - before);
                expect(result.json()).toEqual({ settingsVersion: size + 2 });
                const history = (await app.inject({ method: 'GET', url: '/v2/account/settings/history', headers })).json();
                expect(history.snapshots.map((row: { version: number }) => row.version).sort((a: number, b: number) => a - b))
                    .toEqual([...versions, size + 1, size + 2]);
                for (const version of [1, size, size + 1, size + 2]) {
                    const detail = await app.inject({ method: 'GET', url: `/v2/account/settings/history/${version}`, headers });
                    expect(detail.json()).toMatchObject({ content: { t: 'plain', v: { secrets: [other],
                        futureSibling: { version: Math.min(version, size + 1) } } } });
                }
            }
            expect(counts[1]).toBe(counts[0]);
        });
    } finally { await harness.close(); }
}, 120_000);

it('moves the custom Agent whose secret is there, keeps its neighbor and later adds to the row that exists', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'settings-upgrade-acp-partial', initEncrypt: true });
    try {
        const backend = (id: string, secretId?: string) => ({ id, name: id, title: id, command: id, args: [],
            env: secretId ? { TOKEN: { t: 'savedSecret', secretId } } : {}, createdAt: 1, updatedAt: 1 });
        const root = { v: 2, backends: [backend('broken', 'lost'), backend('good')] };
        const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4,
            settings: JSON.stringify({ t: 'plain', v: { acpCatalogSettingsV1: root } }) } });
        const prepared = prepareAcpCatalogTransferV2({ rawSettings: { acpCatalogSettingsV1: root }, sourceSettingsVersion: 4 });
        if (prepared.status !== 'partial') throw new Error(`Expected one Agent to stay behind: ${prepared.status}`);
        await withAuthenticatedTestApp(app => accountRoutes(app as Fastify), async app => {
            const headers = { 'x-test-user-id': account.id };
            const post = (backends: unknown[]) => {
                const nextSettings = { t: 'plain', v: { acpCatalogSettingsV1: { ...root, backends } } };
                return app.inject({ method: 'POST', url: '/v1/account/saved-secrets/resources/promote', headers, payload: {
                    operation: 'settings-upgrade', expectedSettingsVersion: 4, nextSettings, savedSecrets: [],
                    expectedProfileReferenceGuardRevision: 'absent', profileMutations: [],
                    catalogMutations: { acp: { expectedRevision: 'absent', source: 'predecessor', sourceSettingsVersion: 4,
                        settingsCleanup: { expectedSettingsVersion: 4, nextSettings },
                        content: { t: 'plain', v: prepared.record }, referencedSavedSecretIds: [], savedSecretRevisions: [] } } } });
            };
            expect((await post([])).statusCode).toBe(400);
            expect((await post([backend('broken', 'lost')])).json()).toEqual({ settingsVersion: 5 });
            const row = await app.inject({ method: 'GET', url: ACP_CATALOG_ROWS_ROUTE_V1, headers });
            expect(row.json()).toMatchObject({ status: 'present', revision: 0, content: { t: 'plain', v: { definitions: [{ id: 'good' }] } } });
            const added = await app.inject({ method: 'POST', url: '/v1/account/saved-secrets/resources/promote', headers, payload: {
                operation: 'settings-upgrade', expectedSettingsVersion: 5, nextSettings: { t: 'plain', v: {} }, savedSecrets: [],
                expectedProfileReferenceGuardRevision: 'absent', profileMutations: [],
                catalogMutations: { acp: { expectedRevision: 0, content: { t: 'plain', v: { v: 1,
                    definitions: [...prepared.record.definitions, { ...prepared.record.definitions[0], id: 'later', name: 'later' }] } },
                    referencedSavedSecretIds: [], savedSecretRevisions: [] } } } });
            expect(added.json()).toEqual({ settingsVersion: 6 });
        });
    } finally { await harness.close(); }
}, 120_000);

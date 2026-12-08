import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCliSettingsDeclarationActionFixture as createCliSettingsDeclarationAction } from './settingsDeclarationAction.test-support';
import { AccountSettingsV2UpdateRequestSchema, API_TOKEN_FULL_GRANT_V1, createActionExecutor, ExternalActionExecutionAuthorizationV1Schema,
    type AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

afterEach(() => vi.restoreAllMocks());

describe('headless settings conditional writes', () => {
    it('sets an Account preference found by text through the headless Action executor', async () => {
        let version = 1;
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: { favoriteMachines: ['neighbor'] } };
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            expect(request.expectedVersion).toBe(version);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const token = `test.${Buffer.from(JSON.stringify({ sub: 'settings-discovery-test' })).toString('base64url')}.test`;
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), settingsDeclarationAction:
            createCliSettingsDeclarationAction({ credentials: { token, encryption: null }, serverId: 'discovery-home', serverHttpBaseUrl: 'https://discovery-home.example.test' }),
        });
        const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true } as const;
        const discovery = await executor.execute('settings.list', { query: 'message timestamps' }, context);
        if (!discovery.ok) throw new Error(JSON.stringify(discovery));
        const listed = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(discovery.result);
        const row = listed.items.find(item => item.anchor === 'transcript.messageTimestamps');
        const value = row?.allowedValues?.find(choice => choice === 'always');
        if (!row || value === undefined) throw new Error('Expected the catalog to advertise the requested value');
        const { anchor } = row;
        expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({ ok: true, result: { anchor, value: 'hover_web_hidden_mobile' } });
        expect(await executor.execute('settings.set', { anchor, value }, context)).toMatchObject({ ok: true, result: { anchor, value } });
        expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({ ok: true, result: { anchor, value } });
        expect(await executor.execute('settings.set', { anchor, value: 'invented-mode' }, context))
            .toMatchObject({ ok: false, errorCode: 'invalid_setting_value' });
        expect(content).toEqual({ t: 'plain', v: { favoriteMachines: ['neighbor'], transcriptMessageTimestampDisplayMode: value } });
    });

    it('finds Account preferences and exposes the operands accepted by their writers', async () => {
        const action = createCliSettingsDeclarationAction({});
        const context = { surface: 'cli' } as const;
        for (const [query, anchor, option] of [
            ['message timestamps', 'transcript.messageTimestamps', 'always'],
            ['tab bar size', 'appearance.tabBarSize', 'compact'],
            ['cycle history across all sessions', 'session.composer.historyScope', 'global'],
        ] as const) {
            const result = await action({ actionId: 'settings.list', input: { query }, context });
            expect(result).toMatchObject({ items: expect.arrayContaining([
                expect.objectContaining({ anchor, readable: true, writable: true, allowedValues: expect.arrayContaining([option]) }),
            ]) });
        }
    });

    it('keeps device settings discoverable while reporting that headless access needs a client', async () => {
        const action = createCliSettingsDeclarationAction({});
        const anchor = 'transcript.density';
        const context = { surface: 'cli' } as const;
        const result = await action({ actionId: 'settings.list', input: { pageId: 'transcript' }, context });
        const row = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(result).items.find(item => item.anchor === anchor);
        expect(row).toMatchObject({ storageScope: 'local', readable: false, writable: false, unavailableReason: 'client_unavailable' });
        expect(await action({ actionId: 'settings.get', input: { anchor }, context }))
            .toMatchObject({ ok: false, details: { reason: 'client_unavailable' } });
        const machineView = await action({ actionId: 'settings.list', input: { pageId: 'machines', query: 'whole-disk view' }, context });
        expect(machineView).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({
            anchor: 'machines.storage.view', title: 'Whole-disk view for this machine', unavailableReason: 'client_unavailable',
        })]) });
    });

    it('delivers every full declaration through byte-budgeted discovery without changing unbudgeted discovery', async () => {
        const action = createCliSettingsDeclarationAction({});
        const complete = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(
            await action({ actionId: 'settings.list', input: {}, context: { surface: 'cli' } }));
        const items = [];
        let cursor: number | undefined;
        do {
            const page = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(
                await action({ actionId: 'settings.list', input: { maxBytes: 64 * 1024, ...(cursor ? { cursor } : {}) }, context: { surface: 'cli' } }));
            expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(64 * 1024);
            expect(page).toMatchObject({ total: complete.items.length });
            items.push(...page.items);
            cursor = page.nextCursor;
        } while (cursor);
        expect(items).toEqual(complete.items);
        expect(complete).toEqual({ items: complete.items });
    });
    it('omits the mounted Voice edit from discovery without hiding present-user scalar settings', async () => {
        const action = createCliSettingsDeclarationAction({});
        const discovery = await action({ actionId: 'settings.list', input: { pageId: 'voiceConversations' }, context: { surface: 'cli' } });
        expect(discovery).toMatchObject({ items: expect.not.arrayContaining([
            expect.objectContaining({ anchor: 'voiceConversations.edit' }),
        ]) });
        const transcript = await action({ actionId: 'settings.list', input: { pageId: 'transcript' }, context: { surface: 'cli' } });
        expect(transcript).toMatchObject({ items: expect.arrayContaining([
            expect.objectContaining({ anchor: 'transcript.showToolCalls', readable: true, writable: true }),
        ]) });
    });
    it('refuses a captured App draft target before reading or mutating Home settings', async () => {
        const read = vi.spyOn(axios, 'get');
        const write = vi.spyOn(axios, 'post');
        const action = createCliSettingsDeclarationAction({ serverId: 'home-a', serverHttpBaseUrl: 'https://home-a.example.test' });
        for (const actionId of ['settings.get', 'settings.set'] as const) {
            expect(await action({ actionId, input: { anchor: 'appearance.atmosphereSource',
                ...(actionId === 'settings.set' ? { value: 'none' } : {}), target: { kind: 'public_profile_draft', serverId: 'home-a' } },
                context: { surface: 'cli', serverId: 'home-a' } }))
                .toMatchObject({ ok: false, errorCode: 'unavailable', details: { reason: 'client_unavailable' } });
        }
        expect(read).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        const discovery = await action({ actionId: 'settings.list', input: { pageId: 'appearance' }, context: { surface: 'cli' } });
        expect(discovery).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({
            anchor: 'appearance.atmospherePictureLibrary', readable: false, writable: false, unavailableReason: 'unsupported_host',
        })]) });
    });
    it('routes catalog-dependent atmosphere and private Project settings to an answering client', async () => {
        const action = createCliSettingsDeclarationAction({});
        for (const anchor of ['appearance.homeAtmosphere', 'appearance.atmosphereLooks', 'appearance.projectAtmosphere']) {
            expect(await action({ actionId: 'settings.get', input: { anchor,
                ...(anchor === 'appearance.projectAtmosphere' ? { target: { kind: 'project', serverId: 'home-a', projectKey: 'project-a' } } : {}) },
                context: { surface: 'agent', serverId: 'home-a' } })).toMatchObject({ ok: false, errorCode: 'unavailable',
                    details: { reason: 'client_unavailable', recovery: { kind: 'connect_client' } } });
        }
    });
    it('patches Workflow Lines through the headless Agent setting and preserves retained collection choices', async () => {
        const baseline = {
            sessionListDensity: 'cozy',
            collectionDisplayPreferencesV1: {
                workflow: { presentation: 'table', lines: 1, details: { trigger: false } },
                workflowRun: { lines: 2 },
            },
        };
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: baseline };
        let version = 1;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            expect(request.expectedVersion).toBe(version);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const token = `test.${Buffer.from(JSON.stringify({ sub: 'collection-display-test' })).toString('base64url')}.test`;
        const action = createCliSettingsDeclarationAction({ credentials: { token, encryption: null }, serverId: 'collection-home', serverHttpBaseUrl: 'https://collection-home.example.test' });
        const anchor = 'appearance.collectionDisplay';
        const context = { surface: 'agent' } as const;
        const value = { kind: 'workflow', lines: 3, details: { steps: true } };
        const workflow = { presentation: 'table', lines: 3, details: { trigger: false, steps: true } };
        expect(await action({ actionId: 'settings.set', input: { anchor, value }, context }))
            .toMatchObject({ anchor });
        expect(await action({ actionId: 'settings.get', input: { anchor }, context })).toMatchObject({
            anchor, value: { workflow, workflowRun: { lines: 2 }, sessionWork: { rowLayout: { preset: 'calm' } } },
        });
        expect(content).toEqual({ t: 'plain', v: { ...baseline, collectionDisplayPreferencesV1: {
            ...baseline.collectionDisplayPreferencesV1, workflow, sessionWork: { rowLayout: { preset: 'calm' } },
        } } });
    });
    it('lets the Session Action read, change and reset one declared Services column preference', async () => {
        const anchor = 'appearance.collectionColumns';
        const collectionId = 'happier.services.apps';
        const sibling = { orderedIds: ['state'], placements: { state: 'hidden' } };
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: { collectionColumnPreferencesV1: { sibling } } };
        let version = 1;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            expect(request.expectedVersion).toBe(version);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const token = `test.${Buffer.from(JSON.stringify({ sub: 'collection-columns-test' })).toString('base64url')}.test`;
        const action = createCliSettingsDeclarationAction({ credentials: { token, encryption: null },
            serverId: 'collection-home', serverHttpBaseUrl: 'https://collection-home.example.test' });
        const context = { surface: 'agent' } as const;
        const read = () => action({ actionId: 'settings.get', input: { anchor }, context });
        const set = (preferences: unknown) => action({ actionId: 'settings.set', input: { anchor, value: { collectionId, preferences } }, context });
        const preferences = { orderedIds: ['state', 'requests'], placements: { state: 'pinned', requests: 'hidden' } };
        expect(await read()).toMatchObject({ anchor, value: { sibling } });
        expect(await set(preferences)).toMatchObject({ anchor });
        expect(version).toBe(2);
        expect(await read()).toMatchObject({ value: { sibling, [collectionId]: preferences } });
        expect(await set({ ...preferences, placements: { requests: 'hidden', state: 'pinned' } })).toMatchObject({ anchor });
        expect(version).toBe(2);
        expect(await set(null)).toMatchObject({ anchor });
        expect(version).toBe(3);
        expect(content).toEqual({ t: 'plain', v: { collectionColumnPreferencesV1: { sibling } } });
        expect(await read()).toMatchObject({ value: { sibling } });
    });

    it('saves Custom, keeps it while switching presets and skips a repeated write', async () => {
        const artifact = { presentation: 'grid' };
        const baseline = { collectionDisplayPreferencesV1: { artifact } };
        let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: baseline };
        let version = 1;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content, version } };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        const write = vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
            if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
            const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
            expect(request.expectedVersion).toBe(version);
            if (!request.content) throw new Error('Expected stored Account settings');
            content = request.content;
            return { status: 200, data: { success: true, version: ++version } };
        });
        const token = `test.${Buffer.from(JSON.stringify({ sub: 'collection-latest-message-test' })).toString('base64url')}.test`;
        const action = createCliSettingsDeclarationAction({ credentials: { token, encryption: null }, serverId: 'collection-home', serverHttpBaseUrl: 'https://collection-home.example.test' });
        const anchor = 'appearance.collectionDisplay';
        const context = { surface: 'agent' } as const;
        const read = () => action({ actionId: 'settings.get', input: { anchor }, context });

        expect(await read()).toMatchObject({ value: { artifact, sessionWork: { rowLayout: { preset: 'calm' } } } });
        const layout = { top: ['title', 'status'], middle: ['latestMessage'], bottom: [], hidden: ['progress'], keepLines: false };
        const patch = (value: unknown) => action({ actionId: 'settings.set', input: { anchor, value }, context });
        expect(await patch({ kind: 'sessionWork', rowLayout: { preset: 'custom', custom: layout } })).toMatchObject({ anchor });
        expect(await patch({ kind: 'sessionWork', rowLayout: { preset: 'compact' } })).toMatchObject({ anchor });
        expect(await patch({ kind: 'sessionWork', rowLayout: { preset: 'compact' } })).toMatchObject({ anchor });
        const rowLayout = { preset: 'compact', custom: layout };
        expect(await read()).toMatchObject({ value: { artifact, sessionWork: { rowLayout } } });
        expect(content).toEqual({ t: 'plain', v: { collectionDisplayPreferencesV1: { artifact, sessionWork: { rowLayout } } } });
        expect(write).toHaveBeenCalledTimes(2);
    });

    it('refuses a read-only reset before reading or writing Account material', async () => {
        const read = vi.spyOn(axios, 'get');
        const write = vi.spyOn(axios, 'post');
        const action = createCliSettingsDeclarationAction({ serverId: 'home-a', serverHttpBaseUrl: 'https://home-a.example.test' });
        expect(await action({ actionId: 'settings.reset', input: { anchor: 'homeAdministration.serverSettings.HAPPIER_CANONICAL_SERVER_URL',
            target: { kind: 'home', serverId: 'home-a' } },
            context: { surface: 'cli' } })).toMatchObject({ ok: false, errorCode: 'setting_read_only' });
        expect(read).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
    });

    it.each(['settings.workflowRuns.maxActiveRunsPerMachine', 'coordination.autoFollowAssigned'])
        ('keeps non-Account reset unsupported for %s without borrowing an owner', async anchor => {
            const read = vi.spyOn(axios, 'get');
            const write = vi.spyOn(axios, 'post');
            const action = createCliSettingsDeclarationAction({});
            expect(await action({ actionId: 'settings.reset', input: { anchor }, context: { surface: 'cli' } }))
                .toMatchObject({ ok: false, errorCode: 'setting_reset_unsupported' });
            expect(read).not.toHaveBeenCalled();
            expect(write).not.toHaveBeenCalled();
        });
    it.each([
        { actionId: 'settings.get', input: { anchor: 'delegation.workDepthLimit', includeVersion: true } },
        { actionId: 'settings.set', input: { anchor: 'delegation.workDepthLimit', value: 2, expectedSettingsVersion: 4 } },
        { actionId: 'settings.set', input: { anchor: 'delegation.workDepthLimit', value: 2, reversal: { kind: 'capture' } } },
        { actionId: 'settings.get', input: { anchor: 'notifications.machineOffline', key: 'machine' } },
        { actionId: 'settings.set', input: { anchor: 'notifications.machineOffline', key: 'machine', value: true } },
    ] as const)('requires Account credentials before the headless conditional owner can read or mutate', async request => {
        const action = createCliSettingsDeclarationAction({});
        expect(await action({ ...request, context: { surface: 'agent' } }))
            .toMatchObject({ ok: false, errorCode: 'not_authenticated' });
    });
    it('never borrows daemon credentials for an external conditional preference read', async () => {
        const read = vi.spyOn(axios, 'get');
        const write = vi.spyOn(axios, 'post');
        const action = createCliSettingsDeclarationAction({ credentials: { token: 'daemon', encryption: null } });
        for (const input of [{ anchor: 'usage.coachPreferences', includeVersion: true },
            { anchor: 'notifications.machineOffline', key: 'machine' }]) {
            expect(await action({ actionId: 'settings.get', input,
                context: { surface: 'agent', externalActionCredential: { accountId: 'account', principalId: 'principal',
                    credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 } } }))
                .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
        }
    });
    it('uses the current Account material for a same-Account Session Action authorization', async () => {
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
        const token = `${encode({ alg: 'none' })}.${encode({ sub: 'owner', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`;
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', binding: {
            serverIdentityId: 'home', accountId: 'owner', principalId: 'owner', credentialId: 'credential',
            custodianAccountId: 'owner', installationId: 'installation', grant: API_TOKEN_FULL_GRANT_V1,
            machineId: 'machine', actionId: 'settings.get', requestId: 'request',
            requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        } });
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
            content: { t: 'plain', v: {} }, version: 1,
        } });
        const action = createCliSettingsDeclarationAction({ credentials: { token, encryption: null } });
        const controller = new AbortController();

        expect(await action({ actionId: 'settings.get', input: { anchor: 'appearance.atmospherePlanetDigits' },
            context: { surface: 'agent', signal: controller.signal, externalActionExecutionAuthorization: authorization } }))
            .toEqual({ anchor: 'appearance.atmospherePlanetDigits', value: true });
        expect(get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ signal: controller.signal }));

        const foreignToken = `${encode({ alg: 'none' })}.${encode({ sub: 'custodian', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`;
        const foreignAction = createCliSettingsDeclarationAction({ credentials: { token: foreignToken, encryption: null } });
        expect(await foreignAction({ actionId: 'settings.get', input: { anchor: 'appearance.atmospherePlanetDigits' },
            context: { surface: 'agent', externalActionExecutionAuthorization: authorization } }))
            .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
    });
});

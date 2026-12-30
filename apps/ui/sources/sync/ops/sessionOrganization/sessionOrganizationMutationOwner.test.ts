import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { storage as hydratedStorage } from '@/sync/domains/state/storage';
import { buildSessionOrganizationLabelKey } from '@/sync/domains/session/organization/keys';
import { writeSessionOrganizationWorkspaceDisplay as writeHydratedWorkspaceDisplay } from './sessionOrganizationMutationOwner';

const mocks = vi.hoisted(() => ({
    deleteSessionOrganizationLabel: vi.fn(),
    getCredentialsForServerUrl: vi.fn(),
    setSessionOrganizationPin: vi.fn(),
    upsertSessionOrganizationLabel: vi.fn(),
    reorderSessionOrganization: vi.fn(),
}));

vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    return await createTokenStorageModuleMock({
        importOriginal,
        tokenStorage: {
            getCredentialsForServerUrl: mocks.getCredentialsForServerUrl,
        },
    });
});

vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/system/runtimeFetch')>();
    const readCurrentness: typeof actual.runtimeFetch = async input => {
        expect(new URL(String(input)).pathname).toBe('/v1/account/encryption/currentness');
        return Response.json(createPlainAccountEncryptionCurrentnessFixture());
    };
    return { ...actual, runtimeFetch: readCurrentness, runtimeFetchManualResponse: readCurrentness };
});

vi.mock('@/sync/api/session/sessionOrganizationApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/api/session/sessionOrganizationApi')>();
    return {
        ...actual,
        deleteSessionOrganizationLabel: mocks.deleteSessionOrganizationLabel,
        // One Session's server answer inside the pin batch.
        applySessionOrganizationBatch: async ({ request, ...rest }: { request: { sessionIds: string[]; op: { request: unknown } } } & Record<string, unknown>) => ({
            results: await Promise.all(request.sessionIds.map(async sessionId => ({ sessionId, ok: true,
                result: await mocks.setSessionOrganizationPin({ ...rest, sessionId, request: request.op.request }) }))),
        }),
        upsertSessionOrganizationLabel: mocks.upsertSessionOrganizationLabel,
        reorderSessionOrganization: mocks.reorderSessionOrganization,
    };
});

const credentials = { token: 'token-a' };

describe('sessionOrganizationMutationOwner', () => {
    it('resets workspace colours after snapshot hydration while retaining names and unknown fields', async () => {
        const serverId = 'workspace-hydrated-home';
        const color = { kind: 'custom', hex: '#123456' } as const;
        const namedDisplay = { label: 'Retained name', color, future: { retained: true } };
        hydratedStorage.getState().applySessionOrganizationSnapshot(serverId, {
            schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [],
            labels: [
                { labelKind: 'workspace', scopeKey: 'colour-only', display: { t: 'plain', v: { color } }, archivedAt: null, createdAt: 1, updatedAt: 1 },
                { labelKind: 'workspace', scopeKey: 'named', display: { t: 'plain', v: namedDisplay }, archivedAt: null, createdAt: 1, updatedAt: 1 },
            ],
        });
        mocks.deleteSessionOrganizationLabel.mockResolvedValue({ labelKind: 'workspace', scopeKey: 'colour-only', archived: true });
        mocks.upsertSessionOrganizationLabel.mockImplementation(async ({ request }) => ({ label: {
            ...request, archivedAt: null, createdAt: 1, updatedAt: 2,
        } }));
        const scope = { credentials, serverId, serverIdAliases: [], serverUrl: 'https://home.example' };
        await writeHydratedWorkspaceDisplay({ scope, workspaceKey: 'colour-only', patch: { color: null } });
        await writeHydratedWorkspaceDisplay({ scope, workspaceKey: 'named', patch: { color: null } });
        expect(mocks.deleteSessionOrganizationLabel).toHaveBeenCalledWith(expect.objectContaining({ request: {
            labelKind: 'workspace', scopeKey: 'colour-only',
        } }));
        expect(mocks.upsertSessionOrganizationLabel).toHaveBeenCalledWith(expect.objectContaining({ request: {
            labelKind: 'workspace', scopeKey: 'named', display: { t: 'plain', v: { label: 'Retained name', future: { retained: true } } },
        } }));
        const labels = hydratedStorage.getState().sessionOrganizationLabelsByLabelKey;
        expect(labels[buildSessionOrganizationLabelKey({ serverId, labelKind: 'workspace', scopeKey: 'colour-only' })]).toBeUndefined();
        expect(labels[buildSessionOrganizationLabelKey({ serverId, labelKind: 'workspace', scopeKey: 'named' })]?.displayState).toEqual({
            status: 'available', value: { label: 'Retained name', future: { retained: true } },
        });
    }, 120_000);

    it.each([false, true])('clears a resolved Project colour and its checkout fallback (explicit Project colour: %s)', async explicit => {
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
        const { readSessionOrganizationProjectionCached } = await import('@/sync/store/hooks');
        const { buildSessionOrganizationListViewState } = await import('@/sync/domains/session/organization/viewState');
        const { projectSessionWorkspaceColors } = await import('@/sync/domains/session/organization/projectWorkspaceColors');
        const { readProjectAccountWorkspaceRefs } = await import('@/sync/domains/workspaces/projectAccountRows');
        const { buildSessionWorkspaceFallbackOrderKey } = await import('@/sync/domains/session/listing/sessionWorkspaceOrderKeys');
        const { projectGroupIdentityKey } = await import('@/sync/domains/workspaces/projectGroupDisplay');
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeSessionOrganizationWorkspaceDisplay } = await import('./sessionOrganizationMutationOwner');
        const serverId = explicit ? 'project-explicit-colour-home' : 'project-legacy-colour-home';
        const scope = { credentials, serverId, serverIdAliases: [], serverUrl: 'https://home.example' };
        const machine = createMachineFixture({ id: 'machine' });
        const account = await activateStorageAccountScope({ serverId, accountId: 'account-a' }, storage);
        onTestFinished(() => account.dispose());
        storage.getState().applyMachines([machine], true);
        expect(storage.getState().machineDisplayById[machine.id]).toBeDefined();
        const ref = { id: 'checkout', serverId, machineId: machine.id, rootPath: '/repo', createdAtMs: 1 };
        const other = { ...ref, id: 'other', rootPath: '/other' };
        const legacyKey = buildSessionWorkspaceFallbackOrderKey([serverId, machine.id, ref.rootPath]);
        const otherKey = buildSessionWorkspaceFallbackOrderKey([serverId, machine.id, other.rootPath]);
        const projectKey = projectGroupIdentityKey({ serverId, projectKey: ref.id });
        const color = { kind: 'custom', hex: '#123456' } as const;
        const explicitColor = { kind: 'custom', hex: '#ABCDEF' } as const;
        mocks.upsertSessionOrganizationLabel.mockImplementation(async ({ request }) => ({ label: {
            ...request, archivedAt: null, createdAt: 1, updatedAt: 2,
        } }));
        mocks.deleteSessionOrganizationLabel.mockImplementation(async ({ request }) => ({ ...request, archived: true }));
        const readColors = () => {
            const state = storage.getState();
            const projection = readSessionOrganizationProjectionCached(state, serverId);
            const view = buildSessionOrganizationListViewState({ serverId, projection });
            return projectSessionWorkspaceColors({ workspaceColors: view.workspaceColorsV1,
                workspaceRefs: readProjectAccountWorkspaceRefs(state) ?? [], censusServerId: serverId, machines: state.machineDisplayById });
        };

        await writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey: legacyKey, patch: { label: 'Checkout name', color } });
        await writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey: otherKey, patch: { color } });
        expect(readColors()[legacyKey]).toEqual(color);
        expect(readColors()[projectKey]).toBeUndefined();
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [ref, other] });
        expect(readProjectAccountWorkspaceRefs(storage.getState())).toEqual([ref, other]);
        expect(readColors()[projectKey]).toEqual(color);
        if (explicit) {
            await writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey: projectKey, patch: { color: explicitColor } });
            expect(readColors()[projectKey]).toEqual(explicitColor);
        }
        await writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey: projectKey, patch: { color: null } });

        expect(readColors()[projectKey]).toBeUndefined();
        expect(readColors()[otherKey]).toEqual(color);
        const labelKey = buildSessionOrganizationLabelKey({ serverId, labelKind: 'workspace', scopeKey: legacyKey });
        expect(storage.getState().sessionOrganizationLabelsByLabelKey[labelKey]?.displayState)
            .toEqual({ status: 'available', value: { label: 'Checkout name' } });
    }, 120_000);

    it('merges concurrent workspace name and colour intents, suppresses equal writes, and deletes only both empty', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeSessionOrganizationWorkspaceDisplay } = await import('./sessionOrganizationMutationOwner');
        const scope = { credentials, serverId: 'workspace-concurrent-home', serverIdAliases: [], serverUrl: 'https://home.example' };
        const color = { kind: 'custom', hex: '#123456' } as const;
        mocks.upsertSessionOrganizationLabel.mockImplementation(async ({ request }) => ({ label: {
            ...request, archivedAt: null, createdAt: 1, updatedAt: 2,
        } }));
        mocks.deleteSessionOrganizationLabel.mockResolvedValue({ labelKind: 'workspace', scopeKey: 'workspace', archived: true });
        await Promise.all([
            writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey: 'workspace', patch: { label: 'Concurrent name' } }),
            writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey: 'workspace', patch: { color } }),
        ]);
        await writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey: 'workspace', patch: { color: { ...color } } });
        expect(mocks.upsertSessionOrganizationLabel).toHaveBeenCalledTimes(2);
        expect(mocks.upsertSessionOrganizationLabel.mock.calls[1]?.[0].request.display).toEqual({ t: 'plain', v: { label: 'Concurrent name', color } });
        await writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey: 'workspace', patch: { color: null } });
        expect(mocks.deleteSessionOrganizationLabel).not.toHaveBeenCalled();
        await writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey: 'workspace', patch: { label: null } });
        expect(mocks.deleteSessionOrganizationLabel).toHaveBeenCalledTimes(1);
        expect(Object.values(storage.getState().sessionOrganizationLabelsByLabelKey).find(row => row.scopeKey === 'workspace')?.archivedAt).not.toBeNull();
    }, 120_000);

    it('refuses unreadable workspace displays without replacing their retained fields', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeSessionOrganizationWorkspaceDisplay } = await import('./sessionOrganizationMutationOwner');
        storage.getState().upsertSessionOrganizationLabelOptimistic('workspace-locked-home', {
            labelKind: 'workspace', scopeKey: 'workspace', display: { t: 'plain', v: { label: 'Private' } },
            displayState: { status: 'locked', reason: 'content_unreadable' }, archivedAt: null, createdAt: 1, updatedAt: 1,
        });
        await expect(writeSessionOrganizationWorkspaceDisplay({
            scope: { credentials, serverId: 'workspace-locked-home', serverIdAliases: [], serverUrl: 'https://home.example' },
            workspaceKey: 'workspace', patch: { color: { kind: 'custom', hex: '#123456' } },
        })).rejects.toThrow('workspace_display_unavailable');
        expect(mocks.upsertSessionOrganizationLabel).not.toHaveBeenCalled();
        expect(mocks.deleteSessionOrganizationLabel).not.toHaveBeenCalled();
    }, 120_000);

    it('keeps workspace colour and unknown display fields when its name is reset', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeSessionOrganizationWorkspaceLabels } = await import('./sessionOrganizationMutationOwner');
        const color = { kind: 'custom', hex: '#123456' } as const;
        const value = { label: 'Before', color, future: { retained: true } };
        storage.getState().upsertSessionOrganizationLabelOptimistic('workspace-color-home', {
            labelKind: 'workspace', scopeKey: 'workspace', display: { t: 'plain', v: value },
            displayState: { status: 'available', value }, archivedAt: null, createdAt: 1, updatedAt: 1,
        });
        mocks.upsertSessionOrganizationLabel.mockImplementation(async ({ request }) => ({ label: {
            ...request, archivedAt: null, createdAt: 1, updatedAt: 2,
        } }));
        mocks.deleteSessionOrganizationLabel.mockResolvedValue({ labelKind: 'workspace', scopeKey: 'workspace', archived: true });
        await writeSessionOrganizationWorkspaceLabels({
            scope: { credentials, serverId: 'workspace-color-home', serverIdAliases: [], serverUrl: 'https://home.example' },
            current: { workspace: 'Before' }, next: {},
        });
        expect(mocks.deleteSessionOrganizationLabel).not.toHaveBeenCalled();
        expect(mocks.upsertSessionOrganizationLabel.mock.calls[0]?.[0].request.display).toEqual({ t: 'plain', v: {
            color, future: { retained: true },
        } });
    }, 120_000);

    beforeEach(() => {
        vi.resetModules();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `session-organization-owner-${Math.random()}`;
        mocks.deleteSessionOrganizationLabel.mockReset();
        mocks.getCredentialsForServerUrl.mockReset();
        mocks.setSessionOrganizationPin.mockReset();
        mocks.upsertSessionOrganizationLabel.mockReset();
        mocks.reorderSessionOrganization.mockReset();
    });

    it('writes canonical Project keys on an explicit reorder while retaining unseen saved groups', async () => {
        const { writeSessionOrganizationWorkspaceOrder } = await import('./sessionOrganizationMutationOwner');
        const { buildSessionWorkspaceOrderScopeKey, normalizeSessionWorkspaceOrderV1ForSource } =
            await import('@/sync/domains/session/listing/sessionWorkspaceOrderStateV1');
        const scope = { serverId: 'project-order-home', accountId: 'account-a' };
        mocks.reorderSessionOrganization.mockResolvedValue({ orderEntries: [] });
        const unseen = JSON.stringify(['project', scope.serverId, 'unseen']);
        const next = normalizeSessionWorkspaceOrderV1ForSource({
            source: [],
            workspaceRefs: [{ id: 'checkout', serverId: scope.serverId, machineId: 'machine', rootPath: '/repo', projectKey: 'anchor', createdAtMs: 1 }],
            workspaceRefsServerId: scope.serverId,
            sessionWorkspaceOrderV1: {
                [buildSessionWorkspaceOrderScopeKey(scope.serverId)]: [JSON.stringify([scope.serverId, 'machine', '/repo']), unseen],
            },
        });
        await writeSessionOrganizationWorkspaceOrder({ scope: { credentials, serverId: scope.serverId, serverIdAliases: [], serverUrl: 'https://home.example' },
            next });
        expect(mocks.reorderSessionOrganization).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
            entries: [expect.objectContaining({ itemKey: JSON.stringify(['project', scope.serverId, 'anchor']) }), expect.objectContaining({ itemKey: unseen })],
        }) }));
    });

    it('keeps the established Home identity canonical when a conflicting identity is rejected', async () => {
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://relay.example.test',
            name: 'Relay',
        });
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_old_identity');
        await expect(profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_current_identity'))
            .resolves.toBeNull();
        mocks.getCredentialsForServerUrl.mockResolvedValue(credentials);
        const { resolveSessionOrganizationMutationScope } = await import('./sessionOrganizationMutationOwner');

        const result = await resolveSessionOrganizationMutationScope('srv_old_identity');

        expect(result).toEqual({
            ok: true,
            scope: {
                credentials,
                serverId: 'srv_old_identity',
                serverIdAliases: [created.id],
                serverUrl: 'https://relay.example.test',
            },
        });
        expect(mocks.getCredentialsForServerUrl).toHaveBeenCalledWith(
            'https://relay.example.test',
            { serverId: 'srv_old_identity' },
        );
    }, 120_000);

    it('reports stable unavailable reasons without throwing so UI adapters can choose their error policy', async () => {
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const { resolveSessionOrganizationMutationScope } = await import('./sessionOrganizationMutationOwner');

        await expect(resolveSessionOrganizationMutationScope('')).resolves.toEqual({
            ok: false,
            reason: 'serverIdRequired',
            requestedServerId: '',
        });
        await expect(resolveSessionOrganizationMutationScope('missing-server')).resolves.toEqual({
            ok: false,
            reason: 'serverProfileUnavailable',
            requestedServerId: 'missing-server',
        });

        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://no-credentials.example.test',
            name: 'No credentials',
        });
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_no_credentials');
        mocks.getCredentialsForServerUrl.mockResolvedValue(null);

        await expect(resolveSessionOrganizationMutationScope(created.id)).resolves.toEqual({
            ok: false,
            reason: 'credentialsUnavailable',
            requestedServerId: created.id,
            serverId: 'srv_no_credentials',
        });
    }, 120_000);

    it('turns a typed unavailable scope into a retryable exact-Home UI error', async () => {
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const created = await profiles.upsertServerProfile({
            serverUrl: 'https://no-credentials-ui.example.test',
            name: 'No credentials UI',
        });
        await profiles.setServerProfileIdentityForUrl(created.serverUrl, 'srv_no_credentials_ui');
        mocks.getCredentialsForServerUrl.mockResolvedValue(null);
        const { requireSessionOrganizationMutationScope } = await import('./requireSessionOrganizationMutationScope');

        await expect(requireSessionOrganizationMutationScope(created.id)).rejects.toMatchObject({
            name: 'HappyError',
            canTryAgain: true,
            code: 'session_organization_credentialsUnavailable',
            message: expect.stringContaining(created.id),
        });
    }, 120_000);

    it('writes only changed workspace labels from current to next state', async () => {
        mocks.upsertSessionOrganizationLabel.mockImplementation(async ({ request }) => ({
            label: {
                labelKind: request.labelKind,
                scopeKey: request.scopeKey,
                display: request.display,
                archivedAt: null,
                createdAt: 1,
                updatedAt: 2,
            },
        }));
        mocks.deleteSessionOrganizationLabel.mockImplementation(async ({ request }) => ({
            labelKind: request.labelKind,
            scopeKey: request.scopeKey,
            archived: true,
        }));
        const { writeSessionOrganizationWorkspaceLabels } = await import('./sessionOrganizationMutationOwner');
        const scope = {
            credentials,
            serverId: 'srv_current_identity',
            serverIdAliases: ['profile-a', 'srv-old'],
            serverUrl: 'https://relay.example.test',
        };
        const { storage } = await import('@/sync/domains/state/storage');
        for (const [scopeKey, label] of Object.entries({ unchanged: 'Unchanged', changed: 'Before', removed: 'Removed' })) {
            const value = { label };
            storage.getState().upsertSessionOrganizationLabelOptimistic(scope.serverId, {
                labelKind: 'workspace', scopeKey, display: { t: 'plain', v: value },
                displayState: { status: 'available', value }, archivedAt: null, createdAt: 1, updatedAt: 1,
            });
        }
        await writeSessionOrganizationWorkspaceLabels({
            scope,
            current: {
                unchanged: 'Unchanged',
                changed: 'Before',
                removed: 'Removed',
            },
            next: {
                unchanged: 'Unchanged',
                changed: 'After',
                added: 'Added',
            },
        });

        expect(mocks.upsertSessionOrganizationLabel).toHaveBeenCalledTimes(2);
        expect(mocks.upsertSessionOrganizationLabel.mock.calls.map(([call]) => call.request)).toEqual([
            {
                labelKind: 'workspace',
                scopeKey: 'changed',
                display: { t: 'plain', v: { label: 'After' } },
            },
            {
                labelKind: 'workspace',
                scopeKey: 'added',
                display: { t: 'plain', v: { label: 'Added' } },
            },
        ]);
        expect(mocks.deleteSessionOrganizationLabel).toHaveBeenCalledWith(expect.objectContaining({
            request: {
                labelKind: 'workspace',
                scopeKey: 'removed',
            },
        }));
    }, 120_000);

    it('admits rail additions only from the exact Home canonical Bot, but can clear a retained demoted choice', async () => {
        const { createSessionFixture } = await import('@/dev/testkit');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { writeSessionOrganizationPins } = await import('./sessionOrganizationMutationOwner');
        const ordinary = createSessionFixture({ id: 'same-session' });
        const bot = createSessionFixture({ id: 'same-session', metadata: { path: '/repo', host: 'host', bot: { kind: 'bot' } } });
        getStorage().setState({ sessionListRowsByServerId: {
            'rail-home': { [ordinary.id]: ordinary }, 'other-home': { [bot.id]: bot },
        } });
        const scope = { credentials, serverId: 'rail-home', serverIdAliases: [], serverUrl: 'https://rail.example.test' };
        await expect(writeSessionOrganizationPins({ scope, sessionIds: [ordinary.id], surface: 'rail', pinned: true }))
            .rejects.toMatchObject({ code: 'session_not_bot' });
        expect(mocks.setSessionOrganizationPin).not.toHaveBeenCalled();
        mocks.setSessionOrganizationPin.mockResolvedValue({ pin: null });
        await writeSessionOrganizationPins({ scope, sessionIds: [ordinary.id], surface: 'rail', pinned: false });
        expect(mocks.setSessionOrganizationPin).toHaveBeenCalledWith(expect.objectContaining({
            serverUrl: 'https://rail.example.test', credentials,
            request: expect.objectContaining({ surface: 'rail', pinned: false }),
        }));
        getStorage().setState({ sessionListRowsByServerId: { 'rail-home': { [bot.id]: bot } } });
        mocks.setSessionOrganizationPin.mockResolvedValue({ pin: {
            sessionId: bot.id, sortKey: null, pinnedAt: 1, listPinned: false, railPinned: true,
        } });
        await expect(writeSessionOrganizationPins({ scope, sessionIds: [bot.id], surface: 'rail', pinned: true })).resolves.not.toThrow();
    }, 120_000);
});

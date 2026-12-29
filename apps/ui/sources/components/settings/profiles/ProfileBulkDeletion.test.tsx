import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { renderScreen } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createArtifactListHttpResponse, createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { LAUNCH_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { buildLaunchProfileArtifactHeaderV1 } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { ProfileRecordV1Schema, ProfileRowMutationV1Schema, PROFILE_ROWS_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1,
    PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/settings/profiles' }).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
installDisconnectedServerSocketBoundary();

const { Modal } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storageStore');
const { refreshProfileCatalog, resetProfileCatalogEngineForTests } = await import('@/sync/engine/settings/profileCatalogEngine');
const { resetProfileCatalogSnapshotsForTests } = await import('@/sync/store/settings/profileCatalogSnapshot');
const { ProfileCollectionRail } = await import('./ProfileCollectionList');
const { ProfileSettingsIndex } = await import('./ProfileSettingsIndex');
const { Item } = await import('@/components/ui/lists/Item');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { SelectionActionBar } = await import('@/components/ui/selection/SelectionActionBar');

async function setup(options: Readonly<{ teamPresets?: boolean; restrictedPresets?: boolean }> = {}) {
    await loadSyncSingletonForTests();
    const initial = storage.getState();
    const rows = ['bulk-a', 'bulk-b', 'bulk-c'].map((id, index) => ({ id, revision: 1, content: { t: 'plain', v: ProfileRecordV1Schema.parse({
        v: 1, id, enabled: true, definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id, name: `Bulk ${index + 1}`,
            extraEnvironmentVariables: [], envVarRequirements: [], defaultPermissionModeByTargetKey: {},
            defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {}, createdAt: 1, updatedAt: 1 } },
        promptStack: [], secretBindings: {},
    }) } }));
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'alice', encryptionMode: 'plain' });
    // Two Teams own them in turn, so the page's groups stand in another order than the catalog.
    if (options.teamPresets) for (const [index, row] of rows.entries()) {
        const teamId = index === 1 ? 'team-b' : 'team-a';
        const viewOnly = options.restrictedPresets && index === 1;
        const grantOnly = options.restrictedPresets && index === 2;
        const access = viewOnly ? 'view' : 'admin';
        const record = row.content.v;
        if (record.definition.kind !== 'inline') throw new Error('The fixture starts with inline Presets');
        const content = { kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: record.definition.profile, secretBindings: {} } as const;
        const header = buildLaunchProfileArtifactHeaderV1(content);
        const stored = createPlainArtifactHttpFixture({
            id: `artifact-${record.id}`, header: { title: record.id, ...header }, rawHeader: header, title: record.id, body: JSON.stringify(content),
            isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, 'another-member');
        if (grantOnly) {
            artifacts.replaceStoredRow({ ...stored, access });
        } else {
            const { ownerAccountId: _ownerAccountId, ...teamStored } = stored;
            artifacts.replaceStoredRow({ ...teamStored, owner: { kind: 'team', teamId }, ownerDisplayName: teamId,
                access, canManageGrants: !viewOnly, canDelete: !viewOnly, sharedTeamIds: [teamId], sharedWithTeamScope: 'team' });
        }
        artifacts.seedAccountGrant(stored.id, 'alice', access);
        row.content.v = ProfileRecordV1Schema.parse({ ...record, definition: { kind: 'artifact', artifactId: stored.id } });
    }
    if (options.restrictedPresets) rows.pop();
    const removed: string[] = [];
    let settingsVersion = 1;
    let favoriteProfiles = ['bulk-a'];
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://profile-bulk.example.test', accountId: 'alice', request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        if (path === '/v2/account/settings') return Response.json({ version: settingsVersion, content: { t: 'plain', v: { wrapChatCodeBlocks: true,
            favoriteProfiles } } });
        const artifactAnswer = options.teamPresets ? artifacts.handle(`${path}${new URL(String(url)).search}`, init) : null;
        if (artifactAnswer) return artifactAnswer;
        if (path === '/v1/artifacts') return createArtifactListHttpResponse(new URL(String(url)), []);
        if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
        if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json({ status: 'listed', rows: [], coverage: 'complete' });
        if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
        if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
        if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ status: 'listed', rows, nextCursor: null, complete: true,
            diagnostics: [], referenceGuardRevision: 3, transferControl: { status: 'absent' } });
        if (path === PROFILE_RECORDS_ROUTE_V1) {
            const mutation = ProfileRowMutationV1Schema.parse(JSON.parse(String(init?.body)));
            expect(mutation.operation).toBe('remove');
            expect(mutation.expectedRevision).toBe(1);
            if (mutation.id === 'bulk-b') return Response.json({ status: 'conflict', revision: 2 });
            if (mutation.settingsCleanup) {
                expect(mutation.settingsCleanup.expectedSettingsVersion).toBe(settingsVersion);
                favoriteProfiles = favoriteProfiles.filter(id => id !== mutation.id);
                settingsVersion += 1;
            }
            removed.push(mutation.id);
            rows.splice(rows.findIndex(row => row.id === mutation.id), 1);
            return Response.json({ status: 'updated', revision: 2, cursor: 2, referenceGuardRevision: 3 });
        }
        return new Response(null, { status: 404 });
    } });
    onTestFinished(async () => {
        await connection.dispose();
        resetProfileCatalogEngineForTests();
        resetProfileCatalogSnapshotsForTests();
        storage.setState(initial, true);
        vi.restoreAllMocks();
    });
    const scope = { serverId: connection.home.id, accountId: 'alice' };
    storage.getState().activateProfileScope(scope);
    await refreshProfileCatalog(scope);
    return { removed };
}

describe('Settings profile bulk deletion', () => {
    it.each(['rail', 'page'] as const)('selects across groups in the %s, confirms the count and retains only failed profiles', async presentation => {
        const boundary = await setup();
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const screen = await renderScreen(presentation === 'rail' ? <ProfileCollectionRail /> : <ProfileSettingsIndex />);
        const row = (id: string) => screen.findAllByType(Item).find(item => item.props.testID === (
            presentation === 'rail' ? `settings.profiles.row.${id}` : `profiles-list-row:${id}`))!;
        expect(row('bulk-a')).toBeDefined();
        const key = async (id: string, key: string, modifiers = {}) => {
            await act(async () => { row(id).props.onFocus?.(); row(id).props.onKeyDown?.({ key, ...modifiers, preventDefault: vi.fn() }); });
        };
        await key('bulk-a', 'x');
        expect(row('bulk-a').props.accessibilityChecked).toBe(true);
        await key('bulk-a', 'ArrowDown', { shiftKey: true });
        expect(row('bulk-b').props.accessibilityChecked).toBe(true);
        expect(row('bulk-c').props.accessibilityChecked).toBe(false);
        const bars = () => screen.findAllByType(SelectionActionBar).filter(bar => bar.props.visible);
        expect(bars()).toHaveLength(1);
        if (presentation === 'page') expect(screen.findByType(ItemList).findAllByType(SelectionActionBar)).toHaveLength(0);
        await act(async () => { await bars()[0]!.props.actions[0].onPress(); });
        expect(confirm.mock.calls[0]?.join(' ')).toContain('2');
        expect(boundary.removed).toEqual([]);
        expect(row('bulk-a').props.accessibilityChecked).toBe(true);
        confirm.mockResolvedValue(true);
        await act(async () => { await bars()[0]!.props.actions[0].onPress(); });
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(boundary.removed).toEqual(['bulk-a']);
        expect(row('bulk-a')).toBeUndefined();
        expect(row('bulk-b').props.accessibilityChecked).toBe(true);
        expect(row('bulk-c').props.accessibilityChecked).toBe(false);
        expect(alert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('profile_revision_conflict'));
        await key('bulk-b', 'a', { ctrlKey: true });
        expect(row('bulk-c').props.accessibilityChecked).toBe(true);
        const builtinRows = screen.findAllByType(Item).filter(item => typeof item.props.testID === 'string'
            && item.props.testID.includes('row') && !item.props.testID.includes('bulk-'));
        expect(builtinRows.every(item => item.props.accessibilityChecked !== true)).toBe(true);
        await key('bulk-b', 'Escape');
        expect(bars()).toHaveLength(0);
    });

    it.each(['rail', 'page'] as const)('counts only deletable Presets in Delete selection in the %s', async presentation => {
        await setup({ teamPresets: true, restrictedPresets: true });
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        const screen = await renderScreen(presentation === 'rail' ? <ProfileCollectionRail /> : <ProfileSettingsIndex />);
        const row = (id: string) => screen.findAllByType(Item).find(item => item.props.testID === (
            presentation === 'rail' ? `settings.profiles.row.${id}` : `profiles-list-row:${id}`))!;

        expect(row('bulk-a')).toBeDefined();
        expect(row('bulk-b')).toBeDefined();
        expect(row('bulk-c')).toBeDefined();
        await act(async () => {
            row('bulk-a').props.onFocus?.();
            row('bulk-a').props.onKeyDown?.({ key: 'a', ctrlKey: true, preventDefault: vi.fn() });
        });
        expect(row('bulk-a').props.accessibilityChecked).toBe(true);
        expect(row('bulk-b').props.accessibilityChecked).toBeUndefined();
        expect(row('bulk-c').props.accessibilityChecked).toBeUndefined();
        const bar = screen.findAllByType(SelectionActionBar).find(candidate => candidate.props.visible)!;
        expect(bar.props.count).toBe(1);
        await act(async () => { await bar.props.actions[0].onPress(); });
        expect(confirm.mock.calls[0]?.join(' ')).toContain('1');
    });

    it('takes a Shift range in the order the page shows, not with another Team\'s Preset below it', async () => {
        await setup({ teamPresets: true });
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        const screen = await renderScreen(<ProfileSettingsIndex />);
        const row = (id: string) => screen.findAllByType(Item).find(item => item.props.testID === `profiles-list-row:${id}`)!;
        const shown = [...new Set(screen.findAllByType(Item).map(item => String(item.props.testID))
            .filter(id => id.startsWith('profiles-list-row:bulk-')))];
        expect(shown).toEqual(['bulk-a', 'bulk-c', 'bulk-b'].map(id => `profiles-list-row:${id}`));
        const key = async (id: string, key: string, modifiers = {}) => {
            await act(async () => { row(id).props.onFocus?.(); row(id).props.onKeyDown?.({ key, ...modifiers, preventDefault: vi.fn() }); });
        };
        await key('bulk-a', 'x');
        await key('bulk-a', 'ArrowDown', { shiftKey: true });
        expect(['bulk-a', 'bulk-b', 'bulk-c'].map(id => row(id).props.accessibilityChecked)).toEqual([true, false, true]);
        const bar = screen.findAllByType(SelectionActionBar).find(candidate => candidate.props.visible)!;
        await act(async () => { await bar.props.actions[0].onPress(); });
        expect(confirm.mock.calls[0]?.join(' ')).toContain('2');
    });
});

import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { API_TOKEN_FULL_GRANT_V1, materializeApiTokenApprovalProfileGrantV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AccountApiTokenSummaryV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { createMachineFixture, createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

const tokenId = '11111111-1111-4111-8111-111111111111';
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
installSettingsViewCommonModuleMocks({ storage: 'real', router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: { tokenId } }).module;
} });
installDisconnectedServerSocketBoundary();
const {
    apiTokenReadWireFixture,
    createApiTokenSettingsControllerHarness,
    disposeApiTokenSettingsControllerHarnesses,
} = await import('./apiTokenSettingsControllerTestHarness');

afterEach(async () => {
    await standardCleanup();
    const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
    setScreenSharingPrivacyActive(false);
    await disposeApiTokenSettingsControllerHarnesses();
});

async function seedSessions(serverId: string) {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
    const hidden = createSessionFixture({ id: 'private-target', metadata: {
        ...createSessionFixture().metadata!, name: 'Confidential acquisition', path: '/secret/acquisition', machineId: 'private-machine',
    } });
    const ordinary = createSessionFixture({ id: 'ordinary-target', metadata: {
        ...createSessionFixture().metadata!, name: 'Public website',
    } });
    await React.act(async () => {
        storage.getState().applyMachines([createMachineFixture({ id: 'private-machine', metadata: {
            ...createMachineFixture().metadata!, displayName: 'Confidential laptop',
        } })]);
        storage.getState().applyServerScopedSessionListRows(serverId, [hidden, ordinary].map(session => buildSessionListRenderableFromSession(session)), { source: 'query', mode: 'append' });
        const foreign = createSessionFixture({ id: 'foreign-target' });
        storage.getState().applyServerScopedSessionListRows('other-home', [buildSessionListRenderableFromSession(foreign)], { source: 'query', mode: 'append' });
        storage.setState({ settings: { ...storage.getState().settings,
            sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } },
        sessionOrganizationTagAssignmentsBySessionKey: {
            [buildSessionOrganizationSessionKey(serverId, hidden.id)]: { sessionId: hidden.id, tagIds: ['private'] },
        } });
    });
}

describe('API token target recording privacy', () => {
    it('omits private candidates, retains generic selected targets and restores their identity after sharing', async () => {
        const harness = await createApiTokenSettingsControllerHarness();
        await seedSessions(harness.scope.serverId);
        const { ApiTokenGrantTargetsPicker } = await import('./grant/ApiTokenGrantEditor');
        const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
        const changes: string[][] = [];
        const grant = { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [] as string[], machines: [] } };
        const screen = await renderScreen(<ApiTokenGrantTargetsPicker value={grant}
            onChange={next => changes.push(next.targets?.sessions ?? [])} />);
        expect(screen.findByTestId('api-token-grant-session:foreign-target')).toBeNull();
        expect(screen.getTextContent()).toContain('Confidential acquisition');
        expect(screen.getTextContent()).toContain('Confidential laptop');
        await React.act(async () => setScreenSharingPrivacyActive(true));
        expect(screen.findByTestId('api-token-grant-session:private-target')).toBeNull();
        expect(screen.getTextContent()).toContain('Public website');
        await screen.update(<ApiTokenGrantTargetsPicker
            value={{ ...grant, targets: { sessions: ['private-target'], machines: [] } }}
            onChange={next => changes.push(next.targets?.sessions ?? [])} />);
        expect(screen.findByTestId('api-token-grant-session:private-target')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('Confidential acquisition');
        expect(screen.getTextContent()).not.toContain('/secret/acquisition');
        await screen.pressByTestIdAsync('api-token-grant-session:private-target');
        expect(changes.at(-1)).toEqual([]);
        await React.act(async () => setScreenSharingPrivacyActive(false));
        expect(screen.getTextContent()).toContain('Confidential acquisition');
    });

    it('keeps configured detail targets while hiding their identity and machine context', async () => {
        const token = AccountApiTokenSummaryV1Schema.parse(apiTokenReadWireFixture({ tokenId, label: 'Website integration',
            displayPrefix: 'hap_v1_11111111', createdAt: '2026-09-06T00:00:00.000Z', lastUsedAt: null,
            expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: ['private-target'], machines: [] } },
            parentTokenId: null, activeChildCount: 0, embedConfig: null }));
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [token] });
        await seedSessions(harness.scope.serverId);
        const { ApiTokenSettingsScope } = await import('./collection/ApiTokenSettingsScope');
        const { ApiTokenDetailScreen } = await import('./ApiTokenDetailScreen');
        const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
        const screen = await renderScreen(<ApiTokenSettingsScope controller={harness.controller}><ApiTokenDetailScreen /></ApiTokenSettingsScope>);
        await React.act(async () => { await harness.controller.refresh(); });
        expect(screen.getTextContent()).toContain('Confidential acquisition');
        expect(screen.getTextContent()).toContain('Confidential laptop');
        await React.act(async () => setScreenSharingPrivacyActive(true));
        expect(screen.getTextContent()).not.toContain('Confidential acquisition');
        expect(screen.getTextContent()).not.toContain('Confidential laptop');
        expect(screen.getTextContent()).toContain('settings.session');
        expect(harness.controller.getState().tokens[0]?.grant.targets?.sessions).toEqual(['private-target']);
        await React.act(async () => setScreenSharingPrivacyActive(false));
        expect(screen.getTextContent()).toContain('Confidential acquisition');
    });
});

describe('API token consent write traffic', () => {
    it.each([[undefined, 0, null], ['unsupported', 0, 'unsupported'], ['lost-response', 1, 'outcome_unknown']] as const)(
        'reconciles an encrypted-content update with Home outcome %s', async (updateFailure, listCount, errorCode) => {
            const token = apiTokenReadWireFixture({ tokenId, label: 'Assistant', displayPrefix: 'hap_v1_11111111',
                createdAt: '2026-09-06T00:00:00.000Z', lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false,
                hasUnattendedTeamAccess: false, grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource: 'https://home.example.test/mcp', scope: 'mcp', encryptedContent: 'via_home' } },
                parentTokenId: null, activeChildCount: 0, embedConfig: null });
            const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [token], updateFailure });
            await harness.controller.refresh();
            expect(harness.controller.getState().tokens[0]?.grant.oauth?.encryptedContent).toBe('via_home');
            const before = harness.requests.length;
            const { useEncryptedContentConsentWrite } = await import('./encryptedContent/useEncryptedContentConsentWrite');
            const consent = await renderHook(() => useEncryptedContentConsentWrite(harness.controller, harness.controller.getState().tokens[0]!, harness.scope));
            await React.act(async () => { await consent.getCurrent().write(false); });
            expect(consent.getCurrent()).toMatchObject({ pending: false, failure: errorCode ? { ok: false, errorCode } : null });
            expect(harness.controller.getState().tokens[0]?.grant.oauth?.encryptedContent).toBe(updateFailure === 'unsupported' ? 'via_home' : undefined);
            expect(harness.requests.slice(before).filter(({ path }) => path === '/v1/auth/api-tokens/update')).toHaveLength(1);
            expect(harness.requests.slice(before).filter(({ path }) => path === '/v1/auth/api-tokens/list')).toHaveLength(listCount);
        });

    it('requires a current connection to allow encrypted content', async () => {
        const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.status.get'] },
            oauth: { resource: 'https://home.example.test/mcp', scope: 'mcp' } };
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'e2ee' });
        const { createCurrentAccountApiTokenEncryptedContentProof } = await import('@/sync/api/account/apiTokens');
        const proof = await createCurrentAccountApiTokenEncryptedContentProof(tokenId, grant);
        const row = { tokenId, grant: { ...grant, actions: { families: [], ids: ['session.status.get', 'session.message.send'] },
            oauth: { ...grant.oauth!, encryptedContentProof: proof! } } } satisfies Pick<import('@happier-dev/protocol/auth/accountApiTokens').AccountApiTokenSummaryV1, 'tokenId' | 'grant'>;
        const { useEncryptedContentConsentWrite } = await import('./encryptedContent/useEncryptedContentConsentWrite');
        const consent = await renderHook(() => useEncryptedContentConsentWrite(harness.controller, row, harness.scope));
        await React.act(async () => { await consent.getCurrent().write(true); });
        expect(harness.requests.filter(({ path }) => path === '/v1/auth/api-tokens/update')).toEqual([]);
        expect(consent.getCurrent()).toMatchObject({ pending: false, failure: { errorCode: 'client_required' } });
    });

    it('turns off encrypted content while a profile update is waiting and keeps it off on reload', async () => {
        const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.status.get'] },
            approvalProfile: { profileId: '33333333-3333-4333-8333-333333333333', profileRevision: { headerVersion: 1, bodyVersion: 1 } },
            oauth: { resource: 'https://home.example.test/mcp', scope: 'mcp', encryptedContent: 'via_home' } };
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'e2ee' });
        const { createCurrentAccountApiTokenEncryptedContentProof } = await import('@/sync/api/account/apiTokens');
        const proof = await createCurrentAccountApiTokenEncryptedContentProof(tokenId, grant);
        const row = apiTokenReadWireFixture({ tokenId, label: 'Assistant', displayPrefix: 'hap_v1_11111111',
            createdAt: '2026-09-06T00:00:00.000Z', lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false,
            hasUnattendedTeamAccess: false, parentTokenId: null, activeChildCount: 0, embedConfig: null,
            grant: { ...grant, approvalProfileUpdating: true, oauth: { ...grant.oauth!, encryptedContentProof: proof! } } });
        harness.putRow(row);
        await harness.controller.refresh();
        const current = harness.controller.getState().tokens[0];
        expect(current?.grant.approvalProfileUpdating).toBe(true);
        if (!current) throw new Error('The Home fixture did not open the connection');
        const { useEncryptedContentConsentWrite } = await import('./encryptedContent/useEncryptedContentConsentWrite');
        const consent = await renderHook(() => useEncryptedContentConsentWrite(
            harness.controller, current, harness.scope));
        await React.act(async () => { await consent.getCurrent().write(false); });
        expect(consent.getCurrent()).toMatchObject({ pending: false, failure: null });
        await harness.controller.refresh();
        const saved = harness.controller.getState().tokens[0]!.grant;
        expect(saved.approvalProfileUpdating).toBe(true);
        expect(saved.oauth?.encryptedContent).toBeUndefined();
        expect(saved.oauth?.encryptedContentProof).toBeUndefined();
    });

    it('shows the Home refusal when lending encrypted content is unavailable', async () => {
        const token = apiTokenReadWireFixture({ tokenId, label: 'Assistant', displayPrefix: 'hap_v1_11111111',
            createdAt: '2026-09-06T00:00:00.000Z', lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false,
            hasUnattendedTeamAccess: false, grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource: 'https://home.example.test/mcp', scope: 'mcp' } },
            parentTokenId: null, activeChildCount: 0, embedConfig: null });
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'e2ee', updateFailure: 'encryption-unavailable' });
        const { createCurrentAccountApiTokenEncryptedContentProof } = await import('@/sync/api/account/apiTokens');
        const proof = await createCurrentAccountApiTokenEncryptedContentProof(tokenId, token.grant);
        harness.putRow({ ...token, grant: { ...token.grant, oauth: { ...token.grant.oauth!, encryptedContentProof: proof! } } });
        const { InjectedAuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        const { ApiTokenSettingsScope } = await import('./collection/ApiTokenSettingsScope');
        const { ApiTokenDetailScreen } = await import('./ApiTokenDetailScreen');
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={getCurrentAuth()?.credentials ?? null}>
                <ApiTokenSettingsScope controller={harness.controller}><ApiTokenDetailScreen /></ApiTokenSettingsScope>
            </InjectedAuthProvider>,
        );
        await React.act(async () => { await harness.controller.refresh(); });
        const row = 'settings-api-token-detail-encrypted-content';
        await vi.waitFor(() => { expect(screen.findByTestId(`${row}:switch`)).not.toBeNull(); });
        const before = harness.requests.length;
        await React.act(async () => { screen.findByTestId(`${row}:switch`)!.props.onValueChange(true); });
        await vi.waitFor(() => { expect(screen.findByTestId(`${row}:failed`)).not.toBeNull(); });
        expect(harness.requests.slice(before).filter(({ path }) => path === '/v1/auth/api-tokens/update')).toHaveLength(1);
        expect(harness.requests.slice(before).filter(({ path }) => path === '/v1/auth/api-tokens/list')).toHaveLength(0);
        expect(screen.findByTestId(`${row}:switch`)!.props.value).toBe(false);
        expect(screen.getTextContent()).toContain('settingsApiTokens.encryption.unknown');
    });
});

describe('what a key bound to a profile is called', () => {
    const readOnly = 'settingsApiTokens.detail.readOnlyActions';
    const profileId = 'saved-release-profile';
    const profileName = 'Release operator';
    const listed = { unlistedDefault: 'off' as const, actions: { 'artifact.create': { enabled: true } } };
    const inheriting = { actions: { 'session.stop': { enabled: false } } };

    /** The consent sheet's own materialization of a profile the Account really holds. */
    async function setup(rules: typeof listed | typeof inheriting | null, held = true) {
        const grant: ApiTokenGrantV1 = rules === null
            ? { ...API_TOKEN_FULL_GRANT_V1, approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } }
            : materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, { id: profileId,
                profile: { id: profileId, name: profileName, ...rules }, revision: { headerVersion: 1, bodyVersion: 1 } });
        const row = AccountApiTokenSummaryV1Schema.parse(apiTokenReadWireFixture({ tokenId, label: 'Assistant',
            displayPrefix: 'hap_v1_11111111', createdAt: '2026-09-06T00:00:00.000Z', lastUsedAt: null,
            expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant,
            parentTokenId: null, activeChildCount: 0, embedConfig: null }));
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [row] });
        if (rules && held) {
            const header = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, name: profileName, title: profileName };
            harness.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: profileId, isDecrypted: true, title: profileName,
                header, rawHeader: header, body: JSON.stringify({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: profileName, ...rules } }),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, harness.scope.accountId));
        }
        return { grant: row.grant, harness };
    }
    async function renderDetail(harness: Awaited<ReturnType<typeof setup>>['harness']) {
        const { ApiTokenSettingsScope } = await import('./collection/ApiTokenSettingsScope');
        const { ApiTokenDetailScreen } = await import('./ApiTokenDetailScreen');
        const screen = await renderScreen(<ApiTokenSettingsScope controller={harness.controller}><ApiTokenDetailScreen /></ApiTokenSettingsScope>);
        await React.act(async () => { await harness.controller.refresh(); });
        return screen;
    }
    async function renderEditor(grant: ApiTokenGrantV1, picker: 'actions' | null) {
        const { ApiTokenGrantEditor } = await import('./grant/ApiTokenGrantEditor');
        return renderScreen(<ApiTokenGrantEditor value={grant} onChange={() => {}} picker={picker} onPickerChange={() => {}}
            label="Assistant" expiresAt={null} />);
    }

    it.each([['lists a write', listed], ['inherits unlisted Actions', inheriting]] as const)(
        'shows the name of a saved profile that %s on the key page, never Read only or every Action', async (_case, rules) => {
            const { harness } = await setup(rules);
            const screen = await renderDetail(harness);
            expect(screen.getTextContent()).not.toContain(readOnly);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(profileName));
            expect(screen.getTextContent()).not.toContain('settingsApiTokens.summary.full');
        });

    it.each([['lists a write', listed], ['inherits unlisted Actions', inheriting]] as const)(
        'shows the name of a saved profile that %s in the editor, never Read only or every Action', async (_case, rules) => {
            const { grant } = await setup(rules);
            const summary = await renderEditor(grant, null);
            expect(summary.getTextContent()).not.toContain(readOnly);
            await vi.waitFor(() => expect(summary.getTextContent()).toContain(profileName));
            for (const all of ['grant.actions.all', 'summary.allActions', 'summary.full']) {
                expect(summary.getTextContent()).not.toContain(`settingsApiTokens.${all}`);
            }
            const picker = await renderEditor(grant, 'actions');
            await vi.waitFor(() => expect(picker.getTextContent()).toContain(profileName));
            const checked = (id: string) => picker.findByTestId(`api-token-grant-actions-choice:${id}`)?.props.accessibilityState?.checked;
            expect(checked('all')).not.toBe(true);
            expect(checked('readOnly')).not.toBe(true);
        });

    it('subscribes only when a grant binds a saved profile', async () => {
        const { grant: savedGrant } = await setup(inheriting);
        const catalog = await import('@/sync/engine/settings/approvalProfileCatalog');
        const settings = await import('@/sync/ops/account/scopedAccountSettings');
        const subscribeCatalog = vi.spyOn(catalog, 'subscribeApprovalProfileCatalog');
        const subscribeSettings = vi.spyOn(settings, 'subscribeScopedAccountSettings');
        const { useApiTokenGrantProfileName, useApiTokenGrantProfileNames } = await import('./grant/useApiTokenGrantCatalogs');
        const readOnlyGrant = { ...API_TOKEN_FULL_GRANT_V1, approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } };
        try {
            const unused = await renderHook(() => [useApiTokenGrantProfileName(readOnlyGrant),
                useApiTokenGrantProfileNames([API_TOKEN_FULL_GRANT_V1, readOnlyGrant])(readOnlyGrant)]);
            expect(unused.getCurrent()).toEqual([null, null]);
            expect(subscribeCatalog).toHaveBeenCalledTimes(0);
            expect(subscribeSettings).toHaveBeenCalledTimes(0);
            const bound = await renderHook(() => [useApiTokenGrantProfileName(savedGrant),
                useApiTokenGrantProfileNames([savedGrant, readOnlyGrant])(savedGrant)]);
            await vi.waitFor(() => expect(bound.getCurrent()).toEqual([profileName, profileName]));
            expect(subscribeCatalog).toHaveBeenCalledTimes(2);
            expect(subscribeSettings).toHaveBeenCalledTimes(2);
        } finally {
            subscribeCatalog.mockRestore();
            subscribeSettings.mockRestore();
        }
    });

    it('says Limited when the saved profile cannot be read', async () => {
        const { harness } = await setup(inheriting, false);
        const screen = await renderDetail(harness);
        expect(screen.getTextContent()).toContain('settingsApiTokens.create.accessLimited');
        expect(screen.getTextContent()).not.toContain(readOnly);
    });

    it('still calls the built-in Read only profile Read only', async () => {
        const { grant, harness } = await setup(null);
        expect((await renderDetail(harness)).getTextContent()).toContain(readOnly);
        expect((await renderEditor(grant, null)).getTextContent()).toContain(readOnly);
        expect((await renderEditor(grant, 'actions')).getTextContent()).toContain(readOnly);
    });
});

it('updates only for Machine names used by the restricted token detail', async () => {
    const token = apiTokenReadWireFixture({ tokenId, label: 'Website integration',
        displayPrefix: 'hap_v1_11111111', createdAt: '2026-09-06T00:00:00.000Z', lastUsedAt: null,
        expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
        grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: ['granted-machine'] } },
        parentTokenId: null, activeChildCount: 0, embedConfig: null });
    const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [token] });
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { ApiTokenSettingsScope } = await import('./collection/ApiTokenSettingsScope');
    const { ApiTokenDetailScreen } = await import('./ApiTokenDetailScreen');
    const granted = createMachineFixture({ id: 'granted-machine', metadata: {
        ...createMachineFixture().metadata!, displayName: 'Granted workstation',
    } });
    const other = createMachineFixture({ id: 'other-machine', metadata: {
        ...createMachineFixture().metadata!, displayName: 'Other workstation',
    } });
    await React.act(async () => storage.getState().applyMachines([granted, other]));
    let commits = 0;
    const screen = await renderScreen(<React.Profiler id="detail" onRender={() => { commits += 1; }}>
        <ApiTokenSettingsScope controller={harness.controller}><ApiTokenDetailScreen /></ApiTokenSettingsScope>
    </React.Profiler>);
    await React.act(async () => { await harness.controller.refresh(); });
    expect(screen.getTextContent()).toContain('Granted workstation');

    async function rename(machine: typeof granted, displayName: string) {
        await React.act(async () => storage.getState().applyMachines([{
            ...machine, metadataVersion: machine.metadataVersion + 1,
            metadata: { ...machine.metadata!, displayName },
        }]));
    }
    const before = commits;
    await rename(other, 'Renamed unrelated workstation');
    expect(commits - before).toBe(0);
    await rename(granted, 'Renamed granted workstation');
    expect(screen.getTextContent()).toContain('Renamed granted workstation');
});

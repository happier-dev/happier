import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ApprovalProfileArtifactV1Schema, buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { ApiTokenSettingsToken } from '@/components/settings/apiTokens/apiTokenSettingsController';
import { settingsParse } from '@/sync/domains/settings/settings';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

await loadSyncSingletonForTests();
const { ApiTokenGrantEditor, ApiTokenGrantPickerBody } = await import('./ApiTokenGrantEditor');
const { ModalProvider } = await import('@/modal');

const CHOICE = 'api-token-grant-actions-choice';
let account: SecretSettingsTestHarness;
beforeEach(async () => {
    account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'actions.policy.set': ['ui'] } } }) });
});
afterEach(async () => { standardCleanup(); await account.dispose(); });

function storeProfile(id: string, name: string, shared = false) {
    const content = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name, unlistedDefault: 'off', actions: { 'session.list': {} } } });
    account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
        id, isDecrypted: true, title: name, rawHeader: buildApprovalProfileArtifactHeaderV1(content), body: JSON.stringify(content),
        headerVersion: 3, bodyVersion: 4, seq: 1, createdAt: 1, updatedAt: 1,
    }, shared ? 'account-colleague' : account.scope.accountId));
    if (shared) account.artifacts.seedAccountGrant(id, account.scope.accountId, 'view');
}
async function mountChooser(start: ApiTokenGrantV1) {
    let grant = start;
    function Host() {
        const [value, setValue] = React.useState(start);
        const [picker, setPicker] = React.useState<React.ComponentProps<typeof ApiTokenGrantEditor>['picker']>('actions');
        return <ModalProvider><ApiTokenGrantEditor value={value} picker={picker} onPickerChange={setPicker} label="Zed" expiresAt={null}
            onChange={(next) => { grant = next; setValue(next); }} /></ModalProvider>;
    }
    return { screen: await renderScreen(<Host />), grant: () => grant };
}

describe('what a key that may approve can answer', () => {
    it('names the person’s background runs only for a key without limits', async () => {
        const noop = () => {};
        const approving = { ...API_TOKEN_FULL_GRANT_V1, approve: true };
        const editor = (value: ApiTokenGrantV1) => (
            <ModalProvider><ApiTokenGrantEditor value={value} picker={null} onPickerChange={noop} label="Zed" expiresAt={null} onChange={noop} /></ModalProvider>
        );
        const full = (await renderScreen(editor(approving))).getTextContent();
        expect(full).toContain('settingsApiTokens.grant.approve.onWithBackgroundRuns');
        const limited = (await renderScreen(editor({ ...approving, targets: { sessions: [], machines: ['devbox'] } }))).getTextContent();
        expect(limited).toContain('settingsApiTokens.grant.approve.on');
        expect(limited).not.toContain('settingsApiTokens.grant.approve.onWithBackgroundRuns');
    });
});

describe('where a key’s Actions come from', () => {
    const machineOnly: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: ['devbox'] } };

    it('binds one of the person’s own profiles at the revision shown, keeping the key’s other limits', async () => {
        storeProfile('external', 'External assistants');
        const { grant, screen } = await mountChooser(machineOnly);
        await vi.waitFor(() => expect(screen.findByTestId(`${CHOICE}:profile:external`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${CHOICE}:profile:external`);
        expect(grant().approvalProfile).toEqual({ profileId: 'external', profileRevision: { headerVersion: 3, bodyVersion: 4 } });
        expect(grant().targets).toEqual(machineOnly.targets);
        expect(ApiTokenGrantV1Schema.safeParse(grant()).success).toBe(true);

        // Every Action within the other limits is still a choice of its own.
        await screen.pressByTestIdAsync(`${CHOICE}:all`);
        expect(grant()).toEqual(machineOnly);
        await screen.pressByTestIdAsync(`${CHOICE}:readOnly`);
        expect(grant()).toEqual({ ...machineOnly, approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } });
    });

    it('says how much each of the person’s profiles holds and which keys use it, and offers no unlimited row', async () => {
        storeProfile('external', 'External assistants');
        const key = (tokenId: string, label: string, profileId: string): ApiTokenSettingsToken => ({ tokenId, label, displayPrefix: 'hap_v1_', createdAt: '2026-12-15T00:00:00.000Z',
            lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false, parentTokenId: null, activeChildCount: 0, embedConfig: null,
            grant: { ...API_TOKEN_FULL_GRANT_V1, approvalProfile: { profileId, profileRevision: { headerVersion: 3, bodyVersion: 4 } } } });
        const screen = await renderScreen(<ModalProvider><ApiTokenGrantPickerBody picker="actions" name="Zed" value={{ ...machineOnly, actions: { families: [], ids: [] } }}
            onChange={() => {}} onPickerChange={() => {}} tokens={[key('1', 'Claude', 'external'), key('2', 'Grok Bot', 'external'), key('3', 'Zed', 'other')]} /></ModalProvider>);
        await vi.waitFor(() => expect(screen.findByTestId(`${CHOICE}:profile:external`)).not.toBeNull());
        const text = screen.getTextContent();
        expect(text).toContain('apiTokenActions.profileActions(count=1) · apiTokenActions.profileUsedBy(names=Claude and Grok Bot,count=2)');
        expect(screen.findByTestId(`${CHOICE}:all`)).toBeNull();
    });

    it('opens the Action list for a selection of the key’s own, starting empty', async () => {
        const { grant, screen } = await mountChooser({ ...machineOnly, approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } });
        await screen.pressByTestIdAsync(`${CHOICE}:custom`);
        expect(grant()).toEqual({ ...machineOnly, actions: { families: [], ids: [] } });
        expect(screen.findByTestId('api-token-grant-actions-picker')).not.toBeNull();
        // Back returns to the choice, not past it.
        await screen.pressByTestIdAsync('api-token-grant-editor-back');
        expect(screen.findByTestId(`${CHOICE}:custom`)).not.toBeNull();
    });

    it('saves a key’s own selection as a profile with its Ask first choices, and the key uses it', async () => {
        const own: ApiTokenGrantV1 = { ...machineOnly, actions: { families: [], ids: ['session.list', 'session.stop'] },
            actionPolicy: { 'session.stop': { approvalRequiredSurfaces: ['api', 'mcp'] } } };
        const { grant, screen } = await mountChooser(own);
        await screen.pressByTestIdAsync(`${CHOICE}:open`);
        await screen.pressByTestIdAsync('api-token-grant-save-as-profile');
        // The start is the selection, so only a name is asked.
        expect(screen.findByTestId('approval-profile-create.start:selected')).toBeNull();
        await React.act(async () => { screen.changeTextByTestId('approval-profile-create.name', 'Zed'); });
        await screen.pressByTestIdAsync('approval-profile-create.submit');
        await vi.waitFor(() => expect(grant().approvalProfile).toHaveProperty('profileRevision'));
        expect(grant().actions).toEqual(own.actions);
        expect(grant().targets).toEqual(own.targets);
        expect(grant().actionPolicy?.['session.stop']?.approvalRequiredSurfaces).toEqual(expect.arrayContaining(['agent', 'api', 'mcp']));
        // What was saved is a selected-only profile: anything else stays off wherever it is used.
        const savedBody = account.artifacts.readPlainBody(grant().approvalProfile!.profileId);
        expect(savedBody).not.toBeNull();
        const stored = ApprovalProfileArtifactV1Schema.parse(JSON.parse(savedBody!));
        expect(stored.profile).toMatchObject({ name: 'Zed', unlistedDefault: 'off' });
        expect(screen.findByTestId(`${CHOICE}:custom`)).not.toBeNull();
    });

    it('cannot bind a profile someone else owns, and binds the copy made from it', async () => {
        storeProfile('theirs', 'Release reviews', true);
        const { grant, screen } = await mountChooser(machineOnly);
        await vi.waitFor(() => expect(screen.findByTestId(`${CHOICE}:copy:theirs`)).not.toBeNull());
        expect(screen.findByTestId(`${CHOICE}:profile:theirs`)?.props.accessibilityState?.disabled).toBe(true);
        await screen.pressByTestIdAsync(`${CHOICE}:copy:theirs`);
        await screen.pressByTestIdAsync('approval-profile-create.submit');
        await vi.waitFor(() => expect(grant().approvalProfile).toBeDefined());
        expect(grant().approvalProfile?.profileId).not.toBe('theirs');
        expect(grant().approvalProfile).toHaveProperty('profileRevision');
    });
});

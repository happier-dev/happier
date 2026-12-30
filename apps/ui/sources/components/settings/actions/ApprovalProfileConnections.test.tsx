import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    ApprovalProfileArtifactV1Schema,
    buildApprovalProfileArtifactHeaderV1,
    executeApprovalProfileArtifactChangeV1,
    type ApprovalProfileArtifactChangeV1,
} from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ACCOUNT_API_TOKENS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { ARTIFACT_APPROVAL_PROFILE_RULES_CHANGE_QUERY_V1 } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import {
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
    AccountApiTokensListActionInputV1Schema,
    accountApiTokenLabelBindingV1,
    AccountApiTokensReapplyProfileHttpInputV1Schema,
    AccountApiTokensUpdateHttpInputV1Schema,
    type AccountApiTokenApprovalProfileUpdateV1,
    type AccountApiTokenSummaryV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, materializeApiTokenApprovalProfileGrantV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';

import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { collectNodeText } from '@/dev/testkit/harness/toolViewTestHelpers';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsParse } from '@/sync/domains/settings/settings';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));
vi.mock('@/components/ui/popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true, renderCustomModals: true }).module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const route = vi.hoisted(() => ({ tokenId: '' }));
const router = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), setParams: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router, params: () => ({ tokenId: route.tokenId }) }).module);

await loadSyncSingletonForTests();
const { ActionsSettingsView } = await import('./ActionsSettingsView');
const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
const { ApiTokenDetailScreen } = await import('@/components/settings/apiTokens/ApiTokenDetailScreen');
const { ApiTokensSettingsScreen } = await import('@/components/settings/apiTokens/ApiTokensSettingsScreen');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { ApiTokenSettingsScope, useApiTokenSettingsScopeController } = await import('@/components/settings/apiTokens/collection/ApiTokenSettingsScope');
const { useApiTokenSettingsControllerState } = await import('@/components/settings/apiTokens/useApiTokenSettingsControllerState');

const { ModalProvider } = await import('@/modal');

const PROFILE = 'external-assistants';
const CLAUDE = '00000000-0000-4000-8000-000000000001';
const ZED = '00000000-0000-4000-8000-000000000002';
const UNRELATED = '00000000-0000-4000-8000-000000000003';
const content = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: {
    name: 'External assistants', unlistedDefault: 'off',
    actions: { [SESSION_MESSAGE_SEND_ACTION_ID_V1]: { disabledSurfaces: [], approvalRequiredSurfaces: [] } },
} });
const usedBy = (tokenId: string) => `settings-actions:approval-profile-used-by:${tokenId}`;
// The row's text: a pressable row resolves to its host, which carries no `detail` prop.
const rowText = (screen: Awaited<ReturnType<typeof renderScreen>>, testId: string) => {
    const node = screen.findByTestId(testId);
    return node?.findAllByType('Text').flatMap(collectNodeText).join(' ') ?? '';
};

let account: SecretSettingsTestHarness;
let rows: Map<string, AccountApiTokenSummaryV1>;
let updated: string[];
/** Runs when a key's own update reaches the Home. Throwing loses the connection before the Home sees it. */
let beforeUpdate: Map<string, () => void | Promise<void>>;
/** The same for the one update a save or its Retry sends for every key it stopped. */
let beforeReapply: () => void | Promise<void>;
/** Runs after the Home read its key rows and before the answer arrives. Throwing loses that answer. */
let answerList: () => void | Promise<void>;
/** Reads of the key collection; a key's own update looks up only that key. */
let listReads: number;

const lost = () => { throw new TypeError('Failed to fetch'); };
const loseUpdatesOf = (...tokenIds: string[]) => { for (const tokenId of tokenIds) beforeUpdate.set(tokenId, lost); };
const loseReapply = () => { beforeReapply = lost; };
const reconnect = () => { beforeUpdate.clear(); beforeReapply = () => {}; answerList = () => {}; };
/** The Home tells every open client that this Account's keys changed. */
const deliverKeysChange = () => publishHomeAccountChange(account.scope.serverId, [ACCOUNT_API_TOKENS_ACCOUNT_CHANGE_ENTITY_ID_V1],
    { feedPageConsumed: true, changeKinds: ['account'] });

const stopKeys = (change: Pick<ApiTokenGrantV1, 'approvalProfileUpdating' | 'approvalProfileUnavailable'>) => {
    for (const row of rows.values()) if (row.grant.approvalProfile?.profileId === PROFILE) {
        const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, ...grant } = row.grant;
        rows.set(row.tokenId, { ...row, grant: { ...grant, ...change } });
    }
};
/** The Home takes only the current revision of a profile nobody else can edit. */
const readRefusal = (approvalProfile: AccountApiTokenApprovalProfileUpdateV1['binding']) => {
    if (!('profileRevision' in approvalProfile)) return null;
    const profile = account.artifacts.read(approvalProfile.profileId);
    if (!profile) return 'approval_profile_unavailable';
    if (account.artifacts.readGrants(profile.id).some((grant) => grant.accessLevel === 'edit')) return 'approval_profile_not_owner_exclusive';
    const { headerVersion, bodyVersion } = approvalProfile.profileRevision;
    return profile.headerVersion === headerVersion && profile.bodyVersion === bodyVersion ? null : 'approval_profile_changed';
};

/**
 * The Home's key rows behind its own HTTP routes, the only part not run for real here, with the rules of LIFECYCLE's own
 * fixture (approvalProfileConnections.test.ts): an accepted rules write, delete or share for editing stops the keys bound
 * to that profile, and only an accepted key update starts one again. authRoutes.approvalProfileBinding.integration.spec.ts
 * proves those rules on the real Home. No test writes a stopped state itself: each one saves, deletes or shares.
 */
beforeEach(async () => {
    rows = new Map();
    updated = [];
    beforeUpdate = new Map();
    beforeReapply = () => {};
    answerList = () => {};
    listReads = 0;
    router.push.mockReset();
    account = await createSecretSettingsTestHarness({
        settings: settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'actions.policy.set': ['ui'] } } }),
        handleRequest: async (path, init) => {
            const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
            if (path === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) {
                const { tokenId, includeChildren } = AccountApiTokensListActionInputV1Schema.parse(body);
                const tokens = [...rows.values()].filter(row => (includeChildren || row.parentTokenId === null) && (tokenId === undefined || row.tokenId === tokenId));
                if (tokenId === undefined) {
                    listReads += 1;
                    await answerList();
                }
                return Response.json({ tokens });
            }
            const apply = (row: AccountApiTokenSummaryV1, { binding, actions, actionPolicy }: AccountApiTokenApprovalProfileUpdateV1) => {
                const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, actionPolicy: _old, ...grant } = row.grant;
                const next = { ...row, grant: { ...grant, approvalProfile: binding, actions, ...(actionPolicy ? { actionPolicy } : {}) } };
                updated.push(row.tokenId);
                rows.set(row.tokenId, next);
                return next;
            };
            if (path === ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1) {
                const { profileUpdate } = AccountApiTokensReapplyProfileHttpInputV1Schema.parse(body);
                await beforeReapply();
                const error = readRefusal(profileUpdate.binding);
                if (error) return Response.json({ error }, { status: 403 });
                const stopped = [...rows.values()].filter(row => row.grant.approvalProfileUpdating
                    && row.grant.approvalProfile?.profileId === profileUpdate.binding.profileId);
                for (const row of stopped) apply(row, profileUpdate);
                return Response.json({ updatedCount: stopped.length });
            }
            if (path === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1) {
                const { tokenId, profileUpdate } = AccountApiTokensUpdateHttpInputV1Schema.parse(body);
                await beforeUpdate.get(tokenId)?.();
                const error = readRefusal(profileUpdate!.binding);
                if (error) return Response.json({ error }, { status: 403 });
                return Response.json({ apiToken: apply(rows.get(tokenId)!, profileUpdate!) });
            }
            const url = new URL(path, 'https://home.test');
            const target = /^\/v1\/artifacts\/([^/]+)(\/access\/grants|\/revision\/\d+\/\d+)?$/u.exec(url.pathname);
            if (target?.[1] !== PROFILE || !init?.method || init.method === 'GET') return null;
            const answer = await account.artifacts.handle(path, init);
            if (!answer?.ok) return answer;
            if (target[2] === '/access/grants') {
                if (account.artifacts.readGrants(PROFILE).some((grant) => grant.accessLevel === 'edit')) stopKeys({ approvalProfileUnavailable: 'shared' });
            } else if ((await answer.clone().json()).success === true) {
                if (init.method === 'DELETE') stopKeys({ approvalProfileUnavailable: 'deleted' });
                else if (url.searchParams.get(ARTIFACT_APPROVAL_PROFILE_RULES_CHANGE_QUERY_V1) !== 'none') stopKeys({ approvalProfileUpdating: true });
            }
            return answer;
        },
    });
    account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
        id: PROFILE, isDecrypted: true, title: content.profile.name, rawHeader: buildApprovalProfileArtifactHeaderV1(content),
        body: JSON.stringify(content), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, account.scope.accountId));
});
afterEach(async () => {
    standardCleanup();
    await account.dispose();
});

async function withAccount<T>(use: (context: Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>>) => Promise<T>): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(account.scope.serverId);
    try { return await use(context); } finally { context.dispose(); }
}
async function readProfile() {
    const { readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');
    return withAccount(async (context) => (await readApprovalProfileCatalog(context)).find(row => row.id === PROFILE)!);
}
/** Someone else's client (an agent, the CLI) saves other rules: it stops the keys and updates none, as no app applied them. */
async function saveElsewhere() {
    const { revision } = await readProfile();
    await withAccount(async ({ workflowArtifacts }) => {
        const result = await executeApprovalProfileArtifactChangeV1({ read: workflowArtifacts.read, update: workflowArtifacts.update, delete: workflowArtifacts.delete,
            create: async () => { throw new Error('This save only updates'); } },
        { kind: 'update', id: PROFILE, expectedRevision: revision, profile: { ...content.profile, actions: { 'session.list': {} } } });
        if (!result.ok) throw new Error(result.errorCode);
    });
}
async function saveHere(change: ApprovalProfileArtifactChangeV1) {
    const { executeUiApprovalProfileChange } = await import('@/sync/engine/settings/approvalProfileCatalog');
    const result = await withAccount((context) => executeUiApprovalProfileChange(context, change));
    if (!result.ok) throw new Error(result.errorCode);
    return result.profile;
}
const deleteProfile = async () => { await saveHere({ kind: 'delete', id: PROFILE, expectedRevision: (await readProfile()).revision }); };
/** The stored document is no profile this app can read: its revision moved on and its content doesn't parse. */
function spoilProfile() {
    const stored = account.artifacts.read(PROFILE)!;
    account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
        id: PROFILE, isDecrypted: true, title: content.profile.name, rawHeader: buildApprovalProfileArtifactHeaderV1(content),
        body: JSON.stringify({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: content.profile.name, actions: 'not a list' } }),
        headerVersion: stored.headerVersion, bodyVersion: (stored.bodyVersion ?? 1) + 1, seq: 1, createdAt: 1, updatedAt: 2,
    }, account.scope.accountId));
}
const shareProfile = (accessLevel: 'edit' | 'view') => withAccount((context) => context.artifactAccessGrants.set({
    artifactId: PROFILE, principal: { kind: 'account', accountId: 'account-colleague' }, accessLevel }));

function issue(tokenId: string, label: string, grant: ApiTokenGrantV1) {
    rows.set(tokenId, {
        tokenId, displayPrefix: `hap_v1_${tokenId.slice(0, 8)}`, createdAt: '2026-12-15T00:00:00.000Z', lastUsedAt: null, expiresAt: null,
        label: projectPrivateLabelForRecipientV1({ recipientAccountId: account.scope.accountId,
            stored: sealPrivateLabelV1({ mode: 'plain', binding: accountApiTokenLabelBindingV1(tokenId), value: label }) }),
        hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant, parentTokenId: null, activeChildCount: 0, embedConfig: null,
    });
}

const copy = 'approvalProfileConnections.';
const CONNECTIONS = 'settings-actions:approval-profile-connections';
const NOTICE = 'settings-api-token-profile';
const PROFILE_ROW = 'settings-api-token-detail-profile';
const mode = (value: 'off' | 'allowed') => `settings-actions:action:${SESSION_MESSAGE_SEND_ACTION_ID_V1}:target:mcp:mode:${value}`;

async function twoKeys() {
    const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, await readProfile());
    issue(CLAUDE, 'Claude', bound);
    issue(ZED, 'Zed', bound);
    issue(UNRELATED, 'Unrelated', API_TOKEN_FULL_GRANT_V1);
}
const openAction = () => renderScreen(<ActionSettingsDetailContent actionId={SESSION_MESSAGE_SEND_ACTION_ID_V1} target={{ kind: 'profile', id: PROFILE }} />);
const SAVE = 'settings-actions:approval-profile-draft:save';
async function editOff(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await screen.pressByTestIdAsync(mode('off'));
    await vi.waitFor(() => {
        expect(screen.findByTestId(SAVE)).not.toBeNull();
        expect(screen.findByTestId(SAVE)?.props.disabled).not.toBe(true);
    });
}
async function turnOff(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await editOff(screen);
    await screen.pressByTestIdAsync(SAVE);
}
const openProfile = () => renderScreen(<ActionsSettingsView target={{ kind: 'profile', id: PROFILE }} />);
async function openKey(tokenId: string) {
    route.tokenId = tokenId;
    const screen = await renderScreen(<ApiTokenSettingsScope><ApiTokenDetailScreen /></ApiTokenSettingsScope>);
    await vi.waitFor(() => expect(screen.findByTestId('settings-api-token-detail')).not.toBeNull());
    return screen;
}
/** Holds the next call until told to go on. */
function gate() {
    let open!: () => void;
    let arrive!: () => void;
    const opened = new Promise<void>((resolve) => { open = resolve; });
    const arrived = new Promise<void>((resolve) => { arrive = resolve; });
    return { open, arrived, pass: async () => { arrive(); await opened; } };
}

describe('saving a profile that keys use', () => {
    it('saves drafted rules without overwriting profile metadata edited in another client', async () => {
        const first = await openAction();
        await editOff(first);
        await first.unmount();

        const { revision } = await readProfile();
        const metadata = { name: 'Updated assistants', description: 'Updated connection description' };
        await saveHere({ kind: 'update', id: PROFILE, expectedRevision: revision, profile: { ...content.profile, ...metadata } });
        expect((await readProfile()).profile).toMatchObject(metadata);

        const reopened = await openAction();
        await vi.waitFor(() => {
            expect(reopened.findByTestId(SAVE)).not.toBeNull();
            expect(reopened.findByTestId(SAVE)?.props.disabled).not.toBe(true);
        });
        await reopened.pressByTestIdAsync(SAVE);
        await vi.waitFor(() => expect(reopened.findByTestId(SAVE)).toBeNull());
        const { profile } = await readProfile();
        expect(profile.actions?.[SESSION_MESSAGE_SEND_ACTION_ID_V1]?.disabledSurfaces).toContain('mcp');
        expect(profile).toMatchObject(metadata);
    });

    it('does zero token collection reads for a Session-attention-only profile draft', async () => {
        const { approvalProfileCredentialRulesEqualV1, toApprovalProfileContentV1 } = await import('@happier-dev/protocol/actions/approvalProfileArtifactV1');
        const actionId = 'session.user_action.answer';
        const { revision } = await readProfile();
        await saveHere({ kind: 'update', id: PROFILE, expectedRevision: revision, profile: {
            ...content.profile, actions: { ...content.profile.actions, [actionId]: {} },
        } });
        await twoKeys();
        const screen = await openAction();
        const { profile } = await readProfile();
        const { holdApprovalProfileDraft, discardApprovalProfileDraft } = await import('./profile/approvalProfileDrafts');
        const scope = account.scope;
        onTestFinished(() => discardApprovalProfileDraft(scope, PROFILE));
        const edited = { ...profile, actions: { ...profile.actions,
            [actionId]: { sessionAttention: { allowedAttentionKinds: ['decision' as const] } },
        } };
        expect(approvalProfileCredentialRulesEqualV1(toApprovalProfileContentV1(profile), toApprovalProfileContentV1(edited))).toBe(true);
        const before = listReads;
        await React.act(async () => holdApprovalProfileDraft(scope, profile, edited));
        await vi.waitFor(() => expect(screen.findByTestId(SAVE)).not.toBeNull());
        await screen.pressByTestIdAsync(SAVE);
        await vi.waitFor(() => expect(screen.findByTestId(SAVE)).toBeNull());
        expect((await readProfile()).profile.actions?.[actionId]?.sessionAttention?.allowedAttentionKinds).toEqual(['decision']);
        expect(listReads - before).toBe(0);
        expect(updated).toEqual([]);
    });

    it('says the save reached them only when it reached every one', async () => {
        await twoKeys();
        const screen = await openAction();
        const before = account.artifacts.read(PROFILE)!.bodyVersion;
        await turnOff(screen);
        await vi.waitFor(() => expect(screen.findByTestId(`${CONNECTIONS}:updated`)).not.toBeNull());
        expect(account.artifacts.read(PROFILE)!.bodyVersion).toBe(before! + 1);
        expect(updated).toEqual([CLAUDE, ZED]);
        expect(screen.findByTestId(CONNECTIONS)).toBeNull();
    });

    it('says nothing about a save that ended before the page opened', async () => {
        await twoKeys();
        const first = await openAction();
        await turnOff(first);
        await vi.waitFor(() => expect(first.findByTestId(`${CONNECTIONS}:updated`)).not.toBeNull());
        await first.unmount();
        const later = await openAction();
        // The same finished progress is still there; this page didn't see it run, so it isn't news here.
        await React.act(async () => { await Promise.resolve(); });
        expect(later.findByTestId(`${CONNECTIONS}:updated`)).toBeNull();
    });

    it('names the keys a save did not reach, never says it worked, and Retry updates them', async () => {
        await twoKeys();
        const screen = await openAction();
        loseReapply();
        await turnOff(screen);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${copy}partialBody(names=Claude, Zed)`));
        expect(screen.getTextContent()).toContain(`${copy}failure.offline`);
        expect(screen.findByTestId(`${CONNECTIONS}:updated`)).toBeNull();
        expect(updated).toEqual([]);

        // Still offline: the same keys are still named.
        await screen.pressByTestIdAsync(`${CONNECTIONS}:retry`);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${copy}partialBody(names=Claude, Zed)`));

        reconnect();
        await screen.pressByTestIdAsync(`${CONNECTIONS}:retry`);
        await vi.waitFor(() => expect(screen.findByTestId(`${CONNECTIONS}:updated`)).not.toBeNull());
        expect(screen.findByTestId(CONNECTIONS)).toBeNull();
        expect(updated).toEqual([CLAUDE, ZED]);
        expect(rows.get(ZED)!.grant.approvalProfileUpdating).toBeUndefined();
    });

    it('still says the keys were not reached when the same lost connection leaves the key list unread', async () => {
        await twoKeys();
        const screen = await openAction();
        await editOff(screen);
        beforeReapply = lost;
        answerList = lost;
        await screen.pressByTestIdAsync(SAVE);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${copy}unreadTitle`));
        expect(screen.getTextContent()).toContain(`${copy}failure.offline`);
        expect(screen.findByTestId(`${CONNECTIONS}:updated`)).toBeNull();

        reconnect();
        await screen.pressByTestIdAsync(`${CONNECTIONS}:retry`);
        await vi.waitFor(() => expect(updated).toEqual([CLAUDE, ZED]));
        await vi.waitFor(() => expect(screen.findByTestId(CONNECTIONS)).toBeNull());
    });

    it('needs no key list when a save on an Action’s page reached every key', async () => {
        await twoKeys();
        const screen = await openAction();
        const reapply = gate();
        beforeReapply = reapply.pass;
        await editOff(screen);
        const before = listReads;
        let saving: Promise<unknown> | undefined;
        try {
            await React.act(async () => {
                saving = screen.pressByTestIdAsync(SAVE);
                await reapply.arrived;
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${copy}updatingConnections`));
        } finally {
            await React.act(async () => { reapply.open(); await saving; });
        }
        await vi.waitFor(() => expect(screen.findByTestId(`${CONNECTIONS}:updated`)).not.toBeNull());
        expect(listReads - before).toBe(0);
        expect(updated).toEqual([CLAUDE, ZED]);
    });

    it('follows a save and its keys on a second open page without a reload', async () => {
        await twoKeys();
        const [page, list, key] = [await openProfile(), await renderScreen(<ApiTokensSettingsScreen />), await openKey(ZED)];
        const out = `${copy}outOfDate`;
        await vi.waitFor(() => expect(rowText(page, usedBy(ZED))).not.toBe(''));
        await vi.waitFor(() => expect(list.getTextContent()).toContain('Zed'));
        expect(rowText(page, usedBy(ZED))).not.toContain(out);

        const before = listReads;
        await saveElsewhere();
        await React.act(async () => { deliverKeysChange(); });
        await vi.waitFor(() => expect(rowText(page, usedBy(ZED))).toContain(out));
        await vi.waitFor(() => expect(list.findByTestId(`settings-api-tokens-status:${ZED}`)).not.toBeNull());
        await vi.waitFor(() => expect(key.findByTestId(`${NOTICE}.retry`)).not.toBeNull());
        // One read for each open list.
        expect(listReads - before).toBe(3);

        rows.delete(ZED);
        await React.act(async () => { deliverKeysChange(); });
        await vi.waitFor(() => expect(page.findByTestId(usedBy(ZED))).toBeNull());

        const quiet = listReads;
        await React.act(async () => { publishHomeAccountChange(account.scope.serverId, ['sign-ins'], { feedPageConsumed: true, changeKinds: ['account'] }); });
        expect(listReads).toBe(quiet);
    });

    it('shows keys another client’s save left behind on the profile’s page', async () => {
        await twoKeys();
        await saveElsewhere();
        const beforeOpen = listReads;
        const screen = await openProfile();
        await vi.waitFor(() => expect(rowText(screen, usedBy(ZED))).toContain(`${copy}outOfDate`));
        // The page's head counts the same keys the list below names.
        expect(screen.getTextContent()).toContain(`${copy}usedByFact(users=${copy}connections(count=2))`);
        expect(listReads - beforeOpen).toBe(1);
        expect(screen.findAllHostsByTestId(`${CONNECTIONS}:retry`)).toHaveLength(1);
        expect(screen.findAllHostsByTestId(usedBy(CLAUDE))).toHaveLength(1);
        expect(screen.findAllHostsByTestId(usedBy(ZED))).toHaveLength(1);
        expect(screen.findByTestId(usedBy(UNRELATED))).toBeNull();
        const before = listReads;
        await screen.pressByTestIdAsync(`${CONNECTIONS}:retry`);
        await vi.waitFor(() => expect(screen.findByTestId(CONNECTIONS)).toBeNull());
        await vi.waitFor(() => expect(rowText(screen, usedBy(ZED))).not.toContain(`${copy}outOfDate`));
        expect(updated).toEqual([CLAUDE, ZED]);
        // The page reads its list once after the update.
        await vi.waitFor(() => expect(listReads - before).toBe(1));
    });

    it('counts and names the Sessions that chose the profile, beside its keys', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createSessionFixture } = await import('@/dev/testkit');
        // A current Session keeps the choice in its owner's part of the record, not in the part it shares.
        const session = (id: string, name: string, approvalProfileId?: string) => {
            const metadata = { ...createSessionFixture().metadata!, name };
            return createSessionFixture({ id, metadata, metadataLayoutVersion: 1,
                ownerMetadataView: { ...metadata, ...(approvalProfileId ? { approvalProfileId } : {}) } });
        };
        await React.act(async () => {
            storage.getState().applySessions([session('s1', 'Weekly review', PROFILE), session('s2', 'Something else')]);
            storage.getState().applyReady();
        });
        const screen = await openProfile();
        const row = 'settings-actions:approval-profile-used-by:sessions';
        await vi.waitFor(() => expect(rowText(screen, row)).toContain(`${copy}sessions(count=1)`));
        expect(rowText(screen, row)).toContain('Weekly review');
        expect(screen.findAllHostsByTestId(row)).toHaveLength(1);
        expect(screen.findByTestId('settings-actions:approval-profile-used-by:none')).toBeNull();
        // What the profile does comes first, then who it reaches (lab r5 `n-empty`, r4 `p-edit`).
        const text = screen.getTextContent();
        const places = ['approvalProfilePage.defaultTitle', `${copy}usedByTitle`, 'workflows.triggers.guided.profile.defaultOnTitle'].map(key => text.indexOf(key));
        expect(places[0]).toBeGreaterThanOrEqual(0);
        expect(places).toEqual([...places].sort((a, b) => a - b));
    });

    it('says a profile was shared for editing instead of offering an update, and leads to a key to choose for', async () => {
        await twoKeys();
        await shareProfile('edit');
        const screen = await openProfile();
        await vi.waitFor(() => expect(screen.findByTestId(`${CONNECTIONS}:shared`)).not.toBeNull());
        expect(screen.findByTestId(`${CONNECTIONS}:retry`)).toBeNull();
        expect(screen.getTextContent()).not.toContain(`${copy}partialTitle`);
        await screen.pressByTestIdAsync(`${CONNECTIONS}:choose`);
        expect(router.push).toHaveBeenCalledWith(`/settings/account/api-tokens/${CLAUDE}`);
    });
});

describe('before saving a profile that keys use', () => {
    const DRAFT = 'settings-actions:approval-profile-draft';
    const withEmbeds = (tokenId: string, activeChildCount: number) => rows.set(tokenId, { ...rows.get(tokenId)!, activeChildCount });

    it('says which keys’ embeds will stop, on the profile’s page and on an Action’s, and writes nothing until Save', async () => {
        await twoKeys();
        withEmbeds(ZED, 2);
        withEmbeds(UNRELATED, 5);
        for (const open of [openProfile, openAction]) {
            const screen = await open();
            const turn = open === openProfile ? `settings-actions:action:${SESSION_MESSAGE_SEND_ACTION_ID_V1}:mode:off` : mode('off');
            await vi.waitFor(() => expect(screen.findByTestId(turn)).not.toBeNull());
            expect(screen.getTextContent()).not.toContain('approvalProfilePage.stopsEmbeds');
            await screen.pressByTestIdAsync(turn);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvalProfilePage.stopsEmbedsTitle(names=Zed,count=2)'));
            // Only the embed keys end: the connections are named as staying.
            expect(screen.getTextContent()).toContain('approvalProfilePage.staysConnected(names=Claude and Zed,count=2)');
            expect(updated).toEqual([]);
            await screen.pressByTestIdAsync(`${DRAFT}:cancel`);
            await screen.unmount();
        }
        expect(rows.get(ZED)!.activeChildCount).toBe(2);
    });

    it('says nothing about embeds when none of the profile’s keys has one', async () => {
        await twoKeys();
        withEmbeds(UNRELATED, 5);
        const screen = await openAction();
        await screen.pressByTestIdAsync(mode('off'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvalProfilePage.affects'));
        expect(screen.getTextContent()).not.toContain('approvalProfilePage.stopsEmbeds');
    });

    it('still warns when the keys can’t be read, instead of saving as if there were none', async () => {
        await twoKeys();
        answerList = lost;
        const screen = await openAction();
        await screen.pressByTestIdAsync(mode('off'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvalProfilePage.stopsEmbedsUnknown'));
    });
});

describe('a key its profile stopped', () => {
    it('is out of date on its page until Retry reaches the Home, and says why a Retry failed', async () => {
        await twoKeys();
        await saveElsewhere();
        const screen = await openKey(ZED);
        await vi.waitFor(() => expect(screen.findByTestId(`${NOTICE}.retry`)).not.toBeNull());
        loseUpdatesOf(ZED);
        await screen.pressByTestIdAsync(`${NOTICE}.retry`);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${copy}failure.offline`));
        reconnect();
        await screen.pressByTestIdAsync(`${NOTICE}.retry`);
        await vi.waitFor(() => expect(screen.findByTestId(NOTICE)).toBeNull());
        expect(updated).toEqual([ZED]);
    });

    it('keeps each key’s own result when two Retries overlap and the first one fails', async () => {
        await twoKeys();
        await saveElsewhere();
        // Two key pages open side by side, each with its own route, beside the profile's page.
        const refs = new Map([CLAUDE, ZED].map((tokenId) => [tokenId, { kind: 'settings' as const, params: { pageId: 'account/api-tokens', tokenId } }]));
        function KeyPage(props: Readonly<{ tokenId: string }>) {
            return <DestinationInstanceHost stackOwned visible focused={props.tokenId === CLAUDE} tabId={props.tokenId} ref={refs.get(props.tokenId)!}
                pathname={`/settings/account/api-tokens/${props.tokenId}`}><ApiTokenSettingsScope><ApiTokenDetailScreen /></ApiTokenSettingsScope></DestinationInstanceHost>;
        }
        const screen = await renderScreen(<>
            <ActionsSettingsView target={{ kind: 'profile', id: PROFILE }} />
            {[CLAUDE, ZED].map((tokenId) => <KeyPage key={tokenId} tokenId={tokenId} />)}
        </>);
        const keyPage = (tokenId: string) => screen.findAllByType(KeyPage).find((node) => node.props.tokenId === tokenId);
        const inPage = (tokenId: string, testID: string) => keyPage(tokenId)?.findAll((node) => node.props.testID === testID) ?? [];
        const retryOf = (tokenId: string) => inPage(tokenId, `${NOTICE}.retry`).find((node) => typeof node.props.onPress === 'function');
        await vi.waitFor(() => { expect(retryOf(CLAUDE)).toBeDefined(); expect(retryOf(ZED)).toBeDefined(); });

        const claude = gate();
        const zed = gate();
        beforeUpdate.set(CLAUDE, async () => { await claude.pass(); lost(); });
        beforeUpdate.set(ZED, zed.pass);
        // Claude's Retry starts first and fails while Zed's is still waiting for the Home.
        await React.act(async () => { retryOf(CLAUDE)!.props.onPress(); });
        await React.act(async () => { retryOf(ZED)!.props.onPress(); await zed.arrived; });
        await React.act(async () => { claude.open(); });
        await vi.waitFor(() => expect(retryOf(CLAUDE)).toBeDefined());
        expect(retryOf(ZED)).toBeUndefined();
        await React.act(async () => { zed.open(); });

        await vi.waitFor(() => expect(inPage(ZED, NOTICE)).toHaveLength(0));
        expect(updated).toEqual([ZED]);
        // Zed's success never covers Claude: its Retry and reason stay, and the profile doesn't claim every key was updated.
        expect(retryOf(CLAUDE)).toBeDefined();
        expect(screen.getTextContent()).toContain(`${copy}failure.offline`);
        await vi.waitFor(() => expect(screen.findByTestId(`${CONNECTIONS}:retry`)).not.toBeNull());
        expect(screen.findByTestId(`${CONNECTIONS}:updated`)).toBeNull();
    });

    it('says its profile couldn’t be opened, not that it was deleted, and keeps Retry', async () => {
        await twoKeys();
        await saveElsewhere();
        spoilProfile();
        const screen = await openKey(ZED);
        await vi.waitFor(() => expect(screen.findByTestId(`${NOTICE}.retry`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${NOTICE}.retry`);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${copy}failure.profileUnavailable`));
        expect(screen.findByTestId(`${NOTICE}.retry`)).not.toBeNull();
        expect(screen.findByTestId(`${NOTICE}.choose`)).toBeNull();
        expect(screen.getTextContent()).not.toContain(`${copy}deletedTitle`);
        expect(updated).toEqual([]);
    });

    it('saves a key’s own selection as a profile it then uses, and says first that its embeds stop', async () => {
        issue(ZED, 'Zed', { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } });
        rows.set(ZED, { ...rows.get(ZED)!, activeChildCount: 2 });
        route.tokenId = ZED;
        const screen = await renderScreen(<ModalProvider><ApiTokenSettingsScope><ApiTokenDetailScreen /></ApiTokenSettingsScope></ModalProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('settings-api-token-detail-save-as-profile')).not.toBeNull());
        let beforeReply = -1;
        beforeUpdate.set(ZED, () => { beforeReply = listReads; });
        await screen.pressByTestIdAsync('settings-api-token-detail-save-as-profile');
        expect(screen.getTextContent()).toContain('approvalProfilePage.stopsEmbeds(names=Zed,count=2)');
        await React.act(async () => { screen.changeTextByTestId('approval-profile-create.name', 'Zed only'); });
        await screen.pressByTestIdAsync('approval-profile-create.submit');
        await vi.waitFor(() => expect(updated).toEqual([ZED]));
        expect(rows.get(ZED)!.grant.actions).toEqual({ families: [], ids: ['session.list'] });
        expect(rows.get(ZED)!.grant.approvalProfile).toHaveProperty('profileRevision');
        await vi.waitFor(() => expect(screen.findByTestId(PROFILE_ROW)).not.toBeNull());
        expect(listReads - beforeReply).toBe(0);
    });

    it.each([
        { answer: 'refused', switchHome: false, reconciliations: 0 },
        { answer: 'lost', switchHome: false, reconciliations: 1 },
        { answer: 'lost', switchHome: true, reconciliations: 0 },
    ])('reconciles Save as profile only for an unknown result on its captured Home ($answer, switched $switchHome)', async ({
        answer, switchHome, reconciliations,
    }) => {
        const { Modal } = await import('@/modal');
        const { createApiTokenSettingsController } = await import('@/components/settings/apiTokens/apiTokenSettingsController');
        vi.mocked(Modal.alert).mockClear();
        issue(ZED, 'Zed', { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } });
        const controller = createApiTokenSettingsController();
        const update = gate();
        let otherHome: SecretSettingsTestHarness | undefined;
        let otherLists = 0;
        let beforeReply = -1;
        beforeUpdate.set(ZED, async () => {
            beforeReply = listReads;
            await update.pass();
            if (answer === 'lost') lost();

            // Give another Account edit access only once the update reaches the Home.
            const artifact = account.artifacts.list().find(row => row.id !== PROFILE);
            if (!artifact) throw new Error('No new profile was stored');
            account.artifacts.seedAccountGrant(artifact.id, 'account-colleague', 'edit');
        });
        route.tokenId = ZED;
        const screen = await renderScreen(<ModalProvider><ApiTokenSettingsScope controller={controller} readOnMount={false}>
            <ApiTokenDetailScreen />
        </ApiTokenSettingsScope></ModalProvider>);
        try {
            await React.act(async () => { await controller.refresh(); });
            await vi.waitFor(() => expect(screen.findByTestId('settings-api-token-detail-save-as-profile')).not.toBeNull());
            await screen.pressByTestIdAsync('settings-api-token-detail-save-as-profile');
            await React.act(async () => { screen.changeTextByTestId('approval-profile-create.name', 'Zed only'); });
            await screen.pressByTestIdAsync('approval-profile-create.submit');
            await update.arrived;
            if (switchHome) {
                await React.act(async () => {
                    otherHome = await createSecretSettingsTestHarness({
                        accountId: 'account-on-new-home',
                        async handleRequest(path, init) {
                            if (path !== ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) return null;
                            if (!JSON.parse(String(init?.body ?? '{}')).tokenId) otherLists++;
                            return Response.json({ tokens: [] });
                        },
                    });
                });
            }
            await React.act(async () => update.open());
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(
                'apiTokenRecord.savedNotUsed(label=Zed)',
                answer === 'refused' ? `${copy}failure.notOwnerExclusive` : `${copy}failure.offline`,
            ));
            expect(listReads - beforeReply).toBe(reconciliations);
            expect(otherLists).toBe(0);
            expect(updated).toEqual([]);
        } finally {
            update.open();
            await screen.unmount();
            controller.retire();
            await otherHome?.dispose();
        }
    });

    it('keeps a key’s Off Action off in the profile saved from it, so the key still refuses it', async () => {
        const { isApiTokenGrantActionAllowedV1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
        issue(ZED, 'Zed', { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list', 'session.stop'] },
            actionPolicy: { 'session.stop': { enabled: false }, 'session.list': { disabledSurfaces: ['mcp'] } } });
        route.tokenId = ZED;
        const screen = await renderScreen(<ModalProvider><ApiTokenSettingsScope><ApiTokenDetailScreen /></ApiTokenSettingsScope></ModalProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('settings-api-token-detail-save-as-profile')).not.toBeNull());
        await screen.pressByTestIdAsync('settings-api-token-detail-save-as-profile');
        await React.act(async () => { screen.changeTextByTestId('approval-profile-create.name', 'Zed only'); });
        await screen.pressByTestIdAsync('approval-profile-create.submit');
        await vi.waitFor(() => expect(updated).toEqual([ZED]));
        const grant = rows.get(ZED)!.grant;
        expect(grant.approvalProfile).toHaveProperty('profileRevision');
        expect(isApiTokenGrantActionAllowedV1(grant, 'session.stop')).toBe(false);
        expect(isApiTokenGrantActionAllowedV1(grant, 'session.list', undefined, undefined, 'mcp')).toBe(false);
        expect(isApiTokenGrantActionAllowedV1(grant, 'session.list', undefined, undefined, 'api')).toBe(true);
    });

    it('can do nothing once its profile is deleted, until another is chosen', async () => {
        const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
        const actionTitle = getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1).title;
        await twoKeys();
        await deleteProfile();
        const screen = await openKey(ZED);
        await vi.waitFor(() => expect(screen.findByTestId(`${NOTICE}.choose`)).not.toBeNull());
        expect(screen.findByTestId(`${NOTICE}.retry`)).toBeNull();
        expect(screen.getTextContent()).toContain(`${copy}deletedTitle`);
        expect(screen.getTextContent()).toContain(`${copy}nothing`);
        expect(screen.getTextContent()).not.toContain(actionTitle);

        await screen.pressByTestIdAsync(`${NOTICE}.choose`);
        // The menu opens on the next frame.
        await vi.waitFor(() => expect(screen.findByTestId(`${NOTICE}.choose:${READ_ONLY_APPROVAL_PROFILE_ID}`)).not.toBeNull());
        expect(screen.findByTestId(`${NOTICE}.choose:${PROFILE}`)).toBeNull();
        await screen.pressByTestIdAsync(`${NOTICE}.choose:${READ_ONLY_APPROVAL_PROFILE_ID}`);
        await vi.waitFor(() => expect(screen.findByTestId(NOTICE)).toBeNull());
        expect(rows.get(ZED)!.grant.approvalProfile).toEqual({ profileId: READ_ONLY_APPROVAL_PROFILE_ID });
        // Read only has a page of its own.
        expect(screen.getTextContent()).toContain('settingsApiTokens.detail.readOnlyActions');
        expect(screen.findByTestId(PROFILE_ROW)).not.toBeNull();
    });

    it('takes the same profile back after sharing ends, and not before', async () => {
        await twoKeys();
        await shareProfile('edit');
        const screen = await openKey(ZED);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${copy}sharedTitle`));
        expect(screen.findByTestId(`${NOTICE}.retry`)).toBeNull();
        const chooseSame = async () => {
            await screen.pressByTestIdAsync(`${NOTICE}.choose`);
            await vi.waitFor(() => expect(screen.findByTestId(`${NOTICE}.choose:${PROFILE}`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${NOTICE}.choose:${PROFILE}`);
        };
        await chooseSame();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${copy}failure.notOwnerExclusive`));
        expect(updated).toEqual([]);

        await shareProfile('view');
        await chooseSame();
        await vi.waitFor(() => expect(screen.findByTestId(NOTICE)).toBeNull());
        expect(updated).toEqual([ZED]);
        // A working key opens its profile.
        await screen.pressByTestIdAsync(PROFILE_ROW);
        expect(router.push).toHaveBeenCalledWith(`/settings/actions/profiles/${PROFILE}`);
    });

    it('is marked in the list with its profile’s name, and a working key is not marked', async () => {
        await twoKeys();
        const before = await renderScreen(<ApiTokensSettingsScreen />);
        await vi.waitFor(() => expect(before.getTextContent()).toContain(content.profile.name));
        expect(before.findByTestId(`settings-api-tokens-status:${ZED}`)).toBeNull();
        await before.unmount();

        await saveElsewhere();
        const screen = await renderScreen(<ApiTokensSettingsScreen />);
        await vi.waitFor(() => expect(screen.findByTestId(`settings-api-tokens-status:${ZED}`)).not.toBeNull());
        expect(screen.getTextContent()).toContain(`${content.profile.name} · ${copy}outOfDate`);
        expect(screen.findByTestId(`settings-api-tokens-status:${UNRELATED}`)).toBeNull();
    });

    it('redraws its row for its own profile’s new name, and not for another profile’s', async () => {
        const presentation = await import('@/components/settings/apiTokens/apiTokenSettingsPresentation');
        await twoKeys();
        const other = (await saveHere({ kind: 'create', profile: { name: 'Night shift' } }))!;
        const screen = await renderScreen(<ApiTokensSettingsScreen />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(content.profile.name));
        // Every draw of a key's row works out its presentation once.
        const draw = vi.spyOn(presentation, 'buildApiTokenRowPresentation');
        onTestFinished(() => { draw.mockRestore(); });
        const drawsOf = (tokenId: string) => draw.mock.calls.filter(([{ token }]) => token.tokenId === tokenId).length;

        await React.act(async () => {
            await saveHere({ kind: 'update', id: other.id, expectedRevision: other.revision, profile: { name: 'Early shift' } });
        });
        expect([drawsOf(CLAUDE), drawsOf(ZED), drawsOf(UNRELATED)]).toEqual([0, 0, 0]);

        const { revision } = await readProfile();
        await React.act(async () => {
            await saveHere({ kind: 'update', id: PROFILE, expectedRevision: revision, profile: { ...content.profile, name: 'Desk assistants' } });
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Desk assistants'));
        expect(drawsOf(ZED)).toBeGreaterThan(0);
        expect(drawsOf(UNRELATED)).toBe(0);
        // A rename stops no key and does not reapply any grant.
        expect(screen.findByTestId(`settings-api-tokens-status:${ZED}`)).toBeNull();
        expect(updated).toEqual([]);
    });
});

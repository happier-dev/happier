import * as React from 'react';
import type { IModal } from '@/modal';
import { act } from 'react-test-renderer';
import type { SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { SharedSavedSecretGrantsSetInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createDeferred, flushHookEffects, invokeTestInstanceHandler, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const announceAccessibilityMessage = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/accessibility/announceAccessibilityMessage', () => ({ announceAccessibilityMessage }));

const confirmDisclosure = vi.hoisted(() => vi.fn<IModal['confirm']>(async () => true));

const routerPush = vi.hoisted(() => vi.fn());

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({ useRouter: () => ({ push: routerPush, back: vi.fn(), replace: vi.fn(), canGoBack: () => true }) }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ spies: { confirm: confirmDisclosure } }).module;
    },
});

// Native UUID generation is an OS boundary; all Action and Saved Secret owners remain real.
vi.mock('expo-crypto', async importOriginal => ({ ...await importOriginal<typeof import('expo-crypto')>(),
    randomUUID: (await import('node:crypto')).randomUUID }));
const { serveSavedSecretEditorHomes, savedSecretGrantsPath } = await import('@/dev/testkit/harness/savedSecretEditorHttpHarness');
// Collect the real executor before the per-test Home fixture's setup budget starts.
await import('@/sync/ops/actions/defaultActionExecutor');
const { teamSummaryFixture, teamGroupFixture } = await import('@/dev/testkit/fixtures/teamFixtures');
let home: Awaited<ReturnType<typeof serveSavedSecretEditorHomes>> | null = null;
let testScope = { serverId: '', accountId: 'account-owner' };
let automationScopeCatalogResponse: (() => Response) | null = null;
let hostedConsents: readonly Readonly<{ service: 'always_on'; purpose: 'api_deploy' }>[] = [];
let teamNames: readonly string[] = ['New Team'];
let groupsResponse = () => Response.json({ items: [teamGroupFixture({ id: 'group-new', teamId: 'team-new', name: 'New Group' })], nextCursor: null });
beforeEach(async () => {
    home = await serveSavedSecretEditorHomes({
        homes: [{ key: 'home-a', serverUrl: 'https://saved-secret-access.test',
            accountId: 'account-owner', serverIdentityId: 'srv_saved_secret_access' }],
        route: request => {
            if (request.path === '/v1/account/saved-secrets/resources'
                && request.url.searchParams.get('automationScopesResourceId') === 'resource-1') {
                return automationScopeCatalogResponse?.();
            }
            if (request.path === '/v1/account/saved-secrets/resources' && request.url.searchParams.has('includeHostedWorkerConsents')) {
                return Response.json({ resources: [{ ...entry, hostedWorkerConsents: hostedConsents }] });
            }
            if (request.path === '/v1/user/search') return Response.json({ users: [
                { id: 'account-new', firstName: 'New', lastName: 'Person', username: 'new-person', avatar: null, bio: null, status: 'none', publicKey: null },
                { id: 'account-old', firstName: 'Old', lastName: 'Person', username: 'old-person', avatar: null, bio: null, status: 'none', publicKey: null },
            ], nextCursor: null });
            if (request.path === '/v1/teams/list') return Response.json({ items: teamNames.map((name, index) =>
                teamSummaryFixture({ id: index === 0 ? 'team-new' : `team-${index}`, name })), nextCursor: null });
            if (request.path === '/v1/teams/groups/list') return groupsResponse();
            return undefined;
        },
    });
    testScope = { serverId: home.homes['home-a']!.id, accountId: 'account-owner' };
    home.resources.get('home-a')!.set('resource-1', { resourceId: 'resource-1', encryptionMode: 'plain',
        recipientEnvelope: null, storedContent: { t: 'plain', v: { v: 1, name: entry.name, kind: entry.kind, value: 'private-inline-value' } },
        entry });
});

const entry = {
    ref: 'happier:shared-secret:v1:resource-1',
    source: 'shared_resource',
    relationship: 'owner',
    name: 'Shared key',
    kind: 'apiKey',
    encryptionMode: 'plain',
    owner: null,
    accessSources: [],
    audience: { accounts: [], teams: [], groups: [] },
    ownerAccountId: 'account-owner',
    revision: 3,
    materialStatus: 'ready',
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
} as const satisfies SavedSecretCatalogEntryV1;

afterEach(async () => {
    await standardCleanup();
    await home?.dispose();
    home = null;
    automationScopeCatalogResponse = null;
    hostedConsents = [];
    teamNames = ['New Team'];
    routerPush.mockReset();
    groupsResponse = () => Response.json({ items: [teamGroupFixture({ id: 'group-new', teamId: 'team-new', name: 'New Group' })], nextCursor: null });
    confirmDisclosure.mockReset();
    confirmDisclosure.mockResolvedValue(true);
});

async function startAdding(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await act(async () => { invokeTestInstanceHandler(screen.findByTestId('saved-secret-access-search'), 'onFocus'); });
}

const grantWrites = () => home!.mutations.filter(request => request.path === savedSecretGrantsPath);

describe('SavedSecretAccessEditor', () => {
    async function pinPrivateService() {
        const appConfig = await import('@/sync/runtime/appConfig');
        const config = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...appConfig.loadAppConfig(), happierCloudBrokerPin: {
            v: 1, homeOrigin: 'https://saved-secret-access.test', homeId: 'srv_saved_secret_access', brokerId: 'private-broker',
            proofLifetimeMs: 55_000, wrappingKey: { keyId: 'editor-fixture', publicKey: 'fixture' },
            callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback' } });
        onTestFinished(() => { config.mockRestore(); });
    }

    it.each([['New Team'], ['New Team', 'Second Team']])('leads the owner of a deploy key to letting a Team use it, without sharing its value (%s %s)', async (...names) => {
        await pinPrivateService();
        teamNames = names;
        hostedConsents = [{ service: 'always_on', purpose: 'api_deploy' }];
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const { Item } = await import('@/components/ui/lists/Item');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const screen = await renderScreen(<SavedSecretAccessEditor target={{ kind: 'shared', entry }}
            scope={testScope} onClose={() => {}} onSaved={async () => {}} />);
        if (names.length === 1) {
            const row = () => screen.findAllByType(Item).find(node => node.props.testID === 'saved-secret-team-use');
            await vi.waitFor(() => expect(row()).toBeDefined());
            await act(async () => { row()!.props.onPress(); });
        } else {
            const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'saved-secret-team-use');
            await vi.waitFor(() => expect(menu()?.props.items).toMatchObject([{ title: 'New Team' }, { title: 'Second Team' }]));
            await act(async () => { menu()!.props.onSelect('team-new'); });
        }
        expect(routerPush.mock.calls).toEqual([[`/settings/teams/${testScope.serverId}/team-new/credentials/new?savedSecret=resource-1`]]);
        expect(home!.mutations).toEqual([]);
    });

    it.each(['a key no service may deploy with', 'a Home without the private service'] as const)('offers nothing new for %s', async (reason) => {
        if (reason === 'a key no service may deploy with') await pinPrivateService();
        else hostedConsents = [{ service: 'always_on', purpose: 'api_deploy' }];
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const screen = await renderScreen(<SavedSecretAccessEditor target={{ kind: 'shared', entry }}
            scope={testScope} onClose={() => {}} onSaved={async () => {}} />);
        if (reason === 'a key no service may deploy with') await vi.waitFor(() => expect(home!.requests.filter(request =>
            request.url.searchParams.has('includeHostedWorkerConsents'))).toHaveLength(1));
        await flushHookEffects();
        expect(screen.findAll(node => node.props.testID === 'saved-secret-team-use')).toEqual([]);
    });

    it.each(['owner', 'Team admin'] as const)('updates automation consent for an existing share as %s without opening the secret', async (actor) => {
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const { SavedSecretAutomationScopeSharing } = await import('./SavedSecretAutomationScopeSharing');
        const { Switch } = await import('@/components/ui/forms/Switch');
        const team = { kind: 'team' as const, teamId: 'team-new', name: 'New Team' };
        const target = { ...entry, audience: { accounts: [], teams: [team], groups: [] } };
        const recipient: SavedSecretCatalogEntryV1 = { ...entry, ownerAccountId: 'other-account', relationship: 'recipient',
            audience: null, accessSources: [team], capabilities: { ...entry.capabilities, manageAccess: false } };
        const projected = actor === 'owner' ? target : recipient;
        const grant = { kind: 'team' as const, teamId: team.teamId };
        let allowed = false;
        automationScopeCatalogResponse = () => Response.json({
            resources: [{ ...projected, automationScopes: [{ grant, allowed }] }],
        });
        home!.respondToMutations(request => {
            const input = SharedSavedSecretGrantsSetInputV1Schema.parse(request.body);
            allowed = input.automationScope?.allowed === true;
            return Response.json({ resourceId: input.resourceId, revision: input.expectedRevision });
        });
        const screen = await renderScreen(actor === 'owner'
            ? <SavedSecretAccessEditor target={{ kind: 'shared', entry: target }}
                scope={testScope} onClose={() => {}} onSaved={async () => {}} />
            : <SavedSecretAutomationScopeSharing scope={testScope} entry={recipient} sharedWithTeamId={team.teamId}
                disabled={false} onSaved={async () => {}} />);
        const toggle = () => screen.findAllByType(Switch).find(node => node.props.testID === 'saved-secret-automation-scope-team:team-new');
        await vi.waitFor(() => expect(toggle()?.props.value).toBe(false));
        await act(async () => { invokeTestInstanceHandler(toggle()!, 'onValueChange', true); });
        await vi.waitFor(() => expect(toggle()?.props.value).toBe(true));
        expect(grantWrites().map(request => request.body)).toEqual([{
            resourceId: 'resource-1', expectedRevision: entry.revision,
            accountGrants: [], teamGrants: [], groupGrants: [],
            automationScope: { grant, allowed: true },
        }]);
        await act(async () => { invokeTestInstanceHandler(toggle()!, 'onValueChange', false); });
        await vi.waitFor(() => expect(toggle()?.props.value).toBe(false));
        expect(SharedSavedSecretGrantsSetInputV1Schema.parse(grantWrites()[1]!.body).automationScope)
            .toEqual({ grant, allowed: false });
        expect(home!.requests.filter(request => request.path === '/v1/account/saved-secrets/resources/materials')).toEqual([]);
    });

    it('updates open consent on a matching Home change at the same resource revision', async () => {
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const { Switch } = await import('@/components/ui/forms/Switch');
        const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const team = { kind: 'team' as const, teamId: 'team-new', name: 'New Team' };
        const target = { ...entry, audience: { accounts: [], teams: [team], groups: [] } };
        const grant = { kind: 'team' as const, teamId: team.teamId };
        let allowed = true;
        automationScopeCatalogResponse = () => Response.json({
            resources: [{ ...target, automationScopes: [{ grant, allowed }] }],
        });
        const screen = await renderScreen(<SavedSecretAccessEditor target={{ kind: 'shared', entry: target }}
            scope={testScope} onClose={() => {}} onSaved={async () => {}} />);
        const toggle = () => screen.findAllByType(Switch).find(node => node.props.testID === 'saved-secret-automation-scope-team:team-new');
        const exactReads = () => home!.requests.filter(request => request.path === '/v1/account/saved-secrets/resources'
            && request.url.searchParams.get('automationScopesResourceId') === 'resource-1');
        const wake = (serverId: string, resourceId: string) => publishHomeAccountChangeWake(serverId,
            { t: 'account-change', entityIds: [resourceId], changeKinds: ['savedSecretResource'] }, 'socket');
        await vi.waitFor(() => expect(toggle()?.props.value).toBe(true));
        expect(exactReads()).toHaveLength(1);

        allowed = false;
        await act(async () => {
            wake(testScope.serverId, 'another-resource');
            wake('another-home', 'resource-1');
        });
        expect(toggle()?.props.value).toBe(true);
        expect(exactReads()).toHaveLength(1);

        await act(async () => { wake(testScope.serverId, 'resource-1'); });
        await vi.waitFor(() => expect(toggle()?.props.value).toBe(false));
        expect(exactReads()).toHaveLength(2);
        expect(grantWrites()).toEqual([]);
    });

    it('publishes only its visible approval navigation and retires the address when the link disappears', async () => {
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
        const { t } = await import('@/text');
        const onOpenApproval = vi.fn();
        function Publication() {
            const commands = useCurrentUiContextComposedCommands();
            const enrichment = React.useMemo(() => ({ commands }), [commands]);
            usePublishCurrentUiContext(enrichment);
            return null;
        }
        function Surface({ visible }: { visible: boolean }) {
            return <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
                <Publication />
                <SavedSecretAccessEditor target={{ kind: 'shared', entry }} scope={testScope}
                    approvalId={visible ? 'approval-1' : null} onOpenApproval={onOpenApproval}
                    onClose={() => {}} onSaved={async () => {}} />
            </CurrentUiContextCommandsProvider>;
        }
        const screen = await renderMountedCurrentUiContext(<Surface visible />);
        const executor = createDefaultActionExecutor();
        const commands = async () => {
            const read = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
            if (!read.ok) throw new Error('Expected Saved Secret approval context');
            return CurrentUiContextSnapshotV1Schema.parse(read.result).commands;
        };
        expect(screen.findByTestId('saved-secret-access-approval')).not.toBeNull();
        const inventory = await commands();
        expect(inventory.map(command => command.title)).toEqual([t('approvals.title')]);
        const review = inventory[0]!;
        await act(async () => { expect(await executor.execute('ui.current_context.command.invoke',
            { commandId: review.id }, { surface: 'agent' })).toMatchObject({ ok: true }); });
        expect(onOpenApproval).toHaveBeenCalledTimes(1);
        const button = screen.findAllByType(RoundButton).find(node => node.props.title === t('approvals.title'))!;
        await act(async () => { invokeTestInstanceHandler(button, 'onPress'); });
        expect(onOpenApproval).toHaveBeenCalledTimes(2);
        expect(home!.mutations).toEqual([]);
        await screen.update(<Surface visible={false} />);
        expect(screen.findByTestId('saved-secret-access-approval')).toBeNull();
        expect(await commands()).toEqual([]);
        expect(await executor.execute('ui.current_context.command.invoke', { commandId: review.id }, { surface: 'agent' }))
            .toMatchObject({ ok: false });
        expect(onOpenApproval).toHaveBeenCalledTimes(2);
        await screen.unmount();
    });

    it.each(['external', 'value'] as const)('names what a Team gets and grants it at the press with a %s catalog descriptor', async storageKind => {
        const source = { kind: 'external' as const,
            contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            account: 'my-team.1password.com', reference: 'op://Deploy/Token/credential',
            metadata: { vault: { id: 'vault', name: 'Deploy vault' }, item: { id: 'item', title: 'Deploy token' },
                field: { id: 'field', title: 'Credential field', kind: 'CONCEALED' } } };
        const linkedEntry = { ...entry, storage: storageKind === 'external'
            ? { kind: 'external' as const, provider: source.contribution, providerLabel: '1Password' }
            : { kind: 'value' as const } };
        home!.resources.get('home-a')!.set('resource-1', { resourceId: 'resource-1', encryptionMode: 'plain',
            recipientEnvelope: null, storedContent: { t: 'plain', v: { v: 2, name: entry.name, kind: entry.kind, source } },
            entry: linkedEntry });
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const screen = await renderScreen(<SavedSecretAccessEditor target={{ kind: 'shared', entry: linkedEntry }}
            scope={testScope} onClose={() => {}} onSaved={async () => {}} />);
        const reach = screen.findByTestId('saved-secret-access-reach');
        if (storageKind === 'external') {
            expect(reach?.props.children).toContain('1Password');
            expect(reach?.props.children).toContain(entry.name);
        } else expect(reach?.props.children).toBe('secretsSettings.sharingDescription');
        await startAdding(screen);
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-team:team-new')).toBeTruthy());
        await screen.pressByTestIdAsync('saved-secret-access-candidate-team:team-new');
        await screen.pressByTestIdAsync('saved-secret-access-save');
        await vi.waitFor(() => expect(grantWrites()).toHaveLength(1));
        expect(confirmDisclosure).not.toHaveBeenCalled();
        // Sharing opens no content: the sentence comes from the catalog's own storage fact.
        expect(home!.requests.filter(request => request.path === '/v1/account/saved-secrets/resources/materials')).toHaveLength(0);
        expect(SharedSavedSecretGrantsSetInputV1Schema.parse(grantWrites()[0]!.body).teamGrants).toEqual(['team-new']);
    });
    it('requires a changed audience and disables Save again when the selection is reverted', async () => {
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const screen = await renderScreen(<SavedSecretAccessEditor
            target={{ kind: 'shared', entry }} scope={testScope}
            onClose={() => {}} onSaved={async () => {}} />);
        const save = () => screen.findAllByType(RoundButton).find((button) => button.props.testID === 'saved-secret-access-save')!;
        expect(save().props.disabled).toBe(true);
        await startAdding(screen);
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-account:account-new')).toBeTruthy());
        expect(home?.requests.some((request) => request.path === '/v1/user/search'
            && request.url.searchParams.get('purpose') === 'collaboration')).toBe(true);
        await screen.pressByTestIdAsync('saved-secret-access-candidate-account:account-new');
        expect(save().props.disabled).toBe(false);
        await screen.pressByTestIdAsync('saved-secret-access-grant-account:account-new');
        await screen.pressByTestIdAsync('saved-secret-access-remove:account:account-new');
        expect(save().props.disabled).toBe(true);
        expect(grantWrites()).toHaveLength(0);
    });

    it('saves Account, Team and Group choices through the canonical revision-fenced grant operation', async () => {
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const onClose = vi.fn();
        const onSaved = vi.fn(async () => {});
        const screen = await renderScreen(
            <SavedSecretAccessEditor
                target={{ kind: 'shared', entry }}
                scope={testScope}
                onClose={onClose}
                onSaved={onSaved}
            />,
        );

        await startAdding(screen);
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-account:account-new')).toBeTruthy());
        await screen.pressByTestIdAsync('saved-secret-access-candidate-account:account-new');
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-team:team-new')).toBeTruthy());
        await screen.pressByTestIdAsync('saved-secret-access-candidate-team:team-new');
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-group:team-new:group-new')).toBeTruthy());
        await screen.pressByTestIdAsync('saved-secret-access-candidate-group:team-new:group-new');
        await screen.pressByTestIdAsync('saved-secret-access-save');

        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        expect(grantWrites()).toHaveLength(1);
        expect(SharedSavedSecretGrantsSetInputV1Schema.parse(grantWrites()[0]!.body)).toMatchObject({
            resourceId: 'resource-1',
            expectedRevision: 3,
            accountGrants: ['account-new'],
            teamGrants: ['team-new'],
            groupGrants: ['group-new'],
        });
        expect(onSaved).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('updates open cross-Team Group choices after a Home change', async () => {
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const screen = await renderScreen(
            <SavedSecretAccessEditor target={{ kind: 'shared', entry }}
                scope={testScope} onClose={vi.fn()} onSaved={vi.fn(async () => {})} />,
        );
        await startAdding(screen);
        const oldGroup = 'saved-secret-access-candidate-group:team-new:group-new';
        const newGroup = 'saved-secret-access-candidate-group:team-new:group-later';
        await vi.waitFor(() => expect(screen.findByTestId(oldGroup)).toBeTruthy());

        groupsResponse = () => Response.json({
            items: [
                teamGroupFixture({ id: 'group-new', teamId: 'team-new', name: 'New Group' }),
                teamGroupFixture({ id: 'group-later', teamId: 'team-new', name: 'Later Group' }),
            ],
            nextCursor: null,
        });
        await act(async () => { publishHomeAccountChange(testScope.serverId); });

        await vi.waitFor(() => expect(screen.findByTestId(newGroup)).toBeTruthy());
        expect(screen.findByTestId(oldGroup)).toBeTruthy();
    });

    it.each([false, true])('settles an acknowledged grant after its own catalog revision arrives unless the resource changed (%s)', async differentResource => {
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const request = createDeferred<Response>();
        const refresh = createDeferred<void>();
        home!.respondToMutations(() => request.promise);
        const onClose = vi.fn();
        const onSaved = vi.fn(async () => { await refresh.promise; });
        const scope = testScope;
        const screen = await renderScreen(
            <SavedSecretAccessEditor target={{ kind: 'shared', entry }} scope={scope} onClose={onClose} onSaved={onSaved} />,
        );

        await startAdding(screen);
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-account:account-new')).toBeTruthy());
        await screen.pressByTestIdAsync('saved-secret-access-candidate-account:account-new');
        screen.pressByTestId('saved-secret-access-save');
        await vi.waitFor(() => expect(grantWrites()).toHaveLength(1));
        expect(SharedSavedSecretGrantsSetInputV1Schema.parse(grantWrites()[0]!.body)).toMatchObject({ expectedRevision: 3, accountGrants: ['account-new'] });
        await screen.update(
            <SavedSecretAccessEditor
                target={{ kind: 'shared', entry: { ...entry, revision: 4,
                    ...(differentResource ? { ref: 'happier:shared-secret:v1:resource-2' } : {}) } }}
                scope={scope}
                onClose={onClose}
                onSaved={onSaved}
            />,
        );
        const response = Response.json({ resourceId: 'resource-1', revision: 4 });
        request.resolve(response);
        await vi.waitFor(() => expect(response.bodyUsed).toBe(true));
        await flushHookEffects();

        try {
            expect(onSaved).toHaveBeenCalledTimes(differentResource ? 0 : 1);
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getTextContent()).not.toContain('secrets.catalog.operationFailed');
        } finally {
            await act(async () => { refresh.resolve(); });
        }
        expect(onClose).toHaveBeenCalledTimes(differentResource ? 0 : 1);
    });

    it('keeps an unsaved recipient choice when the catalog revision moves underneath', async () => {
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const onClose = vi.fn();
        const onSaved = vi.fn(async () => {});
        const scope = testScope;
        const screen = await renderScreen(
            <SavedSecretAccessEditor target={{ kind: 'shared', entry }} scope={scope} onClose={onClose} onSaved={onSaved} />,
        );

        await startAdding(screen);
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-account:account-new')).toBeTruthy());
        await screen.pressByTestIdAsync('saved-secret-access-candidate-account:account-new');

        // An ordinary background catalog refresh, not a different secret.
        await screen.update(
            <SavedSecretAccessEditor
                target={{ kind: 'shared', entry: { ...entry, revision: 4 } }}
                scope={scope}
                onClose={onClose}
                onSaved={onSaved}
            />,
        );

        // The choice survives, the stale save is fenced, and adopting the
        // Home's current recipients is offered as an explicit action.
        // The kept choice is still listed under "Who has access".
        expect(screen.findByTestId('saved-secret-access-grant-account:account-new')).toBeTruthy();
        expect(screen.findByTestId('saved-secret-access-save')?.props.disabled).toBe(true);
        expect(screen.findByTestId('saved-secret-access-reload')).toBeTruthy();

        await screen.pressByTestIdAsync('saved-secret-access-save');
        expect(grantWrites()).toHaveLength(0);

        await screen.pressByTestIdAsync('saved-secret-access-reload');
        expect(screen.findByTestId('saved-secret-access-save')?.props.disabled).toBe(true);
        const retained = home!.resources.get('home-a')!.get('resource-1')!;
        if (!('resourceId' in retained)) throw new Error('Expected healthy retained resource');
        home!.resources.get('home-a')!.set('resource-1', { ...retained, entry: { ...entry, revision: 4 } });
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-account:account-new')).toBeTruthy());
        await screen.pressByTestIdAsync('saved-secret-access-candidate-account:account-new');
        await screen.pressByTestIdAsync('saved-secret-access-save');
        await vi.waitFor(() => expect(grantWrites()).toHaveLength(1));
        expect(SharedSavedSecretGrantsSetInputV1Schema.parse(grantWrites()[0]!.body)).toMatchObject({
            expectedRevision: 4,
            accountGrants: ['account-new'],
        });
    });

    it('lists who has access at the one locked level and removes a grant only when the person saves', async () => {
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const shared = { ...entry, audience: {
            accounts: [{ kind: 'account', accountId: 'account-old', name: 'Old Person', firstName: 'Old', lastName: 'Person', username: null, avatarUrl: null }],
            teams: [{ kind: 'team', teamId: 'team-old', name: 'Old Team' }],
            groups: [],
        } } as const satisfies SavedSecretCatalogEntryV1;
        const screen = await renderScreen(
            <SavedSecretAccessEditor
                target={{ kind: 'shared', entry: shared }}
                scope={testScope}
                onClose={vi.fn()}
                onSaved={vi.fn(async () => {})}
            />,
        );

        await startAdding(screen);
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-account:account-new')).toBeTruthy());
        expect(screen.findByTestId('saved-secret-access-grant-account:account-old')).toBeTruthy();
        expect(screen.findByTestId('saved-secret-access-grant-team:team-old')).toBeTruthy();
        // Someone who already has access is listed once, never offered again as a candidate.
        expect(screen.findByTestId('saved-secret-access-candidate-account:account-old')).toBeNull();

        // One level for everyone: there is nothing to choose, so the row's one control is Remove, visible at
        // rest, and the sheet adds no second paragraph about what a grant gives.
        expect(screen.findByTestId('saved-secret-access-level:team:team-old')).toBeNull();
        expect(screen.getTextContent()).not.toContain('shareSheet.secrets.help.use');
        await screen.pressByTestIdAsync('saved-secret-access-remove:team:team-old');
        // Removing changes the draft only; nothing is written until Save.
        expect(grantWrites()).toHaveLength(0);
        expect(screen.findByTestId('saved-secret-access-grant-team:team-old')).toBeNull();

        await screen.pressByTestIdAsync('saved-secret-access-save');
        await vi.waitFor(() => expect(grantWrites()).toHaveLength(1));
        expect(SharedSavedSecretGrantsSetInputV1Schema.parse(grantWrites()[0]!.body)).toMatchObject({
            resourceId: 'resource-1',
            expectedRevision: 3,
            accountGrants: ['account-old'],
            teamGrants: [],
            groupGrants: [],
        });
    });

    it.each(['cancel', 'save'] as const)('announces a removed Group only on Save (%s)', async (action) => {
        announceAccessibilityMessage.mockClear();
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const group = teamGroupFixture({ id: 'group-new', teamId: 'team-new', name: 'New Group' });
        const shared: SavedSecretCatalogEntryV1 = { ...entry, audience: {
            accounts: [], teams: [], groups: [{
                kind: 'group', teamId: group.teamId, groupId: group.id, name: group.name, teamName: 'New Team',
            }],
        } };
        const screen = await renderScreen(
            <SavedSecretAccessEditor target={{ kind: 'shared', entry: shared }}
                scope={testScope} onClose={vi.fn()} onSaved={vi.fn(async () => {})} />,
        );
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('New Group'));
        const { t } = await import('@/text');
        const announcement = t('shareSheet.removedAnnouncement', { name: 'New Group' });
        await screen.pressByTestIdAsync('saved-secret-access-remove:group:team-new:group-new');
        expect(announceAccessibilityMessage).not.toHaveBeenCalledWith(announcement);
        await screen.pressByTestIdAsync(`saved-secret-access-${action}`);

        if (action === 'save') {
            await vi.waitFor(() => expect(announceAccessibilityMessage).toHaveBeenCalledWith(announcement));
        } else {
            expect(grantWrites()).toHaveLength(0);
            expect(announceAccessibilityMessage).not.toHaveBeenCalled();
        }
    });

    it('refreshes authoritative state and stays open when grant outcome is unknown', async () => {
        home!.respondToMutations(async () => { throw new TypeError('Home connection ended after dispatch'); });
        const onClose = vi.fn();
        const onSaved = vi.fn(async () => {});
        const { SavedSecretAccessEditor } = await import('./SavedSecretAccessEditor');
        const screen = await renderScreen(
            <SavedSecretAccessEditor
                target={{ kind: 'shared', entry }}
                scope={testScope}
                onClose={onClose}
                onSaved={onSaved}
            />,
        );

        await startAdding(screen);
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-candidate-account:account-new')).toBeTruthy());
        await screen.pressByTestIdAsync('saved-secret-access-candidate-account:account-new');
        await screen.pressByTestIdAsync('saved-secret-access-save');

        await vi.waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
        expect(grantWrites()).toHaveLength(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.findByTestId('saved-secret-access-save')).toBeTruthy();
    });
});
// Native filesystem classes are an OS boundary, not part of this source-driven UI journey.
vi.mock('expo-file-system', async () =>
    (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);

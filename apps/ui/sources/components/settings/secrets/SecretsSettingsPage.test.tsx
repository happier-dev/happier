import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedSecretCatalogCorruptEntryV1, SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { projectSavedSecretUsedByV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { act } from 'react-test-renderer';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import type { SavedSecret } from '@/sync/domains/settings/savedSecretTypes';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { homeAdministrationEventFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { sealSecretsDeep } from '@/sync/encryption/secretSettings';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { applySavedSecretCatalogPage, beginSavedSecretCatalogLoad, invalidateSavedSecretCatalog,
    resetSavedSecretCatalogSnapshotsForTests, resolveSavedSecretReference } from '@/sync/store/settings/savedSecretCatalogSnapshot';

import type { SecretsSettingsPageProps } from './SecretsSettingsPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({ storage: 'real' });
const homeHarness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homeHarness);

beforeEach(async () => {
    await homeHarness.reset();
    const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
    invalidateAccountEncryptionModeCache();
});

afterEach(() => {
    standardCleanup();
    resetSavedSecretCatalogSnapshotsForTests();
});

const PERSONAL: SavedSecret = {
    id: 'personal-a',
    name: 'Work OpenAI',
    kind: 'apiKey',
    encryptedValue: { _isSecretValue: true, value: 'sk-never-rendered' },
    createdAt: 1,
    updatedAt: 1,
};

function ownedEntry(overrides: Partial<SavedSecretCatalogEntryV1> = {}): SavedSecretCatalogEntryV1 {
    return {
        ref: 'happier:shared-secret:v1:shared-a', source: 'shared_resource', relationship: 'owner',
        name: 'Deploy key', kind: 'token', encryptionMode: 'e2ee', owner: null, accessSources: [],
        audience: { accounts: [{ accountId: 'b' } as never], teams: [], groups: [] },
        ownerAccountId: 'owner-a', revision: 2, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
        ...overrides,
    } as SavedSecretCatalogEntryV1;
}

const { SecretsSettingsPage, SecretUsedBySection } = await import('./SecretsSettingsPage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { Item } = await import('@/components/ui/lists/Item');

it('offers a connection test on the linked secret detail without issuing a probe on open', async () => {
    const contribution = { pluginId: 'fixture.vault', localId: 'vault' };
    const entry = ownedEntry({ storage: { kind: 'external', provider: contribution, providerLabel: 'Fixture Vault' } });
    const { screen } = await renderPage({ personalSecrets: [], sharedEntries: [entry],
        scope: { serverId: 's', accountId: 'owner-a' } as never, selectedRef: entry.ref,
        vaultSources: [{ key: 'fixture.vault/vault', contribution, title: 'Fixture Vault',
            machineIds: ['vault-machine'], capabilities: { verify: true } }],
    }, 'owner-a');
    const id = `saved-secret:${entry.ref}:test-connection`;
    expect(screen.findByTestId(id)).toBeTruthy();
    expect(screen.findByTestId(id)?.props.accessibilityState?.busy).not.toBe(true);
});

it('shows Delete secret working until its question and the deletion are settled', async () => {
    let settle: () => void = () => {};
    const entry = ownedEntry();
    const { screen } = await renderPage({ personalSecrets: [], sharedEntries: [entry], selectedRef: entry.ref,
        scope: { serverId: 's', accountId: 'owner-a' } as never,
        onDeleteShared: () => new Promise<void>(resolve => { settle = resolve; }) }, 'owner-a');
    const busy = () => screen.findByTestId(`saved-secret:${entry.ref}:delete`)?.props.accessibilityState?.busy;
    await act(async () => { screen.findByTestId(`saved-secret:${entry.ref}:delete`)?.props.onPress?.(); });
    expect(busy()).toBe(true);
    await act(async () => { settle(); });
    expect(busy()).toBe(false);
});

function basePageProps(overrides: Partial<SecretsSettingsPageProps> = {}): SecretsSettingsPageProps {
    return {
        personalSecrets: [PERSONAL],
        sharedEntries: [] as SavedSecretCatalogEntryV1[],
        corruptEntries: [] as SavedSecretCatalogCorruptEntryV1[],
        // The page reads only the resolved status; the rest of a resolution is irrelevant here.
        resolveSharedReference: (ref: string) => ({ ref, kind: 'shared_resource', status: 'ready' }) as unknown as ReturnType<SecretsSettingsPageProps['resolveSharedReference']>,
        sharedCatalogStale: false,
        sharedCatalogStatus: 'ready',
        onRenamePersonal: vi.fn(async () => true),
        onRotatePersonal: vi.fn(async () => true),
        onDeletePersonal: vi.fn(async () => true),
        sharedMutationsDisabled: false,
        approvalId: null,
        onAdd: vi.fn(),
        onCancelAdd: vi.fn(),
        createEditor: null,
        accessEditor: null,
        ...overrides,
    };
}

async function renderPage(overrides: Partial<SecretsSettingsPageProps> = {}, accountId?: string) {
    let props = basePageProps(overrides);
    if (props.scope && !getServerProfileById(props.scope.serverId)) {
        const serverId = await homeHarness.addHome({ name: 'Secrets test Home', serverUrl: 'https://secrets-test-home.test', accountId: props.scope.accountId });
        props = { ...props, scope: { ...props.scope, serverId } };
    }
    const screen = await renderScreen(
        <InjectedAuthProvider credentials={accountId ? { token: createAccountTokenForTests(accountId) } : null}>
            <SecretsSettingsPage {...props} />
        </InjectedAuthProvider>,
    );
    return { screen, props };
}

it('shows hosted use of this Account’s secrets on the Secrets page', async () => {
    const accountId = 'secret-owner';
    const serverId = await homeHarness.addHome({ name: 'Secrets Home', serverUrl: 'https://secret-audit.test', accountId });
    const scope = { serverId, accountId };
    const entry = ownedEntry({ ref: 'happier:shared-secret:v1:secret-1', ownerAccountId: accountId, name: 'Deployment key' });
    applySavedSecretCatalogPage({ scope, entries: [entry], observedAt: 1 });
    const hostedUse = { body: { items: [homeAdministrationEventFixture({
        id: 'hosted-use-1', action: 'hosted_worker.secret_used',
        target: { kind: 'account', id: accountId, profile: null },
        summary: { resourceId: 'secret-1', service: 'telegram', purpose: 'send_message' },
    })], nextCursor: null } };
    homeHarness.answer(serverId, '/v1/home/audit/list', {
        select: (input) => (input as { cursor?: string }).cursor ? hostedUse : { body: {
            items: [homeAdministrationEventFixture({ id: 'recent-account-event', action: 'home.owner.claim', summary: {} })],
            nextCursor: 'older-secret-activity',
        } },
    });
    const { screen } = await renderPage({ scope: { serverId, accountId } as never }, accountId);
    await vi.waitFor(() => expect(screen.findByTestId('hosted-secret-show-older')).toBeTruthy());
    await screen.pressByTestIdAsync('hosted-secret-show-older');
    await vi.waitFor(() => {
        const row = screen.findAllByType(Item).find(node => node.props.testID === 'home-activity-row:hosted-use-1');
        expect(row?.props.subtitle ?? '').toContain('Deployment key (secret-1)');
    });
    expect(homeHarness.requestsFor('/v1/home/audit/list').at(-1)?.input).toMatchObject({ targetId: accountId, cursor: 'older-secret-activity' });
});

describe('SecretUsedBySection', () => {
    const rowsOf = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAllByType(Item).filter((node) => node.props.testID === 'used-by:row');

    it('renders the Environment census without a private destination while retaining named Provider navigation', async () => {
        const { t } = await import('@/text');
        const onOpen = vi.fn();
        const usedBy = projectSavedSecretUsedByV1({
            ref: 'happier:shared-secret:v1:deploy-key',
            references: [{ owner: 'provider', path: 'p.apiKey', referrer: { kind: 'provider', id: 'pc_work', displayName: 'Studio models' } }],
            deploymentReferenceState: 'referenced',
        });
        const screen = await renderScreen(<SecretUsedBySection testID="used-by" deletable usedBy={usedBy} onOpen={onOpen} />);
        const rows = rowsOf(screen);
        expect(rows).toHaveLength(2);
        const environment = rows.find((row) => row.props.title === t('projects.deployments.review.environment'));
        expect(environment).toBeDefined();
        expect(environment!.props.onPress).toBeUndefined();
        expect(environment!.props.showChevron).toBe(false);
        expect(screen.getTextContent()).not.toContain('deploymentEnvironments.bindings');
        await act(async () => { rows.find((row) => row.props.title === 'Studio models')!.props.onPress(); });
        expect(onOpen).toHaveBeenCalledExactlyOnceWith('/(app)/settings/providers/pc_work');
    });

    it('links a named Provider to its own page and a family without a name to its page', async () => {
        const onOpen = vi.fn();
        const screen = await renderScreen(<SecretUsedBySection testID="used-by" deletable onOpen={onOpen} usedBy={[
            { owner: 'provider', path: 'p.apiKey', referrer: { kind: 'provider', id: 'pc_work', displayName: 'Studio models' } },
            { owner: 'mcp', path: 'mcp.a' },
        ]} />);
        expect(rowsOf(screen).length).toBeGreaterThan(0);
        await act(async () => { rowsOf(screen)[0]!.props.onPress(); });
        expect(onOpen).toHaveBeenLastCalledWith('/(app)/settings/providers/pc_work');
        await act(async () => { rowsOf(screen).at(-1)!.props.onPress(); });
        expect(onOpen).toHaveBeenLastCalledWith('/settings/mcp');
    });

    it('names a machine preset and opens its page', async () => {
        const { t } = await import('@/text');
        const onOpen = vi.fn();
        const screen = await renderScreen(<SecretUsedBySection testID="used-by" serverId="home-a" deletable onOpen={onOpen} usedBy={[
            { owner: 'machinePreset', path: 'machinePresets.nightly', referrer: { kind: 'machinePreset', id: 'nightly', displayName: 'Nightly box' } },
        ]} />);
        expect(rowsOf(screen).map(row => [row.props.title, row.props.subtitle])).toEqual([['Nightly box', t('machinePools.presetMember')]]);
        await act(async () => { rowsOf(screen)[0]!.props.onPress(); });
        expect(onOpen).toHaveBeenCalledExactlyOnceWith('/settings/machines/presets/nightly?serverId=home-a');
    });

    it('shows one thing that reads the secret through two fields as one row', async () => {
        const provider = { kind: 'provider' as const, id: 'pc_work', displayName: 'Studio models' };
        const screen = await renderScreen(<SecretUsedBySection testID="used-by" deletable usedBy={[
            { owner: 'provider', path: 'p.apiKey', referrer: provider },
            { owner: 'provider', path: 'p.other', referrer: provider },
        ]} />);
        expect(rowsOf(screen).map((node) => node.props.title)).toEqual(['Studio models']);
    });

    it('preserves distinct referrers with equal labels and unidentified reference paths', async () => {
        const screen = await renderScreen(<SecretUsedBySection testID="used-by" deletable usedBy={[
            { owner: 'connectedAccountCredential', path: 'credentials.a', referrer: { kind: 'connectedAccountCredential', id: 'a', displayName: 'Work' } },
            { owner: 'connectedAccountCredential', path: 'credentials.b', referrer: { kind: 'connectedAccountCredential', id: 'b', displayName: 'Work' } },
            { owner: 'profile', path: 'profiles.a', referrer: { kind: 'profile', id: 'a', displayName: 'Work' } },
            { owner: 'profile', path: 'profiles.b', referrer: { kind: 'profile', id: 'b', displayName: 'Work' } },
            { owner: 'mcp', path: 'mcp.a' },
            { owner: 'mcp', path: 'mcp.b' },
        ]} />);
        expect(rowsOf(screen)).toHaveLength(6);
    });

    it('never presents unknown coverage as not used, and gives no row a dead link', async () => {
        const unknown = await renderScreen(<SecretUsedBySection testID="used-by" deletable usedBy={null} />);
        const empty = await renderScreen(<SecretUsedBySection testID="used-by" deletable usedBy={[]} />);
        const titleOf = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAll((node) => node.props.testID === 'used-by' && node.props.title !== undefined)[0]!.props.title;
        expect(titleOf(unknown)).not.toBe(titleOf(empty));
        const unidentified = await renderScreen(<SecretUsedBySection testID="used-by" deletable onOpen={vi.fn()} usedBy={[{ owner: 'unknown', path: 'future.carrier' }]} />);
        expect(rowsOf(unidentified)[0]!.props.onPress).toBeUndefined();
    });

    it('promises the delete check only to a viewer who can delete the secret', async () => {
        const subtitleOf = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAll((node) => node.props.testID === 'used-by' && node.props.title !== undefined)[0]!.props.subtitle;
        const owner = await renderScreen(<SecretUsedBySection testID="used-by" usedBy={null} deletable />);
        const recipient = await renderScreen(<SecretUsedBySection testID="used-by" usedBy={null} deletable={false} />);
        expect(subtitleOf(owner)).toBeTruthy();
        expect(subtitleOf(recipient)).toBeUndefined();
        // Not used yet still says how to use it, whoever reads it.
        expect(subtitleOf(await renderScreen(<SecretUsedBySection testID="used-by" usedBy={[]} deletable={false} />))).toBeTruthy();
    });
});

describe('SecretsSettingsPage', () => {
    it('publishes only its visible pending approval link and refuses its withdrawn address', async () => {
        const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
        const { t } = await import('@/text');
        const home = await createPlainArtifactHomeFixture('https://secret-page-approval.test', { currentAccount: true });
        const onOpenApproval = vi.fn();
        function Publication() {
            const commands = useCurrentUiContextComposedCommands();
            const enrichment = React.useMemo(() => ({ commands }), [commands]);
            usePublishCurrentUiContext(enrichment);
            return null;
        }
        function Surface({ pending }: { pending: boolean }) {
            return <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
                <Publication />
                <SecretsSettingsPage {...basePageProps({ personalSecrets: [], approvalId: pending ? 'approval-1' : null, onOpenApproval })} />
            </CurrentUiContextCommandsProvider>;
        }
        try {
            const screen = await renderMountedCurrentUiContext(<Surface pending />);
            const executor = createDefaultActionExecutor();
            const commands = async () => {
                const read = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
                if (!read.ok) throw new Error('Expected Saved Secrets page context');
                return CurrentUiContextSnapshotV1Schema.parse(read.result).commands;
            };
            expect(screen.findByTestId('saved-secret-approval')).not.toBeNull();
            const inventory = await commands();
            expect(inventory.map(command => command.title)).toEqual([t('approvals.title')]);
            const review = inventory[0]!;
            await act(async () => { expect(await executor.execute('ui.current_context.command.invoke',
                { commandId: review.id }, { surface: 'agent' })).toMatchObject({ ok: true }); });
            expect(onOpenApproval).toHaveBeenCalledOnce();
            await screen.pressByTestIdAsync('saved-secret-approval');
            expect(onOpenApproval).toHaveBeenCalledTimes(2);
            await screen.update(<Surface pending={false} />);
            expect(await commands()).toEqual([]);
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: review.id }, { surface: 'agent' }))
                .toMatchObject({ ok: false });
            expect(onOpenApproval).toHaveBeenCalledTimes(2);
            await screen.unmount();
        } finally { await standardCleanup(); await home.dispose(); }
    });

    it('shows unavailable for an absent requested secret in another Account, while retaining its ordinary empty collection', async () => {
        const foreign = ownedEntry();
        const { screen, props } = await renderPage({
            scope: { serverId: 'home', accountId: 'other-account' },
            personalSecrets: [], sharedEntries: [], selectedRef: foreign.ref, sharedCatalogStatus: 'loading',
        }, 'other-account');
        expect(screen.findByTestId('saved-secret-catalog-loading')).not.toBeNull();
        expect(screen.findByTestId('saved-secret-unavailable')).toBeNull();

        await screen.update(<SecretsSettingsPage {...props} sharedCatalogStatus="ready" />);
        expect(screen.findAllByProps({ testID: 'saved-secret-unavailable', kind: 'unavailable' })).not.toHaveLength(0);
        const { t } = await import('@/text');
        expect(screen.getTextContent()).toContain(t('secrets.catalog.goneReason'));
        expect(screen.findByTestId('saved-secret:empty')).toBeNull();
        expect(screen.findByTestId('saved-secret-add')).toBeNull();
        expect(screen.findByTestId(`saved-secret:${foreign.ref}:header`)).toBeNull();
        for (const control of ['rotate', 'manageAccess', 'delete', 'reveal', 'copy']) {
            expect(screen.findByTestId(`saved-secret:${foreign.ref}:${control}`)).toBeNull();
        }
        expect(screen.getTextContent()).not.toContain(foreign.name);

        await screen.update(<SecretsSettingsPage {...props} sharedCatalogStatus="ready" selectedRef={null} />);
        expect(screen.findByTestId('saved-secret-unavailable')).toBeNull();
        expect(screen.findByTestId('saved-secret:empty')).not.toBeNull();
        await screen.pressByTestIdAsync('saved-secret-add');
        expect(props.onAdd).toHaveBeenCalledOnce();
    });

    it('keeps an owned personal selection available through its existing row', async () => {
        const { screen } = await renderPage({ selectedRef: PERSONAL.id });
        expect(screen.findByTestId('saved-secret-unavailable')).toBeNull();
        expect(screen.findByTestId(`saved-secret:${PERSONAL.id}:header`)).not.toBeNull();
        expect(screen.getTextContent()).toContain(PERSONAL.name);
        expect(screen.getTextContent()).not.toContain('sk-never-rendered');
    });

    it('beside the Credentials rail, leaves your secrets to it and asks for one with Add as the next step', async () => {
        const first = ownedEntry();
        const { renderInCollectionLayout } = await import('@/dev/testkit/render/renderInCollectionLayout');
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        const onAdd = vi.fn();
        const screen = await renderInCollectionLayout(<SecretsSettingsPage {...basePageProps({ personalSecrets: [], sharedEntries: [first], onAdd })} />, 'split');
        expect(screen.findByTestId(`saved-secret:${first.ref}:header`)).toBeFalsy();
        // No orphan section heading over an empty sheet: one state, one next step.
        expect(screen.findAllByType(ItemGroup).some((group) => group.props.title === 'secretsSettings.yoursTitle')).toBe(false);
        expect(screen.findByTestId('saved-secret:pick')).toBeTruthy();
        await screen.pressByTestIdAsync('saved-secret:pick-add');
        expect(onAdd).toHaveBeenCalledOnce();
    });

    it('where no rail stands beside it, is the list of your secrets, each opening its page', async () => {
        const first = ownedEntry();
        const second = ownedEntry({ ref: 'happier:shared-secret:v1:shared-b', name: 'Registry token' });
        const onOpenSecret = vi.fn();
        const { screen, props } = await renderPage({ personalSecrets: [], sharedEntries: [first, second], onOpenSecret });
        await screen.pressByTestIdAsync(`saved-secret:${second.ref}:header`);
        expect(onOpenSecret).toHaveBeenCalledWith(second.ref);
        expect(screen.findByTestId('saved-secret:pick')).toBeFalsy();

        await screen.update(<SecretsSettingsPage {...props} selectedRef={first.ref} />);
        expect(pageHeader(screen, first.ref)?.props.title).toBe(first.name);
        // The page replaces the list rather than expanding a row inside it.
        expect(screen.findByTestId(`saved-secret:${second.ref}:header`)).toBeFalsy();
        await screen.update(<SecretsSettingsPage {...props} selectedRef={second.ref} />);
        expect(pageHeader(screen, second.ref)?.props.title).toBe('Registry token');
    });

    it('keeps last-known row status while the catalog refresh withholds usable material', async () => {
        const entry = ownedEntry();
        const scope = { serverId: 'refresh-home', accountId: 'owner-a' };
        applySavedSecretCatalogPage({ scope, entries: [entry], observedAt: 1 });
        invalidateSavedSecretCatalog(scope);
        beginSavedSecretCatalogLoad(scope);
        const { screen } = await renderPage({ personalSecrets: [], sharedEntries: [entry], sharedCatalogStatus: 'refreshing',
            sharedCatalogStale: true, resolveSharedReference: ref => resolveSavedSecretReference(scope, [], ref), selectedRef: entry.ref });
        expect(pageHeader(screen, entry.ref)?.props.title).toBe(entry.name);
        expect(screen.getTextContent()).not.toContain('secrets.catalog.status.temporarily_unavailable');
    });
    it.each(['plain', 'e2ee'] as const)('discloses personal storage from the %s Account even when the device seals the value', async (mode) => {
        const accountId = `personal-storage-${mode}`;
        await homeHarness.addHome({
            name: 'Secrets Home', serverUrl: `https://secret-storage-${mode}.test`, accountId,
            accountEncryptionMode: mode,
        });
        const locallySealed = sealSecretsDeep({ ...PERSONAL, id: 'personal-sealed' }, new Uint8Array(32).fill(7));
        expect(locallySealed.encryptedValue.encryptedValue?.t).toBe('enc-v1');
        expect(locallySealed.encryptedValue.value).toBeUndefined();
        const shared = ownedEntry({ encryptionMode: mode === 'plain' ? 'e2ee' : 'plain' });
        const { screen } = await renderPage({ personalSecrets: [PERSONAL, locallySealed], sharedEntries: [shared] }, accountId);
        const label = mode === 'plain' ? 'secretsSettings.storagePlain' : 'secretsSettings.storageE2ee';
        const otherLabel = mode === 'plain' ? 'secretsSettings.storageE2ee' : 'secretsSettings.storagePlain';
        // The Account's storage is what every one of your secrets shares: the section says it once, no row repeats it.
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        await vi.waitFor(() => {
            const yours = screen.findAllByType(ItemGroup).find((group) => group.props.title === 'secretsSettings.yoursTitle');
            expect(String(yours?.props.description)).toContain(label);
            expect(String(yours?.props.description)).not.toContain(otherLabel);
        });
        for (const secret of [PERSONAL, locallySealed]) {
            const header = screen.findAll((row) => row.props.testID === `saved-secret:${secret.id}:header` && typeof row.props.subtitle === 'string')[0];
            expect(header?.props.subtitle).not.toContain(label);
        }
        await screen.pressByTestIdAsync(`saved-secret:${locallySealed.id}:header`);
        expect(screen.findAll((row) => row.props.title === 'secretsSettings.storageTitle' && typeof row.props.subtitle === 'string')
            .some((row) => row.props.subtitle.startsWith(`${label}.`))).toBe(true);
        expect(screen.getTextContent()).not.toContain('sk-never-rendered');
        expect(screen.getTextContent()).not.toContain(locallySealed.encryptedValue.encryptedValue!.c);
    });

    it('withdraws the old Account storage disclosure when the mode owner invalidates it', async () => {
        const accountId = 'personal-storage-transition';
        const serverId = await homeHarness.addHome({
            name: 'Secrets Home', serverUrl: 'https://secret-storage-transition.test', accountId,
            accountEncryptionMode: 'plain',
        });
        const { screen } = await renderPage({}, accountId);
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        // The section states the Account's storage once; the disclosure follows the mode owner.
        const header = () => ({ props: { subtitle: String(screen.findAllByType(ItemGroup)
            .find((group) => group.props.title === 'secretsSettings.yoursTitle')?.props.description) } });
        await vi.waitFor(() => expect(header()?.props.subtitle).toContain('secretsSettings.storagePlain'));
        const response = createDeferred<void>();
        homeHarness.answer(serverId, '/v1/account/encryption', {
            body: { mode: 'e2ee', updatedAt: 2 }, respondAfter: response.promise,
        });
        const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
        await act(async () => { invalidateAccountEncryptionModeCache(); });
        expect(header()?.props.subtitle).not.toContain('secretsSettings.storagePlain');
        expect(header()?.props.subtitle).not.toContain('secretsSettings.storageE2ee');
        await act(async () => { response.resolve(); });
        await vi.waitFor(() => expect(header()?.props.subtitle).toContain('secretsSettings.storageE2ee'));
    });

    it('never renders a secret value, and runs each personal operation from the expanded row', async () => {
        const { screen, props } = await renderPage();

        expect(screen.getTextContent()).not.toContain('sk-never-rendered');
        await screen.pressByTestIdAsync('saved-secret:personal-a:header');
        await screen.pressByTestIdAsync('saved-secret:personal-a:replace');
        await act(async () => { screen.changeTextByTestId('saved-secret:personal-a:edit-input', '     '); });
        expect(screen.findHostByTestId('saved-secret:personal-a:edit-save')?.props.disabled).toBe(true);
        expect(props.onRotatePersonal).not.toHaveBeenCalled();
        await act(async () => { screen.changeTextByTestId('saved-secret:personal-a:edit-input', 'replacement-secret'); });
        await screen.pressByTestIdAsync('saved-secret:personal-a:edit-save');
        await screen.pressByTestIdAsync('saved-secret:personal-a:rename');
        await act(async () => { screen.changeTextByTestId('saved-secret:personal-a:edit-input', 'Renamed key'); });
        await screen.pressByTestIdAsync('saved-secret:personal-a:edit-save');
        await screen.pressByTestIdAsync('saved-secret:personal-a:delete');

        expect(props.onRotatePersonal).toHaveBeenCalledWith(PERSONAL, 'replacement-secret');
        expect(props.onRenamePersonal).toHaveBeenCalledWith(PERSONAL, 'Renamed key');
        expect(props.onDeletePersonal).toHaveBeenCalledWith(PERSONAL);
        expect(screen.getTextContent()).not.toContain('sk-never-rendered');
    });

    it('offers only the operations an owned shared secret\'s projected capabilities allow', async () => {
        const handlers = {
            onRenameShared: vi.fn(async () => true), onRotateShared: vi.fn(), onManageAccessShared: vi.fn(), onDeleteShared: vi.fn(),
        };
        const full = ownedEntry();
        const limited = ownedEntry({
            ref: 'happier:shared-secret:v1:shared-b',
            capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
        });
        const { screen, props } = await renderPage({ personalSecrets: [], sharedEntries: [full, limited], ...handlers, selectedRef: full.ref });
        for (const id of ['rotate', 'manageAccess', 'delete']) expect(screen.findByTestId(`saved-secret:${full.ref}:${id}`)).toBeTruthy();
        expect(moreMenuIds(screen)).toEqual(['rename']);
        // An operation menu has no preselected choice when it opens.
        expect(moreMenu(screen)?.props.allowEmptySelection).toBe(true);
        await screen.pressByTestIdAsync(`saved-secret:${full.ref}:manageAccess`);
        expect(handlers.onManageAccessShared).toHaveBeenCalledWith(full);
        await act(async () => moreMenu(screen)?.props.onSelect('rename'));
        await act(async () => { screen.changeTextByTestId(`saved-secret:${full.ref}:edit-input`, 'Renamed deploy key'); });
        await screen.pressByTestIdAsync(`saved-secret:${full.ref}:edit-save`);
        expect(handlers.onRenameShared).toHaveBeenCalledWith(full, 'Renamed deploy key');

        await screen.update(<SecretsSettingsPage {...props} selectedRef={limited.ref} />);
        for (const id of ['rotate', 'manageAccess', 'delete']) expect(screen.findByTestId(`saved-secret:${limited.ref}:${id}`)).toBeFalsy();
        expect(moreMenuIds(screen)).toEqual([]);
    });

    it('offers a move into each vault that can store', async () => {
        const entry = ownedEntry({ storage: { kind: 'value' }, audience: { accounts: [], teams: [], groups: [] } });
        const onMove = vi.fn();
        const { screen } = await renderPage({ personalSecrets: [], sharedEntries: [entry], selectedRef: entry.ref,
            moveToVault: [{ sourceKey: 'a', label: 'Move to A', onMove: vi.fn() }, { sourceKey: 'b', label: 'Move to B', onMove }] });
        expect(moreMenuIds(screen)).toEqual(expect.arrayContaining(['move:a', 'move:b']));
        await act(async () => moreMenu(screen)?.props.onSelect('move:b'));
        expect(onMove).toHaveBeenCalledWith(entry);
    });

    it('offers the one conversion out of each secret\'s current mode, and only where the screen allows it', async () => {
        const e2ee = ownedEntry({ ref: 'happier:shared-secret:v1:e2ee', encryptionMode: 'e2ee' });
        const plain = ownedEntry({ ref: 'happier:shared-secret:v1:plain', encryptionMode: 'plain' });
        const onMakeSharedHomeManaged = vi.fn();
        const { screen, props } = await renderPage({ personalSecrets: [], sharedEntries: [e2ee, plain], onMakeSharedHomeManaged, selectedRef: plain.ref });
        // No handler for the other direction, so the Home-managed secret offers no conversion.
        expect(moreMenuIds(screen)).not.toContain('convert');
        await screen.update(<SecretsSettingsPage {...props} selectedRef={e2ee.ref} />);
        expect(moreMenuIds(screen)).toContain('convert');
        await act(async () => moreMenu(screen)?.props.onSelect('convert'));
        expect(onMakeSharedHomeManaged).toHaveBeenCalledWith(e2ee);
    });

    it('shows corrupt secrets as information and offers the owner\'s delete as the only repair', async () => {
        const owner = {
            materialStatus: 'resource_corrupt', relationship: 'owner',
            repair: { kind: 'delete_resource', resourceId: 'opaque-owner-row', expectedRevision: 9 },
        } as const satisfies SavedSecretCatalogCorruptEntryV1;
        const recipient = {
            materialStatus: 'resource_corrupt', relationship: 'recipient', repair: null,
        } as const satisfies SavedSecretCatalogCorruptEntryV1;
        const onDeleteCorruptShared = vi.fn();
        const { screen } = await renderPage({ corruptEntries: [owner, recipient], onDeleteCorruptShared });

        expect(screen.findByTestId('saved-secret-corrupt:owner:0')).toBeTruthy();
        expect(screen.findByTestId('saved-secret-corrupt:recipient:0')).toBeTruthy();
        expect(screen.findByTestId('saved-secret-corrupt:recipient:0:delete')).toBeFalsy();
        await screen.pressByTestIdAsync('saved-secret-corrupt:owner:0:delete');
        expect(onDeleteCorruptShared).toHaveBeenCalledWith(owner);
    });

    it('says a secret\'s trouble with the shared status glyph, not a dot and a word in the line', async () => {
        const removed = ownedEntry({ materialStatus: 'access_removed' });
        const recipient = ownedEntry({ ref: 'happier:shared-secret:v1:shared-b', relationship: 'recipient', materialStatus: 'update_required' });
        const ready = ownedEntry({ ref: 'happier:shared-secret:v1:shared-c', name: 'Staging key' });
        const { screen } = await renderPage({ personalSecrets: [], sharedEntries: [removed, recipient, ready],
            resolveSharedReference: ref => ({ ref, kind: 'shared_resource',
                status: ref === removed.ref ? 'access_removed' : ref === recipient.ref ? 'update_required' : 'ready' }) as never });
        const glyph = (ref: string) => screen.findAll(node => node.props.testID === `saved-secret:${ref}:status` && node.props.status !== undefined)[0];
        // Where the page is the list, your own and shared rows alike say trouble with the glyph alone.
        expect(glyph(removed.ref)?.props.status).toBe('revoked');
        expect(glyph(removed.ref)?.props.label).toBe('secrets.catalog.status.access_removed');
        expect(glyph(recipient.ref)?.props.status).toBe('update');
        const header = screen.findAll(row => row.props.testID === `saved-secret:${removed.ref}:header` && typeof row.props.subtitle === 'string')[0];
        expect(header?.props.subtitle).not.toContain('secrets.catalog.status.access_removed');
        expect(glyph(ready.ref)).toBeUndefined();
    });

    it('opens the access editor on the secret\'s own page, and the create editor in a draft row', async () => {
        const owned = ownedEntry({ ref: 'happier:shared-secret:v1:shared-a', name: 'Shared key', kind: 'apiKey',
            audience: { accounts: [], teams: [], groups: [] } });
        const { screen: detail } = await renderPage({ personalSecrets: [], sharedEntries: [owned], selectedRef: owned.ref, onManageAccessShared: vi.fn(),
            accessEditor: { key: owned.ref, element: <AccessProbe /> } });
        expect(detail.findByTestId('access-probe')).toBeTruthy();
        const { screen } = await renderPage({
            createEditor: <CreateProbe />,
        });

        expect(screen.findByTestId('saved-secret-draft')).toBeTruthy();
        expect(screen.findByTestId('create-probe')).toBeTruthy();
        // While adding, the section's Add is not offered a second time.
        expect(screen.findByTestId('saved-secret-add')?.props.disabled).toBe(true);
    });

    it('labels passkey and vault-linked rows from the value-free storage fact, never by reading content', async () => {
        const passkey = ownedEntry({ ref: 'happier:shared-secret:v1:passkey-a', name: 'GitHub passkey', kind: 'other',
            audience: { accounts: [], teams: [], groups: [] }, storage: { kind: 'passkey' } });
        const linked = ownedEntry({ ref: 'happier:shared-secret:v1:linked-a', name: 'Stripe key', kind: 'apiKey',
            audience: { accounts: [], teams: [], groups: [] },
            storage: { kind: 'external', provider: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' } } });
        const { screen } = await renderPage({ personalSecrets: [], sharedEntries: [passkey, linked], scope: { serverId: 's', accountId: 'owner-a' } as never,
            onRotateShared: vi.fn() });
        expect(screen.findByTestId('saved-secret-add')).toBeTruthy();
        const { screen: passkeyPage } = await renderPage({ personalSecrets: [], sharedEntries: [passkey, linked], scope: { serverId: 's', accountId: 'owner-a' } as never,
            onRotateShared: vi.fn(), selectedRef: passkey.ref });
        // A passkey keeps its key: no Replace and no Reveal, and the value row says why.
        expect(passkeyPage.findByTestId(`saved-secret:${passkey.ref}:rotate`)).toBeFalsy();
        expect(passkeyPage.findByTestId(`saved-secret:${passkey.ref}:value`)).toBeFalsy();
        expect(passkeyPage.findAll(row => row.props.subtitle === 'secretsSettings.valuePasskey').length).toBeGreaterThan(0);
        // A passkey is never revealed, so it has no reveal history; a linked secret keeps its own.
        expect(passkeyPage.findByTestId(`saved-secret:${passkey.ref}:history`)).toBeFalsy();
        const { screen: linkedPage } = await renderPage({ personalSecrets: [], sharedEntries: [passkey, linked], scope: { serverId: 's', accountId: 'owner-a' } as never,
            onRotateShared: vi.fn(), selectedRef: linked.ref });
        expect(linkedPage.findByTestId(`saved-secret:${linked.ref}:history`)).toBeTruthy();
        expect(headerMeta(linkedPage, linked.ref)).toContain('secretsSettings.storageLinked');
    });

    it('opens a secret shared with you as the same page, gated by its capabilities: who shared it, use only, where it is used', async () => {
        const recipient = ownedEntry({
            ref: 'happier:shared-secret:v1:staging-db', name: 'Staging database URL', kind: 'other', relationship: 'recipient',
            owner: { kind: 'account', accountId: 'ari', name: 'Ari Rahman' } as never,
            accessSources: [{ kind: 'team', teamId: 'studio', name: 'Studio' }], audience: null, ownerAccountId: null,
            capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
        });
        const onOpenSecret = vi.fn();
        const handlers = { onRenameShared: vi.fn(), onRotateShared: vi.fn(), onManageAccessShared: vi.fn(), onDeleteShared: vi.fn() };
        const scope = { serverId: 's', accountId: 'me' } as never;
        const { screen } = await renderPage({ personalSecrets: [], sharedEntries: [recipient], scope, onOpenSecret, ...handlers });
        await screen.pressByTestIdAsync(`saved-secret:${recipient.ref}`);
        expect(onOpenSecret).toHaveBeenCalledWith(recipient.ref);

        const { screen: page } = await renderPage({ personalSecrets: [], sharedEntries: [recipient], scope, ...handlers, selectedRef: recipient.ref });
        expect(pageHeader(page, recipient.ref)?.props.title).toBe('Staging database URL');
        // Provenance replaces storage: the owner decides where it is kept, so that is not the viewer's fact.
        const metaKeys = (pageHeader(page, recipient.ref)?.props.meta ?? []).map((fact: { key: string }) => fact.key);
        expect(metaKeys).toContain('provenance');
        expect(metaKeys).not.toContain('storage');
        // Use only: no Reveal, Copy, Replace, Share, history, rename or delete.
        expect(page.findByTestId(`saved-secret:${recipient.ref}:value`)).toBeTruthy();
        for (const id of ['value-reveal', 'rotate', 'manageAccess', 'delete', 'history', 'rename', 'more']) {
            expect(page.findByTestId(`saved-secret:${recipient.ref}:${id}`)).toBeFalsy();
        }
        expect(page.findAll((node) => node.props.testID === `saved-secret:${recipient.ref}:value`
            && node.props.subtitle === 'secretsSettings.valueUseOnly(owner=Ari Rahman)').length).toBeGreaterThan(0);
        // Where you use it, from the same census as an owned secret.
        expect(page.findByTestId(`saved-secret:${recipient.ref}:used-by`)).toBeTruthy();
    });

    it('says a shared-with-you secret this device cannot open yet on its value row, once', async () => {
        const recipient = ownedEntry({
            ref: 'happier:shared-secret:v1:staging-db', relationship: 'recipient', materialStatus: 'preparing_encrypted_access',
            owner: { kind: 'account', accountId: 'ari', name: 'Ari Rahman' } as never, audience: null,
            capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
        });
        const { screen: page } = await renderPage({ personalSecrets: [], sharedEntries: [recipient], scope: { serverId: 's', accountId: 'me' } as never,
            selectedRef: recipient.ref,
            resolveSharedReference: (ref: string) => ({ ref, kind: 'shared_resource', status: 'preparing_encrypted_access' }) as never });
        const metaKeys = (pageHeader(page, recipient.ref)?.props.meta ?? []).map((fact: { key: string }) => fact.key);
        expect(metaKeys).not.toContain('status');
        expect(page.findAll((node) => node.props.testID === `saved-secret:${recipient.ref}:value`
            && node.props.subtitle === 'secrets.catalog.status.preparing_encrypted_access').length).toBeGreaterThan(0);
    });

    it('names the installed source a linked row reads from', async () => {
        const linked = ownedEntry({ ref: 'happier:shared-secret:v1:linked-b', name: 'Deploy token', kind: 'apiKey',
            audience: { accounts: [], teams: [], groups: [] },
            storage: { kind: 'external', provider: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
                providerLabel: '1Password' } });
        const { screen: page } = await renderPage({ personalSecrets: [], sharedEntries: [linked], scope: { serverId: 's', accountId: 'owner-a' } as never,
            onRotateShared: vi.fn(), selectedRef: linked.ref });
        expect(page.findAll(row => row.props.subtitle === 'secretsSettings.valueLinkedTo(provider=1Password)').length).toBeGreaterThan(0);
        expect(headerMeta(page, linked.ref)).toContain('secretsSettings.storageLinkedTo(provider=1Password)');
    });
});

type RenderedPage = Awaited<ReturnType<typeof renderPage>>['screen'];
/** The secret page's ⋯ menu (its rows render only while open, so read what it offers). */
function moreMenu(screen: RenderedPage) {
    return screen.findAll(node => Array.isArray(node.props.items) && typeof node.props.onSelect === 'function'
        && typeof node.props.trigger === 'function')[0];
}
function moreMenuIds(screen: RenderedPage): string[] {
    return (moreMenu(screen)?.props.items ?? []).map((item: { id: string }) => item.id);
}
/** The facts on the secret page's identity line. */
function headerMeta(screen: RenderedPage, ref: string): string[] {
    return (pageHeader(screen, ref)?.props.meta ?? []).map((fact: { text: string }) => fact.text);
}
/** The secret page's header element (its props, not the host view it renders). */
function pageHeader(screen: RenderedPage, ref: string) {
    return screen.findAll(node => node.props.testID === `saved-secret:${ref}:page-header` && Array.isArray(node.props.meta))[0];
}

function AccessProbe() {
    return React.createElement('View', { testID: 'access-probe' });
}

function CreateProbe() {
    return React.createElement('View', { testID: 'create-probe' });
}

import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { t } from '@/text';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { MachinePresetCloudRunsSection } = await import('./MachinePresetCloudRunsSection');
const { storage } = await import('@/sync/domains/state/storageStore');
const { Switch } = await import('@/components/ui/forms/Switch');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');

const account = { service: { pluginId: 'happier.machine.e2b', localId: 'e2b-account' }, accountId: 'mine' };
type Pin = Readonly<{ resourceId: string; resourceRevision: number }>;
let home: SecretSettingsTestHarness | null = null;

afterEach(async () => {
    standardCleanup();
    await home?.dispose();
    home = null;
});

async function open(input: Readonly<{ mode: 'plain' | 'e2ee'; value?: Pin; links?: readonly Pin[]; signIn?: 'oauth' | 'token'; encrypted?: string; accountGone?: boolean; intercept?: (path: string, init?: RequestInit) => Response | null }>) {
    const listed: unknown[] = [];
    home = await createSecretSettingsTestHarness({ mode: input.mode, settings: settingsParse({ secrets: [] }), handleRequest: async (path, init) => {
        const intercepted = input.intercept?.(path, init);
        if (intercepted) return intercepted;
        if (path !== '/v1/account/saved-secrets/resources/hosted-credentials') return null;
        listed.push(JSON.parse(String(init?.body)));
        return Response.json({ resources: (input.links ?? []).map(link => ({ resourceId: link.resourceId, revision: link.resourceRevision,
            displayName: 'E2B', source: 'qualified_connected_account' })) });
    } });
    if (input.signIn) storage.setState({ profileScope: home.scope, profile: AccountProfileSchema.parse({ id: home.scope.accountId, connectedAccountsV4: [{
        ref: account, kind: input.signIn, displayName: 'Work', revisionSemantics: 'revisioned', credentialRevision: `csr_${'a'.repeat(22)}`, status: 'connected',
        authenticationModeId: null, configurationReady: true, configurationRevision: null, providerIdentity: {}, expiresAt: null }] }) });
    if (input.encrypted) await home.addOwnerResource('e2ee', input.encrypted);
    const context = await captureLazyActionAccountContext(home.scope.serverId);
    const changed = vi.fn();
    const useToken = vi.fn();
    const screen = await renderScreen(<MachinePresetCloudRunsSection testID="runs" lifetime={context.accountLifetime} account={account}
        accountName="Work E2B" value={input.value ?? null} accountGone={input.accountGone} onChange={changed} onUseToken={useToken} />);
    const toggle = () => screen.findAllByType(Switch)[0]!.props as { value: boolean; disabled?: boolean; onValueChange: (next: boolean) => void };
    const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
    return { screen, changed, useToken, toggle, settle, listed, dispose: async () => { await screen.unmount(); context.dispose(); } };
}

it.each(['plain', 'e2ee'] as const)('links the connected account for the Home on a %s Account without sending its key', async mode => {
    const view = await open({ mode });
    try {
        await view.settle(() => expect(view.toggle()).toMatchObject({ value: false, disabled: false }));
        expect(view.listed).toEqual([{ purpose: 'cloud_machine_wake', ref: account }]);
        expect(view.changed).not.toHaveBeenCalled();
        expect(view.screen.getTextContent()).toContain('Work E2B');
        await act(async () => view.toggle().onValueChange(true));
        await view.settle(() => expect(view.changed).toHaveBeenCalledTimes(1));
        const created = home!.creations[0]!;
        expect(home!.creations).toHaveLength(1);
        expect(created).toMatchObject({ encryptionMode: 'plain', accountGrants: [], teamGrants: [], groupGrants: [] });
        expect(created.storedContent).toMatchObject({ t: 'plain', v: { v: 3, name: created.displayName, kind: 'token',
            source: { kind: 'qualified-connected-account', ref: account },
            hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } });
        expect(view.changed).toHaveBeenCalledWith({ resourceId: created.resourceId, resourceRevision: 1 });
    } finally { await view.dispose(); }
});

it('reads as off once the saved permission was withdrawn, and turning it off never touches the Saved Secret', async () => {
    const saved = { resourceId: 'link', resourceRevision: 2 };
    const withdrawn = await open({ mode: 'plain', value: saved });
    try {
        await withdrawn.settle(() => expect(withdrawn.toggle()).toMatchObject({ value: false, disabled: false }));
        expect(withdrawn.screen.findByTestId('runs.lost')).not.toBeNull();
    } finally { await withdrawn.dispose(); }
    await home!.dispose();
    const current = await open({ mode: 'plain', value: saved, links: [saved] });
    try {
        await current.settle(() => expect(current.toggle()).toMatchObject({ value: true, disabled: false }));
        await act(async () => current.toggle().onValueChange(false));
        expect(current.changed).toHaveBeenCalledWith(null);
        expect(home!.creations).toHaveLength(0);
        expect(home!.updates).toHaveLength(0);
        expect(home!.deletes).toHaveLength(0);
    } finally { await current.dispose(); }
});

it('is off while its account is no longer connected, though the permission is still listed, and leads to choosing another', async () => {
    const saved = { resourceId: 'link', resourceRevision: 2 };
    const view = await open({ mode: 'plain', value: saved, links: [saved], accountGone: true });
    try {
        await view.settle(() => expect(view.listed).toHaveLength(1));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(view.toggle()).toMatchObject({ value: false, disabled: true });
        expect(view.screen.getTextContent()).toContain(t('machinePresets.accountGone', { provider: 'Work E2B' }));
        expect(view.screen.findByTestId('runs.lost')).toBeNull();
        await view.screen.pressByTestIdAsync('runs.accountGone-action');
        expect(view.useToken).toHaveBeenCalledTimes(1);
        expect(view.changed).not.toHaveBeenCalled();
    } finally { await view.dispose(); }
});

it('says that turning encryption on ended cloud runs, and allows them again only when pressed', async () => {
    const view = await open({ mode: 'e2ee', value: { resourceId: 'link', resourceRevision: 2 }, encrypted: 'link' });
    try {
        await view.settle(() => expect(view.screen.getTextContent()).toContain(t('machinePresets.cloudRunsEndedByEncryption')));
        expect(view.screen.getTextContent()).not.toContain(t('session.startFailure.cause.credential_unavailable'));
        expect(view.toggle().value).toBe(false);
        expect(home!.creations).toHaveLength(0);
        await view.screen.pressByTestIdAsync('runs.lost-action');
        await view.settle(() => expect(view.changed).toHaveBeenCalledTimes(1));
        expect(home!.creations).toHaveLength(1);
        expect(view.changed).toHaveBeenCalledWith({ resourceId: home!.creations[0]!.resourceId, resourceRevision: 1 });
    } finally { await view.dispose(); }
});

it('keeps the ordinary sentence for a permission that is gone for another reason on an encrypted Account', async () => {
    const view = await open({ mode: 'e2ee', value: { resourceId: 'link', resourceRevision: 2 } });
    try {
        await view.settle(() => expect(view.screen.getTextContent()).toContain(t('session.startFailure.cause.credential_unavailable')));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(view.screen.getTextContent()).not.toContain(t('machinePresets.cloudRunsEndedByEncryption'));
        expect(view.screen.findByTestId('runs.lost-action')).toBeNull();
    } finally { await view.dispose(); }
});

it.each([['got a new name or key since', 5], ['is as it was saved', 2]])('shows on, and can be turned off, while the Home still uses a key that %s', async (_, resourceRevision) => {
    const view = await open({ mode: 'plain', value: { resourceId: 'link', resourceRevision: 2 }, links: [{ resourceId: 'link', resourceRevision }] });
    try {
        // The first answer decides: nothing may show before the Home's list was read.
        await view.settle(() => expect(view.listed).toHaveLength(1));
        await view.settle(() => expect(view.toggle()).toMatchObject({ value: true, disabled: false }));
        await new Promise(resolve => setTimeout(resolve, 50));
        await view.settle(() => expect(view.toggle()).toMatchObject({ value: true, disabled: false }));
        expect(view.screen.findByTestId('runs.lost')).toBeNull();
        await act(async () => view.toggle().onValueChange(false));
        expect(view.changed).toHaveBeenCalledWith(null);
    } finally { await view.dispose(); }
});

it('doesn’t take a browser sign-in that only the devices of an encrypted Account can renew, and leads to an API token', async () => {
    const view = await open({ mode: 'e2ee', signIn: 'oauth' });
    try {
        await view.settle(() => expect(view.screen.findByTestId('runs.signInEnds')).not.toBeNull());
        expect(view.screen.getTextContent()).toContain(t('machinePresets.cloudRunsUseToken'));
        expect(view.toggle()).toMatchObject({ value: false, disabled: true });
        await view.screen.pressByTestIdAsync('runs.signInEnds-action');
        expect(view.useToken).toHaveBeenCalledOnce();
    } finally { await view.dispose(); }
    await home!.dispose();
    // One that was allowed before can still be turned off.
    const saved = { resourceId: 'link', resourceRevision: 2 };
    const on = await open({ mode: 'e2ee', signIn: 'oauth', value: saved, links: [saved] });
    try {
        await on.settle(() => expect(on.screen.findByTestId('runs.signInEnds')).not.toBeNull());
        expect(on.toggle()).toMatchObject({ value: true, disabled: false });
    } finally { await on.dispose(); }
});

it.each([['plain', 'oauth'], ['e2ee', 'token']] as const)('offers the switch as before on a %s Account with a %s account', async (mode, signIn) => {
    const view = await open({ mode, signIn });
    try {
        await view.settle(() => expect(view.toggle().disabled).toBe(false));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(view.screen.findByTestId('runs.signInEnds')).toBeNull();
        expect(view.toggle().disabled).toBe(false);
    } finally { await view.dispose(); }
});

it('stays off and says so when the Home refuses the permission', async () => {
    const view = await open({ mode: 'plain', intercept: (path, init) => path === '/v1/account/saved-secrets/resources' && init?.method === 'POST'
        ? Response.json({ error: 'forbidden' }, { status: 403 }) : null });
    try {
        await view.settle(() => expect(view.toggle().disabled).toBe(false));
        await act(async () => view.toggle().onValueChange(true));
        await view.settle(() => expect(view.screen.findByTestId('runs.failed')).not.toBeNull());
        expect(view.toggle().value).toBe(false);
        expect(view.changed).not.toHaveBeenCalled();
    } finally { await view.dispose(); }
});

import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { standardCleanup } from '@/dev/testkit';
import { executeCurrentUiContextAction } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SelectableMenuResults } from '@/components/ui/forms/dropdown/SelectableMenuResults';
import { UsageCoachSettingsGroup } from './UsageCoachSettingsGroup';
import { t } from '@/text';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { listServerProfiles, removeServerProfile } from '@/sync/domains/server/serverProfiles';
import { upsertServerProfileOnly } from '@/sync/domains/server/serverRuntime';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/settings/usage', segments: ['(app)', 'settings', 'usage'],
}).module);
// The native portal is the boundary; the dropdown's selection and close ordering stay real.
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
afterEach(async () => { standardCleanup(); retireActiveServerAccountScopeLifetime(); await home?.dispose(); home = undefined; });

function emptyHomeRoute(request: ServedHomeRequest) {
    return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, {
        method: request.method, headers: request.headers,
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    }) ?? undefined;
}

it('opens Coach model choices through the mounted agent command and closes through the same dropdown control', async () => {
    const serverUrl = 'https://usage-coach-controls.test';
    await upsertServerProfileOnly({ serverUrl, name: 'Build Home' });
    home = await serveActionHomes({ homes: [{ key: 'a', serverUrl, accountId: 'account-a',
        currentAccount: true }], route: emptyHomeRoute });
    const server = home.homes.a!;
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const screen = await renderMountedCurrentUiContext(<UsageCoachSettingsGroup serverId={server.id} testID="coach.preferences" />);
    await act(async () => {
        for (const profile of listServerProfiles()) {
            if (profile.id !== server.profileId) await removeServerProfile(profile.id);
        }
    });
    expect(screen.getTextContent()).toContain('Applies to all Sessions in this Account.');
    await act(async () => {
        await upsertServerProfileOnly({ serverUrl: 'https://other-coach-home.test', name: 'Other Home' });
    });
    expect(screen.getTextContent()).toContain('Applies to all Sessions in this Account on Build Home.');
    const read = await executeCurrentUiContextAction({ actionId: 'ui.current_context.read', input: {}, context: { surface: 'agent' } });
    if (!read.ok) throw new Error(read.errorCode);
    const snapshot = CurrentUiContextSnapshotV1Schema.parse(read.result);
    const command = snapshot.commands.find(row => row.title === t('usage.board.coach.detector_model_misfit'));
    expect(command).toBeDefined();
    await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
        input: { commandId: command!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: true }); });
    expect(screen.findByType(DropdownMenu).props.open).toBe(true);
    await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(false); });
    await vi.waitFor(() => expect(screen.findByType(DropdownMenu).props.open).toBe(false));
});

it('keeps an agent check change subject to the settings Action surface restriction', async () => {
    home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-coach-controls.test', accountId: 'account-a',
        currentAccount: true,
        settings: { actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['agent'] } },
            approvalWaivedSurfaces: { 'settings.set': ['ui', 'agent'] } } } }], route: emptyHomeRoute });
    const server = home.homes.a!;
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    await renderMountedCurrentUiContext(<UsageCoachSettingsGroup serverId={server.id} testID="coach.preferences" />);
    const before = storage.getState().settings.usageCoachPreferencesV1;
    const read = await executeCurrentUiContextAction({ actionId: 'ui.current_context.read', input: {}, context: { surface: 'agent' } });
    if (!read.ok) throw new Error(read.errorCode);
    const command = CurrentUiContextSnapshotV1Schema.parse(read.result).commands.find(row => row.title === t('usage.board.coach.detector_compaction_storms'));
    expect(command).toBeDefined();
    await act(async () => { await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
        input: { commandId: command!.id, input: false }, context: { surface: 'agent' } }); });
    expect(storage.getState().settings.usageCoachPreferencesV1).toEqual(before);
});

it('commits the selected model preference before retiring its mounted menu command', async () => {
    home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-coach-controls.test', accountId: 'account-a',
        currentAccount: true,
        settings: { actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui', 'agent'] } } } }], route: emptyHomeRoute });
    const server = home.homes.a!;
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const screen = await renderMountedCurrentUiContext(<UsageCoachSettingsGroup serverId={server.id} testID="coach.preferences" />);
    await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
    const read = await executeCurrentUiContextAction({ actionId: 'ui.current_context.read', input: {}, context: { surface: 'agent' } });
    if (!read.ok) throw new Error(read.errorCode);
    const command = CurrentUiContextSnapshotV1Schema.parse(read.result).commands.find(row => row.title ===
        `${t('usage.board.coach.detector_model_misfit')}: ${t('usage.board.coach.modelMode_off')}`);
    expect(command).toBeDefined();
    await act(async () => { await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
        input: { commandId: command!.id }, context: { surface: 'agent' } }); });
    expect(storage.getState().settings.usageCoachPreferencesV1.modelSuggestion).toBe('off');
    expect(screen.findByType(DropdownMenu).props.open).toBe(false);
    await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
    const menu = screen.findByType(SelectableMenuResults);
    const choice = menu.props.categories.flatMap((category: { items: readonly { id: string }[] }) => category.items)
        .find((row: { id: string }) => row.id === 'suggest_with_estimates');
    expect(choice).toBeDefined();
    await act(async () => { menu.props.onPressItem(choice); });
    await vi.waitFor(() => expect(storage.getState().settings.usageCoachPreferencesV1.modelSuggestion).toBe('suggest_with_estimates'));
    expect(screen.findByType(DropdownMenu).props.open).toBe(false);
});

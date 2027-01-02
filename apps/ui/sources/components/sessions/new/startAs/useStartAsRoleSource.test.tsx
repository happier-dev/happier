import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { renderHook, renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import { t } from '@/text';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { useRoleCatalogEntryValue, useRoleDisplayName } from '@/components/roles/catalog/useRoleCatalog';
import { NewSessionStartAsContent } from './NewSessionStartAsContent';
import { StartAsDetailsBody } from './StartAsDetails';
import { StartAsPicker } from './StartAsPicker';
import type { StartAsListRow, StartAsSection } from './startAsPickerTypes';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { storage } from '@/sync/domains/state/storageStore';
import * as catalogStore from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibrarySchemasV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const { observeRow } = vi.hoisted(() => ({ observeRow: vi.fn() }));
vi.mock(
  '@/sync/store/settings/promptLibraryCatalogSnapshot',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/sync/store/settings/promptLibraryCatalogSnapshot')
      >();
    return {
      ...actual,
      subscribePromptLibraryCatalogSnapshots: vi.fn(actual.subscribePromptLibraryCatalogSnapshots),
      subscribePromptLibraryCatalogRow: vi.fn<typeof actual.subscribePromptLibraryCatalogRow>(
        (scope, key, listener) => actual.subscribePromptLibraryCatalogRow(scope, key, () => {
          observeRow(scope, key);
          listener();
        }),
      ),
    };
  },
);

installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

describe('useStartAsRoleSource', () => {
  it('offers only Session Roles after retrying the chosen Home while another Home stays focused', async () => {
    await loadSyncSingletonForTests();
    const bridge = await loadVitestModuleForNodeRequire(
      new URL('../../../../sync/ops/actions/defaultActionExecutor.ts', import.meta.url),
      () => import('@/sync/ops/actions/defaultActionExecutor'),
    );
    onTestFinished(bridge.dispose);
    const initial = storage.getState();
    onTestFinished(async () => {
      await homes.reset();
      storage.setState(initial, true);
      catalogStore.resetPromptLibraryCatalogSnapshotsForTests();
    });
    const homeA = await homes.addHome({ name: 'Focused Home', serverUrl: 'https://role-picker-a.test', accountId: 'alice' });
    const homeB = await homes.addHome({ name: 'Target Home', serverUrl: 'https://role-picker-b.test', accountId: 'bob', active: false });
    const roleA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const roleB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const backgroundRole = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    for (const [home, id, name, template] of [
      [homeA, roleA, 'Focused Reviewer', BUILT_IN_ROLES_V1.builder],
      [homeB, roleB, 'Target Reviewer', { ...BUILT_IN_ROLES_V1.builder, instructions: BUILT_IN_ROLES_V1.orchestrator.instructions, workspaceWrites: 'ask' }],
      [homeB, backgroundRole, 'Background Reviewer', BUILT_IN_ROLES_V1.reviewer],
    ] as const) {
      const role = { ...template, name };
      expect((await homes.artifacts(home).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
        id, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ kind: 'role.v1', title: name }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(role) }),
      }) }))?.ok).toBe(true);
    }
    const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer({ token: homes.findByServerUrl('https://role-picker-a.test')!.token! });
    onTestFinished(disconnectActiveServerConnection);
    const overridePath = `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`;
    const promptLibrary = createPromptLibraryCatalogBoundary();
    homes.answer(homeB, PROMPT_LIBRARY_ROWS_ROUTE_V1, { select: async () => {
      const response = await promptLibrary.handle(PROMPT_LIBRARY_ROWS_ROUTE_V1);
      return { status: response!.status, body: await response!.json() };
    } });
    homes.answer(homeB, '/v2/account/settings/history', { body: { snapshots: [] } });
    homes.answer(homeB, overridePath, { status: 503 });
    const resolution = await resolveServerCredentialAccountScope(homeB);
    if (resolution.kind !== 'bound') throw new Error('Expected the target Home Account');
    const accountLifetime = captureServerCredentialAccountScopeLifetime(resolution);
    const onChange = vi.fn();
    const roleSelection = { value: roleB, onChange, accountLifetime };
    const requestClose = () => {};
    const profilesListProps = { customProfiles: [], favoriteProfileIds: [],
      onFavoriteProfileIdsChange: () => {}, selectedProfileId: null, machineId: 'target-machine' };
    const composer = (machineName: string) => <NewSessionStartAsContent maxHeight={640} requestClose={requestClose}
      serverId={homeB} machineName={machineName} roleSelection={roleSelection} profilesListProps={profilesListProps} />;
    const screen = await renderScreen(composer('Target Machine'));
    onTestFinished(screen.unmount);
    const roleSource = () => (screen.findAllByType(StartAsPicker)[0]?.props.sections as StartAsSection[])
      .find(section => section.id === 'roles')?.source;
    await vi.waitFor(() => expect(homes.requestsFor(overridePath).some(request => request.serverId === homeB)).toBe(true));
    await vi.waitFor(() => expect(roleSource()?.status).toBe('failed'));
    homes.answer(homeB, overridePath, { body: { status: 'present', revision: 1,
      content: { t: 'plain', v: emptyPromptLibraryRecordV1('role-overrides') } } });
    await act(async () => {
      const source = roleSource();
      if (source?.status === 'failed') source.retry();
    });
    await vi.waitFor(() => expect(roleSource()).toMatchObject({ status: 'ready',
      rows: expect.arrayContaining([expect.objectContaining({ id: roleB, title: 'Target Reviewer' })]) }));
    expect(roleSource()?.rows?.some(row => row.id === roleA)).toBe(false);
    const asking = roleSource()?.rows?.find(row => row.id === roleB);
    const askingDetails = await renderScreen(<StartAsDetailsBody row={asking!} composerFacts={[]} />);
    onTestFinished(askingDetails.unmount);
    expect(askingDetails.getTextContent()).toContain(t('roles.settings.changeFilesTitle'));
    expect(askingDetails.getTextContent()).toContain('After asking');
    expect(roleSource()?.rows?.map(row => row.id)).not.toContain('reviewer');
    expect(roleSource()?.rows?.map(row => row.id)).not.toContain(backgroundRole);
    await screen.pressByTestIdAsync(`start-as-row:role:${roleB}`);
    expect(onChange).toHaveBeenCalledWith(roleB);
    const before = screen.findAllByType(StartAsPicker)[0]!.props;
    await screen.update(composer('Renamed Machine'));
    const after = screen.findAllByType(StartAsPicker)[0]!.props;
    expect(after.composerFacts).toContainEqual(expect.objectContaining({ id: 'machine', value: 'Renamed Machine' }));
    expect({
      sectionsRebuilt: Number(before.sections !== after.sections),
      handlersRebuilt: Number(before.onChoose !== after.onChoose) + Number(before.onEditAll !== after.onEditAll),
    }).toEqual({ sectionsRebuilt: 0, handlersRebuilt: 0 });
    await screen.pressByTestIdAsync(`start-as-row:role:${roleB}`);
    expect(onChange).toHaveBeenCalledTimes(2);
    const { useStartAsRoleSource } = await import('./useStartAsRoleSource');
    const background = await renderHook(() => useStartAsRoleSource(homeB, { runsAs: 'background_run', accountLifetime }));
    onTestFinished(background.unmount);
    expect(background.getCurrent()).toMatchObject({ status: 'ready', rows: expect.arrayContaining([
      expect.objectContaining({ id: 'reviewer' }),
      expect.objectContaining({ id: backgroundRole }),
    ]) });
    // A Role's details say what it is told, and that it only reads, instead of the composer's permission.
    const readDetails = async (row: StartAsListRow | undefined) => {
      if (!row) throw new Error('Expected Start as row');
      const details = await renderScreen(<StartAsDetailsBody row={row}
        composerFacts={[{ id: 'permission', label: t('newSession.startAs.permission'), value: 'Composer permission' }]} />);
      const text = details.getTextContent();
      await details.unmount();
      return text;
    };
    const readsOnly = await readDetails(background.getCurrent().rows?.find(row => row.id === 'reviewer'));
    expect(readsOnly).toContain(getPermissionModeLabel('read-only'));
    expect(readsOnly).not.toContain('Composer permission');
    expect(readsOnly).toContain(readRoleInlineInstructionsV1(BUILT_IN_ROLES_V1.reviewer.instructions).trim());
    const writes = await readDetails(roleSource()?.rows?.find(row => row.id === roleB));
    expect(writes).toContain('Composer permission');
    expect(writes).toContain(t('roles.settings.instructionsTitle'));
    const selection = await renderHook(() => ({
      label: useRoleDisplayName(roleB, undefined, homeB, accountLifetime),
      launchRole: useRoleCatalogEntryValue(roleB, homeB, true, accountLifetime)?.role,
    }));
    expect(selection.getCurrent()).toMatchObject({ label: 'Target Reviewer', launchRole: { name: 'Target Reviewer' } });
    expect(getActiveServerAccountScope()?.serverId).toBe(homeA);
    await selection.unmount();
  });
  it('observes only the active Home’s Role overrides for entries and status', async () => {
    const initial = storage.getState();
    onTestFinished(() => {
      catalogStore.resetPromptLibraryCatalogSnapshotsForTests();
      storage.setState(initial, true);
    });
    const roleRow = emptyPromptLibraryRecordV1('role-overrides');
    const connection = await restoreServerAccountForTest({
      serverUrl: 'https://start-as-role-source.example.test', accountId: 'alice',
      request: async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {} } });
        if (path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`) {
          return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: roleRow } });
        }
        return new Response(null, { status: 404 });
      },
    });
    onTestFinished(connection.dispose);
    const scope = { serverId: connection.home.id, accountId: 'alice' };
    storage.getState().activateProfileScope(scope);
    const { useStartAsRoleSource } = await import('./useStartAsRoleSource');
    vi.mocked(catalogStore.subscribePromptLibraryCatalogSnapshots).mockClear();
    vi.mocked(catalogStore.subscribePromptLibraryCatalogRow).mockClear();
    const hook = await renderHook(() => useStartAsRoleSource(scope.serverId));
    try {
      await vi.waitFor(() => expect(catalogStore.getPromptLibraryCatalogValue(scope, 'role-overrides').revision).toBe(1));
      expect(catalogStore.subscribePromptLibraryCatalogSnapshots).not.toHaveBeenCalled();
      const subscribed = vi.mocked(catalogStore.subscribePromptLibraryCatalogRow).mock.calls.map(([home, key]) => [home, key]);
      expect(subscribed).toContainEqual([scope, 'role-overrides']);
      expect(subscribed).toEqual(subscribed.map(() => [scope, 'role-overrides']));

      observeRow.mockClear();
      await act(async () => {
        catalogStore.applyPromptLibraryCatalogAcknowledgedRecord(scope, emptyPromptLibraryRecordV1('skill-rules'), 2, true);
        catalogStore.applyPromptLibraryCatalogAcknowledgedRecord({ ...scope, accountId: 'other' }, roleRow, 2, true);
      });
      expect(observeRow).not.toHaveBeenCalled();

      await act(async () => {
        catalogStore.applyPromptLibraryCatalogAcknowledgedRecord(scope, roleRow, 2, true);
      });
      expect(observeRow.mock.calls).toEqual(subscribed);
    } finally {
      await hook.unmount();
    }
  });
});

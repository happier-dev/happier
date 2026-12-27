import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateOrUpdateSessionOrganizationFolderRequestSchema } from '@happier-dev/protocol/sessions/organization/mutations';
import type { SessionOrganizationFolder } from '@happier-dev/protocol/sessions/organization/folders';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createSessionListOrganizationSnapshotRequest } from '@/sync/engine/sessions/sessionListOrganizationSnapshotRequest';
import { fetchAndApplySessionOrganizationSnapshot } from '@/sync/ops/sessionOrganization/fetchSessionOrganizationSnapshot';
import { t } from '@/text';

const modal = vi.hoisted(() => ({
  prompt: vi.fn(),
  confirm: vi.fn(),
  alert: vi.fn(),
}));
// The dialog presentation is the platform boundary; what each answer writes stays real.
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({
    spies: { prompt: modal.prompt, confirm: modal.confirm, alert: modal.alert },
  }).module;
});
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
afterEach(async () => {
  standardCleanup();
  modal.prompt.mockReset();
  modal.confirm.mockReset();
  modal.alert.mockReset();
  retireActiveServerAccountScopeLifetime();
  await home?.dispose();
  home = undefined;
});

describe('Settings section organizer', () => {
  it('creates, renames, reorders and removes sections through the section Actions on the selected Home', async () => {
    const folder = (folderId: string, name: string, sortKey: string, parentFolderId: string | null, project = false): SessionOrganizationFolder => ({
      folderId, folderKey: folderId, parentFolderId, parentFolderKey: parentFolderId, sortKey,
      display: { t: 'plain', v: { name, ...(project ? { workspace: { t: 'workspaceRef', serverId: 'home-a', workspaceRefId: 'project-a' } } : {}) } },
      archivedAt: null, createdAt: 1, updatedAt: 1,
    });
    let folders: SessionOrganizationFolder[] = [
      folder('existing-section', 'Existing', 'a0', null),
      folder('existing-child', 'Nested', 'a0', 'existing-section'),
      folder('existing-project-folder', 'Project folder', 'a0', null, true),
    ];
    const writes: string[] = [];
    let refuseNextFolderWrite = false;
    home = await serveActionHomes({
      homes: [
        {
          key: 'a',
          serverUrl: 'https://section-organizer.test',
          accountId: 'account-a',
        },
      ],
      route: (request) => {
        if (request.path === '/v1/kv/bulk')
          return Response.json({ values: [] });
        if (
          request.method === 'GET' &&
          request.path === '/v2/session-organization'
        )
          return Response.json({
            snapshot: {
              schemaVersion: 1,
              version: 1,
              pins: [],
              tags: [],
              tagAssignments: [],
              orderEntries: [],
              labels: [],
              folders,
              folderAssignments: request.url.searchParams.get('includeAllFolderAssignments') === 'true'
                ? [
                    { sessionId: 'off-page-first', folderId: 'existing-section' },
                    { sessionId: 'off-page-second', folderId: 'existing-section' },
                    { sessionId: 'off-page-third', folderId: 'existing-section' },
                    { sessionId: 'filed-in-child', folderId: 'existing-child' },
                  ]
                : [],
            },
          });
        if (
          request.method === 'POST' &&
          request.path === '/v2/session-organization/folders'
        ) {
          const input =
            CreateOrUpdateSessionOrganizationFolderRequestSchema.parse(
              request.body,
            );
          if (refuseNextFolderWrite) {
            refuseNextFolderWrite = false;
            return Response.json({ error: 'unavailable' }, { status: 503 });
          }
          const previous = folders.find(
            (folder) => folder.folderId === input.folderId,
          );
          const folder: SessionOrganizationFolder = {
            ...input,
            folderId: input.folderId!,
            folderKey: input.folderKey ?? input.folderId!,
            parentFolderId: input.parentFolderId ?? null,
            parentFolderKey: input.parentFolderKey ?? null,
            sortKey: input.sortKey ?? null,
            display: input.display ?? null,
            archivedAt: null,
            createdAt: previous?.createdAt ?? 1,
            updatedAt: 2,
          };
          writes.push(previous ? 'update' : 'create');
          folders = [
            ...folders.filter(
              (current) => current.folderId !== folder.folderId,
            ),
            folder,
          ];
          return Response.json({ folder });
        }
        if (
          request.method === 'DELETE' &&
          request.path.startsWith('/v2/session-organization/folders/')
        ) {
          const folderId = decodeURIComponent(request.path.split('/').at(-1)!);
          writes.push(`delete:${folderId}`);
          folders = folders.filter((folder) => folder.folderId !== folderId);
          return Response.json({
            deletedFolderIds: [folderId],
            assignmentTargetFolderId: null,
            affectedAssignmentCount: 0,
          });
        }
        return undefined;
      },
    });
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({
      serverId: server.id,
      serverUrl: server.serverUrl,
      generation: 0,
    });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const credentials = (await TokenStorage.getCredentialsForServerUrl(
      server.serverUrl,
    ))!;
    const { useSessionSectionsOrganizer } =
      await import('./useSessionSectionsOrganizer');
    let organizer: ReturnType<typeof useSessionSectionsOrganizer> | null = null;
    function Probe() {
      organizer = useSessionSectionsOrganizer();
      return null;
    }
    // Reopening Settings can mount with a complete filing census already loaded from Home.
    await act(async () => {
      await fetchAndApplySessionOrganizationSnapshot({
        credentials, serverId: server.id, serverUrl: server.serverUrl,
        request: createSessionListOrganizationSnapshotRequest(),
      });
    });
    await expect(renderScreen(
      <InjectedAuthProvider credentials={credentials}>
        <Probe />
      </InjectedAuthProvider>,
    )).resolves.toBeDefined();
    const titles = () => organizer!.sections.map((section) => section.title);
    expect(organizer!.sections).toMatchObject([
      { sectionId: 'existing-section', title: 'Existing', memberCount: 4 },
    ]);

    modal.prompt.mockImplementationOnce(async (_title, _message, options) => {
      await options.beforeConfirm('Launch');
      return 'Launch';
    });
    await act(async () => {
      await organizer!.create();
    });
    modal.prompt.mockImplementationOnce(async (_title, _message, options) => {
      await options.beforeConfirm('  Backlog ');
      return '  Backlog ';
    });
    await act(async () => {
      await organizer!.create();
    });
    await waitForHomeGovernance(() =>
      expect(titles()).toEqual(['Existing', 'Launch', 'Backlog']),
    );

    const launch = organizer!.sections[1]!.sectionId;
    const backlog = organizer!.sections[2]!.sectionId;
    // An unchanged or empty name writes nothing.
    modal.prompt.mockResolvedValueOnce('Launch');
    await act(async () => {
      await organizer!.rename(launch);
    });
    refuseNextFolderWrite = true;
    let refusal: string | undefined;
    let retainedAfterRefusal: string[] | undefined;
    modal.prompt.mockImplementationOnce(async (_title, _message, options) => {
      try {
        await options.beforeConfirm?.('Release');
      } catch (error) {
        refusal = options.describeFailure?.(error);
        retainedAfterRefusal = titles();
        await options.beforeConfirm('Release');
      }
      return 'Release';
    });
    await act(async () => {
      await organizer!.rename(launch);
    });
    expect(refusal).toBe(t('errors.serverError'));
    expect(retainedAfterRefusal).toEqual(['Existing', 'Launch', 'Backlog']);
    expect(modal.alert).not.toHaveBeenCalled();
    refuseNextFolderWrite = true;
    await act(async () => { await organizer!.changeIcon(launch, 'star'); });
    expect(modal.alert).toHaveBeenCalledWith(t('common.error'), t('errors.serverError'));
    await waitForHomeGovernance(() =>
      expect(titles()).toEqual(['Existing', 'Release', 'Backlog']),
    );

    // The grip, its keyboard path and the move chooser all submit this one reorder Action.
    const admission = organizer!.reorder.resolve(backlog, {
      anchorId: launch,
      placement: 'before',
    });
    expect(admission).toMatchObject({
      status: 'allowed',
      effect: {
        actionId: 'session.folders.reorder',
        input: { folderId: backlog, beforeFolderId: launch },
      },
    });
    expect(
      organizer!.reorder.resolve(launch, {
        anchorId: backlog,
        placement: 'before',
      }),
    ).toMatchObject({ status: 'refused' });
    if (admission.status !== 'allowed')
      throw new Error('Expected an allowed reorder');
    let outcome: unknown;
    await act(async () => {
      outcome = await organizer!.reorder.execute(admission.effect);
    });
    expect(outcome).toEqual({ status: 'applied' });
    await waitForHomeGovernance(() =>
      expect(titles()).toEqual(['Existing', 'Backlog', 'Release']),
    );

    // Delete previews only direct Sessions, while the named child moves up with its own Session still inside.
    modal.confirm.mockResolvedValueOnce(false);
    await act(async () => {
      await organizer!.remove('existing-section');
    });
    expect(modal.confirm.mock.lastCall?.[1]).toContain('Nested');
    expect(modal.confirm.mock.lastCall?.[1]).toContain('3 Sessions');

    // Remove asks once; declining writes nothing.
    modal.confirm.mockResolvedValueOnce(false);
    await act(async () => {
      await organizer!.remove(launch);
    });
    modal.confirm.mockImplementationOnce(async (_title, _message, options) => {
      await options.beforeConfirm();
      return true;
    });
    await act(async () => {
      await organizer!.remove(launch);
    });
    expect(modal.confirm).toHaveBeenCalledTimes(3);
    await waitForHomeGovernance(() => expect(titles()).toEqual(['Existing', 'Backlog']));
    expect(writes.filter((write) => write !== 'update')).toEqual([
      'create',
      'create',
      `delete:${launch}`,
    ]);
    expect(modal.alert).toHaveBeenCalledTimes(1);
  });
});

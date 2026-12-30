import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import {
  PROJECT_ACCOUNT_ROWS_ROUTE_V1,
  ProjectAccountRowMutationRequestV1Schema,
  ProjectAccountRowReadRequestV1Schema,
  type ProjectAccountRowV1,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { ProjectSessionDefaultsV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { t } from '@/text';

// Native presentation SDKs and sockets are the boundaries; the defaults editor, profile catalog, Artifact grant
// review and Action executor stay real over the Home's HTTP routes.
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('socket.io-client', async (original) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(original),
);
installDisconnectedServerSocketBoundary();
const { ModalProvider } = await import('@/modal');
const { TeamMemberDefaultsSection } =
  await import('./TeamMemberDefaultsSection');
const { ProjectSessionDefaultsBody } = await import('@/components/projects/sessionDefaults/ProjectSessionDefaultsBody');
const { storage } = await import('@/sync/domains/state/storage');
const originalState = storage.getState();

let account:
  | Awaited<ReturnType<typeof createSecretSettingsTestHarness>>
  | undefined;
let disposeLoader: (() => void) | undefined;
let restoreWeb: (() => void) | undefined;
afterEach(async () => {
  restoreWeb?.();
  restoreWeb = undefined;
  disposeLoader?.();
  await account?.dispose();
  account = undefined;
  standardCleanup();
  storage.setState(originalState, true);
});

function profileArtifact(
  profile: Pick<ApprovalProfileV1, 'id' | 'name'>,
  ownerAccountId: string,
) {
  const header = {
    kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    name: profile.name,
    title: profile.name,
  };
  return createPlainArtifactHttpFixture(
    {
      id: profile.id,
      isDecrypted: true,
      title: profile.name,
      header,
      rawHeader: header,
      body: JSON.stringify({
        kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
        profile: { name: profile.name },
      }),
      headerVersion: 1,
      bodyVersion: 1,
      seq: 1,
      createdAt: 1,
      updatedAt: 1,
    },
    ownerAccountId,
  );
}

describe('Approval profile default in the project defaults editor', () => {
  it('picks a profile, offers the share to the project Team, sets None and clears back to the inherited default', async () => {
    const team = { id: 'team-payments', name: 'Payments' };
    const release = { id: 'artifact-release', name: 'Release week' };
    const reviewed = { id: 'artifact-reviewed', name: 'Reviewed writes' };
    account = await createSecretSettingsTestHarness({ mode: 'plain' });
    account.artifacts.replaceStoredRow(
      profileArtifact(release, account.scope.accountId),
    );
    account.artifacts.replaceStoredRow(
      profileArtifact(reviewed, account.scope.accountId),
    );
    disposeLoader = await installRealActionExecutorModuleLoader();
    // The picker's menu is a web popover that measures its window.
    restoreWeb = withPopoverWebGlobals();
    const writes: (ProjectSessionDefaultsV1 | null)[] = [];
    const save = async (next: ProjectSessionDefaultsV1 | null) => {
      writes.push(next);
    };
    // The Team's own default is Reviewed writes, so clearing the project field restores it.
    const context = {
      primaryTeamId: team.id,
      teamDefaults: { team: { approvalProfileId: reviewed.id }, groups: {} },
    };
    const element = (defaults: ProjectSessionDefaultsV1) => (
      <ModalProvider>
        <TeamMemberDefaultsSection
          testID="defaults"
          serverId={account!.scope.serverId}
          teamId={team.id}
          defaults={defaults}
          save={save}
          scope="project"
          context={context}
          teamName={team.name}
          projectName="payments/web"
          editable
          busy={false}
        />
      </ModalProvider>
    );
    const screen = await renderScreen(element({}));
    const menu = () =>
      screen.findAll(
        (node) =>
          node.props.testID === 'defaults-approvalProfile' &&
          typeof node.props.onSelect === 'function',
      )[0];
    const pick = async (id: string) => {
      await act(async () => {
        menu()!.props.onOpenChange(true);
      });
      await vi.waitFor(() =>
        expect(
          menu()!.props.items.map((item: { id: string }) => item.id),
        ).toContain(release.id),
      );
      await act(async () => {
        menu()!.props.onSelect(id);
      });
    };
    try {
      // Nothing set on the project: the field shows the Team's profile it falls back to, by name.
      await vi.waitFor(() =>
        expect(screen.getTextContent()).toContain(reviewed.name),
      );
      expect(screen.getTextContent()).toContain(
        t('teams.settings.memberDefaults.approvalProfileProject'),
      );

      // A profile the Team can't see yet is offered for sharing in the same step; nothing saves until they choose.
      await pick(release.id);
      await vi.waitFor(() =>
        expect(
          screen.findAll(
            (node) => node.props.testID === 'defaults-approvalProfile-share',
          ).length,
        ).toBeGreaterThan(0),
      );
      expect(writes).toEqual([]);
      expect(screen.getTextContent()).not.toContain(team.id);
      await screen.pressByTestIdAsync('defaults-approvalProfile-share.share');
      await vi.waitFor(() =>
        expect(writes).toEqual([{ approvalProfileId: release.id }]),
      );
      expect(account.artifacts.readGrants(release.id)).toEqual([
        expect.objectContaining({
          principal: { kind: 'team', teamId: team.id },
          accessLevel: 'view',
        }),
      ]);

      // Once the Team sees it, picking it again saves at once with no share offer.
      await screen.update(element({ approvalProfileId: reviewed.id }));
      await pick(release.id);
      await vi.waitFor(() =>
        expect(writes.at(-1)).toEqual({ approvalProfileId: release.id }),
      );
      expect(
        screen.findAll(
          (node) => node.props.testID === 'defaults-approvalProfile-share',
        ),
      ).toHaveLength(0);

      // None is an explicit choice, distinct from clearing back to what the Team sets.
      await screen.update(element({ approvalProfileId: release.id }));
      await pick('none');
      await vi.waitFor(() =>
        expect(writes.at(-1)).toEqual({ approvalProfileId: null }),
      );
      await screen.update(element({ approvalProfileId: null }));
      await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain(t('teams.settings.memberDefaults.approvalProfileNone'));
      });
      await pick('inherit');
      await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain(t('teams.settings.memberDefaults.approvalProfileNotSet'));
        expect(writes.at(-1)).toBeNull();
      });
      expect(account.artifacts.readGrants(reviewed.id)).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('offers a personal Source’s shared default to exactly the people that Source is shared with', async () => {
    const release = { id: 'artifact-release', name: 'Release week' };
    const accountId = 'account-a';
    const audience = [{ kind: 'team', teamId: 'team-payments' }, { kind: 'group', teamId: 'team-design', groupId: 'group-web' }]
      .map((principal) => ({ principal, level: 'view' }));
    const source = { id: 'source-web', revision: 3, name: 'Web',
      owner: { kind: 'account', accountId }, audience, createdByAccountId: accountId };
    let sessionDefaults = { revision: 3, defaults: {} };
    const writes: unknown[] = [];
    account = await createSecretSettingsTestHarness({ accountId, handleRequest: async (path, init) => {
      const answer = () => Response.json({ ok: true, source, canManage: true, canManageSessionDefaults: true, sessionDefaults });
      if (path === PROJECT_ACCOUNT_ROWS_ROUTE_V1 + '/read') return Response.json({ status: 'absent' });
      if (path === '/v1/projects/sources/source-web' && init?.method === 'PATCH') {
        const { patch } = JSON.parse(String(init.body));
        writes.push(patch.sessionDefaults.defaults);
        sessionDefaults = { revision: 4, defaults: patch.sessionDefaults.defaults };
        return answer();
      }
      if (path.startsWith('/v1/projects/sources/source-web?')) return answer();
      if (path === '/v1/home/governance/get') return Response.json({ homeDefaults: null });
      return null;
    } });
    account.artifacts.replaceStoredRow(profileArtifact(release, accountId));
    disposeLoader = await installRealActionExecutorModuleLoader();
    restoreWeb = withPopoverWebGlobals();
    const screen = await renderScreen(
      <ModalProvider>
        <ProjectSessionDefaultsBody workspaceRef={{ id: 'checkout', projectKey: 'web',
          serverId: account.scope.serverId, machineId: 'computer', rootPath: '/work/web', createdAtMs: 1,
          source: { sourceId: source.id, revision: source.revision } }} />
      </ModalProvider>,
    );
    const profileId = 'project-session-defaults.editor-approvalProfile';
    const menu = () => screen.findAll((node) =>
      node.props.testID === profileId && typeof node.props.onSelect === 'function')[0];
    try {
      await screen.pressByTestIdAsync('project-session-defaults.scope:project');
      await vi.waitFor(() => expect(menu()).toBeDefined());
      await act(async () => menu()!.props.onOpenChange(true));
      await vi.waitFor(() =>
        expect(menu()?.props.items.map((item: { id: string }) => item.id)).toContain(release.id),
      );
      await act(async () => menu()!.props.onSelect(release.id));

      await vi.waitFor(() => expect(writes.length > 0 || screen.findByTestId(`${profileId}-share.share`) !== null).toBe(true));
      expect(writes).toEqual([]);
      await screen.pressByTestIdAsync(`${profileId}-share.share`);
      await vi.waitFor(() => expect(writes).toEqual([{ approvalProfileId: release.id }]));
      expect(account.artifacts.readGrants(release.id).map(({ principal }) => principal))
        .toEqual(audience.map(({ principal }) => principal));
    } finally {
      await screen.unmount();
    }
  });

  it('discards a shared profile offer on For me and saves a fresh pick only there', async () => {
    const team = teamSummaryFixture();
    const release = { id: 'artifact-release', name: 'Release week' };
    const reviewed = { id: 'artifact-reviewed', name: 'Reviewed writes' };
    const accountId = 'account-a';
    const source = { id: 'source-web', revision: 3, name: 'Web',
      owner: { kind: 'team', teamId: team.id }, audience: [], createdByAccountId: accountId };
    let personal: ProjectAccountRowV1 | undefined;
    let sharedWrites = 0;
    account = await createSecretSettingsTestHarness({ accountId, handleRequest: async (path, init) => {
      if (path === PROJECT_ACCOUNT_ROWS_ROUTE_V1 + '/read') {
        const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
        return Response.json(personal && key.kind === 'project-session-defaults' && key.projectKey === 'web'
          ? { status: 'present', row: personal } : { status: 'absent' });
      }
      if (path === PROJECT_ACCOUNT_ROWS_ROUTE_V1 + '/mutate') {
        const { mutations } = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
        const [mutation] = mutations;
        if (mutations.length !== 1 || mutation?.key.kind !== 'project-session-defaults' || mutation.key.projectKey !== 'web') {
          throw new Error('Expected the personal Project defaults write');
        }
        personal = { key: mutation.key, content: mutation.content, revision: 1 };
        return Response.json({ status: 'updated', rows: [personal], cursor: 1 });
      }
      if (path === '/v1/projects/sources/source-web' && init?.method === 'PATCH') {
        sharedWrites++;
      }
      if (path.startsWith('/v1/projects/sources/source-web?')) {
        return Response.json({ ok: true, source, canManage: true, canManageSessionDefaults: true,
          sessionDefaults: { revision: 3, defaults: {} } });
      }
      if (path === '/v1/teams/get') return Response.json(team);
      return null;
    } });
    for (const profile of [release, reviewed]) {
      account.artifacts.replaceStoredRow(profileArtifact(profile, accountId));
    }
    disposeLoader = await installRealActionExecutorModuleLoader();
    restoreWeb = withPopoverWebGlobals();

    const screen = await renderScreen(
      <ModalProvider>
        <ProjectSessionDefaultsBody workspaceRef={{ id: 'checkout', projectKey: 'web',
          serverId: account.scope.serverId, machineId: 'computer', rootPath: '/work/web', createdAtMs: 1,
          source: { sourceId: source.id, revision: source.revision } }} />
      </ModalProvider>,
    );
    const profileId = 'project-session-defaults.editor-approvalProfile';
    const shareId = profileId + '-share.share';
    const menu = () => screen.findAll((node) =>
      node.props.testID === profileId && typeof node.props.onSelect === 'function')[0];
    const pick = async (id: string) => {
      await vi.waitFor(() => expect(menu()).toBeDefined());
      await act(async () => menu()!.props.onOpenChange(true));
      await vi.waitFor(() =>
        expect(menu()?.props.items.map((item: { id: string }) => item.id)).toContain(id),
      );
      await act(async () => menu()!.props.onSelect(id));
    };
    try {
      await screen.pressByTestIdAsync('project-session-defaults.scope:project');
      await pick(release.id);
      await vi.waitFor(() => expect(screen.findByTestId(shareId)).not.toBeNull());

      await screen.pressByTestIdAsync('project-session-defaults.scope:me');
      expect(screen.findByTestId(shareId) !== null).toBe(false);
      expect(personal).toBeUndefined();
      expect(sharedWrites).toBe(0);
      expect(account.artifacts.readGrants(release.id)).toEqual([]);

      await pick(reviewed.id);
      await vi.waitFor(() => expect(personal?.content).toMatchObject({
        t: 'plain', v: { value: { approvalProfileId: reviewed.id } },
      }));
      await screen.pressByTestIdAsync('project-session-defaults.scope:project');
      expect(screen.getTextContent()).not.toContain(reviewed.name);
      expect(sharedWrites).toBe(0);
    } finally {
      await screen.unmount();
    }
  });
});

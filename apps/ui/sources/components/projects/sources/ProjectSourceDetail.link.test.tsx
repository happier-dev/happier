import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { renderAccountScreen as renderScreen } from '@/dev/testkit/render/renderAccountScreen';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createNightlyBackupsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/backupExamples';
import { TeamsPageV1Schema } from '@happier-dev/protocol/teams';
import { ProjectSourcesReadOutputV1Schema, ProjectSourcesUpdateInputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const routerMock = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => routerMock.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
    }).module,
);

// Only the Home's HTTP boundary is answered; the Source page, its Automations section and the Link sheet run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { ModalProvider } = await import('@/modal');
const { withPopoverWebGlobals } =
  await import('@/dev/testkit/harness/popoverHarness');
const { ProjectSourceDetail } = await import('./ProjectSourceDetail');
const { createProjectSourcesController } =
  await import('./projectSourcesController');
const { createFrontDoorActionExecute } =
  await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');

afterEach(async () => {
  const { Modal } = await import('@/modal');
  Modal.hideAll();
  await standardCleanup();
  await homes.reset();
});

function SourceDetailHost(
  props: Readonly<{
    controller: ReturnType<typeof createProjectSourcesController>;
    accountId: string;
  }>,
) {
  const state = React.useSyncExternalStore(
    props.controller.subscribe,
    props.controller.getSnapshot,
  );
  return (
    <ProjectSourceDetail
      state={state}
      controller={props.controller}
      accountId={props.accountId}
      homeName="Home"
      teamName={(id) => id === 'payments' ? 'Payments' : id === 'release' ? 'Release' : null}
      creating={false}
      onCreated={() => {}}
      onDiscardCreate={() => {}}
      onOpen={() => {}}
      onOpenCheckout={() => {}}
      onDeleted={() => {}}
    />
  );
}

describe('Project Source detail › Automations › Link a saved Workflow', () => {
  it('reviews the Source audience for a saved Workflow instead of ending in source_unavailable', () =>
    withPopoverWebGlobals(async () => {
      const workflowId = '7ebe2403-2fdc-4c60-acc5-ae43cd15da21';
      const sourceId = 'source-link-1';
      const serverId = await homes.addHome({
        name: 'Source link',
        serverUrl: 'https://source-link.test',
        serverIdentityId: 'srv_source_link',
        accountId: 'account-owner',
        currentAccount: true,
      });
      const account = await captureLazyActionAccountContext(serverId);
      homes.answer(serverId, 'POST /v3/automations/query', {
        body: {
          automations: [],
          attached: [],
          nextCursor: null,
          skippedNotSharedCount: 0,
        },
      });
      homes.answer(serverId, `GET /v1/projects/sources/${sourceId}`, {
        body: ProjectSourcesReadOutputV1Schema.parse({
          ok: true,
          canManage: true,
          source: {
            id: sourceId,
            name: 'Shop',
            revision: 1,
            createdByAccountId: account.accountId,
            owner: { kind: 'account', accountId: account.accountId },
            audience: [],
          },
        }),
      });
      await account.createArtifactDocument({
        artifactId: workflowId,
        header: {
          kind: 'workflow-definition.v1',
          definitionId: workflowId,
          revision: { headerVersion: 1, bodyVersion: 1 },
          metadata: { title: 'Saved review' },
        },
        body: JSON.stringify({
          kind: 'workflow-definition.v1',
          definition: createNightlyBackupsWorkflowV1(),
        }),
      });
      const reviewedAudiences: unknown[] = [];
      homes.answer(serverId, `GET /v1/artifacts/${workflowId}/access/grants`, {
        select: (_body, request) => {
          const requested = new URL(request.url).searchParams.get(
            'requestedAudience',
          );
          reviewedAudiences.push(
            requested === null ? null : JSON.parse(requested),
          );
          return {
            body: {
              artifactId: workflowId,
              ownerAccountId: account.accountId,
              access: 'owner',
              grants: [],
              missingAudience: [],
            },
          };
        },
      });

      const controller = createProjectSourcesController(
        { serverId, accountId: account.accountId },
        createFrontDoorActionExecute(),
      );
      await controller.select(sourceId);
      const { SelectionList } = await import('@/components/ui/selectionList');
      const { ValueFieldSelect } =
        await import('@/components/ui/forms/ValueFieldSelect');
      const screen = await renderScreen(
        <ModalProvider>
          <SourceDetailHost
            controller={controller}
            accountId={account.accountId}
          />
        </ModalProvider>,
      );
      try {
        await waitForHomeGovernance(() =>
          expect(screen.findByTestId('subject-triggers-link')).not.toBeNull(),
        );
        await screen.pressByTestIdAsync('subject-triggers-link');
        const picker = () =>
          screen
            .findAllByType(SelectionList)
            .find((list) => list.props.testID === 'resource-link-pick');
        await waitForHomeGovernance(() =>
          expect(
            picker()?.props.rootStep.sections.flatMap(
              (section: { kind: string; options?: unknown[] }) =>
                section.kind === 'static' ? section.options : [],
            ),
          ).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: workflowId }),
            ]),
          ),
        );
        await act(async () => picker()!.props.onSelect(workflowId));
        const when = () =>
          screen
            .findAllByType(ValueFieldSelect)
            .find((select) => select.props.testID === 'resource-link-when');
        await waitForHomeGovernance(() =>
          expect(when()?.props.items.length).toBeGreaterThan(0),
        );
        await act(async () =>
          when()!.props.onSelect(when()!.props.items[0].id),
        );
        // The Source's own audience is reviewed for the saved Workflow, so Link settles ready.
        await waitForHomeGovernance(() =>
          expect(reviewedAudiences).toContainEqual([
            { kind: 'account', accountId: account.accountId },
          ]),
        );
        await waitForHomeGovernance(() =>
          expect(
            screen.findByTestId('resource-link-submit')?.props.disabled,
          ).toBe(false),
        );
        expect(screen.findByTestId('resource-link-review')).toBeNull();
      } finally {
        await screen.unmount();
        controller.dispose();
        account.dispose();
      }
    }));
});


describe('Project Source detail › Sharing', () => {
  const grant = (teamId: string) => ({ principal: { kind: 'team' as const, teamId }, level: 'view' as const });

  async function withSource(
    mode: 'change' | 'conflict',
    run: (fixture: {
      screen: Awaited<ReturnType<typeof renderScreen>>;
      updates: Array<ReturnType<typeof ProjectSourcesUpdateInputV1Schema.parse>>;
    }) => Promise<void>,
  ) {
    await withPopoverWebGlobals(async () => {
      const accountId = 'account-owner';
      const sourceId = 'source-share';
      const serverId = await homes.addHome({
        name: 'Source sharing', serverUrl: 'https://source-share.test', serverIdentityId: 'srv_source_share',
        accountId, currentAccount: true, teamsEnabled: true,
      });
      const source = {
        id: sourceId, name: 'Shop', revision: 1, createdByAccountId: accountId,
        owner: { kind: 'account' as const, accountId }, audience: [] as ReturnType<typeof grant>[],
      };
      homes.answer(serverId, `GET /v1/projects/sources/${sourceId}`, {
        body: ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true, source }),
      });
      homes.answer(serverId, 'POST /v1/teams/list', {
        body: TeamsPageV1Schema.parse({
          items: [teamSummaryFixture({ id: 'payments', name: 'Payments' })], nextCursor: null,
        }),
      });
      homes.answer(serverId, 'POST /v1/teams/groups/list', { body: { items: [], nextCursor: null } });
      homes.answer(serverId, 'POST /v3/automations/query', { body: {
        automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
      } });
      const updates: Array<ReturnType<typeof ProjectSourcesUpdateInputV1Schema.parse>> = [];
      homes.answer(serverId, `PATCH /v1/projects/sources/${sourceId}`, {
        select: (body) => {
          const input = ProjectSourcesUpdateInputV1Schema.parse(body);
          updates.push(input);
          if (mode === 'conflict') return {
            status: 409, body: { ok: false, error: 'source_conflict', current: {
              ...source, revision: 2, audience: [grant('release')],
            } },
          };
          return { body: { ok: true, canManage: true, source: {
            ...source, ...input.patch, revision: input.expectedRevision + 1,
          } } };
        },
      });
      const controller = createProjectSourcesController({ serverId, accountId }, createFrontDoorActionExecute());
      await controller.select(sourceId);
      const screen = await renderScreen(<ModalProvider>
        <SourceDetailHost controller={controller} accountId={accountId} />
      </ModalProvider>);
      try {
        await run({ screen, updates });
      } finally {
        await screen.unmount();
        controller.dispose();
      }
    });
  }

  async function addPayments(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await screen.pressByTestIdAsync('projects.sources.detail.audience');
    const findSearch = () => screen.find(node => node.props?.testID === 'project-source-share:project-source-share-search'
      && typeof node.props.onFocus === 'function');
    const search = await waitForHomeGovernance(findSearch);
    await act(async () => { search.props.onFocus(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('project-source-share:project-source-share-add:team:payments')).not.toBeNull());
    await screen.pressByTestIdAsync('project-source-share:project-source-share-add:team:payments');
  }

  it('uses the acknowledged audience on the page and in Share while a rename waits to be saved', () =>
    withSource('change', async ({ screen, updates }) => {
      const { PageHeader } = await import('@/components/ui/layout/PageHeader');
      const { Item } = await import('@/components/ui/lists/Item');
      const { t } = await import('@/text');
      const header = () => screen.findAllByType(PageHeader).find(node => node.props.testID === 'projects.sources.detail.header')!;
      const audience = () => screen.findAllByType(Item).find(node => node.props.testID === 'projects.sources.detail.audience')!;
      await act(async () => { header().props.titleEditor.onChangeText('Renamed Shop'); });
      await act(async () => { header().props.titleEditor.onCommit('Renamed Shop'); });
      await addPayments(screen);
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-source-share:project-source-share-grant-team:payments')).not.toBeNull());
      expect.soft(audience().props.detail).toBe(t('projects.sources.teamEveryone', { team: 'Payments' }));
      expect.soft(header().props.meta).toContainEqual(expect.objectContaining({ text: t('projects.sources.sharedWithTeam', { team: 'Payments' }) }));
      await screen.pressByTestIdAsync('project-source-share:project-source-share-grant-team:payments');
      await screen.pressByTestIdAsync('project-source-share:project-source-share-remove:team:payments');
      await screen.pressByTestIdAsync('project-source-share:project-source-share-remove-confirm:team:payments');
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-source-share:project-source-share-grant-team:payments')).toBeNull());
      expect(audience().props.detail).toBe(t('projects.sources.onlyMe'));
      expect(header().props.meta).not.toContainEqual(expect.objectContaining({ key: 'audience' }));
      expect(header().props.titleEditor.value).toBe('Renamed Shop');
      expect(updates.map(update => update.patch)).toEqual([{ audience: [grant('payments')] }, { audience: [] }]);
    }));

  it('lets the person reload a conflicting add inside Share without replaying it', () =>
    withSource('conflict', async ({ screen, updates }) => {
      const { t } = await import('@/text');
      await addPayments(screen);
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-source-share:project-source-share-reload')).not.toBeNull());
      expect(screen.getTextContent()).toContain(t('projects.sources.changed'));
      await screen.pressByTestIdAsync('project-source-share:project-source-share-reload');
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-source-share:project-source-share-grant-team:release')).not.toBeNull());
      expect(screen.findByTestId('project-source-share:project-source-share-grant-team:payments')).toBeNull();
      expect(screen.findByTestId('project-source-share:project-source-share-reload')).toBeNull();
      expect(updates).toHaveLength(1);
    }));
});

describe('Project Source detail › People who must review', () => {
  async function withRule(answers: Readonly<{ canManage: boolean; canManageOwner: boolean; people: readonly string[]; refuse?: boolean }>,
    run: (screen: Awaited<ReturnType<typeof renderScreen>>, updates: unknown[]) => Promise<void>) {
    await withPopoverWebGlobals(async () => {
      const accountId = 'account-owner';
      const sourceId = 'source-rule';
      const serverId = await homes.addHome({ name: 'Source rule', serverUrl: 'https://source-rule.test', serverIdentityId: 'srv_source_rule',
        accountId, currentAccount: true, teamsEnabled: true });
      const source = { id: sourceId, name: 'Shop', revision: 1, createdByAccountId: accountId, owner: { kind: 'account' as const, accountId }, audience: [] };
      const { canManage, canManageOwner } = answers;
      homes.answer(serverId, `GET /v1/projects/sources/${sourceId}`, { body: ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage, canManageOwner, source,
        ...(canManage && answers.people.length > 0 ? { requiredReviewerAccountIds: answers.people } : {}) }) });
      homes.answer(serverId, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [
        { kind: 'account', accountId: 'mika', username: 'mika', name: 'Mika Tanaka', firstName: 'Mika Tanaka', lastName: null, avatarUrl: null },
      ] } });
      homes.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 } });
      const updates: unknown[] = [];
      homes.answer(serverId, `PATCH /v1/projects/sources/${sourceId}`, { select: body => {
        const { patch } = ProjectSourcesUpdateInputV1Schema.parse(body);
        updates.push(patch);
        return answers.refuse ? { status: 400, body: { ok: false, error: 'source_invalid' } }
          : { body: { ok: true, canManage, canManageOwner, source: { ...source, revision: 2 } } };
      } });
      const controller = createProjectSourcesController({ serverId, accountId }, createFrontDoorActionExecute());
      await controller.select(sourceId);
      const screen = await renderScreen(<ModalProvider><SourceDetailHost controller={controller} accountId={accountId} /></ModalProvider>);
      try { await run(screen, updates); } finally { await screen.unmount(); controller.dispose(); }
    });
  }

  it('lets the owner take the last person out and invites again', () => withRule({ canManage: true, canManageOwner: true, people: ['mika'] }, async (screen, updates) => {
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Mika Tanaka'));
    await screen.pressByTestIdAsync('projects.sources.detail.reviewPeople:change');
    await waitForHomeGovernance(() => expect(screen.findByTestId('review-people:remove:account:mika')).not.toBeNull());
    await screen.pressByTestIdAsync('review-people:remove:account:mika');
    await screen.pressByTestIdAsync('review-people:save');
    await waitForHomeGovernance(() => expect(screen.findByTestId('projects.sources.detail.reviewPeople:empty')).not.toBeNull());
    expect(updates).toEqual([{ requiredReviewerAccountIds: [] }]);
  }));

  it('says a refusal beside the picker, not as a wrong repository address', () => withRule({ canManage: true, canManageOwner: true, people: ['mika'], refuse: true }, async screen => {
    const { t } = await import('@/text');
    await waitForHomeGovernance(() => expect(screen.findByTestId('projects.sources.detail.reviewPeople:change')).not.toBeNull());
    await screen.pressByTestIdAsync('projects.sources.detail.reviewPeople:change');
    await screen.pressByTestIdAsync('review-people:save');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.requiredPeople.notSaved')));
    expect(screen.findByTestId('review-people:remove:account:mika')).not.toBeNull();
    expect(screen.findByTestId('projects.sources.detail.issue')).toBeNull();
  }));

  it('only shows the list to someone who manages the Project without owning it, and nothing to everyone else', async () => {
    await withRule({ canManage: true, canManageOwner: false, people: ['mika'] }, async screen => {
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Mika Tanaka'));
      expect(screen.findByTestId('projects.sources.detail.reviewPeople:change')).toBeNull();
    });
    await homes.reset();
    await withRule({ canManage: false, canManageOwner: false, people: ['mika'] }, async screen => {
      expect(screen.findByTestId('projects.sources.detail.reviewPeople')).toBeNull();
    });
  });
});

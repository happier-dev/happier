import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, standardCleanup } from '@/dev/testkit';
import { renderAccountScreen as renderScreen } from '@/dev/testkit/render/renderAccountScreen';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createNightlyBackupsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/backupExamples';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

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
      teamName={() => null}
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

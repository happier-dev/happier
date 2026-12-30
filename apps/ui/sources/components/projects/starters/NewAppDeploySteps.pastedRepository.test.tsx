import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOY_HOST_DOCKER_ITEM } from '@happier-dev/protocol/deployments/deployHostReadiness';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({}),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const routerMock = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => routerMock.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { NewAppDeploySteps } = await import('./NewAppDeploySteps');
type DeploymentDraftFrame = import('@/components/projects/deployments/DeploymentEnvironmentDraft').DeploymentDraftFrame;
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { ModalRoutePresentationContext } = await import('@/modal/context/ModalRoutePresentationContext');
const { answerExternalActionAccountForHome } =
  await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const {
  DeploymentEnvironmentCreateInputV1Schema,
  DeploymentEnvironmentCreatePreviewV1Schema,
  DeploymentEnvironmentCreateIntentInputV1Schema,
} = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(async () => {
  await standardCleanup();
  await homes.reset();
});

const github = {
  id: 'happier.scm.forge.github/github',
  kind: 'github' as const,
  displayName: 'GitHub',
  baseUrl: 'https://github.com',
};

const pastedSelector = {
  provider: github,
  repository: { nameWithOwner: 'acme/ops-tools', defaultBranch: 'main' },
  protocol: 'https' as const,
};

// P30-R21: Where and Setup write zero Project Sources; final reviewed creation writes the Source and Environment once.
it('creates the pasted-repository Project Source and Environment once at final review', async () => {
  const serverId = await homes.addHome({
    name: 'Deploy',
    serverUrl: 'https://pasted-final-review.test',
    accountId: 'alice',
    serverIdentityId: `srv_${'p'.repeat(32)}`,
    currentAccount: true,
  });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const sourceCreates: unknown[] = [];
  const authoredCreates: Record<string, unknown>[] = [];
  const committedCreates: unknown[] = [];
  const frames: DeploymentDraftFrame[] = [];
  try {
    homes.answer(serverId, 'GET /v1/projects/sources', {
      body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
    });
    homes.answer(serverId, 'POST /v1/projects/sources', {
      select: (input) => {
        sourceCreates.push(input);
        return {
          body: {
            ok: true,
            canManage: true,
            source: {
              id: 'source-ops-tools',
              revision: 1,
              name: 'ops-tools',
              defaultRef: 'main',
              repository: pastedSelector,
              audience: [],
              owner: { kind: 'account', accountId: 'alice' }, createdByAccountId: 'alice',
            },
          },
        };
      },
    });
    homes.answer(serverId, 'GET /v1/deployments/environments', {
      body: { ok: true, environments: [] },
    });
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId: 'runtime',
      installationId: 'runtime-installation',
      actionId: 'machines.setup.plan',
      tokenEpoch: 0,
      requesterInvocation: 'none',
      execute: () => ({
        targets: [{
          homeId: `srv_${'p'.repeat(32)}`,
          machineId: 'runtime',
          plan: {
            desiredRevision: 0,
            sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }],
            exclusions: [],
            support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
          },
        }],
        review: { machineId: 'runtime', machines: [{ machineId: 'runtime', online: true }] },
      }),
    });
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId: 'runtime',
      installationId: 'runtime-installation',
      actionId: 'deployments.environments.create',
      tokenEpoch: 0,
      execute: (input) => {
        if (typeof input === 'object' && input !== null && 'mode' in input) {
          const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          authoredCreates.push(intent);
          const {
            mode: _mode,
            name: _name,
            definition: _definition,
            firstTargetLink: _first,
            expectedOwner: _expectedOwner,
            ...selectors
          } = intent;
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({
            kind: 'preview',
            input: {
              ...selectors,
              controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content',
              contentHeaderVersion: 1,
              contentBodyVersion: 1,
            },
            review: {
              creationDefaults: {
                values: {
                  controllerMachineId: 'runtime',
                  buildMachineId: 'runtime',
                  retainPreviousDeployments: 1,
                },
                sources: {
                  controllerMachineId: 'builtin',
                  buildMachineId: 'builtin',
                  retainPreviousDeployments: 'builtin',
                },
              },
            },
          });
        }
        committedCreates.push(DeploymentEnvironmentCreateInputV1Schema.parse(input));
        return {
          ok: true,
          environmentId: 'env-ops-tools',
          projectSourceId: 'source-ops-tools',
          revision: 1,
          runtimeTargetLinkId: 'runtime-link',
        };
      },
    });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [
      createMachineFixture({
        id: 'runtime',
        installationId: 'runtime-installation',
        activeAt: Date.now(),
      }),
    ]);

    const onLeave = vi.fn();
    const screen = await renderScreen(
      <NewAppDeploySteps
        serverId={serverId}
        lifetime={account.accountLifetime}
        source={{ kind: 'pastedRepository', repository: pastedSelector }}
        machine={{ serverId, machineId: 'runtime' }}
        phone={false}
        setupActive={false}
        steps={{
          onFrame: (frame) => {
            frames.push(frame);
          },
          onExit: onLeave,
        }}
        onLeave={onLeave}
      />,
    );
    const frame = () => frames.at(-1)!;
    // Where step: zero Sources created.
    await waitForHomeGovernance(() => expect(frame()?.step).toBe('where'));
    await waitForHomeGovernance(() => expect(frame().primary.disabled).toBe(false));
    expect(sourceCreates).toHaveLength(0);
    expect(frame().source).toMatchObject({ title: 'ops-tools', note: 'GitHub', repository: true });

    // Advance to Setup: still zero Sources created.
    await act(async () => frame().press());
    await waitForHomeGovernance(() => expect(frame().step).toBe('configure'));
    await waitForHomeGovernance(() => expect(frame().primary.disabled).toBe(false));
    expect(sourceCreates).toHaveLength(0);

    // Final reviewed creation (Deploy): creates the Source and Environment atomically through newProject (zero separate POST /v1/projects/sources).
    await act(async () => frame().press());
    await waitForHomeGovernance(() => expect(committedCreates).toHaveLength(1));
    expect(sourceCreates).toHaveLength(0);
    expect(authoredCreates).toHaveLength(1);
    expect(authoredCreates[0]).toMatchObject({
      newProject: {
        name: 'ops-tools',
        owner: { kind: 'account', accountId: 'alice' },
        repository: expect.objectContaining({ repository: expect.objectContaining({ nameWithOwner: 'acme/ops-tools' }) }),
      },
      definition: { from: 'repository', ref: 'main' },
    });
    expect(committedCreates[0]).toMatchObject({
      newProject: {
        name: 'ops-tools',
        owner: { kind: 'account', accountId: 'alice' },
        repository: expect.objectContaining({ repository: expect.objectContaining({ nameWithOwner: 'acme/ops-tools' }) }),
      },
    });

    await screen.unmount();
  } finally {
    account.dispose();
    storage.setState(previous);
  }
});

// P30-R21 (AUDIT-SERVERS-1212 19:44Z): a real carried Create preview that is declined/backed out writes zero Sources;
// accepting the same carried Create preview writes exactly one Source and one Environment.
it.each(['normal', 'lost Create response'] as const)('settles one carried pasted-repository Create after decline (%s)', async scenario => {
  const serverId = await homes.addHome({
    name: 'Deploy',
    serverUrl: 'https://pasted-carried-preview.test',
    accountId: 'alice',
    serverIdentityId: `srv_${'q'.repeat(32)}`,
    currentAccount: true,
  });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const createdSources: Array<{ id: string; name: string; repository: unknown }> = [];
  const committedCreates: Array<{ requestKey: string }> = [];
  const unconfirmed = { kind: 'unconfirmed' };
  const frames: DeploymentDraftFrame[] = [];
  const reviewDigest = 'R'.repeat(43);
  try {
    homes.answer(serverId, 'GET /v1/projects/sources', {
      select: () => ({
        body: {
          ok: true,
          sources: createdSources.map((source) => ({
            ...source,
            revision: 1,
            defaultRef: 'main',
            audience: [],
            createdByAccountId: 'alice',
          })),
          coverage: { complete: true, nextCursor: null },
        },
      }),
    });
    homes.answer(serverId, 'POST /v1/projects/sources', {
      select: (input) => {
        const record = input as { name: string; repository: unknown };
        const created = { id: 'source-ops-tools', name: record.name, repository: record.repository };
        createdSources.push(created);
        return {
          body: {
            ok: true,
            canManage: true,
            source: {
              ...created,
              revision: 1,
              defaultRef: 'main',
              audience: [],
              createdByAccountId: 'alice',
            },
          },
        };
      },
    });
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId: 'runtime',
      installationId: 'runtime-installation',
      actionId: 'machines.setup.plan',
      tokenEpoch: 0,
      requesterInvocation: 'none',
      execute: () => ({
        targets: [{
          homeId: `srv_${'q'.repeat(32)}`,
          machineId: 'runtime',
          plan: {
            desiredRevision: 0,
            sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }],
            exclusions: [],
            support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
          },
        }],
        review: { machineId: 'runtime', machines: [{ machineId: 'runtime', online: true }] },
      }),
    });
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId: 'runtime',
      installationId: 'runtime-installation',
      actionId: 'deployments.environments.create',
      tokenEpoch: 0,
      execute: (input, context) => {
        if (typeof input === 'object' && input !== null && 'mode' in input) {
          const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          const {
            mode: _mode,
            name: _name,
            definition: _definition,
            firstTargetLink: _first,
            expectedOwner: _expectedOwner,
            ...selectors
          } = intent;
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({
            kind: 'preview',
            input: {
              ...selectors,
              controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content',
              contentHeaderVersion: 1,
              contentBodyVersion: 1,
            },
            review: {
              creationDefaults: {
                values: {
                  controllerMachineId: 'runtime',
                  buildMachineId: 'runtime',
                  retainPreviousDeployments: 1,
                },
                sources: {
                  controllerMachineId: 'builtin',
                  buildMachineId: 'builtin',
                  retainPreviousDeployments: 'builtin',
                },
              },
            },
          });
        }
        const committed = DeploymentEnvironmentCreateInputV1Schema.parse(input);
        if (context.invocation.presentUserConfirmation?.reviewDigest !== reviewDigest) {
          return { reviewInput: committed };
        }
        committedCreates.push(committed);
        if (committed.newProject && createdSources.length === 0) {
          createdSources.push({
            id: 'source-ops-tools',
            name: committed.newProject.name,
            repository: (committed.newProject as { repository?: unknown }).repository,
          });
        }
        if (scenario === 'lost Create response' && committedCreates.length === 1) return unconfirmed;
        return {
          ok: true,
          environmentId: 'env-ops-tools',
          projectSourceId: 'source-ops-tools',
          revision: 1,
          runtimeTargetLinkId: 'runtime-link',
        };
      },
      failure: (value) =>
        value === unconfirmed ? { errorCode: 'outcome_unknown', error: 'outcome_unknown' }
          : typeof value === 'object' && value !== null && 'reviewInput' in value
          ? {
              errorCode: 'action_interactive_review_required',
              error: 'action_interactive_review_required',
              details: {
                review: { actionArgs: value.reviewInput, preview: { summary: 'Review repository Environment creation' } },
                reviewDigest,
              },
            }
          : null,
    });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [
      createMachineFixture({
        id: 'runtime',
        installationId: 'runtime-installation',
        activeAt: Date.now(),
      }),
    ]);

    const onLeave = vi.fn();
    let setSuspended: (suspended: boolean) => void = () => { throw new Error('Expected the review to mount'); };
    function PresentedDraft() {
      const [suspended, setPresentationSuspended] = React.useState(false);
      setSuspended = setPresentationSuspended;
      return <ModalRoutePresentationContext.Provider value={{ suspended, willNavigate: () => {} }}>
        <NewAppDeploySteps
        serverId={serverId}
        lifetime={account.accountLifetime}
        source={{ kind: 'pastedRepository', repository: pastedSelector }}
        machine={{ serverId, machineId: 'runtime' }}
        phone={false}
        setupActive={false}
        steps={{
          onFrame: (frame) => {
            frames.push(frame);
          },
          onExit: onLeave,
        }}
        onLeave={onLeave}
        />
      </ModalRoutePresentationContext.Provider>;
    }
    const screen = await renderScreen(<PresentedDraft />);
    const frame = () => frames.at(-1)!;
    const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');

    await waitForHomeGovernance(() => expect(frame()?.step).toBe('where'));
    await waitForHomeGovernance(() => expect(frame().primary.disabled).toBe(false));
    await act(async () => frame().press());
    await waitForHomeGovernance(() => expect(frame().step).toBe('configure'));
    await waitForHomeGovernance(() => expect(frame().primary.disabled).toBe(false));

    // Negative control: press Deploy -> real carried Create preview opens -> decline via Back -> zero Sources written.
    await act(async () => { void frame().press(); });
    await waitForHomeGovernance(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(1));
    if (scenario === 'normal') {
      expect(screen.findByTestId('project-deployments.draft.confirmation.creation-review.creates.project')).not.toBeNull();
    }
    expect(createdSources).toHaveLength(0);
    expect(committedCreates).toHaveLength(0);

    await act(async () => frame().back());
    await waitForHomeGovernance(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0));
    expect(createdSources).toHaveLength(0);
    expect(committedCreates).toHaveLength(0);
    expect(homes.requestsFor('/v1/projects/sources').filter(request => request.method === 'POST')).toHaveLength(0);

    // Positive control: press Deploy again -> accept the same carried Create preview -> exactly one Source and one Environment.
    await act(async () => { void frame().press(); });
    await waitForHomeGovernance(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(1));
    expect(createdSources).toHaveLength(0);

    await act(async () => frame().press());
    await waitForHomeGovernance(() => expect(committedCreates).toHaveLength(1));
    if (scenario === 'lost Create response') {
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.outcome-unknown')).not.toBeNull());
      await act(async () => setSuspended(true));
      await act(async () => setSuspended(false));
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.outcome-unknown')).toBeNull());
      await waitForHomeGovernance(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => { void frame().press(); });
      await waitForHomeGovernance(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(1));
      await act(async () => frame().press());
      await waitForHomeGovernance(() => expect(committedCreates).toHaveLength(2));
      expect(committedCreates[1]?.requestKey).toBe(committedCreates[0]?.requestKey);
    }
    expect(createdSources).toHaveLength(1);
    expect(createdSources[0]).toMatchObject({
      id: 'source-ops-tools',
      name: 'ops-tools',
      repository: expect.objectContaining({ repository: expect.objectContaining({ nameWithOwner: 'acme/ops-tools' }) }),
    });

    await screen.unmount();
  } finally {
    account.dispose();
    storage.setState(previous);
  }
});

// P30-R21 (AUDIT-SERVERS-1212 20:10Z): opening-Project attachProjectSourceId (empty / different / same repository)
// must never write or mutate a Project Source before the final carried Create preview is accepted.
it.each(['empty', 'different', 'same', 'changed', 'denied'] as const)(
  'defers opening-Project (%s repository) Source writes past carried Create preview decline and settles once on accept',
  async (openingKind) => {
    const identityLetter = { empty: 'e', different: 'd', same: 'a', changed: 'c', denied: 'b' }[openingKind];
    const serverId = await homes.addHome({
      name: `Deploy ${openingKind}`,
      serverUrl: `https://pasted-attach-${openingKind}.test`,
      accountId: 'alice',
      serverIdentityId: `srv_${identityLetter.repeat(32)}`,
      currentAccount: true,
    });
    await homes.setActionPolicy(serverId, 'projects.sources.update', 'ui', 'allowed');
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const otherSelector = {
      provider: github,
      repository: { nameWithOwner: 'acme/invoices', defaultBranch: 'main' },
      protocol: 'https' as const,
    };
    const openingSourceId = `existing-${openingKind}`;
    let openingSource: Record<string, unknown> = {
      id: openingSourceId,
      revision: 4,
      name: 'Field Notes',
      owner: { kind: 'account', accountId: 'alice' },
      defaultRef: 'main',
      audience: [],
      createdByAccountId: 'alice',
      ...(openingKind === 'different' ? { repository: otherSelector } : {}),
      ...(openingKind === 'same' ? { repository: pastedSelector } : {}),
    };
    const postSources: unknown[] = [];
    const patchSources: unknown[] = [];
    const committedCreates: Array<Record<string, unknown>> = [];
    const frames: DeploymentDraftFrame[] = [];
    const reviewDigest = identityLetter.toUpperCase().repeat(43);
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', {
        select: () => ({
          body: { ok: true, sources: [openingSource], coverage: { complete: true, nextCursor: null } },
        }),
      });
      homes.answer(serverId, `GET /v1/projects/sources/${openingSourceId}`, {
        select: () => ({
          body: { ok: true, canManage: true, source: openingSource },
        }),
      });
      homes.answer(serverId, 'POST /v1/projects/sources', {
        select: (input) => {
          postSources.push(input);
          return {
            body: {
              ok: true,
              canManage: true,
              source: {
                id: 'source-ops-tools',
                revision: 1,
                name: 'ops-tools',
                owner: { kind: 'account', accountId: 'alice' },
                defaultRef: 'main',
                repository: pastedSelector,
                audience: [],
                createdByAccountId: 'alice',
              },
            },
          };
        },
      });
      homes.answer(serverId, `PATCH /v1/projects/sources/${openingSourceId}`, {
        select: (input) => {
          patchSources.push(input);
          if (openingKind === 'denied') return { status: 403, body: { ok: false, error: 'source_access_denied' } };
          if ((input as { expectedRevision: number }).expectedRevision !== openingSource.revision) {
            return { status: 409, body: { ok: false, error: 'source_conflict', current: openingSource } };
          }
          const patch = (input as { patch?: { repository?: unknown } }).patch;
          openingSource = { ...openingSource, revision: 5, ...(patch?.repository ? { repository: patch.repository } : {}) };
          return {
            body: { ok: true, canManage: true, source: openingSource },
          };
        },
      });
      homes.answer(serverId, '/v1/deployments/environments', {
        body: { ok: true, items: [], nextCursor: null },
      });
      await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime',
        installationId: 'runtime-installation',
        actionId: 'machines.setup.plan',
        tokenEpoch: 0,
        requesterInvocation: 'none',
        execute: () => ({
          targets: [{
            homeId: `srv_${identityLetter.repeat(32)}`,
            machineId: 'runtime',
            plan: {
              desiredRevision: 0,
              sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }],
              exclusions: [],
              support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
            },
          }],
          review: { machineId: 'runtime', machines: [{ machineId: 'runtime', online: true }] },
        }),
      });
      await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime',
        installationId: 'runtime-installation',
        actionId: 'deployments.environments.create',
        tokenEpoch: 0,
        execute: (input, context) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            const {
              mode: _mode,
              name: _name,
              definition: _definition,
              firstTargetLink: _first,
              expectedOwner: _expectedOwner,
              ...selectors
            } = intent;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({
              kind: 'preview',
              input: {
                ...selectors,
                controllerMachineId: 'runtime',
                contentArtifactId: 'reviewed-content',
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
              },
              review: {
                creationDefaults: {
                  values: {
                    controllerMachineId: 'runtime',
                    buildMachineId: 'runtime',
                    retainPreviousDeployments: 1,
                  },
                  sources: {
                    controllerMachineId: 'builtin',
                    buildMachineId: 'builtin',
                    retainPreviousDeployments: 'builtin',
                  },
                },
              },
            });
          }
          const committed = DeploymentEnvironmentCreateInputV1Schema.parse(input);
          if (context.invocation.presentUserConfirmation?.reviewDigest !== reviewDigest) {
            return { reviewInput: committed };
          }
          committedCreates.push(committed);
          if (openingKind === 'changed') openingSource = { ...openingSource, revision: 5, repository: otherSelector };
          return {
            ok: true,
            environmentId: `env-${openingKind}`,
            projectSourceId: committed.projectSourceId ?? 'source-ops-tools',
            revision: 1,
            runtimeTargetLinkId: 'runtime-link',
          };
        },
        failure: (value) =>
          typeof value === 'object' && value !== null && 'reviewInput' in value
            ? {
                errorCode: 'action_interactive_review_required',
                error: 'action_interactive_review_required',
                details: {
                  review: { actionArgs: value.reviewInput, preview: { summary: `Review ${openingKind} attach` } },
                  reviewDigest,
                },
              }
            : null,
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({
          id: 'runtime',
          installationId: 'runtime-installation',
          activeAt: Date.now(),
        }),
      ]);

      const onLeave = vi.fn();
      const screen = await renderScreen(
        <NewAppDeploySteps
          serverId={serverId}
          lifetime={account.accountLifetime}
          source={{ kind: 'pastedRepository', repository: pastedSelector, attachProjectSourceId: openingSourceId }}
          machine={{ serverId, machineId: 'runtime' }}
          phone={false}
          setupActive={false}
          steps={{
            onFrame: (frame) => {
              frames.push(frame);
            },
            onExit: onLeave,
          }}
          onLeave={onLeave}
        />,
      );
      const frame = () => frames.at(-1)!;
      const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');

      await waitForHomeGovernance(() => expect(frame()?.step).toBe('where'));
      await waitForHomeGovernance(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await waitForHomeGovernance(() => expect(frame().step).toBe('configure'));
      await waitForHomeGovernance(() => expect(frame().primary.disabled).toBe(false));

      // Negative control: carried Create preview opens -> decline via Back -> zero Source writes or mutations.
      await act(async () => { void frame().press(); });
      await waitForHomeGovernance(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(1));
      expect(postSources).toHaveLength(0);
      expect(patchSources).toHaveLength(0);
      expect(committedCreates).toHaveLength(0);

      await act(async () => frame().back());
      await waitForHomeGovernance(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0));
      expect(postSources).toHaveLength(0);
      expect(patchSources).toHaveLength(0);
      expect(committedCreates).toHaveLength(0);
      if (openingKind === 'empty') {
        expect(openingSource.revision).toBe(4);
        expect(openingSource.repository).toBeUndefined();
      }

      // Positive control: press Deploy again -> accept the same carried Create preview.
      await act(async () => { void frame().press(); });
      await waitForHomeGovernance(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(1));
      expect(postSources).toHaveLength(0);
      expect(patchSources).toHaveLength(0);

      await act(async () => frame().press());
      await waitForHomeGovernance(() => expect(committedCreates).toHaveLength(1));

      if (openingKind === 'empty') {
        await waitForHomeGovernance(() => expect(patchSources).toHaveLength(1));
        expect(postSources).toHaveLength(0);
        expect(committedCreates[0]).toMatchObject({ projectSourceId: openingSourceId });
        expect(openingSource.revision).toBe(5);
        expect(openingSource.repository).toMatchObject({ repository: { nameWithOwner: 'acme/ops-tools' } });
      } else if (openingKind === 'changed' || openingKind === 'denied') {
        await waitForHomeGovernance(() => expect(patchSources).toMatchObject([{ expectedRevision: 4 }]));
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        await waitForHomeGovernance(() => expect(screen.findAllByType(SurfaceStateCard)
          .find(row => row.props.testID === 'project-deployments.draft.progress.failed')?.props.diagnosticCode)
          .toBe(openingKind === 'changed' ? 'source_conflict' : 'source_access_denied'));
        expect(postSources).toHaveLength(0);
        expect(committedCreates[0]).toMatchObject({ projectSourceId: openingSourceId });
        expect(openingSource.repository).toEqual(openingKind === 'changed' ? otherSelector : undefined);
      } else if (openingKind === 'different') {
        expect(postSources).toHaveLength(0);
        expect(patchSources).toHaveLength(0);
        expect(committedCreates[0]).toMatchObject({
          newProject: {
            name: 'ops-tools',
            owner: { kind: 'account', accountId: 'alice' },
            repository: expect.objectContaining({ repository: expect.objectContaining({ nameWithOwner: 'acme/ops-tools' }) }),
          },
        });
      } else {
        expect(postSources).toHaveLength(0);
        expect(patchSources).toHaveLength(0);
        expect(committedCreates[0]).toMatchObject({ projectSourceId: openingSourceId });
      }

      await screen.unmount();
    } finally {
      account.dispose();
      storage.setState(previous);
    }
  },
);

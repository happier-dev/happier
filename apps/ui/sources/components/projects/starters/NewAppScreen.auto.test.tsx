import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { OWN_SERVER_DEPLOYMENT_TARGET_V1, projectDeploymentSuggestionTargetsV1 } from '@happier-dev/deployments';
import * as React from 'react';
import { act } from 'react-test-renderer';
import type { DeploySuggestionCatalogV1 } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import { beforeAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeToolCall, renderScreen, standardCleanup } from '@/dev/testkit';
import { DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { checkDeploySuggestionV1 } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(
    {},
  ),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
// Where a new repository would go on each forge is a Machine RPC (the SCM describe boundary); none answers by default.
vi.mock('@/sync/ops/scm/machineScm', () => ({
  machineScmHostingRepositoryDescribePublishTargets: vi.fn(async () => ({ success: false, error: 'Machine unavailable' })),
}));
// The UI transport adapter delegates into the real Action executor; only its host ports are fixtures (the
// suggestion owner's own test harness, suggestDeploySetup.test.ts).
vi.mock(
  '@/sync/ops/actions/frontDoorRuntimeActionExecutor',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')
    >()),
    // Reviewed creates (Use this setup) go through `confirmed`, bound the way the real front door binds them.
    createFrontDoorActionExecute: () => Object.assign(execute, {
      confirmed: async (actionId: string, input: unknown, context: object) => {
        const { bindPresentUserActionConfirmationV1 } = await import('@happier-dev/protocol/actions/executor/approvalReview');
        return execute(actionId, input, bindPresentUserActionConfirmationV1(actionId as never, input,
          { ...context, runtimeAccountId: 'alice', actionRequestId: 'reviewed-create' } as never));
      },
    }),
  }),
);

const { createActionExecutor } = await import('@happier-dev/protocol/actions');
const { createRegistryHostV1, HAPPIER_PICKS_SOURCE_ID } = await import('@happier-dev/protocol/registries');
const { createActionExecutorBoundaryFixture } =
  await import('@/dev/testkit/fixtures/actionExecutorBoundary');
const { createPlainPromptLibraryCatalogHomeFixture } =
  await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } =
  await import('@/dev/testkit/harness/homeGovernanceHarness');
const { NewAppScreen } = await import('./NewAppScreen');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
/** A field select's menu (ValueFieldSelect renders one DropdownMenu carrying its testID, items and onSelect). */
const menu = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) =>
  screen.findAllByType(DropdownMenu).find((node) => node.props.testID === testID);
const { Item } = await import('@/components/ui/lists/Item');
/** The row itself (its testID also lands on inner hosts, which carry no subtitle). */
const row = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) =>
  screen.findAllByType(Item).find((node) => node.props.testID === testID);

// The steps load on demand; their first cold load can outlast one test's wait.
beforeAll(async () => {
  await Promise.all([
    import('./NewAppDeploySteps'),
    import('./auto/NewAppAutoStep'),
    import('./auto/NewAppAutoAdjust'),
    import('./NewAppMakingSteps'),
  ]);
}, 300_000);
afterEach(() => standardCleanup());
beforeEach(() => {
  execute.mockReset();
});

const runner = {
  v: 1,
  modelSelection: {
    agentTargetKey: 'agent:happier.agent.claude/claude',
    providerConnectionId: null,
    modelId: 'default',
  },
};
const targets: DeploySuggestionCatalogV1['targets'] = [
  {
    id: 'own',
    title: 'A machine',
    targetClass: 'ownServer',
    availability: 'available',
    accepts: ['static'],
    needs: [],
    // The own server builds from a GitHub checkout (U5 source facts); without them starters can't pair with it.
    sources: { gitIntegration: ['github'], upload: false },
  },
];
const recommendation = {
  source: { kind: 'starter', starterId: '["starter","website"]' },
  targetId: 'own',
  title: 'A bakery landing page', why: 'It fits what you described.', whatToBuild: 'A bakery landing page',
  stack: { framework: 'html', output: 'static' },
  data: { kind: 'none' },
  variables: [],
};
const terminal = (output: unknown) => ({
  run: {
    runId: 'run_1',
    callId: 'call_1',
    sidechainId: 'call_1',
    intent: 'task',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    permissionMode: 'no_tools',
    retentionPolicy: 'ephemeral',
    runClass: 'bounded',
    ioMode: 'request_response',
    status: 'succeeded',
    startedAtMs: 1,
    finishedAtMs: 2,
  },
  latestToolResult: output,
});

type Ports = NonNullable<Parameters<typeof createActionExecutorBoundaryFixture>[0]>;
/** The catalog's owners (starters, Machines, targets) as the Home reports them, plus the Agent and run boundary. */
function suggestionBoundary(overrides: Ports) {
  const executor = createActionExecutor(
    createActionExecutorBoundaryFixture({
      registryActionExecute: async ({ input }) => {
        const kind = (input as { kind: string }).kind;
        return {
          pages: [
            {
              sourceId: kind,
              status: { state: 'ok', fetchedAt: 1 },
              nextCursor: null,
              items:
                kind === 'starter'
                  ? [
                      {
                        sourceId: kind,
                        kind: 'starter',
                        itemId: 'website',
                        title: 'Static website',
                        starterDeploy: { framework: 'html', output: 'static' },
                      },
                    ]
                  : [],
            },
          ],
        };
      },
      connectedServiceAction: async () => ({
        accounts: [],
        pools: [],
        healthBasis: 'credentials',
        source: { completeness: 'complete', observedAtMs: 1 },
      }),
      machinesList: async () => ({
        items: [
          {
            machineId: 'devbox',
            label: 'devbox',
            named: true,
            active: true,
            homeDir: '/home/alice',
          },
        ],
      }),
      deploymentSuggestionTargets: async () => ({ targets, stores: [] }),
      deploymentSuggestionForges: async () => [{ providerKind: 'github', title: 'GitHub' }],
      machineSetupPlan: async () => ({ targets: [] }),
      agentsModelsList: async () => ({
        items: [],
        llmTaskRunner: {
          ok: true,
          source: 'auto',
          runner,
          title: 'Claude Haiku',
        },
      }),
      executionRunCheckProtocolV2: async () => ({
        ok: true,
        exactMachineId: 'devbox',
      }),
      executionRunStart: async () => ({
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
      }),
      ...overrides,
    }),
  );
  execute.mockImplementation(executor.execute);
}

async function openDescribe(
  name: string,
  render: (view: React.ReactElement<React.ComponentProps<typeof NewAppScreen>>) => ReturnType<typeof renderScreen> = renderScreen,
) {
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(
    `https://${name}.test`,
    {
      key: 'registry-sources',
      value: { v: 2, disabledSourceIds: [], sources: [] },
    },
    'updated',
    { handleRequest: async () => null },
  );
  const onClose = vi.fn();
  const screen = await render(<NewAppScreen onClose={onClose} />);
  await waitForHomeGovernance(() =>
    expect(screen.findByTestId('newApp.describeApp')).toBeTruthy(),
  );
  return { fixture, screen, onClose };
}

async function enterAutoDescription(screen: Awaited<ReturnType<typeof renderScreen>>) {
  await screen.pressByTestIdAsync('newApp.describeApp');
  await screen.pressByTestIdAsync('newApp.continue');
  // The step loads on demand. Wait for its real input before typing into it.
  await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.description')).not.toBeNull());
}

/** Starters join Something new or already built when the step's search names them (lab dt10-what-repo; R6 D1). */
async function searchStarter(screen: Awaited<ReturnType<typeof renderScreen>>, term = 'website') {
  await act(async () => { screen.changeTextByTestId('newApp.code.address', term); });
  await waitForHomeGovernance(() => expect(screen.findByTestId(`newApp.starter:${term}`)).toBeTruthy());
}

const calls = (actionId: string) =>
  execute.mock.calls.filter((row) => row[0] === actionId);

// The cold app captures its packaged declaration inventory on the first Account publication.
it('loads platform plans only when the checked cards are shown', async () => {
  const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
  const { storage } = await import('@/sync/domains/state/storageStore');
  const platformPlansPluginId = 'com.example.auto-plans';
  const { createDeploymentTargetsTestPlugin } = await import('../deployments/deploymentPlatformTargetPlugin.testFixture');
  const { installBundledPluginUiDeclarationsForTests } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
  const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
  const { resolvePluginLocalizedStringV2Text } = await import('@happier-dev/protocol/plugins/contributions/public-types');
  const manifest = PluginPortableReleaseManifestV1Schema.parse(
    createDeploymentTargetsTestPlugin(platformPlansPluginId, undefined, { plans: true }).manifest,
  );
  const declaration = { pluginId: platformPlansPluginId, pluginVersion: manifest.version, packageName: '@fixture/auto-plans',
    displayName: resolvePluginLocalizedStringV2Text(manifest.displayName), normalizedManifest: manifest, entriesById: projectPluginPortableUiDeclarationsV1(manifest) };
  const loadPlatformPlanDeclaration = vi.fn(async () => declaration);
  const restore = installBundledPluginUiDeclarationsForTests([{
    pluginId: platformPlansPluginId, pluginVersion: declaration.pluginVersion, packageName: declaration.packageName, displayName: declaration.displayName,
    entriesById: {}, presentationManifest: { ...manifest, contributes: { ...manifest.contributes, deploymentTargets: [] } },
    hasDeploymentTargets: true, loadDeclaration: loadPlatformPlanDeclaration,
  }]);
  const targetId = `${platformPlansPluginId}/alpha`;
  const platform = { ...targets[0]!, id: targetId, targetClass: 'platform' as const };
  const questions = { kind: 'questions', questions: [{ id: 'purpose', type: 'text', prompt: 'What should visitors do?', required: true }] };
  suggestionBoundary({
    deploymentSuggestionTargets: async () => ({ targets: [platform], stores: [] }),
    executionRunWait: async () => ({ ok: true, status: 'succeeded',
      result: terminal({ recommendations: [{ ...recommendation, targetId }], questions }) }),
  });
  const { fixture, screen } = await openDescribe('auto-platform-plans-demand');
  try {
    const scope = storage.getState().settingsScope;
    if (!scope) throw new Error('Expected admitted Home Account');
    await act(async () => replacePluginAccountAvailabilityProjection({ scope,
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } }));
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('app-shell-question-purpose-text')).toBeTruthy());
    expect(loadPlatformPlanDeclaration).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('newApp.auto.skipQuestions');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy());
    await waitForHomeGovernance(() => expect(loadPlatformPlanDeclaration).toHaveBeenCalledTimes(1));
  } finally {
    restore();
    await screen.unmount();
    await standardCleanup();
    await fixture.dispose();
  }
});

it('Describe your app replaces the Ask-an-agent door: one run on a ready Machine, then cards; a starter card continues to the review (journey-deploy F1/F4)', async () => {
  suggestionBoundary({
    executionRunWait: async () => ({
      ok: true,
      status: 'succeeded',
      result: terminal({ recommendations: [recommendation] }),
    }),
  });
  const { fixture, screen } = await openDescribe('auto-describe');
  try {
    expect(
      screen.findByTestId('newApp.askAgent'),
      'the free-form agent door is gone',
    ).toBeNull();
    await screen.pressByTestIdAsync('newApp.describeApp');
    await screen.pressByTestIdAsync('newApp.continue');
    expect(
      screen.findByTestId('newApp.auto.suggest')?.props.disabled,
      'nothing to suggest from yet',
    ).toBe(true);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A small landing page for my bakery'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy(),
    );
    expect(calls('execution.run.start')).toHaveLength(1);
    const cardsText = screen.getTextContent();
    expect(cardsText).toMatch(/Suggested by [^·]+ on devbox · read-only/);
    expect(cardsText.match(/suggested (?:by [^·]+ )?on devbox/gi)).toHaveLength(1);
    expect(calls('deployments.suggestions.check'), 'the dialog validates locally').toHaveLength(0);
    expect(
      screen.findByTestId('newApp.auto.useSetup')?.props.disabled,
      'the recommended card starts chosen',
    ).toBe(false);
    await screen.pressByTestIdAsync('newApp.auto.useSetup');
    // The starter continues in the existing review: the chosen starter and the person's words, nothing created yet.
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('newApp.nameField')).toBeTruthy(),
    );
    // The step now creates the chosen setup: it is titled for that, and a disabled Create app says what it waits for
    // (DESIGN-ACCEPT-2 batch 5).
    {
      const { t } = await import('@/text');
      expect(screen.getTextContent()).toContain(t('newApp.createDescription'));
      expect(screen.getTextContent()).not.toContain(t('newApp.describeDescription'));
      expect(screen.findByTestId('newApp.create')?.props.disabled).toBe(true);
      expect(screen.getTextContent()).toContain(t('newApp.createNeeds.name'));
    }
    expect(screen.findByTestId('newApp.description')?.props.value).toBe(
      'A small landing page for my bakery',
    );
    expect(calls('projects.starters.create')).toHaveLength(0);
    // Back returns to the cards it came from, kept: the answer is the person's, and a new one costs another run
    // (DESIGN-ACCEPT-2 K-BACK).
    await screen.pressByTestIdAsync('newApp.back');
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy(),
    );
    expect(calls('execution.run.start')).toHaveLength(1);
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('a starter picked by hand after Use this setup is not the suggestion: the step says describe, and Back returns to the source step (REVIEW-DELTA7 F1)', async () => {
  const readTargets = vi.fn(async () => ({ targets, stores: [] }));
  const readForges = vi.fn(async () => [{ providerKind: 'github' as const, title: 'GitHub' }]);
  suggestionBoundary({
    deploymentSuggestionTargets: readTargets,
    deploymentSuggestionForges: readForges,
    executionRunWait: async () => ({
      ok: true,
      status: 'succeeded',
      result: terminal({ recommendations: [{ ...recommendation, source: { kind: 'scratch' } }] }),
    }),
  });
  const { fixture, screen } = await openDescribe('auto-hand-pick');
  try {
    const { t } = await import('@/text');
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A small landing page for my bakery'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy(),
    );
    await screen.pressByTestIdAsync('newApp.auto.useSetup');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.nameField')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('newApp.createDescription'));
    // Back to the cards, Back to the source step, then a starter chosen by hand.
    await screen.pressByTestIdAsync('newApp.back');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy());
    await screen.pressByTestIdAsync('newApp.back');
    await searchStarter(screen);
    await screen.pressByTestIdAsync('newApp.starter:website');
    await screen.pressByTestIdAsync('newApp.continue');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.nameField')).toBeTruthy());
    await waitForHomeGovernance(() => expect(readForges).toHaveBeenCalledTimes(2));
    expect(readTargets, 'manual starter only needs the forge projection').toHaveBeenCalledTimes(1);
    // Create would send no plan brief for this starter, so the step promises none.
    expect(screen.getTextContent()).toContain(t('newApp.describeDescription'));
    expect(screen.getTextContent()).not.toContain(t('newApp.createDescription'));
    await screen.pressByTestIdAsync('newApp.back');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.starter:website')).toBeTruthy());
    expect(screen.findByTestId('newApp.auto.recommendations'), 'the old cards stay closed').toBeNull();
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('Stop ends the accepted run once and returns to the description, kept (journey-deploy F1 Stop)', async () => {
  let release: (() => void) | null = null;
  let stops = 0;
  suggestionBoundary({
    executionRunWait: () =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            ok: true,
            status: 'succeeded',
            result: terminal({ recommendations: [recommendation] }),
          });
      }),
    executionRunStop: async () => {
      stops++;
      release?.();
      return { ok: true };
    },
  });
  const { fixture, screen } = await openDescribe('auto-stop');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A booking page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('newApp.auto.runsOn')).toBeTruthy(),
    );
    expect(
      screen.findByTestId('newApp.auto.description')?.props.editable,
      'the words are read-only while it runs',
    ).toBe(false);
    await screen.pressByTestIdAsync('newApp.auto.stop');
    await waitForHomeGovernance(() => expect(stops).toBe(1));
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('newApp.auto.describe')).toBeTruthy(),
    );
    expect(screen.findByTestId('newApp.auto.description')?.props.value).toBe(
      'A booking page',
    );
    expect(
      calls('deployments.suggestions.check'),
      'nothing is checked after Stop',
    ).toHaveLength(0);
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('keeps observing when Stop reports that the run already finished', async () => {
  let release: (() => void) | undefined;
  let stops = 0;
  suggestionBoundary({
    executionRunWait: () => new Promise(resolve => {
      release = () => resolve({ ok: true, status: 'succeeded', result: terminal({ recommendations: [recommendation] }) });
    }),
    executionRunStop: async () => {
      stops++;
      return { ok: true, outcome: 'already_finished', status: 'succeeded' };
    },
  });
  const { fixture, screen } = await openDescribe('auto-stop-finished');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A booking page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('newApp.auto.runsOn')).toBeTruthy();
      expect(release).toBeDefined();
    });
    await screen.pressByTestIdAsync('newApp.auto.stop');
    await waitForHomeGovernance(() => expect(stops).toBe(1));
    expect(screen.findByTestId('newApp.auto.runsOn')).toBeTruthy();
    await act(async () => release?.());
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy());
    expect(screen.getTextContent()).toContain(recommendation.title);
  } finally {
    release?.();
    await screen.unmount();
    await standardCleanup();
    await fixture.dispose();
  }
});

it('a refused Stop keeps the run on screen with the refusal and Retry; it never claims it stopped (journey-deploy F1 Stop)', async () => {
  let release: (() => void) | null = null;
  let refuse = true;
  let stops = 0;
  suggestionBoundary({
    // Like the real transport, the wait ends when its caller's signal aborts (Stop asked); the Run itself goes on.
    executionRunWait: (_sessionId, _args, opts) =>
      new Promise((resolve, reject) => {
        release = () => resolve({ ok: true, status: 'succeeded', result: terminal({ recommendations: [recommendation] }) });
        const signal = (opts as { signal?: AbortSignal } | undefined)?.signal;
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      }),
    executionRunStop: async () => {
      stops++;
      if (refuse) return { ok: false, errorCode: 'stop_refused', error: 'Stop refused' };
      release?.();
      return { ok: true };
    },
  });
  const { fixture, screen } = await openDescribe('auto-stop-refused');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A booking page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(calls('execution.run.start')).toHaveLength(1));
    await screen.pressByTestIdAsync('newApp.auto.stop');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.stopRefused')).toBeTruthy());
    expect(stops).toBe(1);
    expect(screen.findByTestId('newApp.auto.describe'), 'a refused Stop is not a stop').toBeNull();
    expect(screen.findByTestId('newApp.auto.working')).toBeTruthy();
    refuse = false;
    await screen.pressByTestIdAsync('newApp.auto.stopRefused.retry');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.describe')).toBeTruthy());
    expect(stops).toBe(2);
    expect(screen.findByTestId('newApp.auto.description')?.props.value).toBe('A booking page');
    expect(calls('deployments.suggestions.check'), 'nothing is checked after Stop').toHaveLength(0);
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it.each(['after a timed-out wait', 'before Start acknowledges'] as const)
('settles the same Suggest Run when Stop fails %s', async (when) => {
  const early = when === 'before Start acknowledges';
  const startReply = createDeferred<{ runId: string; callId: string; sidechainId: string }>();
  const settled = terminal({ recommendations: [recommendation] });
  let finished = false;
  const read = vi.fn(async () => finished ? settled : {
    run: { ...settled.run, status: 'running', finishedAtMs: undefined },
  });
  suggestionBoundary({
    ...(early ? { executionRunStart: () => startReply.promise } : {}),
    executionRunWait: async () => ({ ok: true, status: 'running', disposition: 'observation_timeout',
      runId: 'run_1', timeoutMs: 12_000, observedAtMs: 13_000, deadlineAtMs: 13_000 }),
    executionRunGet: read,
    executionRunStop: async () => ({ ok: false, errorCode: 'stop_refused', error: 'Stop refused' }),
  });
  if (early) {
    const dispatch = execute.getMockImplementation()!;
    let rejected = false;
    execute.mockImplementation(async (actionId, input, context) => {
      if (actionId === 'execution.run.stop' && !rejected) {
        rejected = true;
        throw new Error('action_home_not_found');
      }
      return dispatch(actionId, input, context);
    });
  }
  const { fixture, screen } = await openDescribe('auto-stop-refused-after-timeout');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A booking page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(calls('execution.run.start')).toHaveLength(1));
    if (early) expect(read).not.toHaveBeenCalled();
    else await waitForHomeGovernance(() => expect(read).toHaveBeenCalledTimes(1));
    await screen.pressByTestIdAsync('newApp.auto.stop');
    if (early) {
      expect(calls('execution.run.stop')).toHaveLength(0);
      await act(async () => startReply.resolve({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    }
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.stopRefused.retry')).toBeTruthy());
    expect(screen.findByTestId('newApp.auto.working')).toBeTruthy();
    if (early) {
      const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
      const stopRefused = screen.findAllByType(AttentionBanner).find((node) => node.props.testID === 'newApp.auto.stopRefused');
      expect(stopRefused?.props.details).toEqual(['action_home_not_found']);
      await screen.pressByTestIdAsync('newApp.auto.stopRefused.retry');
      await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.stopRefused.retry')).toBeTruthy());
      expect(calls('execution.run.stop').map(([, input]) => input)).toEqual([
        expect.objectContaining({ runId: 'run_1' }),
        expect.objectContaining({ runId: 'run_1' }),
      ]);
    }

    const { storage } = await import('@/sync/domains/state/storageStore');
    const { notifyExecutionRunActivity } = await import('@/sync/runtime/executionRuns/executionRunActivityBus');
    const serverId = storage.getState().settingsScope?.serverId;
    if (!serverId) throw new Error('Expected admitted Home Account');
    const address = { serverId, machineId: 'devbox' };
    finished = true;
    await act(async () => notifyExecutionRunActivity(address, { runId: 'another-run' }));
    expect(read.mock.calls.length).toBeLessThanOrEqual(1);
    await act(async () => notifyExecutionRunActivity(address, { runId: 'run_1' }));
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy());
    expect(screen.getTextContent()).toContain(recommendation.title);
    expect(screen.findByTestId('newApp.auto.stopRefused')).toBeNull();
    expect(calls('execution.run.start')).toHaveLength(1);
    expect(calls('execution.run.stop')).toHaveLength(early ? 2 : 1);
    await act(async () => notifyExecutionRunActivity(address, { runId: 'run_1' }));
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    await screen.unmount();
    await standardCleanup();
    await fixture.dispose();
  }
});

it.each(['ready', 'needs_review'] as const)('opens a Dokploy suggestion without body reads and handles the selected %s template', async (state) => {
  const bodyReads: string[] = [];
  const registry = createRegistryHostV1({
    host: 'node',
    readSources: async () => [{
      id: 'app', title: 'Apps', format: 'dokploy-templates', kinds: ['app'], url: 'https://apps.test/meta.json',
      enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true,
    }],
    http: {
      getJson: async () => ({ ok: true, fetchedAt: 1, value: [{ id: 'plausible', name: 'Plausible' }, { id: 'other', name: 'Other' }] }),
      getText: async (url) => {
        const path = new URL(url).pathname;
        bodyReads.push(path);
        const compose = 'services:\n  plausible:\n    image: plausible/analytics:1\n';
        return { ok: true, fetchedAt: 1, value: path.endsWith('.toml') ? '' : compose +
          (state === 'needs_review' ? '    env_file: ./plausible.env\n' : '') };
      },
      getBytes: async () => { throw new Error('Unexpected byte acquisition'); },
    },
  });
  suggestionBoundary({
    registryActionExecute: async ({ actionId, input }) => registry.execute(actionId, input),
    deploymentSuggestionTargets: async () => projectDeploymentSuggestionTargetsV1([OWN_SERVER_DEPLOYMENT_TARGET_V1]),
    executionRunWait: async () => ({ ok: true, status: 'succeeded', result: terminal({ recommendations: [{
      source: { kind: 'catalogApp', appId: '["app","plausible"]' }, targetId: OWN_SERVER_DEPLOYMENT_TARGET_V1.id,
      title: 'Self-hosted analytics', why: 'It fits what you described.', whatToBuild: 'Self-hosted analytics',
      stack: { framework: 'compose', output: 'container' },
      data: state === 'ready' ? { kind: 'catalogApp', appId: '["app","other"]' } : { kind: 'none' }, variables: [] }] }) }),
  });
  const { fixture, screen, onClose } = await openDescribe('auto-catalog-where');
  try {
    routerMock.spies.push.mockClear();
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A self-hosted analytics dashboard'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.useSetup')?.props.disabled).toBe(false));
    expect(bodyReads).toEqual([]);
    if (state === 'ready') {
      await screen.pressByTestIdAsync('newApp.auto.adjust');
      await waitForHomeGovernance(() => expect(menu(screen, 'newApp.auto.adjust.data')?.props.selectedId).toBe('app:["app","other"]'));
      expect(screen.getTextContent()).toContain('Other');
      await act(async () => menu(screen, 'newApp.auto.adjust.data')!.props.onSelect('app:["app","other"]'));
      expect(menu(screen, 'newApp.auto.adjust.data')?.props.selectedId).toBe('app:["app","other"]');
      expect(screen.findByTestId('newApp.auto.adjust.refused')).toBeNull();
      await screen.pressByTestIdAsync('newApp.auto.adjustBack');
      await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.useSetup')?.props.disabled).toBe(false));
      expect(bodyReads).toEqual([]);
    }
    await screen.pressByTestIdAsync('newApp.auto.useSetup');
    if (state === 'ready') {
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft')).toBeTruthy());
      expect(onClose).not.toHaveBeenCalled();
      expect(routerMock.spies.push).not.toHaveBeenCalled();
      await screen.pressByTestIdAsync('newApp.back');
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy();
        expect(screen.findByTestId('newApp.auto.useSetup')?.props.disabled).toBe(false);
      });
      expect(screen.getTextContent()).toContain('Self-hosted analytics');
    } else {
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const review = () => screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'newApp.deploy.catalogReview');
      await waitForHomeGovernance(() => expect(review()).toBeTruthy());
      expect(review()?.props.detail).toContain('services.plausible.env_file');
      expect(review()?.props.diagnosticDetail).toContain('services.plausible.env_file · sidecar_file_requires_review');
      expect(screen.findByTestId('project-deployments.draft')).toBeFalsy();
      await screen.pressByTestIdAsync('newApp.deploy.catalogReview-action');
      expect(onClose).toHaveBeenCalledOnce();
      const href = routerMock.spies.push.mock.calls[0]?.[0] as { params: { selection: string } };
      expect(JSON.parse(href.params.selection)).toEqual({
        type: 'registryItem', kind: 'app', sourceId: 'app', itemId: 'plausible', version: expect.stringMatching(/^sha256:/),
      });
    }
    expect(bodyReads.sort()).toEqual(['/blueprints/plausible/docker-compose.yml', '/blueprints/plausible/template.toml']);
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('offers one Umami catalog choice during a source outage while keeping unrelated same-name templates', async () => {
  const coolify = 'builtin:compose-catalog';
  const dokploy = 'builtin:dokploy-templates';
  suggestionBoundary({
    registryActionExecute: async ({ input }) => {
      if ((input as { kind: string }).kind !== 'app') return { pages: [] };
      return { pages: [
        { sourceId: HAPPIER_PICKS_SOURCE_ID, status: { state: 'unreachable' }, nextCursor: null, items: [] },
        { sourceId: coolify, status: { state: 'ok', fetchedAt: 1 }, nextCursor: null, items: [
          { kind: 'app', sourceId: coolify, itemId: 'umami', title: 'Umami', description: 'Umami from Coolify.',
            links: { website: 'https://umami.is?utm_source=coolify.io' } },
          { kind: 'app', sourceId: coolify, itemId: 'umami-alternate', title: 'Umami',
            links: { website: 'https://umami.is' } },
        ] },
        { sourceId: dokploy, status: { state: 'ok', fetchedAt: 1 }, nextCursor: null, items: [
          { kind: 'app', sourceId: dokploy, itemId: 'umami', title: 'Umami', description: 'Umami from Dokploy.',
            links: { website: 'https://umami.is/docs' } },
        ] },
      ] };
    },
  });
  const { fixture, screen } = await openDescribe('catalog-duplicate-umami');
  try {
    await act(async () => screen.changeTextByTestId('newApp.code.address', 'umami'));
    await waitForHomeGovernance(() => {
      expect(screen.findHostByTestId(`newApp.appCatalogFailure:${HAPPIER_PICKS_SOURCE_ID}`)).not.toBeNull();
      expect(screen.findHostByTestId('newApp.catalog.umami-alternate')).not.toBeNull();
    });
    expect(screen.findAllHostsByTestId('newApp.catalog.umami')).toHaveLength(1);
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('keeps the selected catalog version and uses its declared address on a compatible target', async () => {
  const digest = `sha256:${'b'.repeat(64)}`;
  const summary = { sourceId: HAPPIER_PICKS_SOURCE_ID, kind: 'app', itemId: 'umami', title: 'Umami', version: digest };
  const reads: unknown[] = [];
  suggestionBoundary({
    registryActionExecute: async ({ actionId, input }) => {
      if (actionId === 'registries.items.read') {
        reads.push(input);
        return { item: { summary, fetchedAt: 1, payload: { kind: 'app', state: 'ready', ref: { kind: 'content', digest },
          app: { schemaVersion: 1, title: 'Umami', compose: { document: 'services:\n  web:\n    image: ghcr.io/umami-software/umami\n', profiles: [], services: ['web'] },
            variables: [], generatedSecrets: [],
            domains: [{ key: 'public', service: 'web', containerPort: 80, protocol: 'http', required: true }], volumes: [] } } } };
      }
      const { kind, sourceIds = [] } = input as { kind: string; sourceIds?: string[] };
      return { pages: sourceIds.map(sourceId => ({
        sourceId, status: { state: 'ok', fetchedAt: 1 }, nextCursor: null,
        items: kind === 'app' && sourceId === summary.sourceId ? [summary] : [],
      })) };
    },
  });
  const { fixture, screen, onClose } = await openDescribe('manual-catalog-where');
  let disposePlatforms: (() => Promise<void>) | undefined;
  try {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const scope = storage.getState().settingsScope;
    if (!scope) throw new Error('Expected admitted Home Account');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { manifest, activateAccount } = await import('../../../../../../packages/plugins/deploy-cloudflare/src/index');
    const account = await captureLazyActionAccountContext(scope.serverId);
    const { accountLifetime } = account;
    disposePlatforms = async () => account.dispose();
    const installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount, accountLifetime,
      publishProjection: true });
    disposePlatforms = async () => {
      await installed.dispose();
      account.dispose();
    };
    await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'devbox', installationId: 'devbox-installation', activeAt: Date.now() })]);
    routerMock.spies.push.mockClear();
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.catalog.umami')).toBeTruthy());
    await screen.pressByTestIdAsync('newApp.catalog.umami');
    await screen.pressByTestIdAsync('newApp.continue');
    await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft')).toBeTruthy());
    expect(reads, 'Where reads the selected version of the app').toContainEqual(expect.objectContaining({
      kind: 'app', sourceId: summary.sourceId, itemId: summary.itemId, version: digest,
    }));
    expect(onClose, 'the dialog stays: Where runs inside it').not.toHaveBeenCalled();
    expect(routerMock.spies.push, 'no detour through the Store listing').not.toHaveBeenCalled();
    // Where names the chosen app and puts the reason on each unavailable place.
    const { t } = await import('@/text');
    await waitForHomeGovernance(() => {
      expect(screen.getTextContent()).toContain(t('newApp.deploy.whereTitle', { name: summary.title }));
      expect(screen.getTextContent()).toContain(t('projects.deployments.recommendation.catalogRequiresRepository'));
      for (const id of ['pages', 'workers']) {
        const card = screen.findHostByTestId(`project-deployments.draft.target:${manifest.id}/${id}`);
        expect(card?.props.accessibilityState?.disabled).toBe(true);
      }
    });
    await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.continue')?.props.disabled).toBe(false));
    const readCount = reads.length;
    await screen.pressByTestIdAsync('project-deployments.draft.continue');
    expect(screen.findByTestId('project-deployments.draft.domain.public')).not.toBeNull();
    expect(screen.findByTestId('project-deployments.draft.deploy')?.props.disabled).toBe(true);
    for (const invalidAddress of ['not a host', 'invalid_host.example.test']) {
      await act(async () => screen.changeTextByTestId('project-deployments.draft.domain.public', invalidAddress));
      expect(screen.findByTestId('project-deployments.draft.deploy')?.props.disabled).toBe(true);
      expect(screen.findByTestId('project-deployments.draft.domain.public.error')).not.toBeNull();
    }
    await act(async () => screen.changeTextByTestId('project-deployments.draft.domain.public', 'app.example.test'));
    expect(screen.findByTestId('project-deployments.draft.deploy')?.props.disabled).toBe(false);
    expect(screen.findByTestId('project-deployments.draft.domain.public.error')).toBeNull();
    expect(reads).toHaveLength(readCount);
    await screen.unmount();
  } finally {
    await disposePlatforms?.();
    await standardCleanup();
    await fixture.dispose();
  }
});

it('says why no agent can suggest, per Machine, starting no run; Choose a starter myself returns to the source step (journey-deploy F3)', async () => {
  suggestionBoundary({
    agentsModelsList: async () => ({
      items: [],
      llmTaskRunner: {
        ok: false,
        errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE',
        reason: 'no_ready_agent',
        unavailableAgents: [
          {
            agentTargetKey: runner.modelSelection.agentTargetKey,
            reason: 'sign_in_required',
          },
        ],
      },
    }),
  });
  const { fixture, screen } = await openDescribe('auto-no-agent');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'An invoice app'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() =>
      expect(
        screen.findByTestId('newApp.auto.noAgent.devbox.action'),
      ).toBeTruthy(),
    );
    // The row names the agent and what it needs, in the readiness owner's words (DESIGN-ACCEPT-4 N1).
    const { describeAgentReadinessCause } = await import('@/components/sessions/model/sessionReadinessPresentation');
    const { resolveAgentCatalogTitle } = await import('@/agents/backendCatalog/agentCatalogProjection');
    const { parseBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
    const target = parseBackendTargetKeyV2(runner.modelSelection.agentTargetKey);
    expect(row(screen, 'newApp.auto.noAgent.devbox')?.props.subtitle).toBe(describeAgentReadinessCause({
      title: target.kind === 'agent' ? resolveAgentCatalogTitle(target.identity.localId) : '', state: 'needsSignIn' }));
    expect(calls('execution.run.start')).toHaveLength(0);
    await screen.pressByTestIdAsync('newApp.auto.chooseStarter');
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('newApp.describeApp')).toBeTruthy(),
    );
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('returns from machine setup to Describe without losing the draft', async () => {
  suggestionBoundary({ machinesList: async () => ({ items: [] }) });
  type DialogChrome = Parameters<NonNullable<React.ComponentProps<typeof NewAppScreen>['setChrome']>>[0];
  let latestChrome: DialogChrome = null;
  function Dialog({ screen }: { screen: React.ReactElement<React.ComponentProps<typeof NewAppScreen>> }) {
    const [chrome, setChrome] = React.useState<DialogChrome>(null);
    latestChrome = chrome;
    return <>{React.cloneElement(screen, { setChrome })}{chrome?.kind === 'card' ? chrome.footer : null}</>;
  }
  const { fixture, screen, onClose } = await openDescribe(
    'auto-machine-setup-back',
    (view) => renderScreen(<Dialog screen={view} />),
  );
  try {
    await enterAutoDescription(screen);
    const description = 'An invoice app for independent bookshops';
    await act(async () => screen.changeTextByTestId('newApp.auto.description', description));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.addMachine')).toBeTruthy());
    await screen.pressByTestIdAsync('newApp.auto.addMachine');
    expect(screen.findByTestId('newApp.addMachine')).toBeTruthy();
    const chrome = latestChrome as DialogChrome;
    const back = chrome?.kind === 'card' ? chrome.back : undefined;
    expect(back?.testID).toBe('newApp.back');
    await act(async () => back!.onPress());
    expect(screen.findByTestId('newApp.auto.description')?.props.value).toBe(description);
    expect(onClose).not.toHaveBeenCalled();
    expect(calls('execution.run.start')).toHaveLength(0);
  } finally {
    await screen.unmount();
    await standardCleanup();
    await fixture.dispose();
  }
});

it('a Machine whose name is still loading is never titled with the placeholder in What’s missing', async () => {
  suggestionBoundary({
    // The Home's inventory: a second Machine is offline and its name hasn't hydrated, so its label is the owner's placeholder.
    machinesList: async () => ({
      items: [
        { machineId: 'devbox', label: 'devbox', active: false, named: true, presence: 'offline' },
        { machineId: 'loading', label: 'Loading…', named: false, presence: 'offline' },
      ],
    }),
  });
  const { fixture, screen } = await openDescribe('auto-name-pending');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'An invoice app'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(row(screen, 'newApp.auto.noAgent.loading')).toBeTruthy());
    expect(row(screen, 'newApp.auto.noAgent.devbox')?.props.title).toBe('devbox');
    expect(row(screen, 'newApp.auto.noAgent.loading')?.props.title).not.toBe('Loading…');
    expect(typeof row(screen, 'newApp.auto.noAgent.loading')?.props.title).not.toBe('string');
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('a failed suggestion says so and keeps the owner’s code under Details, never a bare guess at the cause', async () => {
  suggestionBoundary({ deploymentSuggestionTargets: async () => { throw new Error('targets unavailable'); } });
  const { fixture, screen } = await openDescribe('auto-failed');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
    const failed = () => screen.findAllByType(AttentionBanner).find((node) => node.props.testID === 'newApp.auto.failed');
    await waitForHomeGovernance(() => expect(failed()).toBeTruthy());
    expect(failed()!.props.tone).toBe('danger');
    const [code] = failed()!.props.details as readonly string[];
    expect(typeof code, 'the typed code a person can hand to support').toBe('string');
    expect(code.length).toBeGreaterThan(0);
    // The person's words stay on the step to change before Try again (DESIGN-ACCEPT-3).
    expect(screen.findByTestId('newApp.auto.description')?.props.value).toBe('A bakery page');
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

/** The failed suggestion card's reason after one Suggest against `overrides`. */
async function failedSuggestionReason(name: string, overrides: Ports) {
  suggestionBoundary(overrides);
  const { fixture, screen } = await openDescribe(name);
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
    const failed = () => screen.findAllByType(AttentionBanner).find((node) => node.props.testID === 'newApp.auto.failed');
    await waitForHomeGovernance(() => expect(failed()).toBeTruthy());
    const reason = failed()!.props.description as string;
    const diagnosticCode = (failed()!.props.details as readonly string[] | undefined)?.[0];
    const { LlmTaskRunnerPicker } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');
    // The runner control the failed card offers: Settings' own picker, for the same task.
    const picker = screen.findAllByType(LlmTaskRunnerPicker).find((node) => node.props.task === 'deploy_suggestion');
    const runnerPicker = Boolean(picker);
    const runnerValue = picker?.props.value as unknown;
    await screen.unmount();
    return { reason, diagnosticCode, runnerPicker, runnerValue };
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
}

it('a run that hit a usage limit says the limit, as a run card does, never that the agent’s answer was unusable', async () => {
  const run = terminal(undefined).run;
  const { reason, diagnosticCode } = await failedSuggestionReason('auto-usage-limit', {
    executionRunWait: async () => ({ ok: true, status: 'failed', result: { run: { ...run, status: 'failed', error: {
      code: 'usage_limit',
      message: 'Codex usage limit reached. Try another connected account or try again after your limit resets.',
      runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
        occurredAt: 1, agentId: 'codex', sanitizedPreview: 'Usage limit reached',
        usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait', planType: null,
          limitCategory: 'usage_limit' } },
    } } } }),
  });
  const { t } = await import('@/text');
  expect(diagnosticCode).toBe('usage_limit');
  expect(reason).toContain(t('session.usageLimitRecovery.banner.title'));
});

it('a run that hit a usage limit names the Machine it ran on and offers choosing another runner (F-RUNNERPICK)', async () => {
  const run = terminal(undefined).run;
  const { reason, runnerPicker } = await failedSuggestionReason('auto-usage-limit-runner', {
    executionRunWait: async () => ({ ok: true, status: 'failed', result: { run: { ...run, status: 'failed', error: {
      code: 'usage_limit', message: 'Usage limit reached.',
      runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
        occurredAt: 1, agentId: 'claude', sanitizedPreview: 'Usage limit reached',
        usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait', planType: null,
          limitCategory: 'usage_limit' } },
    } } } }),
  });
  expect(reason).toContain('devbox');
  const { t } = await import('@/text');
  expect(reason.startsWith(t('session.usageLimitRecovery.banner.title')), 'the cause reads first, then where it ran').toBe(true);
  expect(runnerPicker).toBe(true);
});

it('a run its Machine refused says why in words, then where it ran on its own line, each fact unbroken (DESIGN-ACCEPT-4 F1/F2)', async () => {
  const run = terminal(undefined).run;
  const { reason, diagnosticCode } = await failedSuggestionReason('auto-target-unavailable', {
    executionRunWait: async () => ({ ok: true, status: 'failed', result: { run: { ...run, status: 'failed', error: {
      code: 'execution_run_target_unavailable', message: 'Machine unavailable' } } } }),
  });
  expect(diagnosticCode, 'the code stays under Details').toBe('execution_run_target_unavailable');
  const [cause, facts] = reason.split('\n');
  expect(cause).not.toContain('execution_run_target_unavailable');
  expect(facts).toContain('devbox');
  // A Machine or model id never breaks inside itself: within a fact, no space or hyphen offers a line break.
  expect(facts!.split(' · ').filter((fact) => /[ -]/.test(fact))).toEqual([]);
});

// Providers ORCH ruling (BOARD 11-21 17:11Z): after a usage limit, the failed card offers that Agent's other credential
// routes as the person's visible retry; Auto reads no quota per selection. The picker opens on the runner that hit the
// limit, so its Runs through choice lists that Agent's routes, and a pick writes the one runner setting.
it('a run that hit a usage limit opens the runner choice on the Agent that hit it, with its routes to pick from', async () => {
  const run = terminal(undefined).run;
  const usageLimit = await failedSuggestionReason('auto-usage-limit-routes', {
    executionRunWait: async () => ({ ok: true, status: 'failed', result: { run: { ...run, status: 'failed', error: {
      code: 'usage_limit', message: 'Usage limit reached.',
      runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
        occurredAt: 1, agentId: 'claude', sanitizedPreview: 'Usage limit reached',
        usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait', planType: null,
          limitCategory: 'usage_limit' } },
    } } } }),
  });
  expect(usageLimit.runnerValue, 'the explicit runner that hit the limit, not Auto').toMatchObject({ v: 1,
    modelSelection: { agentTargetKey: expect.any(String) } });
  const other = await failedSuggestionReason('auto-failed-other-routes', {
    executionRunWait: async () => ({ ok: true, status: 'failed', result: { run: { ...run, status: 'failed', error: {
      code: 'execution_run_failed', message: 'Agent stopped.' } } } }),
  });
  expect(other.runnerValue, 'any other failure keeps the stored choice').not.toMatchObject({ modelSelection: expect.anything() });
});

it.each(['Describe', 'Session card'] as const)('retries the submitted adjustment from %s with a one-time runner', async (entry) => {
  const description = 'A bakery page';
  const questions = { kind: 'questions', questions: [{ id: 'purpose', type: 'text', prompt: 'What should visitors do?', required: true }] };
  const answers = { purpose: { kind: 'text', value: 'Order bread' } };
  const note = 'Keep it free';
  const run = terminal(undefined).run;
  const otherRunner = { ...runner, v: 1 as const, modelSelection: {
    source: 'team_resource' as const,
    agentTargetKey: runner.modelSelection.agentTargetKey,
    modelId: 'muse-spark-1.3-contributor',
    teamId: 'team-b',
    resourceId: 'muse-share',
    expectedResourceRevision: 7,
    deliveryMode: 'brokered' as const,
  } };
  let attempt = 0;
  let successfulAttempts = 2;
  let catalogTargets = targets;
  suggestionBoundary({
    deploymentSuggestionTargets: async () => ({ targets: catalogTargets, stores: [] }),
    agentsModelsList: async ({ choice }) => ({ items: [], llmTaskRunner: { ok: true, source: 'auto', title: 'Claude',
      runner: choice && 'modelSelection' in choice ? choice : runner } }),
    executionRunWait: async () => {
      attempt++;
      if (attempt <= successfulAttempts) return { ok: true, status: 'succeeded', result: terminal(attempt === 1
        ? { recommendations: [], questions } : { recommendations: [recommendation] }) };
      return { ok: true, status: 'failed', result: { run: {
        ...run, status: 'failed', error: { code: 'usage_limit', message: 'Usage limit reached.' },
      } } };
    },
  });
  const { createHomeGovernanceHarness } = await import('@/dev/testkit/harness/homeGovernanceHarness');
  const homes = createHomeGovernanceHarness();
  let fixture: Awaited<ReturnType<typeof openDescribe>>['fixture'] | undefined;
  let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
  let focusedHome: string | undefined;
  try {
    let serverId: string;
    if (entry === 'Session card') {
      const { TranscriptToolResultCard } = await import('@/components/sessions/transcript/references/TranscriptToolResultCard');
      const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
      const { Modal } = await import('@/modal');
      const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
      await homes.reset();
      focusedHome = await homes.addHome({ name: 'Focused Home', serverUrl: 'https://auto-retry-focused.test', accountId: 'focused-owner', currentAccount: true });
      serverId = await homes.addHome({ name: 'Session Home', serverUrl: 'https://auto-retry-session.test',
        accountId: 'session-owner', currentAccount: true, active: false });
      expect(getActiveServerId()).toBe(focusedHome);
      const { spies, module: { ModalProvider } } = createModalModuleMock({ renderCustomModals: true });
      vi.mocked(Modal.show).mockImplementationOnce(spies.show);
      const catalog: DeploySuggestionCatalogV1 = {
        starters: [{ id: '["starter","website"]', title: 'Static website', sourceId: 'starter', itemId: 'website',
          deploy: { framework: 'html', output: 'static' } }],
        apps: [], targets, machines: [], stores: [], forges: [{ providerKind: 'github', title: 'GitHub' }],
      };
      const suggestion = { recommendations: [recommendation] };
      const tool = makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed',
        input: { actionId: DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1, input: { description, suggestion } },
        result: { ok: true, result: checkDeploySuggestionV1(suggestion, catalog) } });
      screen = await renderScreen(<ModalProvider>
        <TranscriptToolResultCard tool={tool} serverId={serverId} mediaPreviewEnabled={false} />
      </ModalProvider>);
      await screen.pressByTestIdAsync('deploy-suggestion-check.use');
      const modal = screen;
      await waitForHomeGovernance(() => expect(modal.findByTestId('newApp.nameField')).toBeTruthy());
      const back = modal.findAllByType('ModalChromeFacts')[0]?.props.chrome.back;
      expect(back?.testID).toBe('newApp.back');
      await act(async () => back.onPress());
      await waitForHomeGovernance(() => expect(modal.findByTestId('newApp.auto.adjust')).toBeTruthy());
      await modal.pressByTestIdAsync('newApp.auto.adjust');
      await waitForHomeGovernance(() => expect(modal.findByTestId('newApp.auto.adjust.note')).toBeTruthy());
      await act(async () => modal.changeTextByTestId('newApp.auto.adjust.note', 'Add a contact form'));
      await modal.pressByTestIdAsync('newApp.auto.suggestAgain');
    } else {
      const opened = await openDescribe('auto-adjustment-retry');
      ({ fixture, screen } = opened);
      serverId = opened.fixture.home.id;
      await enterAutoDescription(opened.screen);
      await act(async () => opened.screen.changeTextByTestId('newApp.auto.description', description));
      await opened.screen.pressByTestIdAsync('newApp.auto.suggest');
    }
    const view = screen;
    await waitForHomeGovernance(() => expect(view.findByTestId('app-shell-question-purpose-text')).toBeTruthy());
    await act(async () => view.changeTextByTestId('app-shell-question-purpose-text', 'Order bread'));
    await waitForHomeGovernance(() => expect(view.findByTestId('newApp.auto.suggestAgain')?.props.disabled).toBe(false));
    await view.pressByTestIdAsync('newApp.auto.suggestAgain');
    await waitForHomeGovernance(() => expect(view.findByTestId('newApp.auto.adjust')).toBeTruthy());
    expect(calls('execution.run.start').at(-1)?.[1]).toMatchObject({
      intentInput: { input: { description, answers, ...(entry === 'Session card' ? { note: 'Add a contact form' } : {}) } },
    });
    const otherHome = focusedHome;
    if (otherHome) {
      const { buildConnectedServicesAccountChangeV1 } = await import('@happier-dev/protocol/changes');
      const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
      const { entityId } = buildConnectedServicesAccountChangeV1({ pluginId: 'happier.deploy.vercel', localId: 'vercel' });
      if (!entityId) throw new Error('Expected a change for the selected service');
      await view.pressByTestIdAsync('newApp.auto.useSetup');
      await waitForHomeGovernance(() => expect(view.findByTestId('newApp.nameField')).toBeTruthy());
      catalogTargets = [{ ...targets[0]!, title: 'Updated target' }];
      await act(async () => {
        publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['account'], entityIds: [entityId] }, 'socket');
      });
      const back = view.findAllByType('ModalChromeFacts')[0]?.props.chrome.back;
      await act(async () => back.onPress());
      await waitForHomeGovernance(() => expect(view.findByTestId('newApp.auto.adjust')).toBeTruthy());

      const adjust = async (adjustment: string) => {
        successfulAttempts++;
        execute.mockClear();
        await view.pressByTestIdAsync('newApp.auto.adjust');
        await waitForHomeGovernance(() => expect(view.findByTestId('newApp.auto.adjust.note')).toBeTruthy());
        await act(async () => view.changeTextByTestId('newApp.auto.adjust.note', adjustment));
        await view.pressByTestIdAsync('newApp.auto.suggestAgain');
        await waitForHomeGovernance(() => expect(view.findByTestId('newApp.auto.adjust')).toBeTruthy());
      };

      await adjust('Use the updated target');
      expect(calls('deployments.suggestions.catalog')).toHaveLength(1);
      expect(calls('execution.run.start')[0]?.[1]).toMatchObject({
        intentInput: { input: { catalog: { targets: catalogTargets }, answers } },
      });

      await act(async () => {
        publishHomeAccountChangeWake(otherHome, { t: 'account-change', changeKinds: ['account'], entityIds: [entityId] }, 'socket');
      });
      await adjust('Keep the same target');
      expect(calls('deployments.suggestions.catalog')).toHaveLength(0);
    }
    await view.pressByTestIdAsync('newApp.auto.adjust');
    await waitForHomeGovernance(() => expect(view.findByTestId('newApp.auto.adjust.note')).toBeTruthy());
    await act(async () => view.changeTextByTestId('newApp.auto.adjust.note', note));
    await view.pressByTestIdAsync('newApp.auto.suggestAgain');

    const { LlmTaskRunnerPicker } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');
    const picker = () => view.findAllByType(LlmTaskRunnerPicker).find(node => node.props.task === 'deploy_suggestion');
    await waitForHomeGovernance(() => expect(picker()?.props.disabled).toBe(false));
    expect(calls('execution.run.start').at(-1)?.[1]).toMatchObject({ intentInput: { input: { description, answers, note } } });
    await act(async () => picker()!.props.onChange(otherRunner));

    execute.mockClear();
    await view.pressByTestIdAsync('newApp.auto.tryAgain');
    await waitForHomeGovernance(() => expect(view.findByTestId('newApp.auto.failed')).toBeTruthy());
    expect(calls('execution.run.start')).toHaveLength(1);
    const { source: _source, ...teamModel } = otherRunner.modelSelection;
    const retry = calls('execution.run.start')[0]!;
    expect(retry[2]).toMatchObject({ serverId });
    expect(retry[1]).toMatchObject({
      intentInput: { input: { description, answers, note } },
      teamCredentialModel: { kind: 'team_credential_provider_model', ...teamModel },
    });
    expect(calls('deployments.suggestions.catalog')).toHaveLength(0);

    execute.mockClear();
    const updatedDescription = 'A catering site';
    await act(async () => view.changeTextByTestId('newApp.auto.description', updatedDescription));
    await view.pressByTestIdAsync('newApp.auto.tryAgain');
    await waitForHomeGovernance(() => expect(view.findByTestId('newApp.auto.failed')).toBeTruthy());
    expect(calls('execution.run.start')).toHaveLength(1);
    expect(calls('deployments.suggestions.catalog')).toHaveLength(1);
    const fresh = calls('execution.run.start')[0]!;
    expect(fresh[2]).toMatchObject({ serverId });
    expect(fresh[1]).toMatchObject({ modelSelection: { modelId: 'default' },
      intentInput: { input: { description: updatedDescription } } });
    expect(fresh[1].intentInput.input).not.toHaveProperty('answers');
    expect(fresh[1].intentInput.input).not.toHaveProperty('note');
    if (fixture) expect(fixture.settingsWrites()).toBe(0);
  } finally {
    await screen?.unmount();
    await standardCleanup();
    if (entry === 'Session card') await homes.reset();
    await fixture?.dispose();
  }
});

it('uses the owning Team Source when Describe starts from a Project', async () => {
  const projectSourceId = 'team-project';
  const modelSelection = { source: 'team_resource' as const, modelId: 'muse-spark-1.3-contributor',
    agentTargetKey: runner.modelSelection.agentTargetKey, teamId: 'team-b', resourceId: 'muse-share',
    expectedResourceRevision: 7, deliveryMode: 'brokered' as const };
  suggestionBoundary({
    projectSourcesRead: async ({ sourceId }) => ({ ok: true, source: { id: sourceId, name: 'Team Project', revision: 1,
      owner: { kind: 'team', teamId: modelSelection.teamId }, createdByAccountId: 'alice', audience: [], attachments: [] }, canManage: false }),
    agentsModelsList: async () => ({ items: [], llmTaskRunner: { ok: true, source: 'auto', title: 'Claude',
      runner: { ...runner, modelSelection } } }),
    executionRunWait: async () => ({ ok: true, status: 'succeeded', result: terminal({ recommendations: [recommendation] }) }),
  });
  const { fixture, screen } = await openDescribe('auto-team-project', view =>
    renderScreen(React.cloneElement(view, { projectSourceId })));
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy());
    expect(calls('execution.run.start')).toHaveLength(1);
    expect(calls('execution.run.start')[0]?.[1]).toMatchObject({
      sessionId: null, projectContext: { sourceRef: { sourceId: projectSourceId } },
      teamCredentialModel: { kind: 'team_credential_provider_model', teamId: modelSelection.teamId, resourceId: modelSelection.resourceId },
    });
  } finally {
    await screen.unmount();
    await standardCleanup();
    await fixture.dispose();
  }
});

it('when every suggestion is dropped it says it couldn’t suggest, and Try again runs once more (journey-deploy F3)', async () => {
  suggestionBoundary({
    executionRunWait: async () => ({
      ok: true,
      status: 'succeeded',
      result: terminal({
        recommendations: [{ ...recommendation, targetId: 'invented' }],
      }),
    }),
  });
  const { fixture, screen } = await openDescribe('auto-nothing');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'Something'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('newApp.auto.nothing')).toBeTruthy(),
    );
    const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
    const nothing = screen.findAllByType(AttentionBanner).find((node) => node.props.testID === 'newApp.auto.nothing');
    expect(nothing?.props.details?.[0], 'why the answer was dropped stays under Details').toBe('unknown_id');
    await screen.pressByTestIdAsync('newApp.auto.tryAgain');
    await waitForHomeGovernance(() =>
      expect(calls('execution.run.start')).toHaveLength(2),
    );
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});


// F-QUESTIONS (run_4e61a18e-59f9-4999-ab60-3025c6f86fa2): the model bounds a single-choice question by 0..1; that
// only restates single choice, so the step asks it instead of saying none of the suggestions fit.
it('asks a single-choice question whose bounds only restate single choice', async () => {
  const questions = { kind: 'questions', title: 'Contact form handling', questions: [{ id: 'contact_handling',
    prompt: 'How should contact form submissions be handled?', type: 'singleChoice', required: true, allowCustom: true,
    allowNote: false, minSelections: 0, maxSelections: 1,
    choices: [{ id: 'mailto_only', label: 'mailto only' }, { id: 'decide_later', label: 'Decide later' }] }] };
  suggestionBoundary({ executionRunWait: async () => ({ ok: true, status: 'succeeded',
    result: terminal({ recommendations: [], questions }) }) });
  const { fixture, screen } = await openDescribe('auto-bounded-question');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.questions')
      ?? screen.findByTestId('newApp.auto.nothing')).toBeTruthy());
    expect(screen.findByTestId('newApp.auto.nothing')).toBeNull();
    expect(screen.findByTestId('newApp.auto.questions')).toBeTruthy();
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it.each([
  { knownStarter: false, outcome: 'waits for the first starter source' },
  { knownStarter: true, outcome: 'suggests while the other source remains pending' },
])('the Describe step keeps reading owed registry sources and $outcome', async ({ knownStarter }) => {
  const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
  const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
  const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
  const { projectPluginRegistrySourceDeclarationV1 } = await import('@happier-dev/protocol/registries');
  const bundledStarterSourceId = 'happier.deployment.templates/starters';
  const machineStarter = projectPluginRegistrySourceDeclarationV1({
    pluginId: 'test.machine-starters', pluginVersion: '1.0.0',
    definition: { id: 'starters', title: 'Machine starters', format: 'happier-catalog',
      kinds: ['starter'], url: 'https://starters.test/catalog.json' },
  });
  const machineProjection = { ...EMPTY_PLUGIN_UI_PROJECTION, registrySourcesById: { [machineStarter.id]: machineStarter } };
  let pending = true;
  const sourceId = knownStarter ? bundledStarterSourceId : machineStarter.id;
  const starter = { sourceId, kind: 'starter', itemId: 'website', title: 'Static website',
    starterDeploy: { framework: 'html', output: 'static' } };
  suggestionBoundary({
    registryActionExecute: async ({ input }) => ({ pages:
      (input as { kind: string }).kind === 'starter' && (knownStarter || !pending)
        ? [{ sourceId, status: { state: 'ok', fetchedAt: 1 }, nextCursor: null, items: [starter] }]
        : [] }),
    executionRunWait: async () => ({ ok: true, status: 'succeeded', result: terminal({
      recommendations: [{ ...recommendation, source: { kind: 'starter', starterId: JSON.stringify([sourceId, starter.itemId]) } }],
    }) }),
  });
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://auto-owed-sources.test',
    { key: 'registry-sources', value: { v: 2, disabledSourceIds: knownStarter ? [] : [bundledStarterSourceId], sources: [] } },
    'updated', { handleRequest: async () => null });
  const owing = { machineId: 'owing-box', serverId: 'home-owed' };
  const readProjection = () => pending ? EMPTY_PLUGIN_UI_PROJECTION : machineProjection;
  const shell = () => ({ pluginUiProjection: readProjection(), pluginBrowserProjection: null,
    phase: 'current' as const, registrySourcesPending: pending, registrySourcesPendingTargets: pending ? [owing] : [],
    interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const, accountLifetime: null,
    reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables() {} });
  const tree = () => <AppShellPluginUiProjectionValueProvider value={shell()}>
    <NewAppScreen onClose={vi.fn()} />
  </AppShellPluginUiProjectionValueProvider>;
  const reads = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.root
    .findAll((node) => typeof node.type === 'function' && node.type.name === 'SourceDemand')
    .filter((node) => (node.props.target as { machineId: string }).machineId === owing.machineId).length;
  const screen = await renderScreen(tree());
  const listeners = new Set<() => void>();
  const unpublish = publishCommittedAppShellPluginUiProjection(readProjection, undefined,
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, undefined, undefined, () => pending);
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.describeApp')).toBeTruthy());
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    expect(reads(screen), 'the Describe step reads the owed sources').toBe(1);
    if (!knownStarter) {
      expect(calls('deployments.suggestions.catalog')).toHaveLength(0);
      expect(calls('execution.run.start')).toHaveLength(0);
      pending = false;
      await screen.update(tree());
      await act(async () => { for (const listener of listeners) listener(); });
    }
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy());
    expect(calls('deployments.suggestions.catalog')).toHaveLength(1);
    expect(calls('execution.run.start')).toHaveLength(1);
    await screen.unmount();
  } finally {
    unpublish();
    await standardCleanup();
    await fixture.dispose();
  }
});

it.each([false, true])('answers a question in the step and starts one more run (initial cards: %s)', async skippable => {
  const questions = { kind: 'questions', questions: [{ id: 'purpose', type: 'text', prompt: 'What should visitors do?', required: true }] };
  let round = 0;
  suggestionBoundary({ executionRunWait: async () => {
    round++;
    return { ok: true, status: 'succeeded', result: terminal(round === 1
      ? { recommendations: skippable ? [recommendation] : [], questions }
      : { recommendations: [recommendation] }) };
  } });
  const { fixture, screen } = await openDescribe('auto-questions');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('app-shell-question-purpose-text')).toBeTruthy());
    expect(screen.findByTestId('newApp.auto.questions'), 'the questions sit in the step, not a stacked dialog').toBeTruthy();
    expect(screen.findByTestId('app-shell-question-submit'), 'the dialog footer owns the answer action').toBeNull();
    expect(Boolean(screen.findByTestId('newApp.auto.skipQuestions'))).toBe(skippable);
    expect(screen.findByTestId('newApp.auto.suggestAgain')?.props.disabled, 'nothing to send until it is answered').toBe(true);
    execute.mockClear();
    await act(async () => screen.changeTextByTestId('app-shell-question-purpose-text', 'Order bread'));
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.suggestAgain')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('newApp.auto.suggestAgain');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy());
    expect(calls('execution.run.start')).toHaveLength(1);
    expect(calls('deployments.suggestions.catalog')).toHaveLength(0);
    expect(calls('execution.run.start')[0]![1]).toMatchObject({ intentInput: { input: { answers: { purpose: { kind: 'text', value: 'Order bread' } } } } });
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('a result with cards and a question asks the question first; Skip shows those cards with no new run (PLAN §4 steps 2 → 3)', async () => {
  const questions = { kind: 'questions', questions: [{ id: 'purpose', type: 'text', prompt: 'What should visitors do?', required: true }] };
  suggestionBoundary({ executionRunWait: async () => ({ ok: true, status: 'succeeded',
    result: terminal({ recommendations: [recommendation], questions }) }) });
  const { fixture, screen } = await openDescribe('auto-questions-first');
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('app-shell-question-purpose-text')).toBeTruthy());
    expect(screen.findByTestId('newApp.auto.recommendations'), 'the question comes before the cards').toBeNull();
    execute.mockClear();
    await screen.pressByTestIdAsync('newApp.auto.skipQuestions');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.recommendations')).toBeTruthy());
    expect(calls('execution.run.start'), 'skipping shows the cards already checked').toHaveLength(0);
    expect(screen.findByTestId('newApp.auto.useSetup')?.props.disabled, 'the recommended card starts chosen').toBe(false);
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('Adjust changes one fact through the validator and asks again with a note, from the same snapshot (journey-deploy autoAdjust)', async () => {
  suggestionBoundary({ deploymentSuggestionTargets: async () => ({ targets, stores: [{ id: 'db', engine: 'postgres' }] }),
    executionRunWait: async () => ({ ok: true, status: 'succeeded', result: terminal({ recommendations: [recommendation] }) }) });
  type DialogChrome = Parameters<NonNullable<React.ComponentProps<typeof NewAppScreen>['setChrome']>>[0];
  function Dialog({ view }: { view: React.ReactElement<React.ComponentProps<typeof NewAppScreen>> }) {
    const [chrome, setChrome] = React.useState<DialogChrome>(null);
    return <>{React.cloneElement(view, { setChrome })}{chrome?.kind === 'card' ? chrome.footer : null}</>;
  }
  const { fixture, screen } = await openDescribe('auto-adjust', view => renderScreen(<Dialog view={view} />));
  try {
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.adjust')).toBeTruthy());
    await screen.pressByTestIdAsync('newApp.auto.adjust');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.adjust.data.trigger')).toBeTruthy());
    execute.mockClear();
    await act(async () => { menu(screen, 'newApp.auto.adjust.data')!.props.onSelect('store:db'); });
    expect(execute, 'an adjustment is checked locally, no I/O').not.toHaveBeenCalled();
    expect(menu(screen, 'newApp.auto.adjust.data')?.props.selectedId).toBe('store:db');
    await act(async () => screen.changeTextByTestId('newApp.auto.adjust.note', 'K'));
    await act(async () => screen.changeTextByTestId('newApp.auto.adjust.note', 'Keep it free'));
    await screen.pressByTestIdAsync('newApp.auto.suggestAgain');
    await waitForHomeGovernance(() => expect(calls('execution.run.start')).toHaveLength(1));
    expect(calls('deployments.suggestions.catalog')).toHaveLength(0);
    expect(calls('execution.run.start')[0]![1]).toMatchObject({ intentInput: { input: { note: 'Keep it free' } } });
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('F2: canonical answers and adjustment notes each start one checked run with zero catalog reads; Suggest again after a connect reads the catalog once', async () => {
  const { useNewAppAutoSuggestions } = await import('./auto/useNewAppAutoSuggestions');
  const questions = { kind: 'questions', questions: [{ id: 'purpose', type: 'text', prompt: 'What should visitors do?', required: true }] };
  let round = 0;
  let releaseNote!: () => void;
  const noteGate = new Promise<void>(resolve => { releaseNote = resolve; });
  suggestionBoundary({ deploymentSuggestionTargets: async () => ({ targets, stores: [{ id: 'db', engine: 'postgres' }] }),
    executionRunWait: async () => {
      round++;
      if (round === 3) await noteGate;
      return { ok: true, status: 'succeeded', result: terminal(round === 1
        ? { recommendations: [], questions } : { recommendations: [recommendation] }) };
    } });
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://auto-u2-followup.test',
    { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } }, 'updated', { handleRequest: async () => null });
  const { TransientQuestionForm } = await import('@/components/appShell/plugins/TransientQuestionForm');
  let current!: ReturnType<typeof useNewAppAutoSuggestions>;
  function Harness() {
    current = useNewAppAutoSuggestions({ serverId: fixture.home.id, active: true, projectSourceId: null });
    return current.questions ? <TransientQuestionForm questions={current.questions.questions}
      onAnswer={current.answerQuestions} onCancel={current.backToDescription} /> : null;
  }
  const screen = await renderScreen(<Harness />);
  try {
    await act(async () => current.setDescription('  Bakery\n'));
    await act(async () => current.suggest());
    await waitForHomeGovernance(() => expect(current.questions).toEqual(questions));
    const answers = { purpose: { kind: 'text' as const, value: 'Order bread' } };
    execute.mockClear();
    await act(async () => screen.changeTextByTestId('app-shell-question-purpose-text', 'Order bread'));
    await screen.pressByTestIdAsync('app-shell-question-submit');
    await waitForHomeGovernance(() => expect(current.chosen).toBeTruthy());
    expect(calls('deployments.suggestions.catalog')).toHaveLength(0);
    expect(calls('execution.run.start')).toHaveLength(1);
    expect(calls('deployments.suggestions.check'), 'the dialog validates locally').toHaveLength(0);
    expect(calls('execution.run.start')[0]![1]).toMatchObject({ intentInput: { input: { description: '  Bakery\n', answers } } });
    execute.mockClear();
    let adjusted = false;
    await act(async () => { adjusted = current.adjustChosen({ data: { kind: 'store', storeId: 'db', engine: 'postgres' } }); });
    expect(adjusted).toBe(true);
    expect(current.chosen!.recommendation.data).toEqual({ kind: 'store', storeId: 'db', engine: 'postgres' });
    await act(async () => { adjusted = current.adjustChosen({ targetId: 'invented' }); });
    expect(adjusted).toBe(false);
    expect(current.chosen!.recommendation.targetId).toBe('own');
    expect(execute).not.toHaveBeenCalled();
    const snapshot = current.chosen!.catalog;
    execute.mockClear();
    await act(async () => current.suggestAgain('Keep it free'));
    await waitForHomeGovernance(() => expect(calls('execution.run.start')).toHaveLength(1));
    expect(current.view.kind).toBe('working');
    expect(current.chosen!.recommendation.data).toEqual({ kind: 'store', storeId: 'db', engine: 'postgres' });
    await act(async () => releaseNote());
    await waitForHomeGovernance(() => expect(current.view.kind).toBe('recommendations'));
    expect(calls('deployments.suggestions.catalog')).toHaveLength(0);
    expect(calls('execution.run.start')).toHaveLength(1);
    expect(calls('deployments.suggestions.check'), 'the dialog validates locally').toHaveLength(0);
    expect(calls('execution.run.start')[0]![1]).toMatchObject({ intentInput: { input: { catalog: snapshot, answers, note: 'Keep it free' } } });
    // Connecting a platform mid-flow (e.g. from Where's connect sheet) lands in the Account's connected accounts;
    // the person's next Suggest again rebuilds the snapshot once (AUTO-LIVE-GAPS row 3), later ones reuse it.
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { QualifiedConnectedAccountProfileV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4');
    await act(async () => storage.setState((state) => ({ profile: { ...state.profile, connectedAccountsV4: [
      QualifiedConnectedAccountProfileV4Schema.parse({ ref: { service: { pluginId: 'happier.deploy.vercel', localId: 'vercel' }, accountId: 'work' },
        status: 'connected', authenticationModeId: 'token', configurationReady: true, configurationRevision: 'configuration',
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', scopes: [] }),
    ] } })));
    execute.mockClear();
    await act(async () => current.suggestAgain('Host it on Vercel'));
    await waitForHomeGovernance(() => expect(calls('execution.run.start')).toHaveLength(1));
    await waitForHomeGovernance(() => expect(current.view.kind).toBe('recommendations'));
    expect(calls('deployments.suggestions.catalog'), 'after a connect = 1 catalog + 1 run').toHaveLength(1);
    expect(calls('deployments.suggestions.check'), 'the dialog validates locally').toHaveLength(0);
    execute.mockClear();
    await act(async () => current.suggestAgain('Keep it small'));
    await waitForHomeGovernance(() => expect(calls('execution.run.start')).toHaveLength(1));
    await waitForHomeGovernance(() => expect(current.view.kind).toBe('recommendations'));
    expect(calls('deployments.suggestions.catalog'), 'no connect since the rebuilt snapshot').toHaveLength(0);
    // The same account breaking and then being reconnected keeps its identity but changes its state; each change
    // rebuilds the snapshot once, so the catalog's account health is never stale (REVIEW-DELTA6 F1).
    for (const status of ['needs_reauth', 'connected'] as const) {
      await act(async () => storage.setState((state) => ({ profile: { ...state.profile, connectedAccountsV4:
        (state.profile.connectedAccountsV4 ?? []).map(row => ({ ...row, status })) } })));
      execute.mockClear();
      await act(async () => current.suggestAgain('Keep it small'));
      await waitForHomeGovernance(() => expect(calls('execution.run.start')).toHaveLength(1));
      await waitForHomeGovernance(() => expect(current.view.kind).toBe('recommendations'));
      expect(calls('deployments.suggestions.catalog'), `after the account became ${status}`).toHaveLength(1);
    }
  } finally { await screen.unmount(); await fixture.dispose(); }
});

it.each(['github', 'bitbucket'] as const)('connects the declared %s service, keeps the draft, and rechecks the SCM owner', async (providerKind) => {
  suggestionBoundary({ deploymentSuggestionForges: async () => [{ providerKind, title: providerKind }] });
  const rpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
  const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
  const { DaemonContributionRegistryProjectionDescribeResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
  const service = { pluginId: 'example.forge.accounts', localId: 'publisher' };
  const id = `example.forge.hosting/${providerKind}`;
  const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
    protocolVersion: 1,
    projection: { v: 2, generation: 1, familiesById: {
      scmBackends: { family: 'scmBackends', entriesById: {} },
      scmHostingProviders: { family: 'scmHostingProviders', entriesById: {
        [id]: { id, localId: providerKind, pluginId: 'example.forge.hosting', kind: providerKind, authService: service },
      } },
    } },
  });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const { machineScmHostingRepositoryDescribePublishTargets: describeTargets } = await import('@/sync/ops/scm/machineScm');
  const { ScmHostingRepositoryDescribePublishTargetsResponseSchema } = await import('@happier-dev/protocol/scm');
  const { Modal } = await import('@/modal');
  const { fixture, screen, onClose } = await openDescribe('new-app-starter-connect');
  const fallback = vi.mocked(describeTargets).getMockImplementation();
  const machineRpc = rpc.machineRpcWithServerScope;
  const describeProjection = vi.spyOn(rpc, 'machineRpcWithServerScope').mockImplementation(request =>
    request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
      ? Promise.resolve(projection) : machineRpc(request));
  try {
    const scope = storage.getState().settingsScope;
    if (!scope) throw new Error('Expected admitted Home Account');
    const authResponse = ScmHostingRepositoryDescribePublishTargetsResponseSchema.parse({
      success: true, auth: { state: 'authentication_required', profileKind: 'connected_account' },
      defaultRepositoryName: 'rye-orders', targets: [],
    });
    vi.mocked(describeTargets).mockImplementation((...args) =>
      args[1].providerKind === providerKind ? Promise.resolve(authResponse) : fallback!(...args));
    const machine = createMachineFixture({ activeAt: Date.now() });
    await publishMachineInventoryForTest(scope, [machine]);
    await searchStarter(screen);
    await screen.pressByTestIdAsync('newApp.starter:website');
    await screen.pressByTestIdAsync('newApp.continue');
    await act(async () => {
      screen.changeTextByTestId('newApp.description', 'An order page for my bakery.');
      screen.changeTextByTestId('newApp.nameField', 'Rye orders');
    });
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.connectForge')).toBeTruthy());
    await screen.pressByTestIdAsync('newApp.connectForge');
    expect(onClose).not.toHaveBeenCalled();
    await waitForHomeGovernance(() => expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.chrome).toMatchObject({ testID: 'connect-sheet' }));
    const setup = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
    expect(setup?.props).toMatchObject({ request: { scope, service, intent: 'link' } });
    expect(describeProjection).toHaveBeenCalledWith(expect.objectContaining({
      machineId: machine.id, serverId: scope.serverId, accountId: scope.accountId,
      method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
    }));
    vi.mocked(describeTargets).mockClear();
    await act(async () => setup?.onRequestClose?.());
    await waitForHomeGovernance(() => expect(describeTargets).toHaveBeenCalledWith(machine.id, expect.objectContaining({ providerKind }), scope));
    expect(screen.findByTestId('newApp.description')?.props.value).toBe('An order page for my bakery.');
    expect(screen.findByTestId('newApp.nameField')?.props.value).toBe('Rye orders');
  } finally {
    await screen.unmount();
    if (fallback) vi.mocked(describeTargets).mockImplementation(fallback);
    vi.mocked(describeTargets).mockClear();
    describeProjection.mockRestore();
    await standardCleanup();
    await fixture.dispose();
  }
});

it('keeps the manual forge inventory refusal and retries that read', async () => {
  const readForges = vi.fn<NonNullable<Ports['deploymentSuggestionForges']>>()
    .mockRejectedValueOnce(Object.assign(new Error('Forge inventory unavailable'), { code: 'server_target_mismatch' }))
    .mockResolvedValueOnce([{ providerKind: 'github', title: 'GitHub' }]);
  const readTargets = vi.fn(async () => ({ targets, stores: [] }));
  suggestionBoundary({ deploymentSuggestionForges: readForges, deploymentSuggestionTargets: readTargets });
  const { fixture, screen } = await openDescribe('manual-forge-inventory-refusal');
  try {
    await searchStarter(screen);
    await screen.pressByTestIdAsync('newApp.starter:website');
    await screen.pressByTestIdAsync('newApp.continue');
    await waitForHomeGovernance(() => expect(readForges).toHaveBeenCalledTimes(1));
    const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
    const notice = () => screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'newApp.forge.catalogUnavailable');
    await waitForHomeGovernance(() => expect(notice()?.props.details).toEqual(['server_target_mismatch']));
    await screen.pressByTestIdAsync('newApp.forge.catalogRetry');
    await waitForHomeGovernance(() => expect(readForges).toHaveBeenCalledTimes(2));
    await waitForHomeGovernance(() => expect(notice()).toBeUndefined());
    expect(readTargets).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
    await standardCleanup();
    await fixture.dispose();
  }
});

it('keeps the SCM describe refusal with the existing retry', async () => {
  suggestionBoundary({});
  const { machineScmHostingRepositoryDescribePublishTargets: describeTargets } = await import('@/sync/ops/scm/machineScm');
  const { SCM_OPERATION_ERROR_CODES } = await import('@happier-dev/protocol/scm');
  const fallback = vi.mocked(describeTargets).getMockImplementation();
  vi.mocked(describeTargets).mockResolvedValue({
    success: false, error: 'Target refused',
    errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, actionErrorCode: 'server_target_mismatch',
  });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const { fixture, screen } = await openDescribe('forge-describe-refusal');
  try {
    const scope = storage.getState().settingsScope;
    if (!scope) throw new Error('Expected admitted Home Account');
    await publishMachineInventoryForTest(scope, [createMachineFixture({ activeAt: Date.now() })]);
    await searchStarter(screen);
    await screen.pressByTestIdAsync('newApp.starter:website');
    await screen.pressByTestIdAsync('newApp.continue');
    await waitForHomeGovernance(() => expect(describeTargets).toHaveBeenCalledTimes(1));
    const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
    const notice = () => screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'newApp.forge.describeUnavailable');
    await waitForHomeGovernance(() => expect(notice()?.props.details).toEqual(['server_target_mismatch']));
    vi.mocked(describeTargets).mockClear();
    await screen.pressByTestIdAsync('newApp.recheckGithub');
    await waitForHomeGovernance(() => expect(describeTargets).toHaveBeenCalledTimes(1));
  } finally {
    vi.mocked(describeTargets).mockReset();
    if (fallback) vi.mocked(describeTargets).mockImplementation(fallback);
    await screen.unmount();
    await standardCleanup();
    await fixture.dispose();
  }
});

it('F5: Code lives on offers only forges that pair with the target, describes each once on open, and a choice reads and writes nothing', async () => {
  const pairing: DeploySuggestionCatalogV1['targets'] = [{ ...targets[0]!, sources: { gitIntegration: ['github', 'bitbucket'], upload: false } }];
  suggestionBoundary({
    deploymentSuggestionTargets: async () => ({ targets: pairing, stores: [] }),
    // GitLab can create a repository but this target can't deploy from it, so it is never offered.
    deploymentSuggestionForges: async () => [{ providerKind: 'github', title: 'GitHub' },
      { providerKind: 'bitbucket', title: 'Bitbucket' }, { providerKind: 'gitlab', title: 'GitLab' }],
    executionRunWait: async () => ({ ok: true, status: 'succeeded', result: terminal({ recommendations: [recommendation] }) }),
  });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const { machineScmHostingRepositoryDescribePublishTargets: describeTargets } = await import('@/sync/ops/scm/machineScm');
  const { ScmHostingRepositoryDescribePublishTargetsResponseSchema } = await import('@happier-dev/protocol/scm');
  vi.mocked(describeTargets).mockImplementation(async (_machineId, request) => {
    const kind = (request as { providerKind: string }).providerKind;
    const title = kind === 'github' ? 'GitHub' : 'Bitbucket';
    return ScmHostingRepositoryDescribePublishTargetsResponseSchema.parse({
      success: true, defaultRepositoryName: 'bakery', auth: { state: 'authenticated', profileKind: 'connected_account' },
      targets: [{ provider: { id: `happier.scm.forge.${kind}/${kind}`, kind, displayName: title, baseUrl: `https://${kind}.example.test`,
        urlSafety: { allowedSchemes: ['https:'] } }, owner: `${kind}-team`, ownerKind: 'org', label: `${kind}-team`, isDefault: true,
        supportedVisibilities: ['private'], supportedRemoteUrlKinds: ['https'] }],
    });
  });
  const { fixture, screen } = await openDescribe('auto-forge');
  try {
    const scope = storage.getState().settingsScope;
    if (!scope) throw new Error('Expected admitted Home Account');
    await publishMachineInventoryForTest(scope, [createMachineFixture({ activeAt: Date.now() })]);
    await enterAutoDescription(screen);
    await act(async () => screen.changeTextByTestId('newApp.auto.description', 'A bakery page'));
    await screen.pressByTestIdAsync('newApp.auto.suggest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.useSetup')?.props.disabled).toBe(false));
    vi.mocked(describeTargets).mockClear();
    await screen.pressByTestIdAsync('newApp.auto.useSetup');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.forge')).toBeTruthy());
    expect(menu(screen, 'newApp.forge')?.props.items.map((item: { id: string }) => item.id)).toEqual(['github', 'bitbucket']);
    expect(menu(screen, 'newApp.forge')?.props.selectedId, 'GitHub is the default').toBe('github');
    await waitForHomeGovernance(() => expect(row(screen, 'newApp.repository')?.props.subtitle).toContain('github-team/'));
    const describedKinds = () => vi.mocked(describeTargets).mock.calls.map(([, request]) =>
      (request as { providerKind: string }).providerKind);
    expect(describedKinds()).toEqual(['github']);
    await act(async () => menu(screen, 'newApp.forge')!.props.onOpenChange(true));
    expect(describedKinds()).toEqual(['github', 'bitbucket']);
    execute.mockClear();
    await act(async () => { menu(screen, 'newApp.forge')!.props.onSelect('bitbucket'); });
    expect(menu(screen, 'newApp.forge')?.props.selectedId).toBe('bitbucket');
    expect(row(screen, 'newApp.repository')?.props.subtitle).toContain('bitbucket-team/');
    expect(vi.mocked(describeTargets), 'a choice reads nothing more').toHaveBeenCalledTimes(2);
    expect(execute, 'and writes nothing until Create').not.toHaveBeenCalled();
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('a Session suggestion without the person\u2019s words opens with the description empty, and the build brief starts with the words they type (decision 5)', async () => {
  suggestionBoundary({ registryActionExecute: async () => ({ pages: [] }) });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const { machineScmHostingRepositoryDescribePublishTargets: describeTargets } = await import('@/sync/ops/scm/machineScm');
  const { ScmHostingRepositoryDescribePublishTargetsResponseSchema } = await import('@happier-dev/protocol/scm');
  vi.mocked(describeTargets).mockImplementation(async () => ScmHostingRepositoryDescribePublishTargetsResponseSchema.parse({
    success: true, defaultRepositoryName: 'bakery', auth: { state: 'authenticated', profileKind: 'connected_account' },
    targets: [{ provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.example.test',
      urlSafety: { allowedSchemes: ['https:'] } }, owner: 'alice', ownerKind: 'user', label: 'alice', isDefault: true,
      supportedVisibilities: ['private'], supportedRemoteUrlKinds: ['https'] }],
  }));
  const catalog: DeploySuggestionCatalogV1 = {
    starters: [{ id: '["starter","website"]', title: 'Static website', sourceId: 'starter', itemId: 'website',
      deploy: { framework: 'html', output: 'static' } }],
    apps: [], targets, machines: [], stores: [], forges: [{ providerKind: 'github', title: 'GitHub' }],
  };
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://auto-session-host.test',
    { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } }, 'updated', { handleRequest: async () => null });
  const scope = storage.getState().settingsScope;
  if (!scope) throw new Error('Expected admitted Home Account');
  await publishMachineInventoryForTest(scope, [createMachineFixture({ activeAt: Date.now() })]);
  // What a Session host hands over when the agent's check call carried no description: the card, and no words.
  const screen = await renderScreen(<NewAppScreen onClose={vi.fn()}
    suggestion={{ description: '', recommendation: recommendation as never, catalog }} />);
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.nameField')).toBeTruthy());
    expect(screen.findByTestId('newApp.auto.useSetup')).toBeNull();
    expect(screen.findByTestId('newApp.description')?.props.value, 'never the model\u2019s whatToBuild').toBe('');
    await act(async () => screen.changeTextByTestId('newApp.nameField', 'Bakery'));
    await waitForHomeGovernance(() => expect(row(screen, 'newApp.repository')?.props.subtitle).toContain('alice/'));
    expect(screen.findByTestId('newApp.create')?.props.disabled, 'Create asks for the person\u2019s words first').toBe(true);
    await act(async () => screen.changeTextByTestId('newApp.description', '  A page for my bakery\n'));
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.create')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('newApp.create');
    await waitForHomeGovernance(() => expect(calls('projects.starters.create')).toHaveLength(1));
    expect(calls('projects.starters.create')[0]![1]).toMatchObject({ description: '  A page for my bakery\n' });
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it.each(['dialog', 'page'] as const)('opens the created Project with the build composer from a %s', async (host) => {
  // The first message opens on the person's release, so Making can be seen between the two phases it awaits.
  let openFirstMessage: () => void = () => {};
  const firstMessageOpened = new Promise<void>((resolve) => { openFirstMessage = resolve; });
  suggestionBoundary({ registryActionExecute: async () => ({ pages: [] }),
    sessionAuthoringOpen: async () => {
      await firstMessageOpened;
      return { kind: 'opened', draftId: 'draft', destination: 'newSession' };
    } });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const { machineScmHostingRepositoryDescribePublishTargets: describeTargets } = await import('@/sync/ops/scm/machineScm');
  const { ScmHostingRepositoryDescribePublishTargetsResponseSchema } = await import('@happier-dev/protocol/scm');
  vi.mocked(describeTargets).mockImplementation(async () => ScmHostingRepositoryDescribePublishTargetsResponseSchema.parse({
    success: true, defaultRepositoryName: 'bakery', auth: { state: 'authenticated', profileKind: 'connected_account' },
    targets: [{ provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.example.test',
      urlSafety: { allowedSchemes: ['https:'] } }, owner: 'alice', ownerKind: 'user', label: 'alice', isDefault: true,
      supportedVisibilities: ['private'], supportedRemoteUrlKinds: ['https'] }],
  }));
  const catalog: DeploySuggestionCatalogV1 = {
    starters: [{ id: '["starter","website"]', title: 'Static website', sourceId: 'starter', itemId: 'website',
      deploy: { framework: 'html', output: 'static' } }],
    apps: [], targets, machines: [], stores: [], forges: [{ providerKind: 'github', title: 'GitHub' }],
  };
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://auto-page-host.test',
    { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } }, 'updated', { handleRequest: async () => null });
  const scope = storage.getState().settingsScope;
  if (!scope) throw new Error('Expected admitted Home Account');
  // The create Action's own effects (clone, publish, Source, Project) are its tests'; here it answers with its published result.
  const delegate = execute.getMockImplementation()!;
  execute.mockImplementation(async (actionId: string, input: unknown, context: unknown) => actionId === 'projects.starters.create'
    ? { ok: true, result: { kind: 'created', projectId: 'project', sourceId: 'source', repositoryUrl: 'https://github.example.test/alice/bakery',
        workspace: { serverId: scope.serverId, machineId: 'devbox', workspaceId: 'workspace', rootPath: '/home/alice/src/bakery' },
        sessionHandoff: { machineId: 'devbox', directory: '/home/alice/src/bakery', initialMessage: (input as { description: string }).description } } }
    : delegate(actionId as never, input as never, context as never));
  await publishMachineInventoryForTest(scope, [createMachineFixture({ activeAt: Date.now() })]);
  storage.getState().activateProjectAccountRowsScope(scope);
  storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
    workspaceRefs: [{ id: 'workspace', serverId: scope.serverId, machineId: 'devbox', rootPath: '/home/alice/src/bakery',
      projectKey: 'project', createdAtMs: 1, source: { sourceId: 'source', revision: 1 } }],
    relationships: [], organizations: [], revisionsByPhysicalKey: {} });
  const onClose = vi.fn();
  routerMock.spies.push.mockClear();
  const screen = await renderScreen(<NewAppScreen onClose={host === 'dialog' ? onClose : undefined}
    suggestion={{ description: 'A page for my bakery', recommendation: recommendation as never, catalog }} />);
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.nameField')).toBeTruthy());
    expect(screen.findByTestId('newApp.auto.useSetup')).toBeNull();
    await act(async () => screen.changeTextByTestId('newApp.nameField', 'Replay 50 Reviewed Bakery'));
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.create')?.props.disabled).toBe(false));
    execute.mockClear();
    await screen.pressByTestIdAsync('newApp.create');
    await waitForHomeGovernance(() => expect(calls('session.authoring.open')).toHaveLength(1));
    // Making shows the two phases it awaits: made, and the first message opening (DESIGN-ACCEPT-4 M1).
    const { PlanChecklistCard } = await import('@/components/systemTasks/planChecklist/PlanChecklistCard');
    await waitForHomeGovernance(() => {
      const making = screen.findAllByType(PlanChecklistCard).find((node) => node.props.testID === 'newApp.making');
      expect(making?.props.executionById).toMatchObject({ create: { status: 'done' }, open: { status: 'running' } });
    });
    expect(screen.getTextContent()).toContain('alice\u2060/\u2060replay\u201150\u2011reviewed\u2011bakery');
    await act(async () => openFirstMessage());
    expect(calls('projects.starters.create')).toHaveLength(1);
    expect(routerMock.spies.push).toHaveBeenCalledWith(expect.stringContaining('/projects/workspace'));
    if (host === 'dialog') {
      await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledOnce());
      expect(routerMock.spies.push.mock.invocationCallOrder[0]).toBeLessThan(onClose.mock.invocationCallOrder[0]!);
    } else {
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Project ready'));
      expect(screen.findByTestId('newApp.creating')).toBeNull();
      expect(screen.findByTestId('newApp.startBuilding')).toBeNull();
      expect(screen.getTextContent()).toContain('Your agent starts building when you send its first message.');
    }
    expect(calls('session.authoring.open')[0]?.[1]).toMatchObject({
      seed: { prompt: 'A page for my bakery', origin: { kind: 'project', workspace: { workspaceId: 'workspace' } } },
    });
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

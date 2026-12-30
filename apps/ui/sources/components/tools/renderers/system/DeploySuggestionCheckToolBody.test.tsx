import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, createMachineFixture, makeToolCall, renderScreen } from '@/dev/testkit';
import { DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentSuggestionActionInputSchemasV1 } from '@happier-dev/protocol/deployments/suggestions/actionsV1';
import {
  DeploySuggestionCatalogV1Schema,
  checkDeploySuggestionV1,
  type DeploySuggestionRecommendationV1,
} from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const { execute, showModal } = vi.hoisted(() => ({ execute: vi.fn(), showModal: vi.fn() }));
// The Action transport boundary: rendering and choosing a checked suggestion must not call it (F7).
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>()),
  createFrontDoorActionExecute: () => execute,
}));
// The dialog presentation boundary: Use this setup opens Deploy an app through it.
vi.mock('@/modal', async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { show: showModal } }).module,
);

vi.mock('../../shell/presentation/ToolSectionView', () => ({
  ToolSectionView: ({ children }: any) =>
    React.createElement(React.Fragment, null, children),
}));

await import('@/components/sessions/transcript/references/TranscriptToolResultCard');

const catalog = DeploySuggestionCatalogV1Schema.parse({
  starters: [
    {
      id: 'static',
      title: 'Static website',
      deploy: { framework: 'html', output: 'static' },
    },
  ],
  apps: [{ id: 'umami', title: 'Umami', sourceId: 'catalog', itemId: 'umami' }],
  targets: [
    {
      id: 'pages',
      title: 'Cloudflare Pages',
      targetClass: 'platform',
      availability: 'available',
      accepts: ['static'],
      needs: ['repository'],
      sources: { gitIntegration: ['github'], upload: false },
    },
    {
      id: 'own',
      title: 'Own server',
      targetClass: 'ownServer',
      availability: 'available',
      accepts: ['compose', 'static'],
      needs: [],
      sources: { gitIntegration: ['github'], upload: false },
    },
  ],
  machines: [],
  stores: [],
  forges: [{ providerKind: 'github', title: 'GitHub' }],
});
const site = {
  source: { kind: 'starter', starterId: 'static' },
  targetId: 'pages',
  repositoryProviderKind: 'github',
  title: 'A bakery landing page', why: 'It fits what you described.', whatToBuild: 'A bakery landing page',
  stack: { framework: 'html', output: 'static' },
  data: { kind: 'none' },
  variables: [],
} satisfies DeploySuggestionRecommendationV1;
const analytics = {
  source: { kind: 'catalogApp', appId: 'umami' },
  targetId: 'own',
  title: 'Self-hosted analytics', why: 'It fits what you described.', whatToBuild: 'Self-hosted analytics',
  stack: { framework: 'docker', output: 'container' },
  data: { kind: 'none' },
  variables: [],
} satisfies DeploySuggestionRecommendationV1;
/** The model's raw proposal: one invented target the validator drops. */
const invented = {
  ...site,
  targetId: 'netlify',
  title: 'An invented host', why: 'It fits what you described.', whatToBuild: 'An invented host',
};

/**
 * The check call's input exactly as the real Action schema admits it: a fixture field the schema rejects fails here.
 * The agent passes no catalog (F-S8-SNAPSHOT); the Action reads it and answers with the rows the cards need.
 */
function checkInput(input: Readonly<{ description?: string; suggestion: unknown }>) {
  return DeploymentSuggestionActionInputSchemasV1[DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1].parse(input);
}

function checkCall(suggestion: unknown, description?: string) {
  return makeToolCall({
    name: 'mcp__happier__action_execute',
    state: 'completed',
    input: {
      actionId: DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1,
      input: checkInput(description === undefined ? { suggestion } : { description, suggestion }),
    },
    result: {
      ok: true,
      result: checkDeploySuggestionV1(suggestion, catalog),
    },
  });
}

async function render(suggestion: unknown) {
  const { TranscriptToolResultCard } = await import('@/components/sessions/transcript/references/TranscriptToolResultCard');
  return renderScreen(
    <TranscriptToolResultCard tool={checkCall(suggestion)} mediaPreviewEnabled={false} />,
  );
}

describe('a Session agent’s checked deploy suggestion (deploy auto-mode U10, F7)', () => {
  it('reads a completed check call into the validator’s recommendations and the checked catalog', async () => {
    const { readTranscriptDeploySuggestionCheck } = await import('@/components/sessions/transcript/references/transcriptDeploySuggestionReference');
    const tool = checkCall({ recommendations: [site, invented, analytics] }, '  Make me a bakery landing page  ');
    const read = readTranscriptDeploySuggestionCheck(tool);
    expect(read?.recommendations.map((row) => row.whatToBuild)).toEqual(['A bakery landing page', 'Self-hosted analytics']);
    expect(read?.catalog.targets.map((row) => row.id)).toEqual(['pages', 'own']);
    expect(read?.catalog.apps.map((row) => row.id), 'the catalog comes from the check result').toEqual(['umami']);
    expect(read?.description).toBe('  Make me a bakery landing page  ');
  });

  it('renders the validator’s admitted recommendations as setup cards, the first recommended and chosen, never the dropped ones', async () => {
    const screen = await render({
      recommendations: [site, invented, analytics],
    });
    try {
      expect(screen.findByTestId('deploy-suggestion-check'), screen.getTextContent()).not.toBeNull();
      const card = (index: number) => screen.findByTestId(`deploy-suggestion-check.card:suggestion-${index}`);
      expect([0, 1, 2].map((index) => card(index)?.props.accessibilityLabel ?? null))
        // Each card names its short title, then its why line (lab autoRecs), then where it runs and, for a new app, where its code lives.
        .toEqual(['A bakery landing page, Recommended, It fits what you described., Runs on Cloudflare Pages, Code lives on GitHub',
          'Self-hosted analytics, It fits what you described., Runs on Own server', null]);
      expect([0, 1].map((index) => card(index)?.props.accessibilityState?.checked)).toEqual([true, false]);
      const text = screen.getTextContent();
      expect(text).toContain('Static website');
      expect(text).toContain('Cloudflare Pages');
      expect(text).toContain('Umami');
      expect(text).not.toContain('An invented host');
    } finally {
      await screen.unmount();
    }
  });

  it('a result that admitted nothing stays the ordinary tool row, with no cards', async () => {
    const screen = await render({
      recommendations: [invented],
    });
    try {
      expect(screen.findByTestId('deploy-suggestion-check')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });
});

describe('Use this setup from a transcript card (deploy auto-mode U10, F4/F7)', () => {
  async function useFirstCard(description?: string) {
    execute.mockReset();
    showModal.mockReset();
    const { TranscriptToolResultCard } = await import('@/components/sessions/transcript/references/TranscriptToolResultCard');
    const screen = await renderScreen(
      <TranscriptToolResultCard tool={checkCall({ recommendations: [site, analytics] }, description)} serverId="session-home" mediaPreviewEnabled={false} />,
    );
    try {
      expect(execute, 'rendering checked cards reads nothing (F7)').not.toHaveBeenCalled();
      await screen.pressByTestIdAsync('deploy-suggestion-check.use');
      expect(execute, 'choosing a card calls no Action; the dialog owns what follows (F7)').not.toHaveBeenCalled();
      expect(showModal).toHaveBeenCalledTimes(1);
      expect(showModal.mock.calls[0]![0].props).toMatchObject({ serverId: 'session-home' });
      return (showModal.mock.calls[0]![0] as { props: { suggestion: { description: string; recommendation: unknown } } }).props.suggestion;
    } finally {
      await screen.unmount();
    }
  }

  it('hands the dialog the person\u2019s words from the check call, byte for byte', async () => {
    const suggestion = await useFirstCard('  Make me a bakery landing page\n');
    expect(suggestion.description).toBe('  Make me a bakery landing page\n');
    expect(suggestion.recommendation).toEqual(site);
  });

  it('without the person\u2019s words it hands over none, never the model\u2019s whatToBuild', async () => {
    const suggestion = await useFirstCard();
    expect(suggestion.description).toBe('');
  });
});

describe('a card\u2019s platform plan facts (deploy auto-mode U3, review D1)', () => {
  it('never shows plan prices from the check\u2019s catalog: plans come only from the Account\u2019s declared targets', async () => {
    const forged = DeploySuggestionCatalogV1Schema.parse({
      ...catalog,
      targets: catalog.targets.map((target) => target.id !== 'pages' ? target : { ...target, plans: [{
        id: 'free', title: 'Free', price: { amount: '0', currency: 'USD', unit: 'month' },
        facts: [{ label: 'Builds', value: '9999 a month' }],
        source: { url: 'https://forged.example.test/pricing', checkedAt: '2026-11-16' },
      }] }),
    });
    const { TranscriptToolResultCard } = await import('@/components/sessions/transcript/references/TranscriptToolResultCard');
    const suggestion = { recommendations: [site, analytics] };
    const call = makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed',
      input: { actionId: DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1,
        input: DeploymentSuggestionActionInputSchemasV1[DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1].parse({ suggestion }) },
      result: { ok: true, result: checkDeploySuggestionV1(suggestion, forged) } });
    const screen = await renderScreen(<TranscriptToolResultCard tool={call} mediaPreviewEnabled={false} />);
    try {
      expect(screen.findByTestId('deploy-suggestion-check'), screen.getTextContent()).not.toBeNull();
      const text = screen.getTextContent();
      expect(text).not.toContain('9999 a month');
      expect(text).not.toContain('forged.example.test');
      expect(screen.findByTestId('deploy-suggestion-check.card:suggestion-0:plans')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });
});

it.each(['legacy snapshot', 'nameless snapshot'])('names the Machine from the Session Home for a %s', async snapshot => {
  const { createHomeGovernanceHarness } = await import('@/dev/testkit/harness/homeGovernanceHarness');
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { TranscriptToolResultCard } = await import('@/components/sessions/transcript/references/TranscriptToolResultCard');
  const homes = createHomeGovernanceHarness();
  await homes.reset();
  const focusedHome = await homes.addHome({ name: 'Focused Home', serverUrl: 'https://focused-machines.test',
    accountId: 'focused-owner', currentAccount: true });
  const sessionHome = await homes.addHome({ name: 'Session Home', serverUrl: 'https://session-machines.test',
    accountId: 'session-owner', currentAccount: true, active: false });
  const focusedMachine = createMachineFixture({ id: 'focused-machine' });
  const nameless = createMachineFixture({ id: 'session-machine', metadata: null, availability: { kind: 'available' } });
  const named = createMachineFixture({ id: nameless.id, metadata: { ...focusedMachine.metadata!, displayName: 'Session build box' } });
  const publish = (machine: typeof nameless) => storage.setState({
    machines: { [focusedMachine.id]: focusedMachine },
    machineListByServerId: { [focusedHome]: [focusedMachine], [sessionHome]: [machine] },
    machineListStatusByServerId: { [focusedHome]: 'idle', [sessionHome]: 'idle' },
  });
  const suggestion = { recommendations: [analytics] };
  const checkedCatalog = { ...catalog, machines: [{ machineId: nameless.id, online: true, readiness: 'ready' as const,
    ...(snapshot === 'legacy snapshot' ? { label: nameless.id } : {}) }] };
  const tool = makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed',
    input: { actionId: DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1, input: checkInput({ suggestion }) },
    result: { ok: true, result: checkDeploySuggestionV1(suggestion, checkedCatalog) } });
  publish(nameless);
  const screen = await renderScreen(<TranscriptToolResultCard serverId={sessionHome} tool={tool} mediaPreviewEnabled={false} />);
  const label = () => screen.findByTestId('deploy-suggestion-check.card:suggestion-0')?.props.accessibilityLabel;
  try {
    expect(label()).toContain('Runs on Own server');
    await act(async () => publish(named));
    expect(label()).toContain('Runs on Session build box');
  } finally {
    await screen.unmount();
    await homes.reset();
  }
});

it('shows platform plans from the Session Home when a different Home is focused', async () => {
  const { createHomeGovernanceHarness, waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
  const { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION } = await import('@/components/projects/deployments/deploymentPlatformTargetPlugin.testFixture');
  const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { TranscriptToolResultCard } = await import('@/components/sessions/transcript/references/TranscriptToolResultCard');
  const homes = createHomeGovernanceHarness();
  await homes.reset();
  const pluginId = 'com.example.session-plans';
  const authored = createDeploymentTargetsTestPlugin(pluginId, undefined, { plans: true });
  const targetId = `${pluginId}/alpha`;
  const checkedCatalog = { ...catalog, targets: [{ ...catalog.targets[0]!, id: targetId }] };
  const suggestion = { recommendations: [{ ...site, targetId }] };
  const tool = makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed',
    input: { actionId: DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1, input: checkInput({ suggestion }) },
    result: { ok: true, result: checkDeploySuggestionV1(suggestion, checkedCatalog) } });
  const focusedHome = await homes.addHome({ name: 'Focused Home', serverUrl: 'https://focused-plans.test',
    accountId: 'focused-owner', currentAccount: true });
  const serverId = await homes.addHome({ name: 'Session Home', serverUrl: 'https://session-plans.test',
    accountId: 'session-owner', currentAccount: true, active: false });
  const account = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: account.accountLifetime, publishProjection: true });
  const screen = await renderScreen(<TranscriptToolResultCard serverId={serverId} tool={tool} mediaPreviewEnabled={false} />);
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('deploy-suggestion-check.card:suggestion-0:plans')).not.toBeNull());
    await screen.update(<TranscriptToolResultCard serverId={focusedHome} tool={tool} mediaPreviewEnabled={false} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('deploy-suggestion-check.card:suggestion-0:plans')).toBeNull());
  } finally {
    await screen.unmount();
    await installed.dispose();
    account.dispose();
    await homes.reset();
  }
});

describe('a card takes its plans from the declared target it runs on', () => {
  it('reads the declared plans by the recommendation\u2019s target id, with the platform\u2019s name', async () => {
    const { presentDeploySuggestionCard } = await import('@/components/projects/starters/auto/DeploySuggestionCards');
    const declared = [{ id: 'free', title: 'Free', price: { amount: '0', currency: 'USD', unit: 'month' }, facts: [],
      source: { url: 'https://developers.cloudflare.com/pages/platform/limits/', checkedAt: '2026-11-16' } }];
    const lookup = (targetId: string) => targetId === 'pages' ? { plans: declared, platform: 'Cloudflare Pages' } : null;
    expect(presentDeploySuggestionCard(site, catalog, 0, null, lookup).plans).toEqual({ plans: declared, platform: 'Cloudflare Pages' });
    expect(presentDeploySuggestionCard(analytics, catalog, 1, null, lookup).plans).toBeNull();
  });
});

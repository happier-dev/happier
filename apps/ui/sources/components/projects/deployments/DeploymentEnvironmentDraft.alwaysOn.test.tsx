import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEPLOY_HOST_DOCKER_ITEM } from '@happier-dev/protocol/deployments/deployHostReadiness';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { OWN_SERVER_DEPLOYMENT_TARGET_V1 } from '@happier-dev/deployments';
import { lookedAfterByChoiceId } from '@happier-dev/plugin-ui/components';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);

// The Home (plan, Always-On Actions, Create through its Machine Action ingress) is the HTTP boundary; the draft, the
// "Looked after by" hook, its sequence and the Action front door run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
type DeploymentDraftFrame = import('./DeploymentEnvironmentDraft').DeploymentDraftFrame;
const { useDeploymentProjectChoice } = await import('./DeploymentProjectChoice');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
const { HappierFieldRow } = await import('@happier-dev/plugin-ui/presentation');
const { createDeploymentActions } = await import('./deploymentActions');
const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { DeploymentEnvironmentCreatePreviewV1Schema, DeploymentEnvironmentCreateIntentInputV1Schema } =
  await import('@happier-dev/protocol/deployments/deploymentActionsV1');
const { t } = await import('@/text');
await import('@/sync/ops/actions/defaultActionExecutor');

const ENROLLMENT_PATH = '/v1/machines/always-on/enrollment/set';
const ADD_ON_PATH = '/v1/billing/always-on/add-ons/set';
const CHECKOUT_URL = 'https://checkout.example/always-on';
const BASE_LIMITS = {
  sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
  artifactStorageBytes: null, includedManagedServers: null, includedServerMonitors: null,
} satisfies AccountPlanResponseV1['limits'];
const ALWAYS_ON_LIMITS = { ...BASE_LIMITS, includedManagedServers: 3, includedServerMonitors: 25 };

function plan(state: 'free' | 'proAtLimit'): AccountPlanResponseV1 {
  const active = state === 'proAtLimit';
  const enrolled = active ? ['other-1', 'other-2', 'other-3'] : [];
  return {
    plan: active ? { id: 'always-on', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true,
      graceEndsAt: null, overdue: false } : null,
    limits: active ? { ...ALWAYS_ON_LIMITS, managedServers: 3 } : BASE_LIMITS,
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
    offers: {
      baseLimits: BASE_LIMITS, graceDays: 0, teams: null, supporter: null, portalUrl: null, billingReference: 'account',
      plans: [{ id: 'always-on', name: 'Pro', limits: ALWAYS_ON_LIMITS,
        prices: [{ interval: 'month', amountMinor: 1900, currency: 'USD', checkoutUrl: CHECKOUT_URL }] }],
      alwaysOn: {
        homeKind: 'cloud', homeName: 'Fathom Cloud',
        alwaysOn: { status: active ? 'active' : 'available', monthlyPriceCents: 1900, currency: 'USD' },
        managedServers: { active: enrolled.length, included: 3, addOnUnits: 0, unitPriceCents: 400,
          enrolledMachines: enrolled.map(machineId => ({ machineId, canControlPower: false })) },
        serverMonitors: { active: 0, included: 25, addOnPackSize: 25, addOnUnits: 0, packPriceCents: 500 },
      },
    },
  };
}

const originalPlatform = Platform.OS;
afterEach(() => {
  Platform.OS = originalPlatform;
  vi.unstubAllGlobals();
  resetAccountPlanResourceForTests();
});

async function openSetup(state: 'free' | 'proAtLimit', events: string[]) {
  const serverId = await homes.addHome({
    name: `Deploy Always-On ${state}`, serverUrl: `https://deploy-always-on-${state.toLowerCase()}.example`, accountId: 'alice',
    serverIdentityId: `srv_${'e'.repeat(32)}`, currentAccount: true,
  });
  const account = await captureLazyActionAccountContext(serverId);
  homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
  homes.answer(serverId, '/v1/account/plan', { body: plan(state) });
  homes.answer(serverId, 'POST /v1/billing/checkout', { body: { url: CHECKOUT_URL } });
  homes.answer(serverId, ADD_ON_PATH, { select: () => { events.push('addOn'); return undefined; },
    body: { ok: true, kind: 'updated', units: 1 } });
  homes.answer(serverId, ENROLLMENT_PATH, { select: () => { events.push('enroll'); return undefined; },
    body: { ok: true, machineId: 'runtime', enabled: true, canControlPower: false } });
  await answerExternalActionAccountForHome(homes, serverId, {
    machineId: 'runtime', installationId: 'runtime-installation', actionId: 'machines.setup.plan', tokenEpoch: 0,
    requesterInvocation: 'none',
    execute: () => ({
      targets: [{ homeId: `srv_${'e'.repeat(32)}`, machineId: 'runtime', plan: {
        desiredRevision: 0, sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }],
        exclusions: [], support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
      } }],
      review: { machineId: 'runtime', machines: [{ machineId: 'runtime', online: true }] },
    }),
  });
  await answerExternalActionAccountForHome(homes, serverId, {
    machineId: 'runtime', installationId: 'runtime-installation', actionId: 'deployments.environments.create', tokenEpoch: 0,
    execute: (input) => {
      events.push('create');
      const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
        DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
      return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
        contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 }, review: { creationDefaults: {
          values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 1 },
          sources: { controllerMachineId: 'builtin', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
    },
  });
  await publishMachineInventoryForTest(account.accountLifetime.scope, [
    createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
  ]);
  const frames: DeploymentDraftFrame[] = [];
  const actions = createDeploymentActions(account.accountLifetime);
  function Draft() {
    const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
    return (
      <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
        definitionKind="compose" initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id} phone={false} actions={actions}
        steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />
    );
  }
  const screen = await renderScreen(<Draft />);
  const frame = () => frames[frames.length - 1]!;
  const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  const input = (id: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === id);
  await settle(() => expect(frame().primary.disabled).toBe(false));
  await act(async () => frame().press());
  await settle(() => expect(frame().step).toBe('configure'));
  await act(async () => input('project-deployments.draft.project.newName')!.props.onChangeText('Operations'));
  await act(async () => input('project-deployments.draft.composeDocument')!.props.onChangeText('services:\n  web:\n    image: nginx:stable\n'));
  const field = () => screen.root.findAll(node => node.props.testID === 'project-deployments.draft.lookedAfterBy'
    && typeof node.props.onSelect === 'function')[0];
  await settle(() => expect(field()).toBeDefined());
  const has = (testID: string) => screen.root.findAll(node => node.props.testID === testID).length > 0;
  const unmount = async () => {
    await screen.unmount();
    standardCleanup();
    account.dispose();
  };
  return { screen, frame, settle, field, has, unmount };
}

describe('Deploy Setup "Looked after by" (lab f-d3/f-d5)', () => {
  it('skips the Home plan read on an empty new deployment draft', async () => {
    const previous = storage.getState();
    const serverId = await homes.addHome({
      name: 'Deployment plan demand', serverUrl: 'https://deploy-plan-demand.example', accountId: 'alice',
      serverIdentityId: `srv_${'c'.repeat(32)}`, currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
    homes.answer(serverId, '/v1/account/plan', { body: plan('free') });
    function Draft() {
      const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
      return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
        definitionKind="compose" phone={false} onDiscard={() => {}} onApprovalRequested={() => {}} onSaved={() => {}} />;
    }
    const screen = await renderScreen(<Draft />);
    const countPlanReads = () => homes.requestsFor('/v1/account/plan').length;
    try {
      expect(screen.findByTestId('project-deployments.draft.header')).not.toBeNull();
      await act(async () => {});
      expect(countPlanReads()).toBe(0);
    } finally {
      await screen.unmount();
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('Pro at its limit: pairs the field with Machine, names the added server, buys it and enrolls before Create', async () => {
    const previous = storage.getState();
    const events: string[] = [];
    const view = await openSetup('proAtLimit', events);
    try {
      const pair = view.screen.findAllByType(HappierFieldRow).find(row => row.props.testID === 'project-deployments.draft.pair.target');
      expect(pair?.findAll(node => node.props.testID === 'project-deployments.draft.lookedAfterBy').length).toBeGreaterThan(0);
      expect(view.has('project-deployments.draft.billing')).toBe(false);

      await act(async () => view.field()!.props.onSelect(lookedAfterByChoiceId({ kind: 'home' })));
      expect(view.has('project-deployments.draft.billing')).toBe(true);
      await view.settle(() => expect(view.frame().primary.title).toBe(t('alwaysOnLookAfter.addServerAndDeploy', { price: '$4' })));

      await view.settle(() => expect(view.frame().primary.disabled).toBe(false));
      await act(async () => view.frame().press());
      // Create (its preview, then the commit) runs only after the server is bought and the Machine enrolled.
      await view.settle(() => expect(events).toContain('create'));
      expect(events.slice(0, 3)).toEqual(['addOn', 'enroll', 'create']);
      const requests = homes.requests.filter(request => request.serverUrl === 'https://deploy-always-on-proatlimit.example'
        && (request.path === ADD_ON_PATH || request.path === ENROLLMENT_PATH))
        .map(({ path, input }) => ({ path, input }));
      expect(requests).toEqual([
        { path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } },
        { path: ENROLLMENT_PATH, input: { machineId: 'runtime', enabled: true } },
      ]);
    } finally {
      await view.unmount();
      storage.setState(previous);
    }
  });

  it.each(['ios', 'android'] as const)('Free on %s: the primary never names a price, waits, and the Home row says what it needs (App Store 3.1.1(a))', async (os) => {
    const previous = storage.getState();
    const events: string[] = [];
    const view = await openSetup('free', events);
    Platform.OS = os;
    try {
      await act(async () => view.field()!.props.onSelect(lookedAfterByChoiceId({ kind: 'home' })));
      await view.settle(() => expect(view.frame().primary.title).toBe(t('newApp.deploy.deploy')));
      expect(view.frame().primary.disabled).toBe(true);
      const notice = view.screen.root.findAll(node => node.props.testID === 'project-deployments.draft.lookedAfterBy.notice'
        && typeof node.props.title === 'string')[0];
      expect(notice?.props.title).toBe(t('alwaysOnLookAfter.needsAlwaysOn', { home: 'Fathom Cloud' }));
      expect(events).toEqual([]);
    } finally {
      await view.unmount();
      storage.setState(previous);
    }
  });

  it('Free: prices Pro, opens its checkout from the press and creates nothing until the plan is bought', async () => {
    const previous = storage.getState();
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const events: string[] = [];
    const view = await openSetup('free', events);
    try {
      await act(async () => view.field()!.props.onSelect(lookedAfterByChoiceId({ kind: 'home' })));
      expect(view.has('project-deployments.draft.billing')).toBe(true);
      await view.settle(() => expect(view.frame().primary.title).toBe(t('alwaysOnLookAfter.startAndDeploy', { price: '$19' })));

      await view.settle(() => expect(view.frame().primary.disabled).toBe(false));
      await act(async () => view.frame().press());
      await view.settle(() => expect(open).toHaveBeenCalledWith(CHECKOUT_URL, '_blank', 'noopener,noreferrer'));
      expect(events).toEqual([]);
      expect(view.has('project-deployments.draft.lookedAfterBy.notice')).toBe(true);
      expect(view.frame().step).toBe('configure');
    } finally {
      await view.unmount();
      storage.setState(previous);
    }
  });
});

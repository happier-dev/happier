import * as React from 'react';
import { Linking, Platform } from 'react-native';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { BILLING_PLAN_CHANGE_PATH_V1, type AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { MachineSetupPlanInputV1Schema, MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { REPAIR_ACCESS_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { MACHINE_REPAIR_BROKER_HOME_ENROLLMENT_HTTP_PATH_V1 } from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { lookedAfterByChoiceId, type LookedAfterByChoice } from '@happier-dev/plugin-ui/components';

import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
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
// The person's answer to the first-use Cloud Terms prompt; a case that confirms sets it.
const termsPrompt = vi.hoisted(() => ({ accept: false }));
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  const show = createModalModuleMock().spies.show.getMockImplementation()!;
  // The answering show is the spy's own implementation, so afterEach's restoreAllMocks keeps it for every case.
  const boundary = createModalModuleMock({ spies: { show: config => {
    const id = show(config);
    if ('props' in config && config.props && 'onDecision' in config.props) {
      queueMicrotask(() => config.props.onDecision(termsPrompt.accept));
    }
    return id;
  } } });
  return boundary.module;
});

// The Home is the HTTP boundary (plan read, Always-On Actions); the hook, the sequence and the Action front door run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { MachineLookedAfterBySection } = await import('./MachineLookedAfterBySection');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { publishCommittedAppShellPluginUiProjection, readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
await import('@/sync/ops/actions/defaultActionExecutor');

function activeRepairEnrollment(homeId: string) {
  const publicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';
  return { v: 1, brokerId: 'private-broker', bindingId: '70111ae5-2285-4afe-b100-1521de365aae',
    homeId, accountId: 'alice', machineId: 'vps', installationId: 'vps-installation',
    credentialRevision: 1, proofLifetimeMs: 60_000, repairPublicKey: publicKey,
    repairTarget: { address: 'repair.example', port: 22, hostKey: publicKey }, dispatchKeyId: 'dispatch-key',
    brokerDispatchPublicKey: encodeBase64(deriveEd25519KeyPair(new Uint8Array(32).fill(11)).publicKey, 'base64url'),
    signature: encodeBase64(new Uint8Array(64).fill(5), 'base64url') };
}

const REPAIR_STATUS_PATH = MACHINE_REPAIR_BROKER_HOME_ENROLLMENT_HTTP_PATH_V1.replace(':id', 'vps');

const ENROLLMENT_PATH = '/v1/machines/always-on/enrollment/set';
const ADD_ON_PATH = '/v1/billing/always-on/add-ons/set';
const CHECKOUT_URL = 'https://checkout.example/always-on';

const BASE_LIMITS = {
  sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
  artifactStorageBytes: null, includedManagedServers: null, includedServerMonitors: null,
} satisfies AccountPlanResponseV1['limits'];
const ALWAYS_ON_LIMITS = { ...BASE_LIMITS, includedManagedServers: 3, includedServerMonitors: 25 };
const PRO = {
  id: 'always-on', name: 'Pro', limits: ALWAYS_ON_LIMITS,
  prices: [{ interval: 'month' as const, amountMinor: 1900, currency: 'USD', checkoutUrl: CHECKOUT_URL }],
};

type HomeState = 'free' | 'proWithRoom' | 'proAtLimit' | 'proEnrolled' | 'proNeedsRepair' | 'proReadyRepair' | 'selfHosted';

/** The Home's plan for one Always-On state; `enrolled` are the Machines it already looks after. */
function plan(state: HomeState, repairSupported = true): AccountPlanResponseV1 {
  const active = state !== 'free' && state !== 'selfHosted';
  const enrolled = state === 'proWithRoom' ? ['other-1']
    : state === 'proAtLimit' ? ['other-1', 'other-2', 'other-3']
    : state === 'proEnrolled' || state === 'proNeedsRepair' || state === 'proReadyRepair'
      ? ['other-1', 'other-2', 'vps'] : [];
  return {
    plan: active ? { id: 'always-on', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true,
      graceEndsAt: null, overdue: false } : null,
    limits: active ? { ...ALWAYS_ON_LIMITS, managedServers: 3 } : BASE_LIMITS,
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
    offers: {
      baseLimits: BASE_LIMITS, graceDays: 0, plans: state === 'selfHosted' ? [] : [PRO], teams: null, supporter: null, portalUrl: null,
      ...(state === 'selfHosted' ? {} : { billingReference: 'account' as const }),
      ...(state === 'selfHosted' ? {} : { alwaysOn: {
        homeKind: 'cloud' as const, homeName: 'Fathom Cloud',
        alwaysOn: { status: active ? 'active' as const : 'available' as const, monthlyPriceCents: 1900, currency: 'USD' },
        managedServers: { active: enrolled.length, included: 3, addOnUnits: 0, unitPriceCents: 400, ...(repairSupported ? { repairAccessSupported: true as const } : {}),
          enrolledMachines: enrolled.map(machineId => ({ machineId, canControlPower: false,
            ...(machineId === 'vps' && (state === 'proNeedsRepair' || state === 'proReadyRepair')
              ? { repairSetupStatus: state === 'proReadyRepair' ? 'ready' as const : 'needs_setup' as const } : {}) })) },
        serverMonitors: { active: 0, included: 25, addOnPackSize: 25 as const, addOnUnits: 0, packPriceCents: 500 },
      } }),
    },
  };
}

const originalPlatform = Platform.OS;
afterEach(() => {
  termsPrompt.accept = false;
  Platform.OS = originalPlatform;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetAccountPlanResourceForTests();
  standardCleanup();
});

let mounts = 0;
async function mount(state: HomeState, provider: Readonly<{ name: string; canControlPower: boolean }> | null = null,
  cloud = false, linkedRemoteHost = false, repairSupported = true, signedInMode: 'e2ee' | null = null) {
  // One Home per mount: the request log spans the file, so each test reads only its own Home's requests.
  const mountIndex = ++mounts;
  const serverUrl = cloud ? 'https://api.happier.dev' : `https://always-on-${state.toLowerCase()}-${mountIndex}.example`;
  const serverId = await homes.addHome({
    name: `Always-On ${state}`, serverUrl, accountId: 'alice',
    serverIdentityId: `srv_${mountIndex.toString(16).padStart(32, 'a')}`, currentAccount: true,
    ...(signedInMode ? { accountEncryptionMode: signedInMode } : {}),
  });
  homes.answer(serverId, '/v1/account/plan', { body: plan(state, repairSupported) });
  homes.answer(serverId, REPAIR_STATUS_PATH, { body: state === 'proReadyRepair'
    ? { kind: 'active', enrollment: activeRepairEnrollment(`srv_${mountIndex.toString(16).padStart(32, 'a')}`) }
    : { kind: 'not_enrolled' } });
  homes.answer(serverId, 'POST /v1/billing/checkout', { body: { url: CHECKOUT_URL } });
  homes.answer(serverId, '/v1/account/entity-rows/remote-hosts', { body: linkedRemoteHost
    ? { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, hosts: [{
      id: 'remote-vps', name: 'VPS', ssh: { target: 'operator@repair.example', port: 2222, authMode: 'agent' },
      linkedMachineId: 'vps', linkedRelayProfileId: null, createdAt: 1, updatedAt: 1, lastUsedAt: null,
    }] } } } : { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, hosts: [] } } } });
  const account = await captureLazyActionAccountContext(serverId);
  if (state === 'free') {
    const activeAccount = await activateStorageAccountScope(account.accountLifetime.scope);
    onTestFinished(() => activeAccount.dispose());
  }
  const machineRow = createMachineFixture({ id: 'vps', installationId: 'vps-installation', activeAt: Date.now(),
    access: { role: 'manage', resourceMode: 'plain', accessState: 'ready',
      custodian: { accountId: 'alice', displayName: 'Alice' } } });
  homes.answer(serverId, '/v1/machines/vps', { body: { machine: createPlainMachineRowFixture({
    id: 'vps', accountId: 'alice', machine: machineRow,
  }) } });
  await publishMachineInventoryForTest(account.accountLifetime.scope, [machineRow]);
  const section = <MachineLookedAfterBySection serverId={serverId} machineId="vps" machineName="hetzner-vps" online provider={provider}
    accountScope={account.accountLifetime.scope} />;
  const credentials = signedInMode ? await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId }) : null;
  if (signedInMode && !credentials) throw new Error('The fixture Home has no signed-in Account');
  // The Home fixture has already installed these credentials. Present the same
  // AuthContext without starting an unrelated connection and credential refresh.
  const screen = await renderScreen(credentials
    ? <InjectedAuthProvider credentials={credentials}>{section}</InjectedAuthProvider> : section);
  const settle = <T,>(check: () => T) => waitForHomeGovernance(async () => { await act(async () => {}); return check(); });
  // "Who looks after it" (lab f-f5): the caretakers as choice rows, each saying what it does.
  const field = () => {
    const node = screen.root.findAll(candidate => candidate.props.testIDPrefix === 'machine-detail.alwaysOn.lookedAfterBy'
      && typeof candidate.props.onChange === 'function')[0];
    if (!node) throw new Error('missing Who looks after it choice');
    return node;
  };
  const row = (choice: LookedAfterByChoice) => (field().props.options as ReadonlyArray<{ id: string; description?: string; trailing?: string }>)
    .find(option => option.id === lookedAfterByChoiceId(choice));
  const choose = async (choice: LookedAfterByChoice) => { await act(async () => field().props.onChange(lookedAfterByChoiceId(choice))); };
  const has = (testID: string) => screen.root.findAll(candidate => candidate.props.testID === testID).length > 0;
  const text = (testID: string) => screen.root.findAll(candidate => candidate.props.testID === testID)
    .flatMap(node => node.findAll(child => typeof child.children?.[0] === 'string').map(child => String(child.children[0])))
    .join(' ');
  const apply = () => {
    const node = screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.apply'
      && typeof candidate.props.onPress === 'function')[0];
    if (!node) throw new Error('missing apply press');
    return node;
  };
  const actionRequests = () => homes.requests.filter(request => request.serverUrl === serverUrl
    && (request.path === ENROLLMENT_PATH || request.path === ADD_ON_PATH))
    .map(({ path, input }) => ({ path, input }));
  const notice = () => screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.lookedAfterBy.notice'
    && typeof candidate.props.title === 'string')[0]?.props.title as string | undefined;
  await settle(() => field());
  return { serverId, serverUrl, scope: account.accountLifetime.scope, screen, settle, field, row, choose, has, text, apply, actionRequests, notice };
}

describe('Machine page Always-On ("Looked after by", lab f-f1)', () => {
  it('resumes leaving Always-On after broker withdrawal and retains the pending guest cleanup', async () => {
    const view = await mount('proEnrolled');
    const mountIndex = mounts;
    homes.answer(view.serverId, REPAIR_STATUS_PATH, {
      body: { kind: 'withdrawn', remoteCleanup: { kind: 'pending' },
        enrollment: activeRepairEnrollment(`srv_${mountIndex.toString(16).padStart(32, 'a')}`) },
    });
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: false, canControlPower: false } });
    const { resolveAlwaysOnOffer } = await import('@happier-dev/plugin-ui/components');
    const { setMachineLookedAfterByHome } = await import('@/sync/ops/plans/alwaysOnLookAfter');
    const planResponse = plan('proEnrolled');
    const managedServers = planResponse.offers?.alwaysOn?.managedServers;
    if (!managedServers) throw new Error('Expected the Cloud Always-On offer');
    managedServers.repairAccessSupported = true;
    const offer = resolveAlwaysOnOffer({ homeName: 'Fathom Cloud', plan: planResponse });
    await act(async () => {
      await expect(setMachineLookedAfterByHome({ scope: view.scope, offer, machineId: 'vps', enabled: false }))
        .resolves.toEqual({ kind: 'done', repairCleanupPending: true });
    });
    expect(view.actionRequests()).toEqual([{ path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: false } }]);
  });

  it('Free: choosing the Home prices Pro and its press opens that plan\'s checkout, enrolling nothing', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const view = await mount('free');
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(false);

    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(true);
    expect(view.apply().props.title).toBe(t('alwaysOnLookAfter.start', { price: '$19' }));

    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(open).toHaveBeenCalledWith(CHECKOUT_URL, '_blank', 'noopener,noreferrer'));
    expect(view.actionRequests()).toEqual([]);
    expect(homes.requests.find(request => request.serverUrl === view.serverUrl && request.path === '/v1/billing/checkout')?.input).toMatchObject({ product: 'plan:always-on:month' });
    expect(view.has('machine-detail.alwaysOn.lookedAfterBy.notice')).toBe(true);
  });

  it('only changes live Polar billing after the person confirms the plan switch', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const view = await mount('free');
    homes.answer(view.serverId, 'POST /v1/billing/checkout', { status: 409, body: { error: 'polar_subscription_active' } });
    homes.answer(view.serverId, `POST ${BILLING_PLAN_CHANGE_PATH_V1}`, { body: { status: 'changed' } });
    const confirm = vi.mocked(Modal.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const changes = () => homes.requests.filter(({ path, serverUrl }) => path === BILLING_PLAN_CHANGE_PATH_V1 && serverUrl === view.serverUrl);

    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(changes()).toHaveLength(0);
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(changes().map(({ input }) => input)).toEqual([{ offerId: 'always-on' }]));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();
    expect(view.actionRequests()).toEqual([]);
  });

  it('Pro with room: the Home says what it uses with this Machine and its press enrolls it', async () => {
    const view = await mount('proWithRoom');
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: true, canControlPower: false } });
    await view.choose({ kind: 'home' });
    expect(view.row({ kind: 'home' })?.trailing).toBe('Uses 2 of 3');
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(false);
    expect(view.apply().props.title).toBe(t('common.save'));

    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]));
  });

  it('requests repair access when enrolling a Machine linked to a Remote Host', async () => {
    const view = await mount('proWithRoom', null, false, true);
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: true,
      canControlPower: false } });
    const { getRemoteHostCatalogSnapshot } = await import('@/sync/store/settings/remoteHostCatalogSnapshot');
    await view.settle(() => expect(getRemoteHostCatalogSnapshot(view.scope)?.catalog.status).toBe('ready'));
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true, requestRepairAccess: true } },
    ]));
  });

  it('resumes repair review after enrollment was interrupted without choosing an SSH endpoint', async () => {
    const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/machine-recipes/src/manifest');
    const definition = PLUGIN_MANIFEST.contributes.machineRecipes!.find(recipe => recipe.id === REPAIR_ACCESS_RECIPE_REF_V1.recipeId)!;
    const recipeId = `${REPAIR_ACCESS_RECIPE_REF_V1.pluginId}/${REPAIR_ACCESS_RECIPE_REF_V1.recipeId}`;
    const view = await mount('proNeedsRepair', null, false, true);
    onTestFinished(publishCommittedAppShellPluginUiProjection(() => ({ ...EMPTY_PLUGIN_UI_PROJECTION,
      machineRecipesById: { [recipeId]: { id: recipeId, pluginId: REPAIR_ACCESS_RECIPE_REF_V1.pluginId,
        pluginVersion: PLUGIN_MANIFEST.version, definition } },
    })));
    expect(readCurrentAppShellPluginUiProjection({ scope: view.scope, declarationsOnly: true })?.machineRecipesById[recipeId]?.definition.revision)
      .toBe(REPAIR_ACCESS_RECIPE_REF_V1.revision);
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: true,
      canControlPower: false, repairPublicKey: 'ssh-ed25519 AAAA' } });
    homes.answer(view.serverId, '/v1/actions/machines.setup.plan', { select: input => {
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(input);
      const request = MachineSetupPlanInputV1Schema.parse(envelope.input);
      const baseline = MachineSetupPlanResultV1Schema.parse({ desiredRevision: 0,
        sources: [{ kind: 'direct', setup: {} }], exclusions: [], support: [] });
      return { body: { v: 1, actionId: 'machines.setup.plan', requestId: envelope.requestId,
        execution: request.mode === 'effects'
          ? { ok: false, errorCode: 'fixture_stop_after_review', error: 'fixture_stop_after_review' }
          : { ok: true, result: baseline } } };
    } });
    await view.settle(() => expect(view.has('machine-detail.alwaysOn.repairSetup.review')).toBe(true));
    await act(async () => view.screen.pressByTestIdAsync('machine-detail.alwaysOn.repairSetup.review'));
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true, requestRepairAccess: true } },
    ]));
    const review = await view.settle(() => {
      const config = vi.mocked(Modal.show).mock.calls.map(([config]) => config).find(config =>
        'props' in config && config.props && 'onReviewed' in config.props);
      expect(config).toBeDefined();
      return config as unknown as Readonly<{ props: { setup: MachineSetupV1; onReviewed: (setup: MachineSetupV1) => void } }>;
    });
    const inputItem = review.props.setup.items?.[0];
    expect(inputItem).toMatchObject({ kind: 'setupRecipe', selection: {
      ref: REPAIR_ACCESS_RECIPE_REF_V1, inputs: { publicKey: 'ssh-ed25519 AAAA' },
    } });
    if (inputItem?.kind !== 'setupRecipe') throw new Error('Expected repair recipe review');
    expect(inputItem.selection.inputs).toMatchObject({ publicKey: 'ssh-ed25519 AAAA' });
    expect(inputItem.selection.inputs).not.toHaveProperty('repairTarget.address');
    expect(homes.requests.filter(request => request.serverUrl === view.serverUrl
      && request.path === '/v1/actions/machines.setup.plan' &&
      MachineSetupPlanInputV1Schema.parse(ExternalActionRequestEnvelopeV1Schema.parse(request.input).input).mode === 'effects')).toEqual([]);
    const reviewedInputs = { publicKey: 'ssh-ed25519 AAAA', repairTarget: {
      address: 'repair.example', port: 2222 }, administrator: {
      username: 'operator', host: 'laptop', address: '192.0.2.15' }, sshServiceUnit: 'sshd.service' };
    const reviewedSetup: MachineSetupV1 = { ...review.props.setup, items: [{ ...inputItem, selection: {
      ...inputItem.selection, inputs: reviewedInputs,
    } }] };
    await act(async () => review.props.onReviewed(reviewedSetup));
    await view.settle(() => {
      const effects = homes.requests.filter(request => request.serverUrl === view.serverUrl
        && request.path === '/v1/actions/machines.setup.plan').map(request =>
        MachineSetupPlanInputV1Schema.parse(ExternalActionRequestEnvelopeV1Schema.parse(request.input).input))
        .find(request => request.mode === 'effects');
      expect(effects?.sources).toMatchObject([{ kind: 'direct', setup: { items: [{ selection: {
        ref: REPAIR_ACCESS_RECIPE_REF_V1, inputs: reviewedInputs,
      } }] } }]);
    });
  });

  it('keeps linked Machines on the ordinary path when an older Home lacks repair support', async () => {
    const view = await mount('proEnrolled', null, false, true, false);
    expect(view.has('machine-detail.alwaysOn.repairSetup.review')).toBe(false);
    expect(view.has('machine-detail.alwaysOn.repairSetup.ready')).toBe(false);
    expect(view.actionRequests()).toEqual([]);
  });

  it('offers repair review when a Remote Host link arrives after enrollment', async () => {
    const { getRemoteHostCatalogSnapshot } = await import('@/sync/store/settings/remoteHostCatalogSnapshot');
    const { refreshRemoteHostCatalog } = await import('@/sync/engine/settings/remoteHostCatalogEngine');
    const view = await mount('proEnrolled');
    await view.settle(() => expect(getRemoteHostCatalogSnapshot(view.scope)?.catalog.status).toBe('ready'));
    expect(view.has('machine-detail.alwaysOn.repairSetup.review')).toBe(false);
    homes.answer(view.serverId, '/v1/account/entity-rows/remote-hosts', { body: {
      status: 'present', revision: 2, content: { t: 'plain', v: { v: 1, hosts: [{
        id: 'remote-vps', name: 'VPS', ssh: { target: 'operator@repair.example', port: 2222, authMode: 'agent' },
        linkedMachineId: 'vps', linkedRelayProfileId: null, createdAt: 1, updatedAt: 2, lastUsedAt: null,
      }] } },
    } });
    await act(async () => refreshRemoteHostCatalog(view.scope));
    await view.settle(() => expect(view.has('machine-detail.alwaysOn.repairSetup.review')).toBe(true));
    expect(view.actionRequests()).toEqual([]);
  });

  it('shows the broker-confirmed repair readiness without another setup prompt', async () => {
    const view = await mount('proReadyRepair', null, false, true);
    await view.settle(() => expect(view.has('machine-detail.alwaysOn.repairSetup.ready')).toBe(true));
    expect(view.has('machine-detail.alwaysOn.repairSetup.review')).toBe(false);
    expect(view.actionRequests()).toEqual([]);
  });

  it('Pro at its limit: the press names the added server, buys it, then enrolls the Machine', async () => {
    const view = await mount('proAtLimit');
    homes.answer(view.serverId, ADD_ON_PATH, { body: { ok: true, kind: 'updated', units: 1 } });
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: true, canControlPower: false } });
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(true);
    expect(view.apply().props.title).toBe(t('alwaysOnLookAfter.addServer', { price: '$4' }));

    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } },
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]));
  });

  // The Home refuses an add-on purchase until the Account's first Always-On Terms opt-in, and records it in the same
  // Action that buys: the first press carries no confirmation; a confirmed retry carries it.
  const answerAddOnUntilTermsConfirmed = (serverId: string) => homes.answer(serverId, ADD_ON_PATH, {
    select: (input) => (input as { termsAcceptance?: unknown }).termsAcceptance === undefined
      ? { status: 409, body: { ok: false, error: 'terms_acceptance_required' } }
      : { body: { ok: true, kind: 'updated', units: 1 } },
  });

  it('declining first-use Cloud Terms leaves the paid managed-server add-on untouched', async () => {
    const view = await mount('proAtLimit', null, true);
    answerAddOnUntilTermsConfirmed(view.serverId);
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } },
    ]));
    // Nothing else is asked: no confirmed retry, no enrollment.
    await act(async () => {});
    expect(view.actionRequests()).toHaveLength(1);
  });

  it('a cloud-check pack is bought only with the first-use Cloud Terms confirmation in the same Action', async () => {
    const view = await mount('proAtLimit', null, true);
    answerAddOnUntilTermsConfirmed(view.serverId);
    const { resolveAlwaysOnOffer } = await import('@happier-dev/plugin-ui/components');
    const { buyServerMonitorPack } = await import('@/sync/ops/plans/alwaysOnLookAfter');
    const offer = resolveAlwaysOnOffer({ homeName: 'Fathom Cloud', plan: plan('proAtLimit') });
    // The Cloud Home's request log spans the file: read only this case's requests.
    const earlier = view.actionRequests().length;
    const requests = () => view.actionRequests().slice(earlier);

    // The buy runs as a press would, so the plan re-read it ends with lands inside act.
    const buy = async () => {
      let outcome: unknown;
      await act(async () => { outcome = await buyServerMonitorPack({ scope: view.scope, offer }); });
      return outcome;
    };
    expect(await buy()).toEqual({ kind: 'refused', code: 'terms_acceptance_required' });
    expect(requests()).toEqual([{ path: ADD_ON_PATH, input: { addOn: 'serverMonitors', units: 1 } }]);

    termsPrompt.accept = true;
    expect(await buy()).toEqual({ kind: 'done' });
    expect(requests().slice(1)).toEqual([
      { path: ADD_ON_PATH, input: { addOn: 'serverMonitors', units: 1 } },
      { path: ADD_ON_PATH, input: { addOn: 'serverMonitors', units: 1, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } },
    ]);
  });

  it.each(['ios', 'android'] as const)('Pro at its limit on %s: no priced press, a plain line instead, and nothing is bought (App Store 3.1.1(a))', async (os) => {
    Platform.OS = os;
    const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const view = await mount('proAtLimit');
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.apply')).toBe(false);
    expect(view.notice()).toBe(t('alwaysOnLookAfter.needsServerRoom', { home: 'Fathom Cloud' }));
    expect(view.text('machine-detail.alwaysOn')).not.toContain('$4');
    expect(openURL).not.toHaveBeenCalled();
    expect(view.actionRequests()).toEqual([]);
  });

  it.each(['ios', 'android'] as const)('Free on %s: choosing the Home shows no "Start Always-On ($19/mo)" press and opens no checkout', async (os) => {
    Platform.OS = os;
    const view = await mount('free');
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.apply')).toBe(false);
    expect(view.notice()).toBe(t('alwaysOnLookAfter.needsAlwaysOn', { home: 'Fathom Cloud' }));
    expect(homes.requests.some(request => request.serverUrl === view.serverUrl && request.path === '/v1/billing/checkout')).toBe(false);
  });

  it('opens on the current caretaker, under "Who looks after it", with no "Always-On" section (lab f-f1/f-f5)', async () => {
    Platform.OS = 'web';
    const view = await mount('free');
    const section = view.screen.root.findAll(node => node.props.testID === 'machine-detail.alwaysOn' && typeof node.props.title === 'string')[0];
    expect(section?.props.title).toBe(t('alwaysOnLookAfter.lookedAfterBy', { who: 'hetzner-vps' }));
    expect(section?.props.description).toBe(t('alwaysOnLookAfter.whoLooksAfterIt'));
    expect(view.screen.getTextContent()).not.toContain('Always-On');
    await view.choose({ kind: 'home' });
    // The purchase closes with its quiet billing note beside the press that names the charge.
    expect(view.text('machine-detail.alwaysOn.footer')).toContain(t('planSurface.billedMonthlyCancel'));
    expect(view.apply().props.title).toBe(t('alwaysOnLookAfter.start', { price: '$19' }));
  });

  it('a Machine its provider can power, not yet enrolled: the Home promises start and reboot and says how it keeps the token', async () => {
    const view = await mount('proWithRoom', { name: 'Hetzner', canControlPower: true });
    expect(view.row({ kind: 'home' })?.description).toBe('Starts, reboots and watches it around the clock, even when your devices are off');
    expect(view.has('machine-detail.alwaysOn.token')).toBe(false);
    await view.choose({ kind: 'home' });
    const token = view.text('machine-detail.alwaysOn.token');
    expect(token).toContain('How Fathom Cloud protects this Hetzner token');
    expect(token).toContain('start, reboot and checks for hetzner-vps');
    expect(token).toContain('Fathom Cloud can read it to act for you; it is not end-to-end encrypted');
    // The Account's mode is not known here, so nothing is claimed about its sessions.
    expect(token).not.toContain('stay end-to-end encrypted');
  });

  it('says the sessions stay end-to-end encrypted once the signed-in Account\'s Home says so', async () => {
    const view = await mount('proWithRoom', { name: 'Hetzner', canControlPower: true }, false, false, true, 'e2ee');
    await view.choose({ kind: 'home' });
    await view.settle(() => {
      expect(homes.requests.some(request => request.serverUrl === view.serverUrl && request.path === '/v1/account/encryption')).toBe(true);
      expect(view.text('machine-detail.alwaysOn.token')).toContain('stay end-to-end encrypted');
    });
  });

  it('a Machine with no provider stays watch-only and keeps no token', async () => {
    const view = await mount('proWithRoom');
    expect(view.row({ kind: 'home' })?.description).toBe('Watches it around the clock and alerts you');
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.token')).toBe(false);
  });

  it('Pro at its limit on web and desktop: an add-on checkout opens its page and asks for a second press', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const view = await mount('proAtLimit');
    homes.answer(view.serverId, ADD_ON_PATH, { body: { ok: true, kind: 'checkout', url: CHECKOUT_URL } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(open).toHaveBeenCalledWith(CHECKOUT_URL, '_blank', 'noopener,noreferrer'));
    expect(view.notice()).toBe(t('alwaysOnLookAfter.checkoutOpened', { home: 'Fathom Cloud' }));
    expect(view.actionRequests()).toEqual([{ path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } }]);
  });

  it('Pro at its limit: an updated add-on whose capacity has not landed yet asks for a second press, not a hard limit', async () => {
    const view = await mount('proAtLimit');
    homes.answer(view.serverId, ADD_ON_PATH, { body: { ok: true, kind: 'updated', units: 1 } });
    homes.answer(view.serverId, ENROLLMENT_PATH, { status: 409,
      body: { ok: false, error: 'managed_server_limit', included: 3, current: 3, pricePreview: null } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.notice()).toBe(t('alwaysOnLookAfter.capacityUpdating', { home: 'Fathom Cloud' })));
    expect(view.actionRequests()).toEqual([
      { path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } },
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]);
  });

  it('shows pending capacity while the Home awaits a previous add-on change', async () => {
    const view = await mount('proAtLimit');
    homes.answer(view.serverId, ADD_ON_PATH, { status: 409, body: { ok: false, error: 'add_on_change_pending' } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.notice()).toBe(t('alwaysOnLookAfter.addOnChangePending')));
    expect(view.actionRequests()).toEqual([{ path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } }]);
  });

  it('a Machine the Home already looks after opens on the Home, is not counted twice, and can go back to itself', async () => {
    const view = await mount('proEnrolled');
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: false, canControlPower: false } });
    expect(view.row({ kind: 'home' })?.trailing).toBe('Uses 3 of 3');
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(false);
    expect(view.has('machine-detail.alwaysOn.apply')).toBe(false);

    await view.choose({ kind: 'machine', machineId: 'vps' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: false } },
    ]));
  });

  it('self-hosted (plans: []): the Home is offered with no price and its press enrolls the Machine', async () => {
    const view = await mount('selfHosted');
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: true, canControlPower: false } });
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(false);
    expect(view.apply().props.title).toBe(t('common.save'));

    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]));
  });

  it('heads the choice sheet with the caretaker directly: no empty header-only section before it (D5-10)', async () => {
    const view = await mount('free');
    // A title-only section with no rows left an empty band between "Looked after by" and the choices.
    expect(view.screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.current')).toHaveLength(0);
    const section = view.screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn'
      && typeof candidate.props.title === 'string')[0];
    // The chosen row's explanation is not repeated under the title (R3-17): the line only introduces the choices.
    expect(section?.props.description).toBe(t('alwaysOnLookAfter.whoLooksAfterIt'));
  });

  it('says the Home\'s typed refusal in place', async () => {
    const view = await mount('proWithRoom');
    homes.answer(view.serverId, ENROLLMENT_PATH, { status: 404, body: { ok: false, error: 'machine_unavailable' } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => {
      const notice = view.screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.lookedAfterBy.notice'
        && typeof candidate.props.title === 'string')[0];
      expect(notice?.props.title).toBe(t('alwaysOnLookAfter.refusedMachine', { home: 'Fathom Cloud' }));
    });
  });
});

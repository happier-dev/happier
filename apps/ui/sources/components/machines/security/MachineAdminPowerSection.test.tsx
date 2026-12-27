import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  presentMachineAuthorityV1,
  type MachineAuthorityInputV1,
} from '@happier-dev/protocol';
import { MachineAdminAccessMutationResultV1Schema, MachineElevatedResultV1Schema, type MachineAdminAccessObservationV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { ActionOperationFailureV1Schema } from '@happier-dev/protocol/actions/operations/v1';

import { findTestInstanceByTypeWithProps, renderScreen } from '@/dev/testkit';
import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import * as text from '@/text';
import { t } from '@/text';
import { english } from '@/text/translations/machineDetailPageTranslations.shared';

import {
  buildAdminAccessSetInput,
  describeAdminAccessPreauthorization,
  describeAdminPowerHeadline,
} from './adminPower';
import { describeRunsAs } from './MachineAdminPowerSection';
import { agentsRunAsChoices } from './useMachineAgentsRunAs';
import type {
  MachineAdminPowerControls,
  MachineAuthorityModel,
  MachineSeparateUsersControl,
} from './MachineAdminPowerSection';
import { settleAdminAccessSave } from './useMachineAdminAccessSave';
import { settleAdminAccessInspect } from './useMachineAdminAccessInspect';

installMachinesSettingsCommonModuleMocks();
beforeEach(() => {
  const admin = english.machineDetailPage.security.admin;
  vi.spyOn(text, 't').mockImplementation((key, ...args) => {
    const [params]: readonly unknown[] = args;
    const data = params && typeof params === 'object' ? params : {};
    const values = { machine: String('machine' in data ? data.machine : ''),
      choice: String('choice' in data ? data.choice : '') };
    switch (key) {
      case 'machineDetailPage.security.checkAgain': return english.machineDetailPage.security.checkAgain;
      case 'machineDetailPage.security.admin.ask': return admin.ask;
      case 'machineDetailPage.security.admin.askSetupCommand': return admin.askSetupCommand(values);
      case 'machineDetailPage.security.admin.askSetupFallback': return admin.askSetupFallback(values);
      case 'machineDetailPage.security.admin.headlineAskSelected': return admin.headlineAskSelected(values);
      case 'machineDetailPage.security.admin.passwordRejected': return admin.passwordRejected({
        username: String('username' in data ? data.username : ''),
        checkAgain: String('checkAgain' in data ? data.checkAgain : ''),
      });
      case 'machineDetailPage.security.admin.withdrawalConsoleFile': return admin.withdrawalConsoleFile({
        path: String('path' in data ? data.path : ''),
      });
      default: return key;
    }
  });
});
afterEach(() => vi.restoreAllMocks());

type Observation = MachineAdminAccessObservationV1;
const observation = (overrides: Partial<Observation> = {}): Observation => ({
  version: 1,
  observedAt: 1,
  daemonUid: 998,
  daemonUsername: 'happier',
  daemonPrimaryGroup: 'happier',
  daemonIdentity: 'nonRoot',
  rootEquivalentGroups: ['docker'],
  groupMembership: { state: 'current' },
  passwordlessSudoToRoot: 'denied',
  managedDropIn: 'absent',
  tailscaledOperator: { authorization: 'unknown' },
  ...overrides,
});
function authority(input: MachineAuthorityInputV1): MachineAuthorityModel {
  return {
    ...presentMachineAuthorityV1({ freshness: 'current', ...input }),
    observation: (input.observation ??
      null) as MachineAuthorityModel['observation'],
  };
}
const ask = {
  version: 1 as const,
  mode: 'ask' as const,
  administratorUsername: 'leeroy',
};

function controls(
  overrides: Partial<MachineAdminPowerControls> = {},
): MachineAdminPowerControls {
  return {
    draftMode: null,
    draftUsername: '',
    onDraftMode: vi.fn(),
    onDraftUsername: vi.fn(),
    onSave: vi.fn(),
    onDiscard: vi.fn(),
    save: { kind: 'idle' },
    onOpenApproval: vi.fn(),
    ...overrides,
  };
}
async function render(
  model: MachineAuthorityModel,
  options: Readonly<{
    canManage?: boolean;
    control?: MachineAdminPowerControls;
    separateUsers?: MachineSeparateUsersControl | null;
    online?: boolean | null;
    preauthorization?: Parameters<typeof import('./MachineAdminPowerSection').MachineAdminPowerView>[0]['preauthorization'];
    onOpenRunAs?: () => void;
  }> = {},
) {
  const { MachineAdminPowerView } = await import('./MachineAdminPowerSection');
  return await renderScreen(
    React.createElement(MachineAdminPowerView, {
      authority: model,
      saved: model.desiredAdminAccess ?? { version: 1, mode: 'none' },
      machineName: 'shop-prod',
      online: options.online === undefined ? true : options.online,
      canManage: options.canManage ?? true,
      controls: options.control ?? controls(),
      separateUsers: options.separateUsers ?? null,
      preauthorization: options.preauthorization ?? null,
      ...(options.onOpenRunAs ? { onOpenRunAs: options.onOpenRunAs } : {}),
    }),
  );
}
const segmented = (screen: Awaited<ReturnType<typeof render>>) =>
  findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
    testID: 'machine-security-admin-access',
  });

describe('Machine → Security → Administrator power', () => {
  it('lets a manager check saved Ask from a freshly opened page and keeps it read-only for a Use grantee', async () => {
    const model = authority({ observation: observation(), desiredAdminAccess: ask });
    const onPress = vi.fn();
    for (const canManage of [true, false]) {
      const screen = await render(model, { canManage, control: controls({
        onAskCheck: onPress,
      }) });
      const check = findTestInstanceByTypeWithProps(screen, RoundButton, { testID: 'machine-security-admin-ask-check' });
      expect(Boolean(check)).toBe(canManage);
      check?.props.onPress();
    }
    expect(onPress).toHaveBeenCalledOnce();
  });

  it.each([true, false])('shows the Ask command only to a manager (canManage: %s)', async canManage => {
    const command = 'sudo sh -c fixture';
    const effect = MachineElevatedResultV1Schema.parse({
      outcome: 'not_applied', reasonCode: 'native_check_unavailable',
      failure: { kind: 'native_check_unavailable', reason: 'needs_admin_to_check',
        requiredFact: 'managedAskSudoersInstallation', remedy: command },
    });
    if (effect.outcome !== 'not_applied') throw new Error('Expected a refused native effect');
    const receipt = MachineAdminAccessMutationResultV1Schema.parse({
      status: 'applied', policy: ask, metadataVersion: 8,
      effect,
    });
    const failure = ActionOperationFailureV1Schema.parse({ errorCode: effect.reasonCode, error: effect.reasonCode,
      details: { kind: 'machineSetup', failure: effect.failure } });
    const model = authority({ observation: observation({ rootEquivalentGroups: [] }), desiredAdminAccess: ask });
    for (const result of [{ ok: true as const, result: receipt }, { ok: false as const, ...failure }]) {
      const onCheck = vi.fn();
      const screen = await render(model, {
        canManage, control: controls({ save: settleAdminAccessSave(result),
          onAskCheck: onCheck }),
      });
      const card = findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-ask-setup' });
      const block = findTestInstanceByTypeWithProps(screen, CodeBlockView, { code: command, showCopyButton: true });
      expect(Boolean(card)).toBe(canManage);
      expect(Boolean(block)).toBe(canManage);
      expect(screen.findAllByTestId('machine-security-admin-result')).toHaveLength(0);
      if (canManage) {
        expect(card?.props.title).toContain('shop-prod');
        expect(card?.props.title).toContain(t('machineDetailPage.security.admin.ask'));
        expect(card?.props.action?.label).toBe(t('machineDetailPage.security.checkAgain'));
        card?.props.action?.onPress();
        expect(onCheck).toHaveBeenCalledOnce();
      }
    }
    expect(describeAdminPowerHeadline(model, 'shop-prod').statement)
      .toBe(t('machineDetailPage.security.admin.headlineAskSelected', {
        machine: 'shop-prod', choice: t('machineDetailPage.security.admin.ask'),
      }));
  });

  it('explains Ask setup without a command from an older daemon', async () => {
    const result = MachineAdminAccessMutationResultV1Schema.parse({ status: 'applied', policy: ask,
      metadataVersion: 8, effect: { outcome: 'not_applied', reasonCode: 'not_preauthorized' } });
    const screen = await render(authority({ observation: observation(), desiredAdminAccess: ask }), {
      control: controls({ save: settleAdminAccessSave({ ok: true, result }) }),
    });
    const card = findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-ask-setup' });
    expect(card?.props.title).toContain('shop-prod');
    expect(card?.props.title).toContain(t('machineDetailPage.security.admin.ask'));
    expect(screen.findAllByTestId('machine-security-admin-ask-command')).toHaveLength(0);
    expect(screen.findAllByTestId('machine-security-admin-result')).toHaveLength(0);
  });

  it('offers console recovery when Preauthorized was saved but its native effect was refused', async () => {
    const policy = { version: 1, mode: 'preauthorized' } as const;
    const result = MachineAdminAccessMutationResultV1Schema.parse({
      status: 'applied',
      policy,
      metadataVersion: 8,
      effect: { outcome: 'not_applied', reasonCode: 'not_preauthorized' },
    });
    const screen = await render(authority({ observation: observation(), desiredAdminAccess: policy }), {
      control: controls({ save: settleAdminAccessSave({ ok: true, result }) }),
    });
    const card = findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-result' });
    expect(card?.props).toMatchObject({
      kind: 'error',
      reason: t('machineDetailPage.security.reasons.restorePasswordlessSudo'),
      title: t('machineDetailPage.security.reasons.adminAccessUnavailable'),
      diagnosticCode: 'not_preauthorized',
    });
  });

  it.each([
    ['distinctAdministrator', 'Choose an administrator account different from the Machine daemon user, then retry.'],
    ['administratorSudoToRoot', 'The selected administrator needs its own sudo-to-root right and a valid password. Choose an administrator with that right or grant it, then retry.'],
  ])('renders the native %s recovery for immediate and recorded save failures', async (requiredFact, remedy) => {
    const effect = MachineElevatedResultV1Schema.parse({ outcome: 'not_applied', reasonCode: 'native_check_unavailable',
      failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable', requiredFact, remedy } });
    if (effect.outcome !== 'not_applied') throw new Error('Expected a refused native effect');
    const receipt = MachineAdminAccessMutationResultV1Schema.parse({ status: 'applied', policy: ask, metadataVersion: 8, effect });
    const failure = ActionOperationFailureV1Schema.parse({ errorCode: effect.reasonCode, error: effect.reasonCode,
      details: { kind: 'machineSetup', failure: effect.failure } });
    for (const result of [{ ok: true as const, result: receipt }, { ok: false as const, ...failure }]) {
      const screen = await render(authority({ observation: observation(), desiredAdminAccess: ask }), {
        control: controls({ save: settleAdminAccessSave(result) }),
      });
      const card = findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-result' });
      expect(card?.props.kind).toBe('error');
      expect(card?.props.reason).toBe(remedy);
      expect(card?.props.diagnosticCode).toBe('native_check_unavailable');
    }
  });

  it('shows console recovery when cancellation leaves None saved', async () => {
    const policy = { version: 1, mode: 'none' } as const;
    const path = '/etc/sudoers.d/90-happier-daemon-7161746573746572';
    const receipt = MachineAdminAccessMutationResultV1Schema.parse({
      status: 'applied', policy, metadataVersion: 8,
      effect: { outcome: 'not_applied', reasonCode: 'cancelled',
        failure: { kind: 'native_check_unavailable', reason: 'needs_admin_to_check', requiredFact: 'managedSudoersWithdrawal',
          remedy: path } },
    });
    const screen = await render(authority({ observation: observation({ managedDropIn: 'valid' }), desiredAdminAccess: policy }), {
      control: controls({ save: settleAdminAccessSave({ ok: true, result: receipt }) }),
    });
    const card = findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-result' });
    expect(card?.props.kind).toBe('warning');
    expect(card?.props.reason).toContain(path);
    expect(card?.props.action).toBeUndefined();
  });

  it('names the administrator when sudo rejects the password and offers Check again', async () => {
    const receipt = MachineAdminAccessMutationResultV1Schema.parse({
      status: 'applied', policy: ask, metadataVersion: 8,
      effect: { outcome: 'not_applied', reasonCode: 'native_check_unavailable',
        failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable',
          requiredFact: 'administratorPasswordRejected' } },
    });
    const onAskCheck = vi.fn();
    const screen = await render(authority({ observation: observation(), desiredAdminAccess: ask }), {
      control: controls({ onAskCheck, save: settleAdminAccessSave({ ok: true, result: receipt }) }),
    });
    const card = findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-result' });
    expect(card?.props.reason).toContain(ask.administratorUsername);
    expect(card?.props.reason).toContain('Check again');
    findTestInstanceByTypeWithProps(screen, RoundButton, { testID: 'machine-security-admin-ask-check' })?.props.onPress();
    expect(onAskCheck).toHaveBeenCalledOnce();
  });

  it('shows native recovery when the desired policy was saved and its native effect is uncertain', async () => {
    const remedy = 'Inspect the Machine’s administrator power before retrying Apply.';
    const result = MachineAdminAccessMutationResultV1Schema.parse({ status: 'applied',
      policy: ask, metadataVersion: 8, effect: { outcome: 'outcome_unknown',
        failure: { kind: 'native_protocol_invalid', phase: 'apply', remedy } } });
    const screen = await render(authority({ observation: observation(), desiredAdminAccess: ask }), {
      control: controls({ save: settleAdminAccessSave({ ok: true, result }) }),
    });
    const card = findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-result' });
    expect(card?.props).toMatchObject({ kind: 'error', reason: remedy, diagnosticCode: 'native_protocol_invalid' });
  });

  it('offers in-flow Retry on a failed revoke even after saved metadata already became None', async () => {
    const onRetry = vi.fn();
    const result = MachineAdminAccessMutationResultV1Schema.parse({
      status: 'unchanged',
      policy: { version: 1, mode: 'none' },
      metadataVersion: 9,
      effect: { outcome: 'not_applied', reasonCode: 'denied' },
    });
    const screen = await render(authority({ observation: observation({ managedDropIn: 'valid' }), desiredAdminAccess: { version: 1, mode: 'none' } }), {
      control: controls({ draftMode: 'none', save: settleAdminAccessSave({ ok: true, result }), onRetry }),
    });
    const card = findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-result' });
    expect(card?.props.kind).toBe('error');
    expect(card?.props.action?.label).toBe(t('common.retry'));
    card?.props.action?.onPress();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('leads with standing power the Machine observed, and says agents can’t only when isolation is in effect', () => {
    const isolated = describeAdminPowerHeadline(
      authority({
        observation: observation(),
        desiredAdminAccess: ask,
        isolation: {
          kind: 'effective',
          platform: 'linux',
          agentUser: 'happier-agent',
        },
      }),
      'shop-prod',
    );
    expect(isolated).toEqual({
      statement: t('machineDetailPage.security.admin.headlineGroup', {
        machine: 'shop-prod',
        groups: 'docker',
      }),
      rest: `${t('machineDetailPage.security.admin.sudoStillAsks')} ${t('machineDetailPage.security.admin.agentsCant')}`,
      attention: false,
    });
    const shared = describeAdminPowerHeadline(
      authority({
        observation: observation(),
        desiredAdminAccess: ask,
        isolation: { kind: 'disabled' },
      }),
      'shop-prod',
    );
    expect(shared.rest).toBe(
      `${t('machineDetailPage.security.admin.sudoStillAsks')} ${t('machineDetailPage.security.admin.agentsToo')}`,
    );
    expect(shared.attention).toBe(true);
    // Not observed (offline or not reported): no claim about power at all.
    const unknown = describeAdminPowerHeadline(
      authority({ observation: observation(), freshness: 'stale' }),
      'shop-prod',
    );
    expect(unknown).toEqual({
      statement: t('machineDetailPage.security.admin.headlineUnknown', {
        machine: 'shop-prod',
      }),
      rest: null,
      attention: false,
    });
  });

  it.each([
    [{ tailscaledOperator: { authorization: 'allowed' } }, 'machineDetailPage.security.admin.tailscalePower'],
    [{ groupMembership: { state: 'pendingRestart', addedGroups: ['docker'], removedGroups: [] } }, 'machineDetailPage.security.admin.groupsPendingRestart'],
  ] satisfies Array<[Partial<Observation>, string]>)('shows relevant host authority facts in the existing heading', async (facts, key) => {
    const ordinary = await render(authority({ observation: observation() }));
    expect(ordinary.getTextContent()).not.toContain(key);
    const relevant = await render(authority({ observation: observation(facts) }));
    expect(relevant.getTextContent()).toContain(key);
  });

  it('distinguishes effective per-person placement from the shared Agent setup observation', async () => {
    const shared = await render(authority({ platform: 'linux', isolationPolicy: { enabled: true },
      isolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } }));
    const sharedDescription = findTestInstanceByTypeWithProps(shared, Item, { testID: 'machine-security-admin-isolation' })?.props.subtitle;
    expect(sharedDescription).toBe(t('machineDetailPage.security.admin.isolationEffective'));
    const member = await render(authority({ platform: 'linux',
      isolationPolicy: { enabled: true, memberProvisioning: 'linuxUsersV1' },
      isolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } }));
    expect(findTestInstanceByTypeWithProps(member, Item, { testID: 'machine-security-admin-isolation' })?.props.subtitle)
      .toBe(t('machineDetailPage.security.admin.isolationMember'));
  });

  it('offers Ask and Preauthorized as unavailable, with the reason, when the Machine’s system has no elevation route', async () => {
    const screen = await render(
      authority({
        observation: observation({
          rootEquivalentGroups: [],
          reasonCode: 'platformUnsupported',
        }),
      }),
    );
    const options = segmented(screen)?.props.options as {
      id: string;
      unavailableReason?: string;
    }[];
    expect(
      options.map((option) => [option.id, option.unavailableReason]),
    ).toEqual([
      ['none', undefined],
      ['ask', t('machineDetailPage.security.admin.platformUnsupported')],
      [
        'preauthorized',
        t('machineDetailPage.security.admin.platformUnsupported'),
      ],
    ]);
  });

  it('shows a Use grantee the facts read-only: no editable control, no isolation offer, and why', async () => {
    const screen = await render(
      authority({ observation: observation(), desiredAdminAccess: ask }),
      {
        canManage: false,
        separateUsers: { value: 'sharedAgent', onChoose: vi.fn(), onRepair: vi.fn() },
      },
    );
    expect(segmented(screen)).toBeUndefined();
    expect(findTestInstanceByTypeWithProps(screen, Item, { testID: 'machine-security-admin-access' })?.props.subtitle).toBeTruthy();
    expect(
      findTestInstanceByTypeWithProps(screen, SurfaceFreshnessLine, {
        testID: 'machine-security-admin-read-only',
      })?.props.reason,
    ).toBe(
      t('machineDetailPage.security.admin.readOnly', { machine: 'shop-prod' }),
    );
    expect(screen.findAllByTestId('offer')).toHaveLength(0);
    expect(findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, { testID: 'machine-security-admin-isolation' })).toBeUndefined();
    expect(
      findTestInstanceByTypeWithProps(screen, RoundButton, {
        testID: 'machine-security-admin-save',
      }),
    ).toBeUndefined();
  });

  it('shows Agents run as with its value as a link to the one control in Settings, never a second control', async () => {
    const onOpenRunAs = vi.fn();
    const model = authority({ platform: 'linux', isolationPolicy: { enabled: true, memberProvisioning: 'linuxUsersV1' },
      isolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } });
    const screen = await render(model, { separateUsers: { value: 'member', onChoose: vi.fn(), onRepair: null }, onOpenRunAs });
    expect(findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, { testID: 'machine-security-admin-isolation' })).toBeUndefined();
    const row = findTestInstanceByTypeWithProps(screen, Item, { testID: 'machine-security-admin-isolation' });
    expect(row?.props.title).toBe(t('machineDetailPage.security.admin.isolationTitle'));
    expect(row?.props.subtitle).toBe(t('machineDetailPage.security.admin.isolationMember'));
    expect(row?.props.detail).toBe(agentsRunAsChoices().find((choice) => choice.id === 'member')?.label);
    row?.props.onPress();
    expect(onOpenRunAs).toHaveBeenCalledOnce();
  });

  it('says how Happier itself runs beside its user: service kind, boot start, password and sign-in', () => {
    const model = authority({ observation: observation({ daemonService: { mode: 'system', startsAtBoot: true },
      daemonAccount: { passwordLocked: true, loginShell: '/usr/sbin/nologin' } } as Partial<Observation>) });
    expect(describeRunsAs(model, false)).toBe([
      t('machineDetailPage.security.admin.runsAsSystemService'), t('machineDetailPage.security.admin.runsAsStartsAtBoot'),
      t('machineDetailPage.security.admin.runsAsNoPassword'), t('machineDetailPage.security.admin.runsAsNoSignIn'),
    ].join(' · '));
    expect(describeRunsAs(authority({ observation: observation() }), false)).toBeUndefined();
    expect(describeRunsAs(model, true)).toBe(t('machineDetailPage.security.admin.runsAsRoot'));
  });

  it('says separate users set but not running as such, never as Off, and offers the same review to repair them', async () => {
    const onRepair = vi.fn();
    const model = authority({ platform: 'linux', isolationPolicy: { enabled: true, memberProvisioning: 'linuxUsersV1' },
      isolation: { kind: 'disabled' } });
    expect(model.separateUsers.availability.kind).toBe('repairable');
    const screen = await render(model, { separateUsers: { value: 'member', onChoose: vi.fn(), onRepair } });
    expect(findTestInstanceByTypeWithProps(screen, Item, { testID: 'machine-security-admin-isolation' })?.props.subtitle)
      .toBe(t('machineDetailPage.security.admin.isolationPending'));
    await screen.pressByTestIdAsync('machine-security-separate-users-repair-review');
    expect(onRepair).toHaveBeenCalledTimes(1);
  });

  it.each(['sharedAgent', 'member'] as const)('says why no Agent can start on this machine, and never that they run as Happier (%s)', async (value) => {
    const model = authority({ platform: 'linux', isolationPolicy: { enabled: true,
      ...(value === 'member' ? { memberProvisioning: 'linuxUsersV1' } : {}) },
    isolation: { kind: 'unavailable', code: 'workspace_not_ready' } });
    const screen = await render(model, { separateUsers: { value, onChoose: vi.fn(), onRepair: vi.fn() } });
    const subtitle = findTestInstanceByTypeWithProps(screen, Item, { testID: 'machine-security-admin-isolation' })?.props.subtitle;
    expect(subtitle).toContain(t('machines.sharing.fallback.prerequisites.workspace_not_ready'));
    expect(subtitle).not.toContain(t('machineDetailPage.security.admin.isolationOff'));
  });

  it('saves Ask only once a valid administrator is named', async () => {
    const model = authority({ observation: observation() });
    const invalid = await render(model, {
      control: controls({ draftMode: 'ask', draftUsername: 'root' }),
    });
    expect(
      findTestInstanceByTypeWithProps(invalid, RoundButton, {
        testID: 'machine-security-admin-save',
      })?.props.disabled,
    ).toBe(true);
    const control = controls({ draftMode: 'ask', draftUsername: 'leeroy' });
    const valid = await render(model, { control });
    const save = findTestInstanceByTypeWithProps(valid, RoundButton, {
      testID: 'machine-security-admin-save',
    });
    expect(save?.props.disabled).toBe(false);
    save?.props.onPress();
    expect(control.onSave).toHaveBeenCalledTimes(1);
  });

  it('sends the policy the person saw as the expectation, and reports a change made elsewhere as a conflict', () => {
    expect(
      buildAdminAccessSetInput({
        serverId: 's',
        machineId: 'm',
        metadataVersion: 7,
        saved: { version: 1, mode: 'none' },
        next: ask,
      }),
    ).toEqual({
      serverId: 's',
      machineId: 'm',
      expectedMetadataVersion: 7,
      expectedAdminAccess: { version: 1, mode: 'none' },
      adminAccess: ask,
      comparison: 'field',
    });
    expect(
      settleAdminAccessSave({
        ok: true,
        result: {
          status: 'conflict',
          policy: { version: 1, mode: 'preauthorized' },
          metadataVersion: 8,
        },
      }),
    ).toEqual({ kind: 'conflict' });
    expect(
      settleAdminAccessSave({
        ok: true,
        result: { status: 'applied', policy: ask, metadataVersion: 8 },
      }),
    ).toEqual({ kind: 'saved' });
    expect(
      settleAdminAccessSave({
        ok: false,
        errorCode: 'approval_declined',
        error: 'declined',
      }),
    ).toEqual({ kind: 'idle' });
  });
});

const preauthorized = { version: 1 as const, mode: 'preauthorized' as const };
const deniedIssue = {
  cause: 'sudo_denied' as const,
  remedy: {
    kind: 'console' as const,
    where: 'target_machine_console' as const,
    command: 'sudo visudo',
    sudoersRule: 'happier ALL=(ALL:ALL) NOPASSWD: ALL',
  },
};

describe('Administrator access → Preauthorized while the Machine still denies passwordless sudo', () => {
  const denied = observation();
  const base = { mode: 'preauthorized' as const, observation: denied, canManage: true, online: true };

  it('shows the Machine’s own steps once read, and only the typed cause as a diagnostic', () => {
    expect(describeAdminAccessPreauthorization({ ...base, read: { settled: { kind: 'read', issue: deniedIssue }, checking: false } }))
      .toEqual({ kind: 'steps', cause: 'sudo_denied', command: 'sudo visudo', sudoersRule: 'happier ALL=(ALL:ALL) NOPASSWD: ALL', checking: false });
    // No line the sudoers builder could write (an unusual daemon user): the cause, without a command.
    expect(describeAdminAccessPreauthorization({ ...base, read: { settled: { kind: 'read', issue: { cause: 'sudo_denied' } }, checking: false } }))
      .toEqual({ kind: 'noSteps', cause: 'sudo_denied', checking: false });
  });

  it('holds the notice’s place while the steps are read, and says when they could not be read', () => {
    expect(describeAdminAccessPreauthorization({ ...base, read: { settled: null, checking: true } })).toEqual({ kind: 'reading' });
    // Nothing read yet and nothing asked: the card offers Check again instead of a read that never started.
    expect(describeAdminAccessPreauthorization({ ...base, read: { settled: null, checking: false } })).toEqual({ kind: 'unread' });
    expect(describeAdminAccessPreauthorization({ ...base, read: { settled: { kind: 'failed', code: 'rpc_timeout' }, checking: false } }))
      .toEqual({ kind: 'readFailed', code: 'rpc_timeout', checking: false });
  });

  it('says nothing when the Machine allows it, when a fresh read finds no issue, for None, offline, or for a reader', () => {
    const read = { settled: { kind: 'read' as const, issue: deniedIssue }, checking: false };
    expect(describeAdminAccessPreauthorization({ ...base, observation: observation({ passwordlessSudoToRoot: 'allowed' }), read })).toBeNull();
    expect(describeAdminAccessPreauthorization({ ...base, observation: observation({ daemonUid: 0, daemonIdentity: 'root' }), read })).toBeNull();
    expect(describeAdminAccessPreauthorization({ ...base, read: { settled: { kind: 'read', issue: null }, checking: false } })).toBeNull();
    expect(describeAdminAccessPreauthorization({ ...base, mode: 'none', read })).toBeNull();
    expect(describeAdminAccessPreauthorization({ ...base, mode: 'ask', read })).toBeNull();
    expect(describeAdminAccessPreauthorization({ ...base, observation: null, read })).toBeNull();
    expect(describeAdminAccessPreauthorization({ ...base, online: false, read })).toBeNull();
    expect(describeAdminAccessPreauthorization({ ...base, canManage: false, read })).toBeNull();
  });

  it('reads the issue from Inspect and keeps a saved Preauthorized’s issue instead of a failure', () => {
    expect(settleAdminAccessInspect({ ok: true, result: { observation: denied, preauthorizationIssue: deniedIssue, checkedAt: 1,
      adminAccess: preauthorized, metadataVersion: 3 } })).toEqual({ kind: 'read', issue: deniedIssue });
    expect(settleAdminAccessInspect({ ok: true, result: { observation: { ...denied, passwordlessSudoToRoot: 'allowed' }, checkedAt: 1,
      adminAccess: preauthorized, metadataVersion: 3 } })).toEqual({ kind: 'read', issue: null });
    expect(settleAdminAccessInspect({ ok: true, result: { status: 'locked' } })).toEqual({ kind: 'failed', code: 'locked' });
    expect(settleAdminAccessInspect({ ok: false, errorCode: 'rpc_timeout', error: 'rpc_timeout' })).toEqual({ kind: 'failed', code: 'rpc_timeout' });
    const saved = MachineAdminAccessMutationResultV1Schema.parse({ status: 'applied', policy: preauthorized, metadataVersion: 8,
      effect: { outcome: 'not_applied', reasonCode: 'not_preauthorized', preauthorizationIssue: deniedIssue },
      preauthorizationIssue: deniedIssue, observation: denied });
    expect(settleAdminAccessSave({ ok: true, result: saved })).toEqual({ kind: 'saved', preauthorizationIssue: deniedIssue });
  });

  it('renders the steps as copyable commands with Check again, and no saved banner beside them', async () => {
    const onCheckAgain = vi.fn();
    const screen = await render(authority({ observation: denied, desiredAdminAccess: preauthorized }), {
      control: controls({ save: { kind: 'saved', preauthorizationIssue: deniedIssue } }),
      preauthorization: { notice: { kind: 'steps', cause: 'sudo_denied', command: 'sudo visudo',
        sudoersRule: 'happier ALL=(ALL:ALL) NOPASSWD: ALL', checking: false }, onCheckAgain },
    });
    const card = findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-preauthorization' });
    expect(card?.props.kind).toBe('warning');
    expect(card?.props.diagnosticCode).toBe('sudo_denied');
    expect(screen.findAllByTestId('machine-security-admin-preauthorization-command')).not.toHaveLength(0);
    expect(screen.findAllByTestId('machine-security-admin-preauthorization-rule')).not.toHaveLength(0);
    expect(findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machine-security-admin-result' })).toBeUndefined();
    card?.props.action.onPress();
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
  });
});

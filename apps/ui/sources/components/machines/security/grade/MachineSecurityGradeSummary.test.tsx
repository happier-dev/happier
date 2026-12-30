import * as React from 'react';
import { act } from 'react-test-renderer';
import { StyleSheet, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MachineSecurityInspectResultV1 } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { lightTheme } from '@/theme';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(
    {},
  ),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

afterEach(() => standardCleanup());

const { MachineSecurityGradeSummary, machineSecurityGradeSays, machineSecurityGradeView } =
  await import('./MachineSecurityGradeSummary');
const { t } = await import('@/text');
const { formatAsOfTime } = await import('@/utils/time/formatAsOfTime');

const updates = {
  status: 'drifted', pendingSecurity: 3, pendingAll: 11, rebootNeeded: false,
} satisfies MachineSecurityInspectResultV1['updates'];

const failing = (): MachineSecurityInspectResultV1 => ({
  grade: { kind: 'graded', band: 'C' },
  rows: [
    {
      check: 'osUpdates',
      state: 'fail',
      evidence: { pendingSecurity: 3, pendingAll: 11 },
      repair: {
        actionId: 'machines.setup.plan',
        target: { machineId: 'shop-prod' },
        inputHints: { scope: 'security' },
      },
    },
    {
      check: 'rebootRequired',
      state: 'pass',
      evidence: { rebootNeeded: false },
    },
    { check: 'firewall', state: 'unread', reason: 'needs_admin_to_check' },
    { check: 'isolation', state: 'inapplicable', reason: 'no_agent_sessions' },
  ],
  updates,
});

async function render(
  view: React.ComponentProps<typeof MachineSecurityGradeSummary>['view'],
  canFix = true,
  liveUpdates: React.ComponentProps<typeof MachineSecurityGradeSummary>['updates'] = view.kind === 'ready' ? view.result.updates : updates,
) {
  const onFix = vi.fn();
  const onRecover = vi.fn();
  const screen = await renderScreen(
    <MachineSecurityGradeSummary
      view={view}
      updates={liveUpdates}
      machineName="shop-prod"
      machineId="shop-prod"
      fix={{ onFix, onRecover, onRecheck: vi.fn(), busy: false, checking: false, canFix, canRecheck: true }}
    />,
  );
  return { screen, onFix, onRecover };
}

describe('Machine Security grade summary', () => {
  it.each([
    { observation: null, title: t('machineDetailPage.security.notCheckedTitle') },
    { observation: { status: 'drifted', pendingSecurity: 41, pendingAll: 45 } as const,
      title: t('machineDetailPage.security.securityWaiting', { count: 41 }) },
  ])('words updates from the shared Machine observation ($title), not the grade response evidence', async ({ observation, title }) => {
    const screen = await renderScreen(<MachineSecurityGradeSummary
      view={{ kind: 'ready', result: failing() }} machineName="shop-prod"
      updates={observation}
      fix={{ onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: true, canRecheck: true }}
    />);
    expect(screen.getTextContent()).toContain(title);
    expect(screen.getTextContent()).not.toContain(t('machineDetailPage.security.securityWaiting', { count: 3 }));
  });
  it('says a passed updates check has no security updates and counts the others, never "N updates waiting" under Passed', async () => {
    const observation = { status: 'satisfied', pendingSecurity: 0, pendingAll: 58, rebootNeeded: false } as const;
    const screen = await renderScreen(<MachineSecurityGradeSummary
      view={{ kind: 'ready', result: {
        grade: { kind: 'graded', band: 'A' }, updates: observation,
        rows: [{ check: 'osUpdates', state: 'pass' }, { check: 'rebootRequired', state: 'pass' }],
      } }}
      machineName="shop-prod" updates={observation}
      fix={{ onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: true, canRecheck: true }}
    />);
    expect(screen.findByTestId('machine-security-grade-pass')
      ?.findAll((node) => node.props?.testID === 'machine-security-grade-row-osUpdates').length).toBeGreaterThan(0);
    const words = screen.getTextContent();
    expect(words).toContain(t('machineDetailPage.security.noSecurityWaiting'));
    expect(words).toContain(t('machineDetailPage.security.othersWaiting', { count: 58 }));
    expect(words).not.toContain(t('machineDetailPage.security.updatesWaiting', { count: 58 }));
  });

  it('uses the projected risk for each failing dot and segment, with amber for older results', async () => {
    const { screen } = await render({
      kind: 'ready',
      result: {
        grade: { kind: 'graded', band: 'F' },
        updates: { ...updates, rebootNeeded: true },
        rows: [
          { check: 'privateExposure', state: 'fail', risk: 'direct' },
          { check: 'firewall', state: 'fail', risk: 'gap' },
          { check: 'rebootRequired', state: 'fail', risk: 'maintenance' },
          { check: 'sshRootCredential', state: 'fail' },
        ],
      },
    });
    const { danger, warning } = lightTheme.colors.state;
    const expected = [danger.foreground, warning.foreground, warning.foreground, warning.foreground];
    const dots = screen.findAll(node => node.type === View && node.props.accessibilityRole === 'image'
      && node.props.accessibilityLabel === t('machineDetailPage.security.grade.toFixTitle'))
      .map(node => StyleSheet.flatten(node.props.style)?.backgroundColor);
    const bar = screen.findAll(node => node.type === View && node.props.accessibilityElementsHidden === true);
    const segments = bar.flatMap(node => node.findAll(child => child !== node && child.type === View))
      .map(node => StyleSheet.flatten(node.props.style)?.backgroundColor);
    expect({ dots, segments }).toEqual({ dots: expected, segments: expected });
  });

  it('places each row by the projection’s own state and opens the row’s repair, never deciding pass or fail itself', async () => {
    const { screen, onFix } = await render({
      kind: 'ready',
      result: failing(),
    });
    const inSection = (section: string, check: string) =>
      screen
        .findAll(
          (node) => node.props?.testID === `machine-security-grade-${section}`,
        )
        .some(
          (group) =>
            group.findAll(
              (node) =>
                node.props?.testID === `machine-security-grade-row-${check}`,
            ).length > 0,
        );
    expect(inSection('fail', 'osUpdates')).toBe(true);
    expect(inSection('pass', 'rebootRequired')).toBe(true);
    expect(inSection('unread', 'firewall')).toBe(true);
    expect(inSection('inapplicable', 'isolation')).toBe(true);
    expect(screen.getTextContent()).toContain(t('machineDetailPage.security.grade.reasons.noAgentSessions'));
    // The grade is the projection's letter; the unread check says why it was not read.
    expect(
      screen.findByTestId('machine-security-grade.tile')?.props
        .accessibilityLabel,
    ).toBe(t('machineDetailPage.security.grade.gradeLabel', { band: 'C' }));
    expect(screen.getTextContent()).toContain(
      t('machineDetailPage.security.securityWaiting', { count: 3 }),
    );
    const fix = screen.findAll(
      (node) =>
        node.props?.testID === 'machine-security-grade-fix-osUpdates' &&
        typeof node.props?.onPress === 'function',
    )[0]!;
    await act(async () => {
      fix.props.onPress();
    });
    expect(onFix).toHaveBeenCalledWith({
      actionId: 'machines.setup.plan',
      target: { machineId: 'shop-prod' },
      inputHints: { scope: 'security' },
    });
  });

  it('shows Incomplete with the projection’s range and no letter, and offers no repair without Manage', async () => {
    const { screen } = await render(
      {
        kind: 'ready',
        result: {
          ...failing(),
          grade: { kind: 'incomplete', lowerBand: 'C', upperBand: 'F' },
        },
      },
      false,
    );
    expect(
      screen.findByTestId('machine-security-grade.tile')?.props
        .accessibilityLabel,
    ).toBe(
      t('machineDetailPage.security.grade.gradeRangeLabel', {
        lower: 'C',
        upper: 'F',
      }),
    );
    expect(screen.getTextContent()).toContain(
      t('machineDetailPage.security.grade.incomplete'),
    );
    expect(
      screen.findAll(
        (node) => node.props?.testID === 'machine-security-grade-fix-osUpdates',
      ),
    ).toHaveLength(0);
  });

  it('names each Not checked row by its check, says its own evidence gap and offers its recovery Action', async () => {
    const result: MachineSecurityInspectResultV1 = {
      ...failing(),
      updates: { status: 'unavailable', reason: 'required_fact_unavailable' },
      rows: [
        { check: 'osUpdates', state: 'unread', reason: 'updates_observation_unavailable',
          recovery: { actionId: 'machines.security.inspect', target: { machineId: 'shop-prod' } } },
        { check: 'sshPassword', state: 'unread', reason: 'needs_admin_to_check',
          recovery: { actionId: 'machines.setup.adminAccess.set', target: { machineId: 'shop-prod' } } },
        { check: 'rebootRequired', state: 'unread', reason: 'updates_observation_unavailable' },
      ],
    };
    const { screen, onRecover } = await render({ kind: 'ready', result });
    const text = screen.getTextContent();
    expect(text).toContain(t('machineDetailPage.security.grade.checks.osUpdates.unread'));
    expect(text).toContain(t('machineDetailPage.security.grade.reasons.updatesObservationUnavailable'));
    expect(text).toContain(t('machineDetailPage.security.reasons.needsAdminToCheck'));
    const restartRow = screen.findHostByTestId('machine-security-grade-row-rebootRequired');
    expect(restartRow).not.toBeNull();
    expect(screen.getTextContent(restartRow!)).toContain(t('machineDetailPage.security.grade.reasons.updatesObservationUnavailable'));
    expect(text).not.toContain(t('machineDetailPage.security.grade.notCheckedReason'));
    // A row without a recovery has nothing to press.
    expect(screen.findAll((node) => node.props?.testID === 'machine-security-grade-recover-rebootRequired')).toHaveLength(0);
    const press = async (check: string) => {
      const control = screen.findAll((node) => node.props?.testID === `machine-security-grade-recover-${check}`
        && typeof node.props?.onPress === 'function')[0]!;
      await act(async () => { control.props.onPress(); });
    };
    await press('sshPassword');
    expect(onRecover.mock.calls.map(([recovery]) => recovery.actionId)).toEqual(['machines.setup.adminAccess.set']);
    await screen.unmount();
    // Without Manage the online Machine can still be read again; the Administrator power review stays Manage-only.
    const reader = await render({ kind: 'ready', result }, false);
    expect(reader.screen.findAll((node) => String(node.props?.testID ?? '').startsWith('machine-security-grade-recover-'))).toEqual([]);
    expect(reader.screen.findByTestId('machine-security-grade-check-again')).not.toBeNull();
  });

  it('says on every Not checked row why, and offers one Check again on the grade card', async () => {
    const result: MachineSecurityInspectResultV1 = {
      ...failing(),
      updates: { status: 'unavailable', reason: 'package_lists_missing', rebootNeeded: false },
      rows: [
        { check: 'sshRootCredential', state: 'unread', reason: 'ssh_reachability_unobserved' },
        { check: 'sshPassword', state: 'unread', reason: 'ssh_reachability_unobserved' },
        { check: 'privateExposure', state: 'unread', reason: 'public_addresses_not_included' },
        { check: 'firewall', state: 'unread', reason: 'firewall_unobserved' },
        { check: 'osUpdates', state: 'unread', reason: 'package_lists_missing',
          recovery: { actionId: 'machines.security.inspect', target: { machineId: 'shop-prod' } } },
        { check: 'isolation', state: 'inapplicable', reason: 'no_agent_sessions' },
      ],
    };
    const onRecheck = vi.fn();
    const fix = { onFix: vi.fn(), onRecover: vi.fn(), onRecheck, busy: false, checking: false, canFix: true, canRecheck: true };
    const screen = await renderScreen(<MachineSecurityGradeSummary updates={result.updates} view={{ kind: 'ready', result }}
      machineName="shop-prod" machineId="shop-prod" fix={fix} />);
    const row = (check: string) => screen.findAll((node) => node.props?.testID === `machine-security-grade-row-${check}`)[0]!;
    const g = 'machineDetailPage.security.grade.reasons';
    expect(Object.fromEntries(['sshRootCredential', 'sshPassword', 'privateExposure', 'firewall', 'osUpdates'].map((check) => [check, row(check).props.subtitle])))
      .toEqual({
        sshRootCredential: t(`${g}.sshRootReachabilityUnobserved`), sshPassword: t(`${g}.sshPasswordReachabilityUnobserved`),
        privateExposure: t(`${g}.publicAddressesNotIncluded`), firewall: t(`${g}.firewallUnobserved`),
        osUpdates: t('machineDetailPage.security.reasons.packageListsMissing'),
      });
    expect(screen.findByTestId('machine-security-grade-recover-osUpdates')).toBeNull();
    await act(async () => { screen.findByTestId('machine-security-grade-check-again')?.props.onPress(); });
    expect(onRecheck).toHaveBeenCalledTimes(1);
    // Does not apply keeps its own glyph, never the Not checked "?".
    const glyphs = (check: string) => row(check).findAll((node) => typeof node.props?.name === 'string')
      .map((node) => node.props.name as string);
    expect(glyphs('firewall')).toContain('question');
    expect(glyphs('isolation')).not.toContain('question');
    await screen.unmount();
    const offline = await renderScreen(<MachineSecurityGradeSummary updates={updates} view={{ kind: 'ready', result }}
      machineName="shop-prod" fix={{ ...fix, canRecheck: false }} />);
    expect(offline.findByTestId('machine-security-grade-check-again')).toBeNull();
  });

  it('shows when the Machine was checked, and that Check again is running, with the last grade still up', async () => {
    const checkedAt = new Date(2026, 11, 24, 15, 40).getTime();
    const show = (checking: boolean) => (
      <MachineSecurityGradeSummary updates={updates} machineName="shop-prod" view={machineSecurityGradeView({ status: 'ready', projection: failing(),
        failure: null, refresh: vi.fn(), checkedAt })}
        fix={{ onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: checking, checking, canFix: true, canRecheck: true }} />
    );
    const screen = await renderScreen(show(false));
    expect(screen.getTextContent()).toContain(t('machineDetailPage.security.grade.checkedAt', { time: formatAsOfTime(checkedAt) }));
    await screen.update(show(true));
    expect(screen.getTextContent()).toContain(t('machineDetailPage.security.setupRowChecking'));
    expect(screen.getTextContent()).not.toContain(t('machineDetailPage.security.checkAgain'));
    expect(screen.findByTestId('machine-security-grade.tile')?.props.accessibilityLabel).toBe(t('machineDetailPage.security.grade.gradeLabel', { band: 'C' }));
  });

  it.each([
    { firewallFix: 'offer' as const, offered: true, said: false },
    { firewallFix: 'sandbox' as const, offered: false, said: true },
    // Happier made it, and this device can't tell yet what it is: nothing is offered or claimed.
    { firewallFix: 'unknown' as const, offered: false, said: false },
  ])('offers the firewall Fix only on a server ($firewallFix) and names what the grade leaves out', async ({ firewallFix, offered, said }) => {
    const target = { machineId: 'shop-prod' };
    const screen = await renderScreen(<MachineSecurityGradeSummary machineName="shop-prod" updates={updates} firewallFix={firewallFix}
      view={{ kind: 'ready', result: { ...failing(), grade: { kind: 'graded', band: 'F' }, rows: [
        { check: 'sshPassword', state: 'fail', risk: 'direct', repair: { actionId: 'machines.setup.plan', target, inputHints: { scope: 'security' } } },
        { check: 'privateExposure', state: 'unread', reason: 'public_addresses_not_included' },
        { check: 'firewall', state: 'fail', risk: 'gap', repair: { actionId: 'machines.reachability.configure', target } },
      ] } }}
      fix={{ onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: true, canRecheck: true }} />);
    expect(screen.findByTestId('machine-security-grade.coverage')).not.toBeNull();
    expect(screen.findByTestId('machine-security-grade-fix-firewall') !== null).toBe(offered);
    expect(screen.getTextContent().includes(t('machineDetailPage.security.grade.reasons.firewallWouldCutProvider'))).toBe(said);
    expect(screen.findByTestId('machine-security-grade-fix-sshPassword')).not.toBeNull();
  });

  it('grades nothing while the Machine is offline and keeps a failed read distinct with its Retry', async () => {
    const offline = await render({ kind: 'offline' });
    expect(
      offline.screen.findByTestId('machine-security-grade.tile')?.props
        .accessibilityLabel,
    ).toBe(t('machineDetailPage.security.grade.gradeUnknownLabel'));
    expect(
      offline.screen.findAll((node) =>
        String(node.props?.testID ?? '').startsWith(
          'machine-security-grade-row-',
        ),
      ),
    ).toHaveLength(0);
    await offline.screen.unmount();
    const onRetry = vi.fn();
    const failed = await render({
      kind: 'failed',
      message: 'unreachable',
      onRetry,
    });
    expect(
      failed.screen.findByTestId('machine-security-grade.failed'),
    ).toBeTruthy();
  });

  it('holds the grade card’s place while reading, with no letter and no grade words (lab Q10 Reading)', async () => {
    const { screen } = await render({ kind: 'reading' });
    // The card that lands replaces the held one in place: same page block, same tile slot.
    const card = screen.findByTestId('machine-security-grade');
    expect(card).toBeTruthy();
    const tile = screen.findByTestId('machine-security-grade.tile');
    expect(tile?.props.accessibilityLabel).toBe(t('common.loading'));
    const words = screen.findAll((node) => typeof node.props?.children === 'string').map((node) => node.props.children as string);
    expect(words.filter((word) => ['A', 'B', 'C', 'D', 'F', '?'].includes(word))).toEqual([]);
  });

  it('offers Check as administrator on Not checked only where a fact waits on administrator access, for a manager', async () => {
    const onCheck = vi.fn();
    const control = { onCheck, checking: false, question: null, failure: null };
    const screen = await renderScreen(<MachineSecurityGradeSummary updates={updates} view={{ kind: 'ready', result: failing() }} machineName="shop-prod"
      fix={{ onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: true, canRecheck: true }} administratorCheck={control} />);
    await act(async () => { screen.findByTestId('machine-security-grade-check-administrator')?.props.onPress(); });
    expect(onCheck).toHaveBeenCalledTimes(1);
    const reader = await renderScreen(<MachineSecurityGradeSummary updates={updates} view={{ kind: 'ready', result: failing() }} machineName="shop-prod"
      fix={{ onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: false, canRecheck: true }} administratorCheck={control} />);
    expect(reader.findByTestId('machine-security-grade-check-administrator')).toBeNull();
    const nothingProtected = await renderScreen(<MachineSecurityGradeSummary updates={updates} view={{ kind: 'ready', result: { ...failing(),
      rows: failing().rows.filter(row => row.state !== 'unread') } }} machineName="shop-prod"
      fix={{ onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: true, canRecheck: true }} administratorCheck={control} />);
    expect(nothingProtected.findByTestId('machine-security-grade-check-administrator')).toBeNull();
  });

  it('lets the section action alone retry a refused administrator check: the refusal line carries no second Retry', async () => {
    const onCheck = vi.fn();
    const control = { onCheck, checking: false, question: null, failure: 'The administrator password was not accepted.' };
    const screen = await renderScreen(<MachineSecurityGradeSummary updates={updates} view={{ kind: 'ready', result: failing() }} machineName="shop-prod"
      fix={{ onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: true, canRecheck: true }} administratorCheck={control} />);
    const unread = screen.findByTestId('machine-security-grade-unread');
    expect(screen.getTextContent()).toContain('The administrator password was not accepted.');
    const retries = unread?.findAll((node) => node.props?.title === t('common.retry') || node.props?.label === t('common.retry')
      || node.props?.action?.label === t('common.retry')) ?? [];
    expect(retries).toEqual([]);
    expect(screen.findByTestId('machine-security-grade-check-administrator')).toBeTruthy();
  });

  it('says what to do about the Tailscale administration socket when isolation fails or cannot be verified because of it', async () => {
    const { screen } = await render({ kind: 'ready', result: { grade: { kind: 'graded', band: 'C' }, updates, rows: [
      { check: 'isolation', state: 'fail', reason: 'local_admin_api_accessible', risk: 'gap' },
    ] } });
    expect(screen.getTextContent()).toContain(t('machineDetailPage.security.grade.reasons.tailscaleSocketReachable'));
    const { screen: unread } = await render({ kind: 'ready', result: { grade: { kind: 'incomplete', lowerBand: 'A', upperBand: 'C' }, updates,
      rows: [{ check: 'isolation', state: 'unread', reason: 'local_admin_api_containment_unavailable' }] } });
    expect(unread.getTextContent()).toContain(t('machineDetailPage.security.grade.reasons.tailscaleSocketUnverified'));
  });

  it('clears a stale osUpdates failure and repair once the shared updates observation is satisfied or unread', async () => {
    const staleFail = {
      grade: { kind: 'graded' as const, band: 'C' as const },
      updates,
      rows: [
        {
          check: 'osUpdates' as const,
          state: 'fail' as const,
          risk: 'gap' as const,
          repair: { actionId: 'machines.setup.plan' as const, target: { machineId: 'shop-prod' }, inputHints: { scope: 'security' as const } },
        },
        { check: 'firewall' as const, state: 'pass' as const },
      ],
    };
    const fix = { onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: true, canRecheck: true };
    const satisfied = { status: 'satisfied' as const, pendingSecurity: 0, pendingAll: 0, rebootNeeded: false };
    const screen = await renderScreen(
      <MachineSecurityGradeSummary view={{ kind: 'ready', result: staleFail }} machineName="shop-prod" updates={satisfied} fix={fix} />,
    );
    expect(screen.findByTestId('machine-security-grade-fail')).toBeNull();
    expect(screen.findByTestId('machine-security-grade-fix-osUpdates')).toBeNull();
    const passGroup = screen.findByTestId('machine-security-grade-pass');
    expect(passGroup?.findAll((node) => node.props?.testID === 'machine-security-grade-row-osUpdates').length).toBeGreaterThan(0);
    await screen.unmount();

    const unchecked = await renderScreen(
      <MachineSecurityGradeSummary view={{ kind: 'ready', result: staleFail }} machineName="shop-prod" updates={null} fix={fix} />,
    );
    expect(unchecked.findByTestId('machine-security-grade-fail')).toBeNull();
    expect(unchecked.findByTestId('machine-security-grade-fix-osUpdates')).toBeNull();
    const unreadGroup = unchecked.findByTestId('machine-security-grade-unread');
    expect(unreadGroup?.findAll((node) => node.props?.testID === 'machine-security-grade-row-osUpdates').length).toBeGreaterThan(0);
    await unchecked.unmount();

    const stalePass = {
      grade: { kind: 'graded' as const, band: 'A' as const },
      updates: satisfied,
      rows: [
        { check: 'osUpdates' as const, state: 'pass' as const },
        { check: 'firewall' as const, state: 'pass' as const },
      ],
    };
    const drifted = { status: 'drifted' as const, pendingSecurity: 3, pendingAll: 5, rebootNeeded: false };
    const driftedScreen = await renderScreen(
      <MachineSecurityGradeSummary view={{ kind: 'ready', result: stalePass }} machineName="shop-prod" machineId="shop-prod" updates={drifted} fix={fix} />,
    );
    expect(driftedScreen.findByTestId('machine-security-grade.tile')?.props.accessibilityLabel)
      .toBe(t('machineDetailPage.security.grade.gradeUnknownLabel'));
    const failGroup = driftedScreen.findByTestId('machine-security-grade-fail');
    expect(failGroup?.findAll((node) => node.props?.testID === 'machine-security-grade-row-osUpdates').length).toBeGreaterThan(0);
    const driftedFix = driftedScreen.findByTestId('machine-security-grade-fix-osUpdates');
    expect(driftedFix).toBeTruthy();
    await act(async () => { driftedFix?.props.onPress(); });
    expect(fix.onFix).toHaveBeenCalledWith({
      actionId: 'machines.setup.plan',
      target: { machineId: 'shop-prod' },
      inputHints: { scope: 'security' },
    });
    const passAfterDrift = driftedScreen.findByTestId('machine-security-grade-pass');
    expect(passAfterDrift?.findAll((node) => node.props?.testID === 'machine-security-grade-row-osUpdates')).toEqual([]);
  });

  it('moves a newly required restart out of Passed while retaining the administrator checks', async () => {
    const settled = { status: 'satisfied', pendingSecurity: 0, pendingAll: 0, rebootNeeded: false } as const;
    const projection = {
      grade: { kind: 'graded', band: 'A' },
      updates: settled,
      rows: [{ check: 'rebootRequired', state: 'pass' }, { check: 'firewall', state: 'pass' }],
    } as const;
    const fix = { onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: true, canRecheck: true };
    const draw = (rebootNeeded: boolean) => {
      const updates = { ...settled, rebootNeeded };
      const view = machineSecurityGradeView(
        { status: 'ready', projection: { ...projection, rows: [...projection.rows] }, failure: null,
          refresh: vi.fn(), updates: { observation: updates } },
        { machineId: 'shop-prod', canManage: true },
      );
      return { view, element: <MachineSecurityGradeSummary view={view} machineName="shop-prod"
        machineId="shop-prod" updates={updates} fix={fix} /> };
    };
    const initial = draw(false);
    const screen = await renderScreen(initial.element);
    const inSection = (section: string, check: string) => Boolean(screen.findByTestId(`machine-security-grade-${section}`)
      ?.findAll(node => node.props?.testID === `machine-security-grade-row-${check}`).length);
    expect(inSection('pass', 'rebootRequired')).toBe(true);
    const needsRestart = draw(true);
    await screen.update(needsRestart.element);
    expect(inSection('pass', 'rebootRequired')).toBe(false);
    expect(inSection('fail', 'rebootRequired')).toBe(true);
    expect(screen.findAllHostsByTestId('machine-security-grade-row-rebootRequired')).toHaveLength(1);
    expect(inSection('pass', 'firewall')).toBe(true);
    expect(machineSecurityGradeSays(needsRestart.view).restart).toBe(true);
    expect(needsRestart.view).toMatchObject({ gradeStale: true });
    const recovered = draw(false);
    await screen.update(recovered.element);
    expect(inSection('pass', 'rebootRequired')).toBe(true);
    expect(inSection('fail', 'rebootRequired')).toBe(false);
    expect(machineSecurityGradeSays(recovered.view).restart).toBe(false);
  });

  it('unifies unread-to-gap and gap-to-unread transitions across gradeView, gradeSays, and repair entitlement', async () => {
    const fix = { onFix: vi.fn(), onRecover: vi.fn(), onRecheck: vi.fn(), busy: false, checking: false, canFix: true, canRecheck: true };
    const drifted = { status: 'drifted' as const, pendingSecurity: 3, pendingAll: 5, rebootNeeded: false };
    const unavailable = { status: 'unavailable' as const, reason: 'required_fact_unavailable' as const };

    // 1. Old unread row + fresh drifted counts -> To fix + section suppressed (repair only when canManage).
    const staleUnread = {
      grade: { kind: 'graded' as const, band: 'B' as const },
      updates: unavailable,
      rows: [
        { check: 'osUpdates' as const, state: 'unread' as const, reason: 'updates_observation_unavailable' as const },
        { check: 'firewall' as const, state: 'pass' as const },
      ],
    };
    const managedUnreadToGap = machineSecurityGradeView(
      { status: 'ready', projection: staleUnread, failure: null, refresh: vi.fn(), updates: { observation: drifted } },
      { machineId: 'shop-prod', canManage: true },
    );
    expect(machineSecurityGradeSays(managedUnreadToGap).updates).toBe(true);
    const readOnlyUnreadToGap = machineSecurityGradeView(
      { status: 'ready', projection: staleUnread, failure: null, refresh: vi.fn(), updates: { observation: drifted } },
      { machineId: 'shop-prod', canManage: false },
    );
    expect(machineSecurityGradeSays(readOnlyUnreadToGap).updates).toBe(true);
    if (readOnlyUnreadToGap.kind !== 'ready') throw new Error('Expected ready view');
    const readOnlyOsRow = readOnlyUnreadToGap.result.rows.find((row) => row.check === 'osUpdates');
    expect(readOnlyOsRow).toMatchObject({ check: 'osUpdates', state: 'fail', risk: 'gap' });
    expect(readOnlyOsRow && 'repair' in readOnlyOsRow ? readOnlyOsRow.repair : undefined).toBeUndefined();

    const unreadToGapScreen = await renderScreen(
      <MachineSecurityGradeSummary view={managedUnreadToGap} machineName="shop-prod" machineId="shop-prod" updates={drifted} fix={fix} />,
    );
    expect(unreadToGapScreen.findByTestId('machine-security-grade.tile')?.props.accessibilityLabel)
      .toBe(t('machineDetailPage.security.grade.gradeUnknownLabel'));
    expect(unreadToGapScreen.findByTestId('machine-security-grade-fail')?.findAll((node) => node.props?.testID === 'machine-security-grade-row-osUpdates').length).toBeGreaterThan(0);
    expect(unreadToGapScreen.findByTestId('machine-security-grade-unread')).toBeNull();
    expect(unreadToGapScreen.findByTestId('machine-security-grade-fix-osUpdates')).toBeTruthy();
    await unreadToGapScreen.unmount();

    // 2. Old fail row + non-null unverifiable observation -> unread + section unsuppressed (no To fix, no repair).
    const staleFail = {
      grade: { kind: 'graded' as const, band: 'C' as const },
      updates: drifted,
      rows: [
        {
          check: 'osUpdates' as const,
          state: 'fail' as const,
          risk: 'gap' as const,
          repair: { actionId: 'machines.setup.plan' as const, target: { machineId: 'shop-prod' }, inputHints: { scope: 'security' as const } },
        },
        { check: 'firewall' as const, state: 'pass' as const },
      ],
    };
    const gapToUnread = machineSecurityGradeView(
      { status: 'ready', projection: staleFail, failure: null, refresh: vi.fn(), updates: { observation: unavailable } },
      { machineId: 'shop-prod', canManage: true },
    );
    expect(machineSecurityGradeSays(gapToUnread).updates).toBe(false);
    const gapToUnreadScreen = await renderScreen(
      <MachineSecurityGradeSummary view={gapToUnread} machineName="shop-prod" machineId="shop-prod" updates={unavailable} fix={fix} />,
    );
    expect(gapToUnreadScreen.findByTestId('machine-security-grade.tile')?.props.accessibilityLabel)
      .toBe(t('machineDetailPage.security.grade.gradeUnknownLabel'));
    expect(gapToUnreadScreen.getTextContent()).toContain(t('machineDetailPage.security.grade.incomplete'));
    expect(gapToUnreadScreen.findByTestId('machine-security-grade-fail')).toBeNull();
    expect(gapToUnreadScreen.findByTestId('machine-security-grade-fix-osUpdates')).toBeNull();
    expect(gapToUnreadScreen.findByTestId('machine-security-grade-unread')?.findAll((node) => node.props?.testID === 'machine-security-grade-row-osUpdates').length).toBeGreaterThan(0);
  });
});

// PERF-ADJUDICATOR-1216 F19: live unread facts keep the owner's recovery, including same-state updates.
it.each([
  { live: { status: 'unavailable', reason: 'package_manager_busy' } as const, control: 'machine-security-grade-check-again' },
  { live: { status: 'unavailable', reason: 'needs_admin_to_check' } as const, control: 'machine-security-grade-recover-osUpdates' },
])('keeps the recovery when live OS updates become Not checked ($live.reason)', async ({ live, control }) => {
  const recovered = vi.fn();
  const fix = { onFix: vi.fn(), onRecover: recovered, onRecheck: recovered, busy: false, checking: false, canFix: true, canRecheck: true };
  const projection = failing();
  const renderView = (observation: React.ComponentProps<typeof MachineSecurityGradeSummary>['updates']) => (
    <MachineSecurityGradeSummary machineId="shop-prod" machineName="shop-prod" fix={fix} updates={observation}
      view={machineSecurityGradeView({ status: 'ready', projection, failure: null, refresh: vi.fn(),
        updates: { observation } }, { machineId: 'shop-prod', canManage: true })} />
  );
  const screen = await renderScreen(renderView(updates));
  expect(screen.findByTestId('machine-security-grade-fix-osUpdates')).not.toBeNull();
  await screen.update(renderView(live));
  const recovery = screen.findAll(node => node.props.testID === control
    && typeof node.props.onPress === 'function')[0];
  expect(recovery).toBeDefined();
  await act(async () => recovery!.props.onPress());
  expect(recovered).toHaveBeenCalledTimes(1);
  // The snapshot is unread too: changing just its reason/recovery must still reach the row.
  projection.rows = [{ check: 'osUpdates', state: 'unread', reason: 'updates_unsupported' }];
  await screen.update(renderView(live));
  expect(screen.findByTestId(control)).not.toBeNull();
});

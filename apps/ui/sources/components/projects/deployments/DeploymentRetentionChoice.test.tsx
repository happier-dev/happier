import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, flattenTestStyle, renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentRetentionChoice } = await import('./DeploymentRetentionChoice');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { HappierFieldBoxChevron, HappierFieldBoxTrigger, HAPPIER_FIELD_BOX_METRICS } = await import('@happier-dev/plugin-ui/presentation');
const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
const { lightTheme } = await import('@/theme');

describe('DeploymentRetentionChoice flow field', () => {
  it('uses the shared focus ring and themed chevron while preserving the retention choice', async () => {
    const homeId = `srv_${'f'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://retention-field.test',
      accountId: 'alice', serverIdentityId: homeId, currentAccount: true });
    const allocation = ManagedMachineV1Schema.parse({ id: 'managed-runtime', homeId, custodianAccountId: 'alice',
      controller: { machineId: 'controller', installationId: 'installed' }, enrolledMachineId: 'runtime',
      launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Runtime VM', choices: {} },
      allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now',
      resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
      intentRevision: 4, retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: true });
    homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [allocation] } });
    const onChange = vi.fn();
    const screen = await renderScreen(<DeploymentRetentionChoice serverId={serverId} machineId="runtime"
      value="alwaysOn" onChange={onChange} testID="retention" presentation="flow" />);
    await waitForHomeGovernance(() => expect(screen.findAllByType(HappierFieldBoxTrigger)).toHaveLength(1));
    expect(screen.findAllByType(HappierFieldBoxChevron)[0]!.props.color).toBe(lightTheme.colors.text.secondary);
    // The choice reads at a typed field's size beside it (DEPLOY R5 D9).
    const trigger = screen.findAllByType(HappierFieldBoxTrigger)[0]!;
    const value = trigger.findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string').at(-1)!;
    expect(flattenTestStyle(value.props.style).fontSize).toBe(HAPPIER_FIELD_BOX_METRICS.fontSizePx);
    const items = screen.findAllByType(DropdownMenu)[0]!.props.items as Array<{ id: string; subtitle?: string }>;
    expect(items.find((item) => item.id === 'alwaysOn')?.subtitle).toContain('never stops on its own');
    expect(items.find((item) => item.id === 'keep')?.subtitle).toContain('down while the machine is stopped');
    await act(async () => screen.findAllByType(DropdownMenu)[0]!.props.onOpenChange(true));
    expect(screen.findAllByType(HappierFieldBoxTrigger)[0]!.props.colors.focusRing).toBe(lightTheme.colors.border.focus);
    await act(async () => screen.findAllByType(DropdownMenu)[0]!.props.onSelect('keep'));
    expect(onChange).toHaveBeenCalledWith('keep');
    await screen.unmount();
  });
});

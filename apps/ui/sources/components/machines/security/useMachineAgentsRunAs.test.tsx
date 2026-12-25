import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { presentMachineAuthorityV1 } from '@happier-dev/protocol';

import { renderScreen } from '@/dev/testkit';
import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { Modal } from '@/modal';

import { useMachineAgentsRunAs, type MachineAgentsRunAsControl } from './useMachineAgentsRunAs';

installMachinesSettingsCommonModuleMocks();

afterEach(() => vi.restoreAllMocks());

describe('Agents run as', () => {
  it('opens a different choice as its review dialog and keeps the machine policy until it is applied', async () => {
    const show = vi.spyOn(Modal, 'show').mockImplementation(() => 'modal');
    const authority = { ...presentMachineAuthorityV1({ freshness: 'current', platform: 'linux',
      isolationPolicy: { enabled: true, memberProvisioning: 'linuxUsersV1' },
      isolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } }), observation: null };
    let control!: MachineAgentsRunAsControl;
    function Surface() {
      control = useMachineAgentsRunAs({ serverId: 'home', machineId: 'm1', machineName: 'devbox', canManage: true,
        authority: authority as Parameters<typeof useMachineAgentsRunAs>[0]['authority'], testID: 'run-as' });
      return null;
    }
    await renderScreen(<Surface />);
    expect(control.value).toBe('member');
    await act(async () => { control.onChoose('member'); });
    expect(show).not.toHaveBeenCalled();
    await act(async () => { control.onChoose('sharedAgent'); });
    expect(show).toHaveBeenCalledOnce();
    expect(show.mock.calls[0]![0]).toMatchObject({ props: { target: 'sharedAgent', machineName: 'devbox', testID: 'run-as' } });
    expect(control.value).toBe('member');
  });

  it('offers the review again when the shared Agent user is set but the machine refuses it', async () => {
    const show = vi.spyOn(Modal, 'show').mockImplementation(() => 'modal');
    const authority = { ...presentMachineAuthorityV1({ freshness: 'current', platform: 'linux', isolationPolicy: { enabled: true },
      isolation: { kind: 'unavailable', code: 'workspace_not_ready' } }), observation: null };
    let control!: MachineAgentsRunAsControl;
    function Surface() {
      control = useMachineAgentsRunAs({ serverId: 'home', machineId: 'm1', machineName: 'devbox', canManage: true,
        authority: authority as Parameters<typeof useMachineAgentsRunAs>[0]['authority'], testID: 'run-as' });
      return null;
    }
    await renderScreen(<Surface />);
    await act(async () => { control.onRepair?.(); });
    expect(show.mock.calls[0]?.[0]).toMatchObject({ props: { target: 'sharedAgent' } });
  });
});

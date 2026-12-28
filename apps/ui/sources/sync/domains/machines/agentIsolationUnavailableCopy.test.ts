import { MachineAgentIsolationStatusV1Schema } from '@happier-dev/protocol/machines/agentIsolationV1';
import { expect, it } from 'vitest';

import { t } from '@/text';

import { describeAgentIsolationUnavailable } from './agentIsolationUnavailableCopy';

it.each([
  ['sudo_password', 'machines.sharing.fallback.sudoPasswordRequired'],
  ['launch', 'machines.sharing.fallback.prerequisites.launch_probe_failed'],
] as const)('explains a failed separate-user launch check caused by %s', (check, copy) => {
  const status = MachineAgentIsolationStatusV1Schema.parse({ kind: 'unavailable', code: 'launch_probe_failed',
    probeFailure: { check, exitCode: 1, identity: { username: 'member', uid: 997, gid: 997, home: '/home/member', cwd: '/home/member' } } });
  if (status.kind !== 'unavailable') throw new Error('Expected an unavailable status');
  expect(describeAgentIsolationUnavailable(status)).toBe(t(copy));
});

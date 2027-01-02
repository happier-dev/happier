import { describe, expect, it } from 'vitest';
import {
  createSessionOwnerMetadataV1,
  projectSessionOwnerCompatibilityViewV1,
  projectSessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { isSessionOpenInOlderTerminal } from './sessionCliVersionNotice';

/** What a Session's owner reads after the Home moved the released flat metadata into its 0.3 layout. */
function storedAndReadBack(metadata: Record<string, unknown>) {
  const created = createSessionOwnerMetadataV1({ metadata }, 'stored');
  if (!created.ok) throw new Error(created.error);
  return projectSessionOwnerCompatibilityViewV1({
    sharedMetadata: projectSessionSharedMetadataV1({ metadata }),
    ownerMetadata: created.ownerMetadata,
  });
}

/** `happier claude` typed in a terminal, as 0.2.30 writes it (`createSessionMetadata.ts`). */
const released = {
  path: '/home/maya/checkout', host: 'studio', version: '0.2.30', os: 'linux', machineId: 'm1',
  homeDir: '/home/maya', happyHomeDir: '/home/maya/.happier', happyLibDir: '/usr/lib/happier',
  happyToolsDir: '/usr/lib/happier/tools/unpacked', startedFromDaemon: false, hostPid: 998,
  hostProcessInstanceFingerprint: 'linux-proc:81234567', startedBy: 'terminal',
  lifecycleState: 'running', lifecycleStateSince: 1_700_000_000_000, flavor: 'claude',
};

describe('isSessionOpenInOlderTerminal', () => {
  it('knows a 0.2 terminal window on a computer that runs 0.3', () => {
    expect(isSessionOpenInOlderTerminal(storedAndReadBack(released), '0.3.0')).toBe(true);
  });

  it.each([
    // An attaching 0.3 host keeps the Session's first `version`, and names its own process start.
    ['a 0.3 terminal that continued the old Session', { hostPid: 1200, hostProcessStartTimeMs: 1_767_358_000_000 }, '0.3.0'],
    ['a 0.3 computer that took the Session over', { hostPid: 1912, hostProcessStartTimeMs: 1_767_358_000_000, startedBy: 'daemon', startedFromDaemon: true }, '0.3.0'],
    ['a Session started by 0.3', { version: '0.3.0', hostProcessStartTimeMs: 1_767_358_000_000 }, '0.3.0'],
    ['an old host without a window', { startedBy: 'daemon', startedFromDaemon: true }, '0.3.0'],
    ['a Session without a host', { hostPid: undefined }, '0.3.0'],
    // Updating the computer comes first; its own notice says so.
    ['a computer that still runs 0.2', {}, '0.2.30'],
    ['a computer that told no version', {}, undefined],
  ])('is false for %s', (_case, change, machineVersion) => {
    expect(isSessionOpenInOlderTerminal(storedAndReadBack({ ...released, ...change }), machineVersion)).toBe(false);
  });

  it('is false where the viewer may not read the owner facts', () => {
    expect(isSessionOpenInOlderTerminal(null, '0.3.0')).toBe(false);
  });
});

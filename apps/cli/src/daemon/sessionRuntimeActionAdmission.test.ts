import { expect, it } from 'vitest';

import { readGuestRuntimeActionAdmission } from './sessionRuntimeActionAdmission';
import { legacyPidSessionTrackingKey } from './sessions/sessionTrackingKey';
import type { TrackedSession } from './types';

it("names a guest whose sign-in isn't here only for their own Session's Browser and desktop Actions", () => {
  const start = (accountId: string): TrackedSession => ({ trackingKey: legacyPidSessionTrackingKey(4243), pid: 4243, startedBy: 'daemon',
    scopedSessionRequester: { homeServerIdentityId: 'home',
      attribution: { serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' } } });
  const read = (tracked: TrackedSession | undefined, overrides: Partial<Parameters<typeof readGuestRuntimeActionAdmission>[0]> = {}) =>
    readGuestRuntimeActionAdmission({ tracked, actionId: 'browser.view.open', custodianAccountId: 'owner',
      readMachineEncryptionMode: () => 'e2ee', ...overrides });
  expect(read(start('guest'))).toEqual({ actorAccountId: 'guest', custodianAccountId: 'owner', machineId: 'machine',
    installationId: 'installation', role: 'use', encryptionMode: 'e2ee' });
  expect(read(start('owner'))).toBeUndefined();
  expect(read({ trackingKey: legacyPidSessionTrackingKey(4242), pid: 4242, startedBy: 'daemon' })).toBeUndefined();
  expect(read(start('guest'), { actionId: 'computer.target.get' })).toEqual(read(start('guest')));
  expect(read(start('guest'), { actionId: 'localServices.preview.openOrCreate' })).toBeUndefined();
  // Without a known owner or Machine nobody is named, and the ordinary refusal stands.
  expect(read(start('guest'), { custodianAccountId: null })).toBeUndefined();
  expect(read(start('guest'), { readMachineEncryptionMode: () => undefined })).toBeUndefined();
});

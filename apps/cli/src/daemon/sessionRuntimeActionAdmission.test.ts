import { expect, it } from 'vitest';

import { canExecuteSessionRuntimeAction, readGuestRuntimeActionAdmission } from './sessionRuntimeActionAdmission';
import { legacyPidSessionTrackingKey } from './sessions/sessionTrackingKey';
import type { TrackedSession } from './types';

const guest = { role: 'use' as const };

it.each(['view-source:file:///owner/private.txt', 'chrome://version/', 'devtools://devtools/', 'file:///owner/private.txt', 'about:config', 'data:text/html,private'])
  ('refuses privileged browser navigation for a Use Session: %s', url => {
    expect(canExecuteSessionRuntimeAction({ actionId: 'browser.automation.navigate', input: { payload: { url } } }, () => guest)).toBe(false);
  });

it.each(['https://example.test/', 'http://example.test/', 'about:blank'])('admits ordinary guest pages: %s', url => {
  expect(canExecuteSessionRuntimeAction({ actionId: 'browser.automation.navigate', input: { payload: { url } } }, () => guest)).toBe(true);
});

it.each(['browser.profile.logins.import', 'browser.sandbox.install'] as const)(
  'keeps Machine-wide browser changes Manage-only through Session ingress: %s', actionId => {
    expect(canExecuteSessionRuntimeAction({ actionId, input: {} }, () => guest)).toBe(false);
    // A person the Home named no role for isn't the Machine owner.
    expect(canExecuteSessionRuntimeAction({ actionId, input: {} }, () => ({}))).toBe(false);
    expect(canExecuteSessionRuntimeAction({ actionId, input: {} }, () => ({ role: 'manage' }))).toBe(true);
    expect(canExecuteSessionRuntimeAction({ actionId, input: {} }, () => undefined)).toBe(true);
  });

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

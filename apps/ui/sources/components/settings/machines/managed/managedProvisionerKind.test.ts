import { afterEach, describe, expect, it } from 'vitest';

import {
  createMachineFixture,
  createMachineMetadataFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storageStore';

import { canHomeManageProvider, describeManagedAcquireApprovalLine, readHomeRunnableProviderAccount } from './managedProvisionerKind';

const initial = storage.getState();
afterEach(() => storage.setState(initial, true));

const STUDIO = createMachineFixture({
  id: 'studio-mac',
  metadata: createMachineMetadataFixture({ displayName: 'Studio Mac' }),
});

function limaCreate(
  controller?: Readonly<{ machineId: string; installationId: string }>,
) {
  return {
    selection: {
      kind: 'one-off',
      homeId: 'home',
      ...(controller ? { controller } : {}),
      launch: {
        provider: { pluginId: 'happier.machine.lima', localId: 'lima' },
        schemaVersion: 1,
        name: 'Build box',
        choices: {},
      },
      retention: { kind: 'until-delete' },
      wakeOnAcceptedMessage: false,
    },
    enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
  };
}

describe("a managed Create's fact line", () => {
  it('names the machine that manages the new one once this device can name it', () => {
    storage.setState({ machineListByServerId: { home: [STUDIO] } });
    const line =
      describeManagedAcquireApprovalLine(
        limaCreate({ machineId: STUDIO.id, installationId: 'installed' }), 'home',
      ) ?? '';
    const kind = line.split(' · ')[0] ?? '';
    expect(kind).toMatch(/^Lima .+ on Studio Mac$/);
    expect(line).not.toContain('happier.machine.lima');
  });

  it('keeps the kind alone while the managing machine has no settled name, and when there is none', () => {
    const unnamed =
      describeManagedAcquireApprovalLine(
        limaCreate({
          machineId: 'not-yet-listed',
          installationId: 'installed',
        }), 'home',
      ) ?? '';
    const local = describeManagedAcquireApprovalLine(limaCreate(), 'home') ?? '';
    for (const line of [unnamed, local]) {
      expect(line).toMatch(/^Lima /);
      expect(line).not.toContain(' on ');
      expect(line).not.toContain('happier.machine.lima');
    }
  });
});

it.each([
  { provider: 'e2b', plain: true, e2ee: true },
  { provider: 'hetzner', plain: true, e2ee: false },
  { provider: 'digitalocean', plain: true, e2ee: false },
  { provider: 'lima', plain: false, e2ee: false },
])('offers runs from the Home on $provider only where the Home can finish the machine', ({ provider, ...offered }) => {
  const contribution = { pluginId: `happier.machine.${provider}`, localId: provider };
  const account = { service: { pluginId: contribution.pluginId, localId: 'account' }, accountId: 'mine' };
  const credentials = [{ purpose: { consumer: contribution, purpose: 'cloud-api' }, account }];
  for (const mode of ['plain', 'e2ee'] as const) {
    expect(readHomeRunnableProviderAccount(contribution, credentials, mode)).toEqual(offered[mode] ? account : null);
  }
  expect(readHomeRunnableProviderAccount(contribution, credentials, null)).toEqual(offered.e2ee ? account : null);
});

it('offers the Home as a manager only for a provider it can start and content it can read', () => {
  const e2b = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
  expect(canHomeManageProvider(e2b, 'plain')).toBe(true);
  expect(canHomeManageProvider(e2b, 'e2ee')).toBe(false);
  expect(canHomeManageProvider(e2b, null)).toBe(false);
  expect(canHomeManageProvider({ pluginId: 'happier.machine.lima', localId: 'lima' }, 'plain')).toBe(false);
});

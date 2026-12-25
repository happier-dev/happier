import { describe, expect, it, vi } from 'vitest';
import { ManagedResourceDependencyV1Schema, type ManagedResourceDependencyV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';

import type { IModal } from '@/modal';
import { t } from '@/text';

import { describeManagedRemovalResource, reviewManagedResourceRemoval } from './reviewManagedResourceRemoval';

const canceledHetzner = ManagedResourceDependencyV1Schema.parse({
  managedId: 'cmw0pjiad007vmc0nsrva3cr7',
  homeId: 'srv_home',
  custodianAccountId: 'acct_c',
  intentRevision: 1,
  provider: { pluginId: 'happier.machine.hetzner', localId: 'hetzner' },
  allocation: 'may-exist',
  recovery: { reference: 'cmw0pjiad007vmc0nsrva3cr7', reason: 'native_acquisition_unconfirmed' },
  cleanup: { disposition: 'pending', reason: 'creation_canceled' },
});
if (!('provider' in canceledHetzner)) throw new Error('Expected the provider resource dependency fixture');

const boundHetzner = {
  managedId: 'bound-hetzner',
  homeId: canceledHetzner.homeId,
  custodianAccountId: canceledHetzner.custodianAccountId,
  intentRevision: 2,
  provider: canceledHetzner.provider,
  allocation: 'bound',
  resource: { contributionRef: canceledHetzner.provider, schemaVersion: 1, value: { serverId: '1001' } },
} as const;
const notFoundHetzner = ManagedResourceDependencyV1Schema.parse({
  ...boundHetzner,
  observation: { availability: 'absent', observedAt: 2 },
  cleanup: { disposition: 'unavailable', reason: 'native_effect_unknown' },
});
const accountErasure = { accountErasure: true, confirmationRequired: true };

function recordingModal(answer: boolean) {
  const calls: Array<{
    title: string;
    message?: string;
    paragraphs: readonly string[];
  }> = [];
  const modal: Pick<IModal, 'confirm'> = {
    confirm: async (title, message, options) => {
      calls.push({
        title,
        message,
        paragraphs: (options?.messageParagraphs ?? []).map(
          (paragraph) => paragraph.text,
        ),
      });
      return answer;
    },
  };
  return { modal, calls };
}

describe('reviewManagedResourceRemoval', () => {
  it.each([
    { title: 'connection removal', options: undefined },
    { title: 'account erasure', options: accountErasure },
  ])('keeps a bound computer the provider cannot find in $title without a charges warning', async ({ options }) => {
    const name = t('managedMachines.detail.kindFact', { provider: 'Hetzner', kind: 'VM' });
    const line = `${name} · ${t('managedMachines.creation.absentUnderCurrentKey', { provider: 'Hetzner' })}`;
    const { modal, calls } = recordingModal(true);
    const dispositions = await reviewManagedResourceRemoval([notFoundHetzner], modal, options);
    expect(calls[0]?.paragraphs).toEqual([
      ...(options ? [t('managedCleanup.eraseReview')] : []),
      line,
      'serverId: 1001',
    ]);
    expect(dispositions).toMatchObject([{ managedId: boundHetzner.managedId, expectedAllocation: 'bound' }]);
  });

  it('keeps the usual charges warning and row wording for present and uncertain computers in a mixed review', async () => {
    const name = t('managedMachines.detail.kindFact', { provider: 'Hetzner', kind: 'VM' });
    const present = ManagedResourceDependencyV1Schema.parse({
      ...boundHetzner, managedId: 'present', observation: { availability: 'present', observedAt: 2 },
    });
    const unavailable = ManagedResourceDependencyV1Schema.parse({
      ...boundHetzner, managedId: 'unavailable', observation: { availability: 'unavailable', observedAt: 2 },
    });
    const mayExist = ManagedResourceDependencyV1Schema.parse({
      ...canceledHetzner, managedId: 'may-exist', cleanup: undefined,
    });
    const { modal, calls } = recordingModal(true);
    await reviewManagedResourceRemoval([notFoundHetzner, present, unavailable, mayExist], modal, accountErasure);
    expect(calls[0]?.paragraphs).toEqual(expect.arrayContaining([
      t('managedCleanup.eraseReview'),
      t('managedCleanup.pendingDetail'),
      `${name} · ${t('managedMachines.creation.absentUnderCurrentKey', { provider: 'Hetzner' })}`,
      name,
      `${name} · ${t('managedMachines.creation.observationUnavailableCause')}`,
      `${t('managedMachines.creation.unknownCause', { name })} ${t('managedCleanup.checkAtProvider')}`,
    ]));
  });

  it('describes confirmed absence without a bound resource as nothing created', () => {
    const resource: ManagedResourceDependencyV1 = { managedId: 'rejected-create', homeId: 'home', custodianAccountId: 'owner',
      intentRevision: 1, provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, allocation: 'confirmed-absent' };
    expect(describeManagedRemovalResource(resource)).toContain(t('managedMachines.inspect.notCreated'));
    expect(describeManagedRemovalResource(resource)).not.toContain(t('managedPower.resourceAbsent'));
  });
  it('names each resource by its provider and state, never as its raw record (CLOUD27)', async () => {
    const { modal, calls } = recordingModal(true);
    const dispositions = await reviewManagedResourceRemoval(
      [canceledHetzner],
      modal,
    );

    const shown = [calls[0]!.message ?? '', ...calls[0]!.paragraphs].join('\n');
    expect(shown).not.toContain('{');
    expect(calls[0]!.paragraphs.slice(0, 2)).toEqual([
      t('managedCleanup.removalReview'),
      `${t('managedMachines.detail.kindFact', { provider: 'Hetzner', kind: 'VM' })} · ${t('managedMachines.creation.canceledCleanup')}`,
    ]);
    expect(dispositions).toEqual([
      {
        managedId: canceledHetzner.managedId,
        expectedIntentRevision: 1,
        expectedAllocation: 'may-exist',
        expectedRecovery: canceledHetzner.recovery,
        responsibility: 'manual',
      },
    ]);
  });

  it('tells two resources of the same provider apart by their tag, native identity, controller and console (G-C01)', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { createMachineFixture } = await import('@/dev/testkit');
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    const home = await upsertAndActivateServer({ serverUrl: 'https://home.example.test' });
    await setServerProfileIdentityForUrl('https://home.example.test', 'srv_home');
    const controllerMachine = createMachineFixture({ id: 'nldw3' });
    storage.setState({ machineListByServerId: { [home.id]: [{ ...controllerMachine, metadata: { ...controllerMachine.metadata!, displayName: 'NLDW3' } }] } });
    const bound = (managedId: string, server: string): ManagedResourceDependencyV1 => ({ managedId, homeId: 'srv_home', custodianAccountId: 'acct_c',
      intentRevision: 2, controller: { machineId: 'nldw3', installationId: 'inst' }, provider: { pluginId: 'happier.machine.hetzner', localId: 'hetzner' },
      allocation: 'bound', resource: { contributionRef: { pluginId: 'happier.machine.hetzner', localId: 'hetzner' }, schemaVersion: 1, value: { serverId: server } },
      recovery: { reference: managedId, reason: 'cleanup_unconfirmed', consoleUrl: `https://console.hetzner.cloud/servers/${server}` },
      cleanup: { disposition: 'unavailable', reason: 'provider_unavailable' } } as ManagedResourceDependencyV1);
    const confirm = vi.fn(async (..._args: Parameters<IModal['confirm']>) => true);
    await reviewManagedResourceRemoval([bound('managed-a', '1001'), bound('managed-b', '1002')], { confirm });
    const paragraphs = confirm.mock.calls[0]![2]!.messageParagraphs!;
    const text = paragraphs.map(paragraph => paragraph.text).join('\n');
    for (const fact of ['managed-a', 'managed-b', 'serverId: 1001', 'serverId: 1002', t('managedMachines.detail.happierTag')]) expect(text).toContain(fact);
    expect(text).toContain('NLDW3');
    expect(text).not.toContain('{');
    const links = paragraphs.flatMap(paragraph => paragraph.link ? [paragraph.link] : []);
    expect(links).toHaveLength(2);
    expect(links.every(link => link.label === t('managedMachines.actions.openProvider', { provider: 'Hetzner' }))).toBe(true);
  });

  it('names the controller from the resource\'s own Home while another Home is active', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { createMachineFixture } = await import('@/dev/testkit');
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const { resolveServerProfileScopeIdForIdentifier, setServerProfileIdentityForUrl, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
    const active = await upsertAndActivateServer({ serverUrl: 'https://active-home.example.test' });
    await upsertServerProfile({ serverUrl: 'https://other-home.example.test', name: 'Other Home' });
    await setServerProfileIdentityForUrl('https://other-home.example.test', 'srv_other_home');
    const machine = createMachineFixture({ id: 'other-controller' });
    storage.setState({ machineListByServerId: { [active.id]: [], [resolveServerProfileScopeIdForIdentifier('srv_other_home')]: [
      { ...machine, metadata: { ...machine.metadata!, displayName: 'Workshop Mac' } }] } });
    const { modal, calls } = recordingModal(true);
    await reviewManagedResourceRemoval([{ ...canceledHetzner, homeId: 'srv_other_home',
      controller: { machineId: 'other-controller', installationId: 'inst' } }], modal);
    expect(calls[0]!.paragraphs.join('\n')).toContain(`${t('managedMachines.config.managedFrom')} Workshop Mac`);
  });

  it('names a computer made from a preset as the machine list does, and one it cannot name as somebody else\'s', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { createMachineFixture } = await import('@/dev/testkit');
    const { resolveServerProfileScopeIdForIdentifier, setServerProfileIdentityForUrl, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
    await upsertServerProfile({ serverUrl: 'https://preset-home.example.test', name: 'Preset Home' });
    await setServerProfileIdentityForUrl('https://preset-home.example.test', 'srv_preset_home');
    const machine = createMachineFixture({ id: 'made-here' });
    storage.setState({ machineListByServerId: { [resolveServerProfileScopeIdForIdentifier('srv_preset_home')]: [
      { ...machine, managedMachineRef: { homeId: 'srv_preset_home', managedId: 'made-from-preset' }, metadata: { ...machine.metadata!, displayName: 'Nightly builder' } }] } });
    const made = (managedId: string, custodianAccountId: string): ManagedResourceDependencyV1 => ({ managedId, homeId: 'srv_preset_home',
      custodianAccountId, intentRevision: 1, allocation: 'bound', opaquePreset: true });
    const { modal, calls } = recordingModal(true);
    await reviewManagedResourceRemoval([made('made-from-preset', 'me'), made('unknown-here', 'me'), made('made-by-another', 'colleague')], modal, { accountId: 'me' });
    expect(calls[0]!.paragraphs.slice(1)).toEqual(['Nightly builder', t('common.machine'),
      `${t('common.machine')} · ${t('detailPages.approval.requester.anotherPerson')}`]);
  });

  it('reviews opaque preset custody using only its admitted lifecycle', async () => {
    const resource: ManagedResourceDependencyV1 = {
      managedId: 'opaque-preset-machine', homeId: 'srv_home', custodianAccountId: 'acct_c',
      intentRevision: 7, allocation: 'may-exist', opaquePreset: true,
    };
    const { modal, calls } = recordingModal(true);
    await expect(reviewManagedResourceRemoval([resource], modal)).resolves.toEqual([{
      managedId: resource.managedId, expectedIntentRevision: 7, expectedAllocation: 'may-exist',
      opaquePreset: true, responsibility: 'manual',
    }]);
    expect(calls[0]?.paragraphs.join('\n')).toContain(t('common.machine'));
    // Nobody is creating anything here: the unconfirmed resource is checked where it would still exist.
    expect(calls[0]?.paragraphs.join('\n')).toContain(t('managedCleanup.checkAtProvider'));
  });

  it('returns null when the person keeps the connection', async () => {
    const { modal } = recordingModal(false);
    expect(
      await reviewManagedResourceRemoval([canceledHetzner], modal),
    ).toBeNull();
  });
});

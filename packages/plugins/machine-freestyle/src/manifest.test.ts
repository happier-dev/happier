import { expect, it } from 'vitest';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { MachineProvisionerCheckResultV1Schema, MachineProvisionerOptionsResultV1Schema } from '@happier-dev/plugin-sdk/machine-provisioners';
import * as entry from './index.js';
import { readMachineProvisionerPreparedLaunchV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

it('offers prepared Linux/x64 guests and maps an owned prepared artifact through the canonical launch owner', async () => {
  const services = { http: { request: async (request: { url: string }) => ({ status: 200, finalUrl: request.url,
    headers: {}, body: new TextEncoder().encode(JSON.stringify({ vms: [], totalCount: 0 })) }) } } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services });
  try {
    const options = MachineProvisionerOptionsResultV1Schema.parse(await kit.invokeAction('options', {}, { surface: 'plugin' }));
    expect(options.dimensions.image[0]?.nativeFacts?.preparationGuest).toEqual({ target: { os: 'linux', arch: 'x64' }, remoteHomeDir: '/opt/happier' });
    const descriptor = entry.manifest.contributes?.machineProvisioners?.find(value => value.id === 'freestyle');
    expect(descriptor?.preparation?.actions).toEqual({ build: 'prepare-build', inspect: 'prepare-inspect', destroy: 'prepare-destroy' });
    if (!descriptor) throw new Error('Missing Freestyle declaration');
    expect(readMachineProvisionerPreparedLaunchV1({ descriptor,
      provisioner: { pluginId: 'happier.machine.freestyle', localId: 'freestyle' }, artifact: {
        contributionRef: { pluginId: 'happier.machine.freestyle', localId: 'freestyle' }, schemaVersion: 1,
        value: { name: 'happier-prepared-test', managedId: 'prepared-test', vmId: 'vm-builder', snapshotId: 'sh-prepared', launch: { snapshotId: 'sh-prepared' } },
      } })).toMatchObject({ success: true, data: { snapshotId: 'sh-prepared' } });
  } finally { await kit.dispose(); }
});

it.each(['network', 'credential'] as const)('Check reports %s failure and Options still supplies static inputs', async failure => {
  // Substitute only the host credential store and vendor HTTP boundaries.
  let credentialReads = 0;
  const requests: URL[] = [];
  const services = {
    connectedAccounts: { materialize: async () => {
      credentialReads++;
      if (failure === 'credential') throw new Error('private-credential-detail');
      return { kind: 'httpHeaders', headers: { authorization: 'Bearer private-token' } };
    } },
    http: { request: async ({ url }: { url: string }) => {
      requests.push(new URL(url));
      throw new Error('private-vendor-detail');
    } },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services });
  try {
    const check = MachineProvisionerCheckResultV1Schema.parse(await kit.invokeAction('check', {}, { surface: 'plugin' }));
    expect(check).toMatchObject({ available: false });
    expect(requests.map(url => url.searchParams.get('limit'))).toEqual(['0']);
    const observed = { credentialReads, requests: requests.length };
    const options = MachineProvisionerOptionsResultV1Schema.parse(await kit.invokeAction('options', {}, { surface: 'plugin' }));
    expect(options.base).toMatchObject({ launch: { snapshotId: 'freestyle/ubuntu' } });
    expect({ credentialReads, requests: requests.length }).toEqual(observed);
    expect(JSON.stringify({ check, options })).not.toContain('private-');
  } finally { await kit.dispose(); }
});

// REREVIEW-G G2: the host uses assignments to replace an echoed image with its editable field.
it.each([undefined, 'private/custom-image'])('declares the exact editable image assignment for %s', async image => {
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN });
  try {
    const options = MachineProvisionerOptionsResultV1Schema.parse(await kit.invokeAction('options',
      image === undefined ? {} : { snapshotId: image }, { surface: 'plugin' }));
    const value = image ?? 'freestyle/ubuntu';
    expect(options.base?.launch).toMatchObject({ snapshotId: value });
    expect(options.dimensions.image).toMatchObject([{ id: value, assignments: [{ path: 'snapshotId', value }] }]);
  } finally { await kit.dispose(); }
});

import { expect, it } from 'vitest';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { MachineProvisionerCheckResultV1Schema, MachineProvisionerOptionsResultV1Schema } from '@happier-dev/plugin-sdk/machine-provisioners';
import * as entry from './index.js';
import { readMachineProvisionerHostAvailability } from '@happier-dev/cli-common/machines/managed/provisioners';

it('admits the HTTP create and envd bootstrap recipe on a browser host', () => {
  expect(readMachineProvisionerHostAvailability({ host: 'browser', provisioner: entry.MACHINE_PROVISIONER }))
    .toEqual({ available: true, executionTarget: 'account', requiresController: false });
});

it.each(['network', 'credential'] as const)('Check reports %s failure and Options still supplies static inputs', async failure => {
  // The host credential store and vendor network are the only substituted boundaries.
  let credentialReads = 0;
  const requests: URL[] = [];
  const services = {
    connectedAccounts: { materialize: async () => {
      credentialReads++;
      if (failure === 'credential') throw new Error('private-credential-message');
      return { kind: 'httpHeaders', headers: { 'x-api-key': 'private-key' } };
    } },
    http: { request: async ({ url }: { url: string }) => {
      requests.push(new URL(url));
      throw new Error('private-vendor-message');
    } },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services });
  try {
    const check = MachineProvisionerCheckResultV1Schema.parse(await kit.invokeAction('check', {}, { surface: 'plugin' }));
    expect(check).toMatchObject({ available: false, code: failure === 'credential' ? 'credential_unavailable' : 'provider_unavailable' });
    expect(requests.map(url => url.searchParams.get('limit'))).toEqual(failure === 'network' ? ['1'] : []);
    const observed = { credentialReads, requests: requests.length };
    const options = MachineProvisionerOptionsResultV1Schema.parse(await kit.invokeAction('options', {}, { surface: 'plugin' }));
    expect(options.base?.launch).toEqual({ templateId: 'base', size: 'small' });
    expect(options.dimensions.duration).toEqual([]);
    expect({ credentialReads, requests: requests.length }).toEqual(observed);
  } finally { await kit.dispose(); }
});

// REREVIEW-G G2: the host uses assignments to replace an echoed image with its editable field.
it.each([undefined, 'private/custom-image'])('declares the exact editable image assignment for %s', async image => {
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN });
  try {
    const options = MachineProvisionerOptionsResultV1Schema.parse(await kit.invokeAction('options',
      image === undefined ? {} : { templateId: image }, { surface: 'plugin' }));
    const value = image ?? 'base';
    expect(options.base?.launch).toMatchObject({ templateId: value });
    expect(options.dimensions.image).toMatchObject([{ id: value, assignments: [{ path: 'templateId', value }] }]);
  } finally { await kit.dispose(); }
});

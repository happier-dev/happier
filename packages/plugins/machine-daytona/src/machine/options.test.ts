import { describe, expect, it } from 'vitest';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { MachineProvisionerOptionsResultV1Schema } from '@happier-dev/plugin-sdk/machine-provisioners';
import * as entry from '../index.js';

const snapshotResponse = (status: number, value: unknown) => ({ status, body: new TextEncoder().encode(JSON.stringify(value)) });
// Only the host credential store and external HTTP boundary are substituted.
const services = (answer: (url: string) => { status: number; body: Uint8Array }, requests: string[]) => ({
  connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-key' } }) },
  http: { request: async (request: { url: string }) => { requests.push(request.url); return { finalUrl: request.url, headers: {}, ...answer(request.url) }; } },
}) as unknown as PluginTestServicesFixture;
async function options(answer: (url: string) => { status: number; body: Uint8Array }, input: { snapshot?: string }) {
  const requests: string[] = [];
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: services(answer, requests) });
  try { return { requests, result: MachineProvisionerOptionsResultV1Schema.parse(await kit.invokeAction('options', input, { surface: 'plugin' })) }; }
  finally { await kit.dispose(); }
}

describe('Daytona native preparation guest facts', () => {
  it.each([undefined, 'custom-selected-snapshot'])('reports the clean-build target rather than selected-base readiness (%s)', async selected => {
    const snapshot = selected ?? 'daytona-small';
    const { result } = await options(() => snapshotResponse(200, { name: snapshot }), selected ? { snapshot: selected } : {});
    expect(result.dimensions.image).toMatchObject([{ id: snapshot, nativeFacts: {
      preparationGuest: { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: '/opt/happier' },
      image: { id: snapshot, title: snapshot },
    } }]);
    expect(result.base?.launch).toEqual({ snapshot });
    expect(result.base?.available).not.toBe(false);
  });
});

describe('Daytona snapshot choice', () => {
  it('asks the provider nothing about its own default snapshot', async () => {
    const { requests } = await options(() => snapshotResponse(404, {}), {});
    expect(requests).toEqual([]);
  });
  it('refuses a snapshot Daytona does not have on the snapshot field, naming it, and keeps the choice drawn', async () => {
    const { requests, result } = await options(() => snapshotResponse(404, { message: 'not found' }), { snapshot: 'no-such-snapshot-uisys' });
    expect(requests).toEqual(['https://app.daytona.io/api/snapshots/no-such-snapshot-uisys']);
    expect(result.base).toMatchObject({ launch: { snapshot: 'no-such-snapshot-uisys' }, available: false,
      unavailableReason: { code: 'daytona_snapshot_not_found', fieldPath: 'snapshot' } });
    expect(JSON.stringify(result.base?.unavailableReason?.status)).toContain('no-such-snapshot-uisys');
    expect(result.dimensions.image.map(option => option.id)).toEqual(['no-such-snapshot-uisys']);
  });
  it('lets a snapshot Daytona confirms through, and one it could not be asked about (Create reports that)', async () => {
    expect((await options(() => snapshotResponse(200, { name: 'mine' }), { snapshot: 'mine' })).result.base?.available).not.toBe(false);
    expect((await options(() => snapshotResponse(503, {}), { snapshot: 'mine' })).result.base?.available).not.toBe(false);
  });
});

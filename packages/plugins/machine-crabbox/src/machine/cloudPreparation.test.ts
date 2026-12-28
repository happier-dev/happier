import { afterEach, describe, expect, it } from 'vitest';
import { rm, stat } from 'node:fs/promises';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { CRABBOX_PLUGIN } from '../manifest.js';
import { CRABBOX_CLOUD_PREPARATION } from './cloudPreparation.js';
import { contributionRef, fixture as createFixture, input, launch } from './cloudPreparation.testkit.js';

const fixtures: ReturnType<typeof createFixture>[] = [];
function fixture(options?: Parameters<typeof createFixture>[0]) {
  const result = createFixture(options);
  fixtures.push(result);
  return result;
}
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(fixture => fixture.dispose()));
});

describe('Crabbox native clean cloud preparation', () => {
  it.each(['coordinator', 'legacy'] as const)('builds and deletes a clean cloud artifact through the public %s actions', async surface => {
    const h = fixture();
    const kit = await createPluginTestkit({ manifest: CRABBOX_PLUGIN.manifest, module: CRABBOX_PLUGIN, services: h.services });
    const selectedRef = surface === 'coordinator' ? contributionRef : { ...contributionRef, localId: 'crabbox' };
    const prefix = surface === 'coordinator' ? 'coordinator-prepare-' : 'prepare-';
    const id = 'cloud-clean-' + surface;
    try {
    const ready = CRABBOX_CLOUD_PREPARATION.buildResult.parse(await kit.invokeAction(prefix + 'build', { operationId: id,
      input: { ...input, launch: { ...input.launch, provider: selectedRef } } }, { surface: 'plugin' }));
    expect(ready).toMatchObject({ kind: 'ready', artifact: { contributionRef: selectedRef, value: { launch: { nativeImageId: 'ami-built', nativeCheckpointId: expect.stringMatching(/^chk_/) } } } });
    expect(h.admissions).toEqual({ bindings: 1, materializations: 1 });
    const warmup = h.processes.find(p => p.args?.[0] === 'warmup')!;
    expect(warmup.args).toEqual(expect.arrayContaining(['--lease-id', '--arch', 'amd64']));
    expect(warmup.env?.CRABBOX_COORDINATOR_TOKEN).toBe('private-token');
    const run = h.processes.find(p => p.args?.[0] === 'run')!;
    expect(run.args).toEqual(expect.arrayContaining(['--no-sync', '--no-hydrate', '--script-stdin']));
    const script = new TextDecoder().decode(run.stdin);
    expect(script).toContain(input.cli.installScript);
    expect(script).toContain(input.setupScript);
    expect(script).toContain(input.cli.files[0].contentsBase64);
    expect(script).not.toContain('private-token');
    expect(script).toContain('cloud-init clean --logs');
    expect(h.requests.some(r => r.url.endsWith('/release'))).toBe(true);
    expect((await stat(warmup.cwd!)).isDirectory()).toBe(true);
    if (ready.kind !== 'ready') throw new Error('Expected ready artifact');
    expect(await kit.invokeAction(prefix + 'destroy', { artifact: ready.artifact }, { surface: 'plugin' })).toEqual({ kind: 'confirmed' });
    await expect(stat(warmup.cwd!)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await kit.invokeAction(prefix + 'inspect', { operationId: id, launch }, { surface: 'plugin' })).toEqual({ kind: 'absent' });
    expect(h.requests.filter(r => r.method === 'DELETE').map(r => r.url)).toEqual([expect.stringMatching(/\/v1\/checkpoints\/chk_/) ]);
    } finally { await kit.dispose(); }
  });
  it.each([
    ['aws', false], ['aws', true], ['gcp', false], ['gcp', true],
  ] as const)('finishes a creating %s checkpoint within the original Build (lost reply: %s)', async (backendId, loseCheckpointReply) => {
    const h = fixture({ pending: true, loseCheckpointReply });
    const choices = backendId === 'aws' ? launch
      : { ...launch, backendId, gcpProject: 'test', gcpZone: 'europe-west2-a', nativeImageId: 'projects/test/global/images/base' };
    const operationId = 'cloud-capture-' + backendId + '-' + loseCheckpointReply;
    const built = await h.client.build(operationId, { ...input, launch: { ...input.launch, choices } });
    expect(built).toMatchObject({ kind: 'ready' });
    if (built.kind !== 'ready') throw new Error('Expected the original Build to finish');
    const before = h.requests.length;
    expect(await h.client.inspect({ operationId, launch: choices })).toEqual(built);
    expect(h.requests.slice(before).every(request => request.method === 'GET')).toBe(true);
    expect(h.processes.map(p => p.args?.[0])).toEqual(['warmup', 'run']);
    expect(h.requests.filter(request => request.method === 'POST').map(request => new URL(request.url).pathname))
      .toEqual(['/v1/checkpoints', expect.stringMatching(/[/]release$/)]);
    expect(await h.client.destroy(built.artifact.value)).toEqual({ kind: 'confirmed' });
    expect(h.requests.filter(request => request.url.endsWith('/release'))).toHaveLength(1);
  });
  it.each([401, 403])('refuses credential status %s at fresh preflight before running anything', async credentialStatus => {
    const h = fixture({ credentialStatus });
    expect(await h.client.build('cloud-preflight-refused-' + credentialStatus, input)).toEqual({
      kind: 'refused', code: 'credential_unavailable',
    });
    expect(h.processes).toEqual([]);
    expect(h.requests.every(request => request.method === 'GET')).toBe(true);
  });
  it('keeps the operation and credential cause when a submitted checkpoint becomes unreadable', async () => {
    const h = fixture({ credentialStatus: 403, refuseAfterCapture: true, loseCheckpointReply: true });
    expect(await h.client.build('cloud-captured-credential', input)).toMatchObject({
      kind: 'unknown', code: 'credential_unavailable', nativeOperationRef: { value: { operationId: 'cloud-captured-credential' } },
    });
    expect(await h.client.inspect({ operationId: 'cloud-captured-credential', launch })).toMatchObject({
      kind: 'unknown', code: 'credential_unavailable', nativeOperationRef: { value: { operationId: 'cloud-captured-credential' } },
    });
    expect(await h.client.build('cloud-captured-credential', input)).toMatchObject({
      kind: 'unknown', code: 'credential_unavailable', nativeOperationRef: { value: { operationId: 'cloud-captured-credential' } },
    });
    expect(h.processes.map(p => p.args?.[0])).toEqual(['warmup', 'run']);
    expect(h.requests.filter(request => request.method === 'POST')).toHaveLength(1);
  });
  it('keeps a source with unknown script completion visible and never repeats its installer', async () => {
    const h = fixture({ loseScriptReply: true });
    expect(await h.client.build('cloud-lost-script', input)).toMatchObject({ kind: 'unknown' });
    expect(await h.client.inspect({ operationId: 'cloud-lost-script', launch })).toMatchObject({ kind: 'unknown', code: 'native_build_source_retained' });
    expect(await h.client.build('cloud-lost-script', input)).toMatchObject({ kind: 'unknown', code: 'native_build_source_retained' });
    expect(h.processes.filter(p => p.args?.[0] === 'run')).toHaveLength(1);
    const pending = await h.client.inspect({ operationId: 'cloud-lost-script', launch });
    if (pending.kind !== 'unknown') throw new Error('Expected retained source');
    expect(await h.client.destroy(pending.nativeOperationRef.value)).toEqual({ kind: 'confirmed' });
  });
  it('retains native state when an interrupted warmup has not yet published its lease', async () => {
    const h = fixture({ loseWarmupBeforeLease: true });
    const interrupted = await h.client.build('cloud-prepublication', input);
    expect(interrupted).toMatchObject({ kind: 'unknown' });
    if (interrupted.kind !== 'unknown') throw new Error('Expected interrupted operation');
    expect(await h.client.inspect({ operationId: 'cloud-prepublication', launch })).toMatchObject({ kind: 'unknown' });
    expect(await h.client.destroy(interrupted.nativeOperationRef.value)).toMatchObject({ kind: 'pending' });
    expect((await stat(h.processes[0].cwd!)).isDirectory()).toBe(true);
  });
  it('recovers cleanup scope from an ended source after losing the build response', async () => {
    const h = fixture({ loseScriptReply: true });
    expect(await h.client.build('cloud-ended-source', input)).toMatchObject({ kind: 'unknown' });
    h.endSource();
    const recovered = await h.client.inspect({ operationId: 'cloud-ended-source', launch });
    expect(recovered).toMatchObject({ kind: 'unknown', nativeOperationRef: { value: { coordinatorScope: expect.stringMatching(/^[a-f0-9]{64}$/) } } });
    if (recovered.kind !== 'unknown') throw new Error('Expected retained native state');
    expect(await h.client.destroy(recovered.nativeOperationRef.value)).toEqual({ kind: 'confirmed' });
    await expect(stat(h.processes[0].cwd!)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('does not delete a checkpoint whose source identity disagrees', async () => {
    const h = fixture({ foreign: true });
    expect(await h.client.build('cloud-foreign', input)).toMatchObject({ kind: 'unknown' });
    expect(await h.client.destroy({ operationId: 'cloud-foreign', launch })).toMatchObject({ kind: 'unknown', code: 'native_checkpoint_identity_mismatch' });
    expect(h.requests.some(r => r.method === 'DELETE' || r.url.endsWith('/release'))).toBe(false);
  });
  it('releases its captured source in build and observes image and source readiness without writing in inspect', async () => {
    const h = fixture({ imagePending: true, releasePending: true });
    expect(await h.client.build('cloud-image-pending', input)).toMatchObject({ kind: 'pending' });
    expect(h.requests.some(r => r.url.endsWith('/release'))).toBe(true);
    const before = h.requests.length;
    h.setImageState('available');
    expect(await h.client.inspect({ operationId: 'cloud-image-pending', launch })).toMatchObject({ kind: 'pending' });
    h.endSource();
    expect(await h.client.inspect({ operationId: 'cloud-image-pending', launch })).toMatchObject({ kind: 'ready' });
    expect(h.requests.slice(before).every(request => request.method === 'GET')).toBe(true);
    expect(h.requests.some(r => r.url.endsWith('?verify=true'))).toBe(true);
    expect(h.processes.filter(p => p.args?.[0] === 'warmup')).toHaveLength(1);
  });
  it('keeps artifact cleanup and lost-ready recovery bound to the original coordinator', async () => {
    const h = fixture();
    const ready = await h.client.build('cloud-reconnected', input);
    if (ready.kind !== 'ready') throw new Error('Expected ready artifact');
    const other = h.clientAt('https://other-coordinator.test');
    const before = h.requests.length;
    expect(await other.destroy(ready.artifact.value)).toMatchObject({ kind: 'unknown', code: 'native_checkpoint_scope_mismatch' });
    expect(h.requests).toHaveLength(before);
    expect(await other.inspect({ operationId: 'cloud-reconnected', launch })).toMatchObject({ kind: 'unknown' });
    expect(await h.client.inspect({ operationId: 'cloud-reconnected', launch })).toMatchObject({ kind: 'ready' });
  });
  it.each(['macos', 'gcp'] as const)('preserves the selected native %s launch and explicitly requests the supplier architecture', async variant => {
    const h = fixture();
    const selected = variant === 'macos' ? { ...launch, target: 'macos' as const }
      : { ...launch, backendId: 'gcp' as const, gcpProject: 'test', gcpZone: 'europe-west2-a', nativeImageId: 'projects/test/global/images/base' };
    const ready = await h.client.build('cloud-variant-' + variant, { ...input, launch: { ...input.launch, choices: selected } });
    expect(ready).toMatchObject({ kind: 'ready', artifact: { value: { launch: { ...selected, nativeImageId: variant === 'gcp' ? 'projects/test/global/machineImages/built' : 'ami-built', nativeCheckpointId: expect.stringMatching(/^chk_/) } } } });
    const warmup = h.processes.find(p => p.args?.[0] === 'warmup')!;
    expect(warmup.args).toEqual(expect.arrayContaining(['--target', selected.target, '--arch', 'amd64']));
    if (variant === 'gcp') expect(warmup.env).toMatchObject({ CRABBOX_GCP_PROJECT: 'test', CRABBOX_GCP_ZONE: 'europe-west2-a', CRABBOX_GCP_IMAGE: selected.nativeImageId });
    expect(new TextDecoder().decode(h.processes.find(p => p.args?.[0] === 'run')!.stdin)).toContain('base64 -D');
  });
  it('refuses Hetzner native image capture before acquiring a source', async () => {
    const h = fixture();
    const hetzner = { ...launch, backendId: 'hetzner' as const, location: 'fsn1' };
    expect(await h.client.build('cloud-hetzner', { ...input, launch: { ...input.launch, choices: hetzner } })).toMatchObject({ kind: 'refused', code: 'crabbox_preparation_not_supported' });
    expect(h.processes).toHaveLength(0);
  });
  it('keeps build() and inspect() aligned as pending when a ready checkpoint has a 404 lease and no local state', async () => {
    const h = fixture({ releasePending: true });
    expect(await h.client.build('cloud-absent-lease', input)).toMatchObject({ kind: 'pending' });
    // Release receipt is still pending when the source becomes unreadable.
    const warmup = h.processes.find(p => p.args?.[0] === 'warmup')!;
    await rm(warmup.cwd!, { recursive: true, force: true });
    h.clearLease();

    const inspected = await h.client.inspect({ operationId: 'cloud-absent-lease', launch });
    const rebuilt = await h.client.build('cloud-absent-lease', input);
    expect(inspected).toMatchObject({ kind: 'pending' });
    expect(rebuilt).toMatchObject({ kind: 'pending' });
  });
});

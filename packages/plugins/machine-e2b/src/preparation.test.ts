import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { PluginError } from '@happier-dev/plugin-sdk';
import { quoteMachineProvisionerShellArgument as quote } from '@happier-dev/plugin-sdk/machine-provisioners';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN, MACHINE_PROVISIONER } from './manifest.js';

const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
const launch = { templateId: 'base', timeoutSeconds: 300 };
const name = 'happier-prepared-operation-one';
const operation = { name, launch, templateId: 'template-one', buildId: 'build-one' };
// Preparation builds at the default small tier (2 vCPU / 4 GB) and records it on the prepared launch.
const preparedLaunch = { ...launch, size: 'small' as const };
const prepared = { ...operation, launch: preparedLaunch };
const reference = <T>(value: T) => ({ contributionRef: provider, schemaVersion: 1, value });
const input = { operationId: 'operation-one', input: {
  launch: { provider, schemaVersion: 1, choices: launch },
  cli: { identity: 'public-release:0.3.0', versionId: '0.3.0', binaryPath: '/opt/happier/cli/happier',
    installScript: 'set -eu\ncp payload/cli /opt/happier/cli/happier\n',
    files: [{ path: 'payload/cli', contentsBase64: 'AAEC/w==' }] },
  setupScript: 'printf setup > /tmp/setup-marker',
} };

// Only the E2B HTTP/credential and signed object-storage boundaries are replaced.
// DTOs follow E2B OpenAPI 0.1.0 and the vendor template build SDK (2026-11-16).
function vendor(uploadUrl = 'https://storage.example/context?signed=private') {
  const calls: { path: string; method: string; body?: unknown }[] = [];
  let exists = false, state = 'building', loseReservation = false, loseStart = false, deferredDelete = false;
  let templateId = operation.templateId, names = ['qa-team/' + name], publicTemplate = false;
  let refusal: PluginError | undefined;
  let status = 200, startStatus = 202;
  let buildFailure = { message: 'private-vendor-detail' };
  const template = () => ({ templateID: templateId, buildID: state === 'ready' ? operation.buildId : '00000000-0000-0000-0000-000000000000',
    names, public: publicTemplate, buildStatus: state, builds: [{ buildID: operation.buildId, status: state }] });
  const request: typeof fetch = async (value, init) => {
    init?.signal?.throwIfAborted();
    const url = new URL(String(value)), method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ path: url.pathname + url.search, method, body });
    if (refusal) throw refusal;
    if (status !== 200) return Response.json({ message: 'private-vendor-detail' }, { status });
    if (url.pathname === '/v2/sandboxes') return Response.json([]);
    if (url.pathname === '/v3/templates') {
      exists = true; state = 'waiting';
      if (loseReservation) throw new Error('private-vendor-detail');
      return Response.json({ templateID: templateId, buildID: operation.buildId, names, public: false, aliases: [], tags: ['default'] }, { status: 202 });
    }
    if (url.pathname === '/templates/aliases/' + name) return exists
      ? Response.json({ templateID: templateId, public: publicTemplate }) : new Response(null, { status: 404 });
    if (url.pathname.includes('/files/')) return Response.json({ present: false, url: uploadUrl, headers: { 'x-upload': 'signed-upload-header' } }, { status: 201 });
    if (method === 'POST') {
      if (startStatus !== 202) return Response.json({ message: 'private-vendor-detail' }, { status: startStatus });
      state = 'building';
      if (loseStart) throw new Error('private-vendor-detail');
      return new Response(null, { status: 202 });
    }
    if (method === 'DELETE') {
      if (!deferredDelete) exists = false;
      return new Response(null, { status: 204 });
    }
    if (!exists) return Response.json({ message: 'not found' }, { status: 404 });
    if (url.pathname.endsWith('/status')) return Response.json({ templateID: templateId, buildID: operation.buildId, status: state,
      logs: [], logEntries: [{ message: 'private-vendor-detail' }], reason: buildFailure });
    return Response.json(template());
  };
  const uploads: { bytes: Uint8Array; headers: Headers }[] = [];
  let answerUpload = async (): Promise<number> => 200;
  // Node's own fetch drops a slow upload after 300 s; the archive must use the host transport, which has no such cutoff.
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { 'x-api-key': 'private-api-key' } }) },
    http: { request: async (req: { url: string; method: string; headers: Record<string, string>; body?: Uint8Array; signal?: AbortSignal }) => {
      if (req.method === 'PUT') {
        uploads.push({ bytes: req.body!, headers: new Headers(req.headers) });
        return { finalUrl: req.url, status: await answerUpload(), headers: {}, body: new Uint8Array() };
      }
      const response = await request(req.url, { method: req.method, headers: req.headers, signal: req.signal,
        ...(req.body ? { body: new TextDecoder().decode(req.body) } : {}) });
      return { finalUrl: req.url, status: response.status, headers: Object.fromEntries(response.headers), body: new Uint8Array(await response.arrayBuffer()) };
    } },
  } as unknown as PluginTestServicesFixture;
  return { calls, uploads, services, answerUpload(answer: () => Promise<number>) { answerUpload = answer; }, setState(value: string) { exists = true; state = value; },
    loseReservation() { loseReservation = true; }, loseStart() { loseStart = true; }, deferDelete() { deferredDelete = true; },
    identity(value: string, valueNames = names) { templateId = value; names = valueNames; },
    makePublic() { publicTemplate = true; }, disappear() { exists = false; },
    refuse(error?: PluginError) { refusal = error; }, httpStatus(value: number) { status = value; }, failStart(value: number) { startStatus = value; },
    reportBuildFailure(reason: { step: string; message: string }) { exists = true; state = 'error'; buildFailure = reason; } };
}

afterEach(() => vi.restoreAllMocks());
describe('E2B native preparation through admitted public Actions', () => {
  it('builds from the selected clean template, uploads binary CLI files, installs once, and preserves setup', async () => {
    const v = vendor();
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      expect(await kit.invokeAction('options', {}, { surface: 'plugin' })).toMatchObject({ dimensions: { image: [{ nativeFacts: {
        preparationGuest: { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: '/opt/happier' },
      } }] } });
      expect(await kit.invokeAction('prepare-build', input, { surface: 'plugin' })).toEqual({ kind: 'pending', nativeOperationRef: reference(prepared) });
      expect(v.calls.filter(call => call.method === 'POST')).toEqual([
        { path: '/v3/templates', method: 'POST', body: { name, cpuCount: 2, memoryMB: 4096 } },
        { path: '/v2/templates/template-one/builds/build-one', method: 'POST', body: {
          fromTemplate: 'base', steps: [
            { type: 'COPY', args: ['.', expect.any(String), 'root', ''],
              filesHash: createHash('sha256').update(v.uploads[0]!.bytes).digest('hex') },
            { type: 'RUN', args: ["sh -e '/tmp/happier-preparation-operation-one/prepare.sh'", 'root'] },
          ],
        } },
      ]);
      expect(v.uploads).toHaveLength(1);
      expect(v.uploads[0]!.headers.get('x-upload')).toBe('signed-upload-header');
      expect(v.uploads[0]!.headers.has('x-api-key')).toBe(false);
      expect(v.uploads[0]!.headers.has('authorization')).toBe(false);
      const dir = mkdtempSync(join(tmpdir(), 'e2b-preparation-'));
      try {
        const archive = join(dir, 'context.tar'); writeFileSync(archive, v.uploads[0]!.bytes);
        // E2B runtime 08b89af151af03fd58f215de5f776412a35684e8, commands/copy.go:92, uses tar -xzvf.
        expect(spawnSync('tar', ['-xzf', archive, '-C', dir]).status).toBe(0);
        expect(readFileSync(join(dir, 'payload/payload/cli'))).toEqual(Buffer.from([0, 1, 2, 255]));
        expect(readFileSync(join(dir, 'install.sh'), 'utf8')).toBe(input.input.cli.installScript);
      } finally { rmSync(dir, { recursive: true, force: true }); }
      const started = JSON.stringify(v.calls.at(-1)?.body);
      expect(started).not.toContain(input.input.setupScript);
      expect(started).not.toContain('private-api-key');
      v.setState('ready');
      expect(await kit.invokeAction('prepare-inspect', { nativeOperation: reference(prepared) }, { surface: 'plugin' }))
        .toEqual({ kind: 'ready', artifact: reference({ name, templateId: operation.templateId, buildId: operation.buildId,
          launch: { ...preparedLaunch, templateId: operation.templateId } }) });
      expect(MACHINE_PROVISIONER.preparation?.artifactLaunchPath).toBe('launch');
    } finally { await kit.dispose(); }
  });

  it('builds the template at the operator-chosen hosted size and reports that size', async () => {
    const v = vendor();
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      const large = { ...launch, size: 'large' as const };
      await expect(kit.invokeAction('prepare-build', { ...input, input: { ...input.input, launch: { ...input.input.launch, choices: large } } },
        { surface: 'plugin' })).resolves.toEqual({ kind: 'pending', nativeOperationRef: reference({ ...operation, launch: large }) });
      expect(v.calls.find(call => call.path === '/v3/templates')?.body).toEqual({ name, cpuCount: 8, memoryMB: 16384 });
    } finally { await kit.dispose(); }
  });

  it('keeps the reservation for cleanup without sending build bytes to an HTTP upload URL', async () => {
    const v = vendor('http://storage.example/context?signed=private');
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      expect(await kit.invokeAction('prepare-build', input, { surface: 'plugin' }))
        .toMatchObject({ kind: 'unknown', code: 'e2b_template_invalid_response', nativeOperationRef: reference(operation) });
      expect(v.uploads).toHaveLength(0);
      expect(v.calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual(['/v3/templates']);
    } finally { await kit.dispose(); }
  });

  it.each(['reservation', 'start'] as const)('recovers lost %s and Action responses without another paid POST', async lost => {
    const v = vendor(); lost === 'reservation' ? v.loseReservation() : v.loseStart();
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      const result = await kit.invokeAction('prepare-build', input, { surface: 'plugin' });
      expect(result).toMatchObject({ kind: 'unknown', nativeOperationRef: { value: { name, launch } } });
      const posts = v.calls.filter(call => call.method === 'POST').length;
      if (lost === 'start') v.setState('ready');
      const recovered = await kit.invokeAction('prepare-inspect', { operationId: input.operationId, launch }, { surface: 'plugin' });
      expect(recovered).toMatchObject(lost === 'start' ? { kind: 'ready', artifact: { value: { templateId: operation.templateId } } }
        : { kind: 'failed', code: 'e2b_template_build_not_started', nativeOperationRef: reference(prepared) });
      expect(v.calls.filter(call => call.method === 'POST')).toHaveLength(posts);
      expect(v.calls.some(call => call.path === '/templates/aliases/' + name)).toBe(true);
      expect(v.calls.some(call => call.path.startsWith('/v2/templates?') || call.path === '/v2/templates')).toBe(false);
      expect(JSON.stringify([result, recovered])).not.toContain('private-vendor-detail');
    } finally { await kit.dispose(); }
  });

  it('passes a valid large setup through a build-context file when the supplier has no files', async () => {
    const v = vendor();
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    const dir = mkdtempSync(join(tmpdir(), 'e2b-large-preparation-'));
    try {
      // The observed Linux vendor cap applies to each process argument, not the setup script itself.
      const setupScript = 'printf large-setup-marker\n' + '# Valid setup content\n'.repeat(7000);
      const binaryPath = join(dir, 'happier');
      expect(await kit.invokeAction('prepare-build', { ...input, input: {
        ...input.input, setupScript,
        cli: { ...input.input.cli, binaryPath, files: [], installScript: 'touch ' + quote(binaryPath) + '\nchmod +x ' + quote(binaryPath) },
      } }, { surface: 'plugin' }))
        .toEqual({ kind: 'pending', nativeOperationRef: reference(prepared) });
      expect(JSON.stringify(v.calls.at(-1)?.body)).not.toContain('large-setup-marker');
      expect(v.uploads).toHaveLength(1);
      const archive = join(dir, 'context.tar');
      const stage = mkdtempSync(join(dir, 'stage-'));
      writeFileSync(archive, v.uploads[0]!.bytes);
      expect(spawnSync('tar', ['-xzf', archive, '-C', stage]).status).toBe(0);
      expect(readFileSync(join(stage, 'setup.sh'), 'utf8')).toBe(setupScript);
      const prepare = join(stage, 'prepare.sh');
      writeFileSync(prepare, readFileSync(prepare, 'utf8').replaceAll('/tmp/happier-preparation-operation-one', stage));
      const run = spawnSync('sh', ['-e', prepare], { encoding: 'utf8' });
      expect(run.status).toBe(0);
      expect(run.stdout).toBe('large-setup-marker');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await kit.dispose();
    }
  });

  it('preserves the observed RUN argument refusal without returning the vendor log', async () => {
    const v = vendor();
    v.reportBuildFailure({ step: '1', message: 'failed to run command: fork/exec /bin/bash: argument list too long (private-vendor-detail)' });
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      expect(await kit.invokeAction('prepare-inspect', { nativeOperation: reference(operation) }, { surface: 'plugin' }))
        .toEqual({ kind: 'failed', code: 'e2b_template_build_step_1_argument_too_long', nativeOperationRef: reference(operation) });
    } finally { await kit.dispose(); }
  });

  it.each([
    { name: 'dropped connection', code: 'e2b_template_upload_failed',
      answer: async () => { throw Object.assign(new TypeError('fetch failed: private-vendor-detail'), { cause: Object.assign(new Error('private-vendor-detail'), { code: 'ECONNRESET' }) }); },
      nativeCause: { localCause: 'native_command_failed', command: 'create', exitCode: null,
        failureCause: { phase: 'e2b.template_upload', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: null } } },
    { name: 'storage refusal', code: 'e2b_template_upload_http_403', answer: async () => 403, nativeCause: { httpStatusClass: '4xx' } },
  ])('names a failed archive upload ($name) as the cause and keeps the reservation, because E2B only reports a build that never started', async ({ code, answer, nativeCause }) => {
    const v = vendor(); v.answerUpload(answer);
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      const result = await kit.invokeAction('prepare-build', input, { surface: 'plugin' });
      expect(result).toEqual({ kind: 'unknown', code, nativeCause, nativeOperationRef: reference(prepared) });
      expect(JSON.stringify(result)).not.toContain('private-vendor-detail');
      // The later reading names no cause of its own, so the preparation owner keeps the upload's.
      expect(await kit.invokeAction('prepare-inspect', { nativeOperation: reference(prepared) }, { surface: 'plugin' }))
        .toEqual({ kind: 'failed', code: 'e2b_template_build_not_started', nativeOperationRef: reference(prepared) });
    } finally { await kit.dispose(); }
  });

  it('retains a reserved template after a definite build-start refusal so it can be cleaned up', async () => {
    const v = vendor(); v.failStart(400);
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      expect(await kit.invokeAction('prepare-build', input, { surface: 'plugin' }))
        .toEqual({ kind: 'unknown', code: 'e2b_http_400', nativeCause: { httpStatusClass: '4xx' }, nativeOperationRef: reference(prepared) });
      expect(await kit.invokeAction('prepare-destroy', { nativeOperation: reference(prepared) }, { surface: 'plugin' })).toEqual({ kind: 'confirmed' });
    } finally { await kit.dispose(); }
  });

  it('returns a definite authorization refusal before reserving any template', async () => {
    const v = vendor(); v.httpStatus(401);
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      expect(await kit.invokeAction('prepare-build', input, { surface: 'plugin' })).toEqual({ kind: 'refused', code: 'e2b_http_401', nativeCause: { httpStatusClass: '4xx' } });
      expect(v.calls).toEqual([{ path: '/v3/templates', method: 'POST', body: { name, cpuCount: 2, memoryMB: 4096 } }]);
    } finally { await kit.dispose(); }
  });

  it.each(['building', 'waiting', 'error', 'inactive', 'unexpected'])('never launches a %s native build', async state => {
    const v = vendor(); v.setState(state);
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      expect(await kit.invokeAction('prepare-inspect', { nativeOperation: reference(operation) }, { surface: 'plugin' }))
        .toMatchObject({ kind: state === 'building' ? 'pending' : state === 'waiting' || state === 'error' ? 'failed' : 'unknown' });
    } finally { await kit.dispose(); }
  });

  it('deletes only the retained owned template, confirms native absence, and recovers deletion without allocating', async () => {
    const v = vendor(); v.setState('ready'); v.deferDelete();
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      expect(await kit.invokeAction('prepare-destroy', { nativeOperation: reference(operation) }, { surface: 'plugin' }))
        .toEqual({ kind: 'pending', nativeOperationRef: reference(operation) });
      v.disappear();
      expect(await kit.invokeAction('prepare-destroy', { nativeOperation: reference(operation) }, { surface: 'plugin' })).toEqual({ kind: 'confirmed' });
      expect(v.calls.filter(call => call.method === 'DELETE')).toEqual([{ path: '/templates/template-one', method: 'DELETE', body: undefined }]);
      expect(v.calls.some(call => call.method === 'POST')).toBe(false);
    } finally { await kit.dispose(); }
  });

  it.each(['id', 'name', 'public'] as const)('does not delete a template with mismatching %s ownership', async mismatch => {
    const v = vendor(); v.setState('ready');
    if (mismatch === 'id') v.identity('foreign');
    if (mismatch === 'name') v.identity(operation.templateId, ['qa-team/base']);
    if (mismatch === 'public') v.makePublic();
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      expect(await kit.invokeAction('prepare-destroy', { nativeOperation: reference(operation) }, { surface: 'plugin' }))
        .toMatchObject({ kind: 'refused', code: 'e2b_template_identity_mismatch' });
      expect(v.calls.some(call => call.method === 'DELETE')).toBe(false);
    } finally { await kit.dispose(); }
  });

  it('preserves typed host refusal and observed HTTP codes without leaking provider bodies', async () => {
    const v = vendor(); const refusal = new PluginError({ code: 'plugin_fetch_interceptor_failed', message: 'Reconnect account' }); v.refuse(refusal);
    const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: v.services });
    try {
      await expect(kit.invokeAction('prepare-build', input, { surface: 'plugin' })).rejects.toMatchObject({ data: refusal.data });
      v.refuse(); v.httpStatus(503);
      expect(await kit.invokeAction('prepare-build', input, { surface: 'plugin' }))
        .toMatchObject({ kind: 'unknown', code: 'e2b_http_503', nativeOperationRef: { value: { name } } });
    } finally { await kit.dispose(); }
  });
});

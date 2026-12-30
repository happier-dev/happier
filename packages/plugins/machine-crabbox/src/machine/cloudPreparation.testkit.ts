import { rm } from 'node:fs/promises';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginProcessResult, ExecService } from '@happier-dev/plugin-sdk/exec';
import type { PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { createCrabboxCloudPreparation } from './cloudPreparation.js';
import type { CrabboxHttp } from './nativeClient.js';

export const launch = { backendId: 'aws' as const, transport: 'coordinator' as const, namespace: 'test', target: 'linux' as const,
  nativeImageId: 'ami-base', nativeSizeId: 'm7i.large', ttlSeconds: 5400, idleTimeoutSeconds: 1800 };
export const contributionRef = { pluginId: 'happier.machine.crabbox', localId: 'crabbox-coordinator' };
export const input = { launch: { provider: contributionRef, schemaVersion: 1, choices: launch },
  cli: { identity: 'public:test', versionId: 'v1', binaryPath: '/opt/happier/bin/happier',
    installScript: 'mkdir -p /opt/happier/bin && cp payload /opt/happier/bin/happier', files: [{ path: 'payload', contentsBase64: Buffer.from('public-cli').toString('base64') }] },
  setupScript: 'printf setup > /opt/setup-complete' };
function result(): PluginProcessResult {
  return { stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
    termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } } };
}
type NativeProcessRequest = Parameters<ExecService['run']>[0] & { cwd: string };
type NativeHttpRequest = { url: string; method: string; body: Record<string, unknown> };
type CloudPreparationClient = ReturnType<typeof createCrabboxCloudPreparation>;

type CloudPreparationFixture = {
  client: CloudPreparationClient;
  clientAt: (endpoint: string) => CloudPreparationClient;
  processes: NativeProcessRequest[];
  requests: NativeHttpRequest[];
  services: PluginTestServicesFixture;
  admissions: { bindings: number; materializations: number };
  setImageState: (state: string) => void;
  restoreReadAccess: () => void;
  readNativeState: () => { lease: Record<string, unknown> | undefined; checkpoint: Record<string, unknown> | undefined };
  dispose: () => Promise<void>;
  clearLease: () => void;
  endSource: () => void;
};

export function fixture(options: { loseCheckpointReply?: boolean; loseScriptReply?: boolean; loseWarmupBeforeLease?: boolean; foreign?: boolean; pending?: boolean; imagePending?: boolean; releasePending?: boolean; credentialStatus?: number; refuseAfterCapture?: boolean } = {}): CloudPreparationFixture {
  const testNativeRoots = new Set<string>();
  let credentialStatus = options.credentialStatus;
  let lease: Record<string, unknown> | undefined;
  let checkpoint: Record<string, unknown> | undefined;
  let target = 'linux';
  let imageState = options.imagePending ? 'pending' : 'available';
  const processes: NativeProcessRequest[] = [];
  const requests: NativeHttpRequest[] = [];
  const http: CrabboxHttp = async (url, init) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    requests.push({ url, method, body });
    if (new URL(url).origin !== 'https://coordinator.test') return Response.json({}, { status: 404 });
    if (credentialStatus && method === 'GET' && (!options.refuseAfterCapture || checkpoint))
      return Response.json({}, { status: credentialStatus });
    if (url.endsWith('/v1/checkpoints') && method === 'POST') {
      const imageId = lease?.provider === 'gcp' ? 'projects/test/global/machineImages/built' : 'ami-built';
      checkpoint = { ...body, ...(options.foreign ? { leaseID: 'cbx_ffffffffffff' } : {}), provider: lease?.provider, target, state: options.pending ? 'creating' : 'ready',
        image: { id: imageId, resourceID: imageId, immutableID: imageId, kind: lease?.provider === 'gcp' ? 'gcp-machine-image' : 'aws-ami', state: imageState, architecture: 'amd64' } };
      if (options.loseCheckpointReply) throw new Error('reply lost after native capture');
    } else if (url.includes('/v1/checkpoints/')) {
      if (!checkpoint) return Response.json({}, { status: 404 });
      if (checkpoint.state === 'deleted' && method === 'GET') return Response.json({}, { status: 404 });
      if (options.foreign) checkpoint = { ...checkpoint, leaseID: 'cbx_ffffffffffff' };
      if (method === 'DELETE') { checkpoint = { ...checkpoint, state: 'deleted' }; return Response.json({ checkpointID: checkpoint.id, deleted: true }); }
      if (url.endsWith('?verify=true')) return Response.json({ checkpoint, image: { ...checkpoint.image as Record<string, unknown>, state: imageState } });
    } else if (url.endsWith('/release')) {
      lease = { ...lease, state: 'released', cleanupStatus: options.releasePending ? 'pending' : 'complete',
        ...(options.releasePending ? {} : { cleanupCompletedAt: '2026-11-16T12:00:00Z' }), releaseDeletesServer: true };
      return Response.json({ lease });
    } else if (url.includes('/v1/leases/')) {
      return lease ? Response.json({ lease }) : Response.json({}, { status: 404 });
    } else throw new Error('Unexpected native request');
    return Response.json({ checkpoint });
  };
  // Only native process/dependency and external HTTP boundaries are substituted.
  const context = { signal: new AbortController().signal, services: {
    machineProvisioners: { waitForNativeObservation: async () => {
      if (checkpoint?.state !== 'creating' || lease?.state !== 'active') throw new Error('Expected an active source during capture');
      checkpoint = { ...checkpoint, state: 'ready' };
    } },
    managedServices: { dependencies: { status: async () => ({ state: 'ready', executable: { kind: 'managedDependency', id: { pluginId: contributionRef.pluginId, localId: 'crabbox-cli' } } }) } },
    exec: { run: async (request: Parameters<ExecService['run']>[0]) => {
      const { cwd } = request;
      if (typeof cwd !== 'string') throw new Error('Expected a native working directory');
      processes.push({ ...request, cwd });
      testNativeRoots.add(cwd);
      if (request.args?.[0] === 'warmup') {
        if (options.loseWarmupBeforeLease) throw new Error('warmup reply lost before lease publication');
        const leaseID = request.args[request.args.indexOf('--lease-id') + 1];
        target = request.args[request.args.indexOf('--target') + 1];
        lease = { id: leaseID, provider: request.args[request.args.indexOf('--provider') + 1], org: 'test', state: 'active', cloudID: 'i-builder', keep: true };
      }
      if (request.args?.[0] === 'run' && options.loseScriptReply) throw new Error('script completion unknown');
      return result();
    } },
  } } as unknown as PluginInvocationContext;
  const clientAt = (endpoint: string) => createCrabboxCloudPreparation(context, { connection: { endpoint, namespace: 'test', token: 'private-token' }, http });
  const client = clientAt('https://coordinator.test');
  const admissions = { bindings: 0, materializations: 0 };
  const services = { ...context.services, connectedAccounts: {
    getBinding: async () => { admissions.bindings++; return { account: { service: { pluginId: contributionRef.pluginId, localId: 'coordinator' }, accountId: 'selected' } }; },
    materialize: async () => { admissions.materializations++; return { kind: 'environment', env: {
      CRABBOX_COORDINATOR_URL: 'https://coordinator.test', CRABBOX_COORDINATOR_TOKEN: 'private-token', CRABBOX_ORG: 'test' } }; },
  }, http: { request: async (request: Parameters<PluginInvocationContext['services']['http']['request']>[0]) => {
    const response = await http(request.url, { method: request.method, headers: request.headers,
      ...(request.body ? { body: new TextDecoder().decode(request.body) } : {}) });
    return { finalUrl: request.url, status: response.status, headers: Object.fromEntries(response.headers.entries()), body: new Uint8Array(await response.arrayBuffer()) };
  } } } as unknown as PluginTestServicesFixture;
  return { client, clientAt, processes, requests, services, admissions, setImageState: (state: string) => { imageState = state; },
    restoreReadAccess: () => { credentialStatus = undefined; },
    readNativeState: () => ({ lease, checkpoint }),
    dispose: async () => { await Promise.all([...testNativeRoots].map(root => rm(root, { recursive: true, force: true }))); },
    clearLease: () => { lease = undefined; },
    endSource: () => { lease = { ...lease, state: 'released', cleanupStatus: 'complete', cleanupCompletedAt: '2026-11-16T12:00:00Z', releaseDeletesServer: true }; } };
}

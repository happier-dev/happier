import { isMachineProvisionerCreateRefusal, projectMachineProvisionerDeleteReadback, quoteMachineProvisionerShellArgument as quote, readMachineProvisionerCredentialRefusal } from '@happier-dev/plugin-sdk/machine-provisioners';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { observeMachineProvisionerNativeRead, buildMachineProvisionerDaemonStartScript,
  type MachineProvisionerBootstrapCarrierV1, type MachineProvisionerNativeExecResultV1,
  type MachineProvisionerPowerResultV1, type MachineProvisionerObservationV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import type { ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { prepareDockerAccount } from '../machine/dockerAccount.js';
import { BILLING, CONTRIBUTION, reference, RECONCILIATION, ROLE, type Resource, type Launch, type Operation } from './schemas.js';

const base = 'https://connect.docker.com/sandboxes';
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
export function invalidResponse(): never { throw new PluginError({ code: 'docker_cloud_invalid_response' }); }
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidResponse();
  return value as Record<string, unknown>;
}
function text(value: unknown): string { return typeof value === 'string' && value.length > 0 ? value : invalidResponse(); }
function json(value: Uint8Array): unknown { try { return JSON.parse(decode(value)); } catch { return invalidResponse(); } }
const vendorCodes = new Set(['canceled', 'unknown', 'invalidArgument', 'deadlineExceeded', 'notFound', 'alreadyExists',
  'permissionDenied', 'resourceExhausted', 'failedPrecondition', 'aborted', 'outOfRange', 'unimplemented', 'internal', 'unavailable', 'dataLoss', 'unauthenticated']);
// Vendor messages may contain credentials; retain only documented categories/status.
export class CloudError extends Error {
  constructor(readonly code: string, readonly status?: number) { super(code); }
}
export class CloudSandboxNotFound extends CloudError {
  constructor() { super('docker_cloud_notFound', 404); }
}
export function cloudCode(error: unknown): string {
  if (error instanceof CloudError) return error.code;
  if (error instanceof PluginError) throw error;
  return 'docker_cloud_unavailable';
}
export function cloudFailure(error: unknown): never {
  if (error instanceof CloudError) throw new PluginError({ code: error.code,
    ...(error.status === undefined ? {} : { details: { httpStatus: error.status } }) });
  throw error;
}
type Sandbox = { name: string; status: string; etag: string; labels: Record<string, unknown>; displayName?: string; endpoint?: unknown; expiresAt?: string };
function sandboxIdentity(value: unknown) {
  const item = object(value), name = text(item.name);
  if (!/^sandboxes\/[^/]+$/.test(name) || item.uid !== name.slice('sandboxes/'.length)) return invalidResponse();
  return { item, name };
}
function sandbox(value: unknown): Sandbox {
  return sandboxDetails(sandboxIdentity(value));
}
function sandboxDetails({ item, name }: ReturnType<typeof sandboxIdentity>): Sandbox {
  const core = object(item.core);
  const features = item.effectiveFeatures === undefined ? undefined : object(item.effectiveFeatures);
  const timeouts = features?.timeouts === undefined ? undefined : object(features.timeouts);
  return { name, status: text(core.status), etag: text(core.etag), labels: core.labels === undefined ? {} : object(core.labels),
    ...(item.displayName === undefined ? {} : { displayName: text(item.displayName) }),
    ...(core.endpoint === undefined ? {} : { endpoint: core.endpoint }),
    ...(timeouts?.expiresAt === undefined ? {} : { expiresAt: text(timeouts.expiresAt) }) };
}
type Reconciled = ProtocolSchemaOutput<typeof RECONCILIATION.result>;
type CloudAcquisition = Reconciled | { kind: 'failed'; resource: Extract<Reconciled, { kind: 'bound' }>['resource'] };

export function projectCloudAcquisition(result: CloudAcquisition): Reconciled {
  // Creation established custody even when the sandbox failed to start.
  return result.kind === 'failed' ? { kind: 'bound', resource: result.resource } : result;
}
const endpointPermissions = {
  exec: ['sandboxesExec'],
  file: ['sandboxesFilesWrite'],
  stdin: ['sandboxesExec', 'sandboxesFilesWrite'],
} as const;
type EndpointScope = keyof typeof endpointPermissions;
type EndpointCredential = { base: string; token: string; expiresAt: number };

// Linux MAX_ARG_STRLEN is 128 KiB per env/argv entry and default pipe capacity
// is 64 KiB; 48 KiB raw bytes (65,536 base64 chars) fits safely inside both
// without touching guest disk or minting a separate stdin endpoint credential.
const DOCKER_CLOUD_INLINE_STDIN_MAX_BYTES = 48 * 1024;
const DOCKER_CLOUD_INLINE_STDIN_ENV = 'HAPPIER_DOCKER_CLOUD_STDIN_B64';

/** One invocation owns one account selection and token exchange; no persistent token cache. */
export type CloudContext = Pick<PluginInvocationContext, 'signal' | 'invokedAtMs'> & {
  services: Pick<PluginInvocationContext['services'], 'http' | 'connectedAccounts'>;
};
export function createCloudClient(context: CloudContext) {
  let managementToken: Promise<string> | undefined;
  const credentials = new Map<string, Promise<EndpointCredential>>();
  const endpoints = new Map<string, Readonly<{ base: string; audience: string }>>();
  function parseValidatedEndpoint(item: Sandbox): Readonly<{ base: string; audience: string }> {
    const endpoint = object(item.endpoint), authentication = object(endpoint.authentication);
    if (endpoint.protocol !== 'http' || endpoint.apiVersion !== 'v1' || authentication.scheme !== 'scopedBearer'
      || endpoint.sandbox !== item.name || endpoint.sandboxUid !== item.name.slice('sandboxes/'.length)) return invalidResponse();
    const uri = new URL(text(endpoint.uri));
    if (uri.protocol !== 'https:' || uri.username || uri.password || uri.search || uri.hash) return invalidResponse();
    return { base: uri.href.replace(/\/$/, ''), audience: text(endpoint.credentialAudience) };
  }
  function rememberEndpoint(item: Sandbox): void {
    if (item.status === 'failed') {
      endpoints.delete(item.name);
      return;
    }
    if (item.endpoint === undefined) return;
    try { endpoints.set(item.name, parseValidatedEndpoint(item)); } catch { endpoints.delete(item.name); }
  }
  async function request(url: string, method: HttpRequest['method'], token: string | undefined,
    body?: Uint8Array, headers: Record<string, string> = {}) {
    context.signal.throwIfAborted();
    let response;
    try { response = await context.services.http.request({ url, method, redirect: 'error',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(body ? { body } : {}) }, { signal: context.signal }); }
    catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof PluginError) throw error;
      throw new CloudError('docker_cloud_unavailable');
    }
    if (response.status >= 400) {
      let code: unknown;
      try { code = object(json(response.body)).code; } catch { /* Non-JSON failures retain HTTP status only. */ }
      throw new CloudError(readMachineProvisionerCredentialRefusal(response.status)
        ?? `docker_cloud_${typeof code === 'string' && vendorCodes.has(code) ? code : `http_${response.status}`}`, response.status);
    }
    return response;
  }
  function authorize() {
    context.signal.throwIfAborted();
    return managementToken ??= (async () => {
      const selected = await prepareDockerAccount(context.services.connectedAccounts, context.signal);
      const response = await request('https://hub.docker.com/v2/auth/token', 'POST', undefined,
        encode({ identifier: selected.username, secret: selected.token }), { 'content-type': 'application/json' });
      return text(object(json(response.body)).access_token);
    })();
  }
  async function management(path: string, method: HttpRequest['method'] = 'GET', value?: unknown, headers?: Record<string, string>) {
    const send = async (token: string) => {
      try {
        return await request(base + '/v1/' + path, method, token, value === undefined ? undefined : encode(value),
          { ...(value === undefined ? {} : { 'content-type': 'application/json' }), ...headers });
      } catch (error) {
        if (error instanceof CloudError && error.status === 404 && error.code === 'docker_cloud_notFound'
          && method === 'GET' && /^sandboxes\/[^/]+$/.test(path)) throw new CloudSandboxNotFound();
        throw error;
      }
    };
    const token = authorize();
    const current = await token;
    try { return await send(current); }
    catch (error) {
      if (!(error instanceof CloudError && error.status === 401)) throw error;
      if (managementToken === token) managementToken = undefined;
      const refreshed = authorize();
      const current = await refreshed;
      try { return await send(current); }
      catch (retryError) {
        if (retryError instanceof CloudError && retryError.status === 401 && managementToken === refreshed) managementToken = undefined;
        throw retryError;
      }
    }
  }
  async function read(resource: Resource) {
    const item = sandbox(json((await management(resource.sandboxName)).body));
    if (item.name !== resource.sandboxName) return invalidResponse();
    rememberEndpoint(item);
    return item;
  }
  async function listPage(path: 'sandboxes' | 'snapshots', query: URLSearchParams) {
    const body = object(json((await management(path + (query.size ? '?' + query : ''))).body));
    const items = body[path] ?? [];
    if (!Array.isArray(items)) return invalidResponse();
    const next = body.nextPageToken;
    return { items, next: next === undefined || next === '' ? undefined : text(next) };
  }
  async function list(path: 'sandboxes' | 'snapshots', displayName?: string) {
    const query = new URLSearchParams();
    if (displayName !== undefined) query.set('filter', 'display_name=' + displayName);
    const values: unknown[] = [];
    for (;;) {
      const page = await listPage(path, query);
      values.push(...page.items);
      if (!page.next) return values;
      query.set('pageToken', page.next);
    }
  }
  function settle(item: Sandbox, operation: Operation): CloudAcquisition {
    rememberEndpoint(item);
    if (item.status === 'running' || item.status === 'failed') {
      return { kind: item.status === 'failed' ? 'failed' : 'bound', resource: { ...reference({ sandboxName: item.name }), origin: 'created' } };
    }
    return { kind: 'pending', nativeOperationRef: reference({ ...operation, sandboxName: item.name }) };
  }
  // Restore accepts only displayName, not labels. A native-length deterministic
  // name preserves lost-reply recovery without replaying the expiring POST key.
  const restoreName = (id: string) => 'happier-' + createHash('sha256').update(id).digest('hex').slice(0, 56);
  async function locate(operation: Operation) {
    const displayName = 'snapshotName' in operation.launch ? restoreName(operation.managedId) : undefined;
    const items = operation.sandboxName ? [await read({ sandboxName: operation.sandboxName })]
      : (await list('sandboxes', displayName)).map(sandbox).filter(item => displayName === undefined
        ? item.labels['happier-managed-id'] === operation.managedId : item.displayName === displayName);
    return items.length === 1 ? items[0] : undefined;
  }
  async function recover(operation: Operation): Promise<CloudAcquisition> {
    try {
      const item = await locate(operation);
      if (item) return settle(item, operation);
      return { kind: 'unknown', recovery: { reference: operation.managedId, reason: 'provider_unavailable' } };
    } catch (error) {
      if (error instanceof CloudSandboxNotFound) return { kind: 'rejected', code: 'managed_not_found' };
      cloudCode(error);
      if (operation.sandboxName) return { kind: 'pending', nativeOperationRef: reference(operation) };
      return { kind: 'unknown', recovery: { reference: operation.managedId, reason: 'provider_unavailable' } };
    }
  }
  async function acquire(launch: Launch, managedId: string): Promise<CloudAcquisition> {
    try {
      await authorize();
    } catch (error) {
      if (error instanceof CloudError || (error instanceof PluginError && error.code === 'docker_cloud_invalid_response')) {
        return { kind: 'rejected', code: error.code };
      }
      throw error;
    }
    let operation: Operation = { managedId, launch };
    try {
      const response = 'snapshotName' in launch
        ? await management(launch.snapshotName + '/restore', 'POST', { displayName: restoreName(managedId) }, { 'Idempotency-Key': managedId })
        : await management('sandboxes', 'POST', { imageRef: launch.imageRef, platform: { os: 'linux', architecture: 'amd64' },
        ...((launch.cpus || launch.memoryMib) ? { resources: { ...(launch.cpus ? { cpus: launch.cpus } : {}), ...(launch.memoryMib ? { memoryMib: launch.memoryMib } : {}) } } : {}),
        labels: { 'happier-managed-id': managedId }, startupExecution: { rawImage: { start: { argv: ['sleep', 'infinity'] } } },
        ...(launch.timeoutSeconds === undefined ? {} : { features: { timeouts: { timeout: `${launch.timeoutSeconds}s` } } }),
      }, { 'Idempotency-Key': managedId });
      const identity = sandboxIdentity(json(response.body));
      operation = { ...operation, sandboxName: identity.name };
      return settle(sandboxDetails(identity), operation);
    } catch (error) {
      if (error instanceof CloudError && isMachineProvisionerCreateRefusal(error.status, [429])) return { kind: 'rejected', code: error.code };
      if (error instanceof PluginError && error.code !== 'docker_cloud_invalid_response') throw error;
      return { kind: 'pending', nativeOperationRef: reference(operation) };
    }
  }
  async function issueEndpointCredential(resource: Resource, scope: EndpointScope): Promise<EndpointCredential> {
    let endpointInfo = endpoints.get(resource.sandboxName);
    if (!endpointInfo) {
      const item = await read(resource);
      if (item.status === 'failed') throw new CloudError('docker_cloud_failed');
      endpointInfo = parseValidatedEndpoint(item);
      endpoints.set(item.name, endpointInfo);
    }
    const permissions = endpointPermissions[scope];
    const credential = object(json((await management(resource.sandboxName + '/endpoint-credentials', 'POST', { permissions })).body));
    const granted = credential.permissions;
    if (credential.sandbox !== resource.sandboxName || credential.audience !== endpointInfo.audience
      || !Array.isArray(granted) || !permissions.every(permission => granted.includes(permission))) return invalidResponse();
    const expiresAt = Date.parse(text(credential.expireTime));
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return invalidResponse();
    return { base: endpointInfo.base, token: text(credential.token), expiresAt };
  }
  async function withEndpoint<T>(resource: Resource, scope: EndpointScope, send: (credential: EndpointCredential) => Promise<T>): Promise<T> {
    context.signal.throwIfAborted();
    const key = `${scope}:${resource.sandboxName}`;
    const issue = () => {
      const issued = issueEndpointCredential(resource, scope);
      credentials.set(key, issued);
      return issued;
    };
    const invalidate = (issued: Promise<EndpointCredential>) => {
      if (credentials.get(key) === issued) {
        credentials.delete(key);
        endpoints.delete(resource.sandboxName);
      }
    };
    const resolve = async (issued: Promise<EndpointCredential>) => {
      try { return await issued; }
      catch (error) { invalidate(issued); throw error; }
    };
    let issued = credentials.get(key) ?? issue();
    let credential = await resolve(issued);
    if (credential.expiresAt <= Date.now()) {
      invalidate(issued);
      issued = credentials.get(key) ?? issue();
      credential = await resolve(issued);
    }
    try { return await send(credential); }
    catch (error) {
      if (!(error instanceof CloudError && error.status === 401)) throw error;
      // An HTTP authentication refusal precedes dispatch. Transport errors or
      // unsuccessful guest exits do not authorize replaying an exec.
      invalidate(issued);
      const refreshed = credentials.get(key) ?? issue();
      try { return await send(await resolve(refreshed)); }
      catch (retryError) {
        if (retryError instanceof CloudError && retryError.status === 401) invalidate(refreshed);
        throw retryError;
      }
    }
  }
  async function execute(resource: Resource, argv: readonly string[], env?: Readonly<Record<string, string>>, scope: 'exec' | 'stdin' = 'exec') {
    const response = await withEndpoint(resource, scope, target => request(target.base + '/v1/processes/exec', 'POST', target.token,
      encode({ cmd: argv, ...(env ? { env } : {}) }), { 'content-type': 'application/json' }));
    const result = object(json(response.body));
    if (!Number.isInteger(result.exitCode) || typeof result.stdout !== 'string' || typeof result.stderr !== 'string'
      || typeof result.incomplete !== 'boolean') return invalidResponse();
    return { exitCode: result.exitCode as number, stdout: result.stdout, stderr: result.stderr, incomplete: result.incomplete };
  }
  async function putFile(resource: Resource, path: string, bytes: Uint8Array, mode?: number, scope: 'file' | 'stdin' = 'file') {
    await withEndpoint(resource, scope, target => request(target.base + '/v1/files/content?path='
      + encodeURIComponent(path) + (mode === undefined ? '' : `&mode=${mode}`),
      'PUT', target.token, bytes, { 'content-type': 'application/octet-stream' }));
    return { kind: 'confirmed' } as const;
  }
  async function exec(input: ProtocolSchemaOutput<typeof ROLE.execInput>) : Promise<MachineProvisionerNativeExecResultV1> {
    if (input.processConfig) {
      const result = await execute(input.resource, ['sh', '-c', buildMachineProvisionerDaemonStartScript(input.processConfig.environment, input.processConfig.detachedDaemonStartArgv)]);
      if (result.exitCode !== 0 || result.incomplete) throw new CloudError('docker_cloud_guest_start_failed');
      return { kind: 'process-configured' };
    }
    let argv = input.argv;
    let env: Readonly<Record<string, string>> | undefined;
    let scope: 'exec' | 'stdin' = 'exec';
    if (input.inputBase64 !== undefined) {
      const stdinBytes = Buffer.from(input.inputBase64, 'base64');
      if (stdinBytes.byteLength === 0) {
        argv = ['sh', '-c', input.argv.map(quote).join(' ') + ' < /dev/null'];
      } else if (stdinBytes.byteLength <= DOCKER_CLOUD_INLINE_STDIN_MAX_BYTES) {
        // Carry small/medium stdin in a transient private env var (never argv)
        // and unset it before executing the child command so only 1 guest RTT runs
        // and the warm 'exec' endpoint credential is reused.
        argv = ['sh', '-c', `__h_in="$${DOCKER_CLOUD_INLINE_STDIN_ENV}"; unset ${DOCKER_CLOUD_INLINE_STDIN_ENV}; printf '%s' "$__h_in" | base64 -d | ` + input.argv.map(quote).join(' ')];
        env = { [DOCKER_CLOUD_INLINE_STDIN_ENV]: stdinBytes.toString('base64') };
      } else {
        scope = 'stdin';
        const temporary = await execute(input.resource, ['mktemp', '-d'], undefined, 'stdin');
        const directory = Buffer.from(temporary.stdout, 'base64').toString('utf8').trim();
        if (temporary.exitCode !== 0 || temporary.incomplete || !/^\/[^\r\n]+$/.test(directory)) return invalidResponse();
        await putFile(input.resource, directory + '/stdin', stdinBytes, 0o600, 'stdin');
        argv = ['sh', '-c', 'trap ' + quote('rm -rf -- ' + quote(directory)) + ' EXIT; ' + input.argv.map(quote).join(' ') + ' <' + quote(directory + '/stdin')];
      }
    }
    const result = await execute(input.resource, argv, env, scope);
    return { termination: { observed: { kind: 'exit', exitCode: result.exitCode }, requestedBy: { kind: 'none' } },
      stdoutBase64: result.stdout, stderrBase64: result.stderr, stdoutTruncated: result.incomplete, stderrTruncated: result.incomplete };
  }
  async function bootstrap(_resource: Resource): Promise<MachineProvisionerBootstrapCarrierV1> {
    return { kind: 'native', transport: { contributionRef: CONTRIBUTION, schemaVersion: 1 }, daemonStartup: 'native-process' };
  }
  async function inspect(resource: Resource): Promise<MachineProvisionerObservationV1> {
    try {
      const item = await read(resource), expiry = item.expiresAt === undefined ? undefined : Date.parse(item.expiresAt);
      if (expiry !== undefined && !Number.isFinite(expiry)) return invalidResponse();
      return observeMachineProvisionerNativeRead(context.invokedAtMs, { kind: 'present',
        power: item.status === 'running' ? 'running' : item.status === 'stopped' ? 'stopped' : 'unknown', storage: 'retained', billing: BILLING,
        ...(expiry === undefined ? {} : { nativeExpiry: expiry }) });
    } catch (error) {
      if (error instanceof CloudSandboxNotFound) {
        return observeMachineProvisionerNativeRead(context.invokedAtMs, { kind: 'absent' });
      }
      return observeMachineProvisionerNativeRead(context.invokedAtMs, { kind: 'unknown', reason: cloudCode(error) });
    }
  }
  async function power(resource: Resource, intent: string): Promise<MachineProvisionerPowerResultV1> {
    if (intent !== 'start' && intent !== 'stop') return { kind: 'refused', code: 'unsupported_intent' };
    const item = await read(resource), desired = intent === 'start' ? 'running' : 'stopped';
    if (item.status === desired) return { kind: 'confirmed' };
    const response = await management(item.name + '/' + intent, 'POST', {}, { 'If-Match': item.etag });
    return response.status === 202 ? { kind: 'unknown' } : (await read(resource)).status === desired ? { kind: 'confirmed' } : { kind: 'unknown' };
  }
  async function destroy(resource: Resource, waitForObservation?: () => Promise<void>): Promise<MachineProvisionerPowerResultV1> {
    endpoints.delete(resource.sandboxName);
    try {
      const item = await read(resource);
      if (item.status !== 'deleting') await management(item.name, 'DELETE', undefined, { 'If-Match': item.etag });
      else if (!waitForObservation) return { kind: 'unknown' };
    } catch (error) {
      if (error instanceof CloudSandboxNotFound) return { kind: 'confirmed' };
      if (!(error instanceof CloudError && error.status === 404)) return { kind: 'unknown', code: cloudCode(error) };
    }
    let observed = await inspect(resource);
    while (observed.availability === 'present' && waitForObservation) {
      await waitForObservation();
      observed = await inspect(resource);
    }
    return projectMachineProvisionerDeleteReadback(observed, 'docker_cloud_delete_unconfirmed');
  }
  return { authorize, management, list, read, locate, acquire, recover, execute, exec, putFile, bootstrap, inspect, power, destroy,
    async check() { try { await listPage('sandboxes', new URLSearchParams({ pageSize: '1' })); return { available: true }; } catch (error) { return { available: false, code: cloudCode(error) }; } } };
}

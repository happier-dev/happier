import { decodeBase64, defineProtocolObject, defineProtocolString, defineProtocolNumber, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { readMachineProvisionerCredentialRefusal, isMachineProvisionerCreateRefusal, projectMachineProvisionerActionFailure, buildMachineProvisionerDaemonStartScript, buildMachineProvisionerShellCommand, runMachineProvisionerCommandWithUploadedInput, observeMachineProvisionerNativeRead, type MachineProvisionerAcquireResultV1, type MachineProvisionerBootstrapCarrierV1, type MachineProvisionerCheckResultV1, type MachineProvisionerDestroyResultV1, type MachineProvisionerNativeExecResultV1, type MachineProvisionerObservationV1, type MachineProvisionerPowerResultV1, type MachineProvisionerRenewResultV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { isAllowedDaytonaToolboxProxyUrl } from '../account.js';
import { BILLING, CONTRIBUTION, DaytonaLaunchSchema, DaytonaOperationSchema, DaytonaResourceSchema, ROLE_SCHEMAS, reference, type DaytonaLaunch, type DaytonaOperation, type DaytonaResource } from './schemas.js';

// Daytona v0.226 stable docs, OpenAPI 1.0 / Toolbox v0.0.0-dev, checked 2026-11-01.
export const DAYTONA_API = 'https://app.daytona.io/api';
const open = { policy: 'additive-open/drop' } as const;
const text = defineProtocolString({ minLength: 1 });
const dtoSchema = defineProtocolObject({ id: text, name: text, organizationId: text, state: text,
  cpu: defineProtocolNumber({ minimum: 0 }).optional(), memory: defineProtocolNumber({ minimum: 0 }).optional(),
  disk: defineProtocolNumber({ minimum: 0 }).optional(),
  toolboxProxyUrl: text, labels: defineProtocolObject({ 'happier-managed-id': text }, open),
  autoDestroyAt: text.optional(), autoDeleteInterval: defineProtocolNumber().optional(),
}, open);
type Native = ProtocolSchemaOutput<typeof dtoSchema>;
const executionSchema = defineProtocolObject({ exitCode: defineProtocolNumber({ integer: true }), result: defineProtocolString() }, open);
const outputSchema = defineProtocolObject({ exitCode: defineProtocolNumber({ integer: true }), stdoutBase64: defineProtocolString(), stderrBase64: defineProtocolString() }, open);
type Acquisition = MachineProvisionerAcquireResultV1<DaytonaResource, DaytonaOperation>;
type Destruction = MachineProvisionerDestroyResultV1<DaytonaOperation>;
export class NativeError extends Error {
  constructor(readonly code: string, readonly status?: number) { super(code); }
}
export function requireDaytonaHttpSuccess(response: Response): void {
  if (!response.ok) throw new NativeError(readMachineProvisionerCredentialRefusal(response.status) ?? 'daytona_http_' + response.status, response.status);
}
const code = (error: unknown) => error instanceof NativeError ? error.code : 'daytona_unavailable';
const pending = (operation: DaytonaOperation): Acquisition => ({ kind: 'pending', nativeOperationRef: reference(operation) });

export function createDaytonaNativeClient(request: typeof fetch, signal?: AbortSignal, observedAt = Date.now()) {
  async function http(url: string, method = 'GET', body?: unknown, bytes?: Uint8Array) {
    signal?.throwIfAborted();
    const response = await request(url, { method, signal, redirect: 'error',
      headers: { 'content-type': bytes ? 'application/octet-stream' : 'application/json' },
      ...(bytes ? { body: new Uint8Array(bytes) } : body === undefined ? {} : { body: JSON.stringify(body) }) });
    requireDaytonaHttpSuccess(response);
    if (response.status === 204) return null;
    try { return await response.json() as unknown; } catch { throw new NativeError('daytona_invalid_response'); }
  }
  function identity(value: unknown, expected: { name: string; managedId: string; sandboxId?: string; organizationId?: string }): Native {
    const parsed = dtoSchema.safeParse(value);
    if (!parsed.success) throw new NativeError('daytona_invalid_response');
    const native = parsed.data;
    const nameMatches = native.name === expected.name
      || (expected.sandboxId !== undefined
        && (native.state === 'destroying' || native.state === 'destroyed')
        && /^DESTROYED_(.+)_\d+$/.exec(native.name)?.[1] === expected.name);
    if (!nameMatches || native.labels['happier-managed-id'] !== expected.managedId
      || expected.sandboxId !== undefined && native.id !== expected.sandboxId
      || expected.organizationId !== undefined && native.organizationId !== expected.organizationId) throw new NativeError('daytona_identity_mismatch');
    // This leaf targets the public Cloud API; token export stays at its documented regional origins.
    if (!isAllowedDaytonaToolboxProxyUrl(native.toolboxProxyUrl)) throw new NativeError('daytona_toolbox_unavailable');
    return native;
  }
  function resource(native: Native, managedId: string): DaytonaResource {
    return { sandboxId: native.id, name: native.name, organizationId: native.organizationId, managedId, toolboxProxyUrl: native.toolboxProxyUrl };
  }
  const path = (id: string) => DAYTONA_API + '/sandbox/' + encodeURIComponent(id);
  const toolbox = (value: DaytonaResource, endpoint: string) => {
    if (!isAllowedDaytonaToolboxProxyUrl(value.toolboxProxyUrl)) throw new NativeError('daytona_toolbox_unavailable');
    return value.toolboxProxyUrl + '/' + encodeURIComponent(value.sandboxId) + endpoint;
  };
  async function read(value: DaytonaResource) { return identity(await http(path(value.sandboxId)), value); }
  /** Whether Daytona says it has no snapshot by this name. Only its 404 is a verdict; any other answer leaves it to Create. */
  async function snapshotMissing(name: string): Promise<boolean> {
    try { await http(DAYTONA_API + '/snapshots/' + encodeURIComponent(name)); return false; }
    catch (error) { if (error instanceof NativeError) return error.status === 404; throw error; }
  }
  async function check(): Promise<MachineProvisionerCheckResultV1> {
    try {
      const key = await http(DAYTONA_API + '/api-keys/current');
      const permissions = key !== null && typeof key === 'object' && 'permissions' in key ? key.permissions : undefined;
      const valid = Array.isArray(permissions) && ['write:sandboxes', 'delete:sandboxes'].every(permission => permissions.includes(permission));
      return valid ? { available: true } : { available: false, code: 'credential_unavailable' };
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => ({ available: false, code: code(error) })); }
  }
  async function acquire(input: DaytonaLaunch, managedId: string, finiteRun = false): Promise<Acquisition> {
    const launch = DaytonaLaunchSchema.parse(input);
    const operation = { kind: 'acquire', name: 'happier-' + managedId, managedId } as const;
    try {
      const native = identity(await http(DAYTONA_API + '/sandbox', 'POST', { ...launch, name: operation.name,
        labels: { 'happier-managed-id': managedId }, autoStopInterval: finiteRun ? 60 : 0,
        autoPauseInterval: 0, autoDeleteInterval: -1 }), operation);
      return { kind: 'bound', resource: { ...reference(resource(native, managedId)), origin: 'created' as const } };
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => {
      if (error instanceof NativeError && isMachineProvisionerCreateRefusal(error.status, [409])) return { kind: 'rejected', code: error.code === 'credential_unavailable' ? 'credential_unavailable' : 'provider_unavailable' };
      // An interrupted create may already be paid; recovery reads the exact retained name, never creates.
      return pending(operation);
    }); }
  }
  async function recover(input: DaytonaOperation): Promise<Acquisition> {
    const operation = DaytonaOperationSchema.parse(input);
    if (operation.kind !== 'acquire') return { kind: 'rejected', code: 'invalid_request' };
    try {
      const native = identity(await http(path(operation.name)), operation);
      return { kind: 'bound', resource: { ...reference(resource(native, operation.managedId)), origin: 'created' as const } };
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => pending(operation)); }
  }
  async function inspect(input: DaytonaResource): Promise<MachineProvisionerObservationV1> {
    const value = DaytonaResourceSchema.parse(input);
    try {
      const native = await read(value);
      if (native.state === 'destroyed') return observeMachineProvisionerNativeRead(observedAt, { kind: 'absent' });
      const expiry = native.autoDestroyAt === undefined ? undefined : Date.parse(native.autoDestroyAt);
      const size = { ...(native.cpu !== undefined && native.cpu > 0 ? { cpuCores: native.cpu } : {}),
        ...(native.memory !== undefined && native.memory > 0 ? { memoryBytes: native.memory * 1024 ** 3 } : {}),
        ...(native.disk !== undefined && native.disk > 0 ? { diskBytes: native.disk * 1024 ** 3 } : {}) };
      return { observedAt, availability: 'present', power: native.state === 'started' ? 'running'
        : native.state === 'stopped' || native.state === 'archived' ? 'stopped' : native.state === 'paused' ? 'suspended' : 'unknown',
        storage: ['started', 'stopped', 'archived', 'paused'].includes(native.state) ? 'retained' : 'unknown', billing: BILLING,
        ...(Object.keys(size).length ? { size } : {}),
        ...(expiry !== undefined && Number.isFinite(expiry) && expiry >= 0 ? { nativeExpiry: expiry } : {}) };
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => {
      return observeMachineProvisionerNativeRead(observedAt, error instanceof NativeError && error.status === 404
        ? { kind: 'absent' } : { kind: 'unknown', reason: code(error) });
    }); }
  }
  async function execute(value: DaytonaResource, argv: readonly string[], timeoutMs?: number | null) {
    // Toolbox merges stdout/stderr. A private shell envelope preserves bytes, channels and status.
    const command = buildMachineProvisionerShellCommand(argv);
    const result = executionSchema.parse(await http(toolbox(value, '/process/execute'), 'POST', { command, timeout: timeoutMs == null ? 0 : Math.ceil(timeoutMs / 1000) }));
    if (result.exitCode !== 0) throw new NativeError('daytona_exec_unconfirmed');
    try { return outputSchema.parse(JSON.parse(result.result)); } catch { throw new NativeError('daytona_exec_unconfirmed'); }
  }
  async function upload(value: DaytonaResource, guestPath: string, bytes: Uint8Array) {
    await http(toolbox(value, '/files/upload-v2') + '?' + new URLSearchParams({ path: guestPath }), 'POST', undefined, bytes);
  }
  async function executeWithInput(value: DaytonaResource, argv: readonly string[], stdin: Uint8Array, timeoutMs?: number | null) {
    return await runMachineProvisionerCommandWithUploadedInput({ argv, stdin, run: command => execute(value, command, timeoutMs),
      upload: (guestPath, bytes) => upload(value, guestPath, bytes), stagingFailure: () => new NativeError('daytona_exec_unconfirmed') });
  }
  // Credential-sized files are never readable by others; larger payloads upload in place, without a second copy.
  const PRIVATE_PUT_MAX_BYTES = 48 * 1024;
  async function put(value: DaytonaResource, guestPath: string, bytes: Uint8Array, mode?: number) {
    const modeOctal = (mode ?? 0o600).toString(8);
    if (bytes.byteLength <= PRIVATE_PUT_MAX_BYTES) {
      const written = await executeWithInput(
        value,
        ['sh', '-c', 'umask 077; cat > "$1" && chmod "$2" -- "$1"', 'happier-put-file', guestPath, modeOctal],
        bytes,
      );
      if (written.exitCode !== 0) throw new NativeError('daytona_file_unconfirmed');
      return;
    }
    await upload(value, guestPath, bytes);
    const changed = await execute(value, ['chmod', modeOctal, guestPath]);
    if (changed.exitCode !== 0) throw new NativeError('daytona_file_unconfirmed');
  }
  async function bootstrap(_resource: DaytonaResource): Promise<MachineProvisionerBootstrapCarrierV1> {
    return { kind: 'native', transport: { contributionRef: CONTRIBUTION, schemaVersion: 1 }, daemonStartup: 'native-process' };
  }
  async function exec(input: ReturnType<typeof ROLE_SCHEMAS.execInput.parse>): Promise<MachineProvisionerNativeExecResultV1> {
    const parsed = ROLE_SCHEMAS.execInput.parse(input);
    if (parsed.processConfig) {
      const { environment, detachedDaemonStartArgv } = parsed.processConfig;
      const home = environment.HAPPIER_HOME_DIR;
      if (!home.startsWith('/')) throw new NativeError('invalid_request');
      const script = buildMachineProvisionerDaemonStartScript(environment, detachedDaemonStartArgv);
      const start = await execute(parsed.resource, ['sh', '-c', script], parsed.timeoutMs);
      if (start.exitCode !== 0) throw new NativeError('daytona_boot_unconfirmed');
      return { kind: 'process-configured' };
    }
    const output = await executeWithInput(parsed.resource, parsed.argv, decodeBase64(parsed.inputBase64 ?? ''), parsed.timeoutMs);
    return { termination: { observed: { kind: 'exit', exitCode: output.exitCode }, requestedBy: { kind: 'none' } },
      stdoutBase64: output.stdoutBase64, stderrBase64: output.stderrBase64, stdoutTruncated: false, stderrTruncated: false };
  }
  async function putFile(input: ReturnType<typeof ROLE_SCHEMAS.putFileInput.parse>): Promise<MachineProvisionerPowerResultV1> {
    const parsed = ROLE_SCHEMAS.putFileInput.parse(input);
    try { await put(parsed.resource, parsed.guestPath, decodeBase64(parsed.bytesBase64), parsed.mode); return { kind: 'confirmed' }; }
    catch (error) { return projectMachineProvisionerActionFailure(error, () => ({ kind: 'unknown', code: code(error) })); }
  }
  async function power(value: DaytonaResource, intent: string): Promise<MachineProvisionerPowerResultV1> {
    if (!['start', 'resume', 'stop'].includes(intent)) return { kind: 'refused', code: 'daytona_intent_unsupported' };
    try {
      const native = identity(await http(path(value.sandboxId) + (intent === 'stop' ? '/stop' : '/start'), 'POST'), value);
      if (native.state !== (intent === 'stop' ? 'stopped' : 'started')) return { kind: 'unknown', code: 'daytona_power_unconfirmed' };
      return { kind: 'confirmed' };
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => ({ kind: 'unknown', code: code(error) })); }
  }
  async function renew(value: DaytonaResource): Promise<MachineProvisionerRenewResultV1> {
    await http(path(value.sandboxId) + '/last-activity', 'POST');
    const now = Date.now();
    return { kind: 'renewed', nativeExpiry: now + 3_600_000, renewAt: now + 900_000 };
  }
  async function cleanup(operation: DaytonaOperation): Promise<{ kind: 'confirmed' } | { kind: 'retryable' } | { kind: 'unknown'; code: string }> {
    if (operation.kind !== 'delete') return { kind: 'unknown', code: 'invalid_request' };
    try {
      const native = await read(operation.resource);
      if (native.state === 'destroyed') return { kind: 'confirmed' };
      if (native.state === 'destroying') return { kind: 'retryable' };
      return { kind: 'unknown', code: 'daytona_delete_unconfirmed' };
    } catch (error) {
      if (error instanceof NativeError && error.status === 404) return { kind: 'confirmed' };
      return projectMachineProvisionerActionFailure(error, () => ({ kind: 'unknown',
        // A refused key is the person's to repair; anything else only leaves the deletion unconfirmed.
        code: code(error) === 'credential_unavailable' ? 'credential_unavailable' : 'daytona_delete_unconfirmed' }));
    }
  }
  async function observeDelete(operation: Extract<DaytonaOperation, { kind: 'delete' }>, conflictCode?: string): Promise<Destruction> {
    const observed = await cleanup(operation);
    if (observed.kind === 'retryable') return { kind: 'accepted', nativeOperationRef: reference(operation) };
    if (observed.kind === 'unknown' && conflictCode) return { kind: 'unknown', code: conflictCode };
    return observed;
  }
  async function destroy(input: { resource?: DaytonaResource; nativeOperation?: DaytonaOperation }): Promise<Destruction> {
    if (input.nativeOperation?.kind === 'delete') return observeDelete(input.nativeOperation);
    let value = input.resource;
    if (!value && input.nativeOperation?.kind === 'acquire') {
      const recovered = await recover(input.nativeOperation);
      if (recovered.kind !== 'bound') return { kind: 'unknown', code: 'daytona_acquire_unconfirmed' };
      value = recovered.resource.value;
    }
    if (!value) return { kind: 'unknown', code: 'invalid_request' };
    const operation = { kind: 'delete', resource: value } as const;
    try {
      const native = await http(path(value.sandboxId), 'DELETE');
      if (native !== null && identity(native, value).state === 'destroyed') return { kind: 'confirmed' };
      return { kind: 'accepted', nativeOperationRef: reference(operation) };
    } catch (error) {
      if (error instanceof NativeError && error.status === 404) return observeDelete(operation);
      if (error instanceof NativeError && error.status === 409) return observeDelete(operation, error.code);
      return projectMachineProvisionerActionFailure(error, () => ({ kind: 'unknown', code: code(error) }));
    }
  }
  return { check, snapshotMissing, acquire, recover, bootstrap, inspect, exec, putFile, power, renew, destroy, cleanup };
}

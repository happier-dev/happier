import { isMachineProvisionerCreateRefusal, MANAGED_NATIVE_NO_MATCH_V1, quoteMachineProvisionerShellArgument as quote } from '@happier-dev/plugin-sdk/machine-provisioners';
import { E2B_ACCESS_PROBE_PATH, E2B_API_ORIGIN } from '../api.js';
import { E2bNativeError, projectE2bNativeFailure } from './nativeFailure.js';
import { decodeBase64, encodeBase64, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { readMachineProvisionerCredentialRefusal, assertMachineProvisionerGuestCommandSucceeded, observeMachineProvisionerNativeRead, projectMachineProvisionerDeleteReadback, type MachineProvisionerBootstrapCarrierV1, type MachineProvisionerInventoryDeleteResultV1, type MachineProvisionerCheckResultV1, type MachineProvisionerNativeExecResultV1, type MachineProvisionerObservationV1, type MachineProvisionerPowerResultV1, type MachineProvisionerRenewResultV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { BILLING, CONTRIBUTION, reference, ROLE_SCHEMAS, RECONCILIATION, type E2bLaunch, type E2bResource, type E2bOperation } from './schemas.js';
import { executeEnvd, type EnvdSession } from './envd.js';

// E2B OpenAPI 0.1.0 / envd 0.1.3, inspected 2026-11-01. The lane report pins
// the upstream revision. No vendor SDK or lifecycle retry loop.
const open = { policy: 'additive-open/drop' } as const;
const text = defineProtocolString({ minLength: 1 });
const sandboxIdentityFields = { sandboxID: text };
const sandboxIdentitySchema = defineProtocolObject(sandboxIdentityFields, open);
const identitySchema = defineProtocolObject({ ...sandboxIdentityFields, envdAccessToken: text.optional() }, open);
const inventoryMark = (scope: { homeId: string; connectionId: string }) => ({
  'happier-home-id': scope.homeId, 'happier-compute-connection-id': scope.connectionId,
});
const metadata = defineProtocolObject({
  'happier-managed-id': text.optional(), 'happier-home-id': text.optional(),
  'happier-compute-connection-id': text.optional(),
}, open).optional();
const listedSchema = defineProtocolObject({ sandboxID: text, metadata }, open);
function readInventoryItem(entry: ReturnType<typeof listedSchema.parse>, scope: { homeId: string; connectionId: string }) {
  const { sandboxID, metadata } = entry;
  const managedId = metadata?.['happier-managed-id'];
  if (!managedId || metadata?.['happier-home-id'] !== scope.homeId
      || metadata['happier-compute-connection-id'] !== scope.connectionId) return null;
  return { nativeId: sandboxID, managedId };
}
const detailSchema = defineProtocolObject({ sandboxID: text,
  cpuCount: defineProtocolNumber({ integer: true, minimum: 0 }).optional(),
  memoryMB: defineProtocolNumber({ integer: true, minimum: 128 }).optional(),
  diskSizeMB: defineProtocolNumber({ integer: true, minimum: 0 }).optional(),
  state: defineProtocolUnion([defineProtocolLiteral('running'), defineProtocolLiteral('paused')]),
  endAt: text, envdAccessToken: text.optional(),
  metadata,
}, open);
type Acquisition = ReturnType<typeof RECONCILIATION.result.parse>;
type Destruction = ReturnType<typeof RECONCILIATION.destroyResult.parse>;
type AcquisitionDuration = Readonly<{ deadlineAt?: number; finiteRun?: true }>;
type AcquisitionOptions = AcquisitionDuration & Readonly<{ homeCompute?: Readonly<{ homeId: string; connectionId: string }> }>;
// E2B refuses a longer timeout than the plan's longest run, which is one hour on
// the smallest plan (docs.e2b.dev/billing, 2026-12-24). Setup fits inside it,
// and `renew` moves the end on while the Home or a device wants the machine on.
const RUN_SECONDS = 3600;
// Room before the end that a plan sets: enough for the caller's retries when a
// request fails, and for a pause and a connect, which take seconds.
const PLAN_END_ROOM_MS = 5 * 60_000;
/** Only a finite allocation, which ends for good, carries its own time. */
const resourceOf = (sandboxId: string, managedId: string, launch: E2bLaunch): E2bResource => ({ sandboxId, managedId,
  ...(launch.onTimeout === 'kill' && launch.timeoutSeconds !== undefined ? { timeoutSeconds: launch.timeoutSeconds } : {}) });
const invalid = () => new E2bNativeError({ code: 'e2b_invalid_response' });
const pathOf = (resource: E2bResource) => '/sandboxes/' + encodeURIComponent(resource.sandboxId);
const safeCode = (error: unknown) => error instanceof Error && error.message === 'credential_unavailable' ? 'credential_unavailable' : 'provider_unavailable';
const pending = (operation: E2bOperation): Acquisition => ({ kind: 'pending', nativeOperationRef: reference(operation) });
const unknown = (operation: E2bOperation, reason = 'e2b_acquisition_unconfirmed'): Acquisition => ({ kind: 'unknown', recovery: {
  reference: operation.managedId, reason, consoleUrl: 'https://e2b.dev/dashboard',
} });

// Linux MAX_ARG_STRLEN is 128 KiB per env/argv entry and default pipe capacity
// is 64 KiB; 48 KiB raw bytes (65,536 base64 chars) fits safely inside both
// without touching guest disk or blocking base64 -d when the child ignores stdin.
const E2B_INLINE_STDIN_MAX_BYTES = 48 * 1024;
const E2B_INLINE_STDIN_ENV = 'HAPPIER_E2B_STDIN_B64';

export function createE2bNativeClient(request: typeof fetch, signal: AbortSignal, observedAt: number) {
  async function http(path: string, method = 'GET', body?: unknown, headers?: HeadersInit) {
    signal.throwIfAborted();
    const response = await request(E2B_API_ORIGIN + path, { method, redirect: 'error', signal,
      headers: headers === undefined ? { 'content-type': 'application/json' } : { 'content-type': 'application/json', ...Object.fromEntries(new Headers(headers)) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return response;
  }
  function requireSuccess(response: Response) {
    if (!response.ok) throw new E2bNativeError({ code: readMachineProvisionerCredentialRefusal(response.status) ?? 'e2b_http_' + response.status });
  }
  async function json(response: Response): Promise<unknown> {
    requireSuccess(response);
    try { return await response.json() as unknown; } catch { throw invalid(); }
  }
  async function read(resource: E2bResource) {
    const response = await http(pathOf(resource));
    if (response.status === 404 && (await listManagedSandboxes(resource.managedId)).size === 0) return null;
    const result = detailSchema.safeParse(await json(response));
    if (!result.success || result.data.sandboxID !== resource.sandboxId || result.data.metadata?.['happier-managed-id'] !== resource.managedId
      || !Number.isFinite(Date.parse(result.data.endAt))) throw invalid();
    if (result.data.state === 'running') seedGuest(result.data.sandboxID, result.data.envdAccessToken);
    return result.data;
  }
  const guestSessions = new Map<string, Promise<EnvdSession>>();
  function evictGuest(sandboxId: string) { guestSessions.delete(sandboxId); }
  function seedGuest(sandboxId: string, envdAccessToken: string | undefined) {
    if (!envdAccessToken || !/^[a-zA-Z0-9-]+$/u.test(sandboxId)) return;
    guestSessions.set(sandboxId, Promise.resolve({ origin: `https://49983-${sandboxId}.e2b.app`, token: envdAccessToken }));
  }
  async function fetchGuest(resource: E2bResource, allowWake?: false): Promise<EnvdSession> {
    let native = await read(resource);
    if (native?.state === 'paused' && allowWake !== false && (await power(resource, 'resume')).kind === 'confirmed') native = await read(resource);
    if (!native || native.state !== 'running' || !native.envdAccessToken) throw new E2bNativeError({ code: 'e2b_guest_unavailable' });
    // The API key stays at the API origin; this ephemeral token never enters a result.
    if (!/^[a-zA-Z0-9-]+$/u.test(native.sandboxID)) throw invalid();
    return { origin: `https://49983-${native.sandboxID}.e2b.app`, token: native.envdAccessToken };
  }
  function guest(resource: E2bResource, allowWake?: false): { promise: Promise<EnvdSession>; cached: boolean } {
    const existing = guestSessions.get(resource.sandboxId);
    if (existing) return { promise: existing, cached: true };
    const pending = fetchGuest(resource, allowWake).catch(error => {
      if (guestSessions.get(resource.sandboxId) === pending) guestSessions.delete(resource.sandboxId);
      throw error;
    });
    guestSessions.set(resource.sandboxId, pending);
    return { promise: pending, cached: false };
  }
  function isGuestAuthRefusal(error: unknown): boolean {
    if (!(error instanceof E2bNativeError)) return false;
    return error.code === 'e2b_guest_http_401' || error.code === 'e2b_guest_http_403'
      || error.code === 'e2b_http_401' || error.code === 'e2b_http_403'
      || error.code === 'credential_unavailable';
  }
  async function withGuestSession<T>(resource: E2bResource, allowWake: false | undefined, run: (session: EnvdSession) => Promise<T>): Promise<T> {
    const first = guest(resource, allowWake);
    try {
      return await run(await first.promise);
    } catch (error) {
      if (!first.cached || !isGuestAuthRefusal(error)) throw error;
      if (guestSessions.get(resource.sandboxId) === first.promise) guestSessions.delete(resource.sandboxId);
      return await run(await guest(resource, allowWake).promise);
    }
  }
  async function upload(session: EnvdSession, guestPath: string, bytes: Uint8Array) {
    signal.throwIfAborted();
    const response = await request(session.origin + '/files?' + new URLSearchParams({ path: guestPath, username: 'root' }), {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/octet-stream', 'x-access-token': session.token }, body: new Uint8Array(bytes),
    });
    requireSuccess(response);
  }
  async function* listSandboxPages(tags: Record<string, string>) {
    let next: string | null = null;
    const tokens = new Set<string>();
    do {
      const query = new URLSearchParams({ metadata: new URLSearchParams(tags).toString(), state: 'running,paused' });
      if (next) query.set('nextToken', next);
      const response = await http('/v2/sandboxes?' + query);
      const value = await json(response);
      if (!Array.isArray(value)) throw invalid();
      yield value.map(entry => {
        const decoded = listedSchema.safeParse(entry);
        if (!decoded.success) throw invalid();
        return decoded.data;
      });
      next = response.headers.get('x-next-token');
      if (next && tokens.has(next)) throw invalid();
      if (next) tokens.add(next);
    } while (next);
  }
  async function listManagedSandboxes(managedId: string) {
    const matches = new Set<string>();
    for await (const page of listSandboxPages({ 'happier-managed-id': managedId })) {
      for (const entry of page) if (entry.metadata?.['happier-managed-id'] === managedId) matches.add(entry.sandboxID);
    }
    return matches;
  }
  const timeoutForDeadline = (deadlineAt?: number) => deadlineAt === undefined ? RUN_SECONDS
    : Math.max(1, Math.min(RUN_SECONDS, Math.ceil((deadlineAt - observedAt) / 1000)));
  const launchWithDeadline = (launch: E2bLaunch, { deadlineAt, finiteRun }: AcquisitionDuration): E2bLaunch => deadlineAt === undefined ? launch
    : { ...launch, onTimeout: finiteRun ? 'kill' : 'pause', timeoutSeconds: timeoutForDeadline(deadlineAt) };

  async function recover(operation: E2bOperation, duration: AcquisitionDuration = {}): Promise<Acquisition> {
    try {
      const matches = await listManagedSandboxes(operation.managedId);
      if (matches.size === 0) return unknown(operation, MANAGED_NATIVE_NO_MATCH_V1);
      if (matches.size !== 1) return unknown(operation);
      return { kind: 'bound', resource: { ...reference(resourceOf([...matches][0]!, operation.managedId, launchWithDeadline(operation.launch, duration))), origin: 'created' as const } };
    } catch (error) {
      return projectE2bNativeFailure(error, () =>
        unknown(operation, safeCode(error) === 'credential_unavailable' ? 'credential_unavailable' : undefined));
    }
  }
  async function inspect(resource: E2bResource): Promise<MachineProvisionerObservationV1> {
    try {
      const native = await read(resource);
      const size = { ...(native !== null && native.cpuCount !== undefined && native.cpuCount > 0 ? { cpuCores: native.cpuCount } : {}),
        ...(native !== null && native.memoryMB !== undefined ? { memoryBytes: native.memoryMB * 1024 ** 2 } : {}),
        ...(native !== null && native.diskSizeMB !== undefined && native.diskSizeMB > 0 ? { diskBytes: native.diskSizeMB * 1024 ** 2 } : {}) };
      return native ? { observedAt, availability: 'present', power: native.state === 'paused' ? 'suspended' : 'running',
        storage: 'retained', billing: BILLING, nativeExpiry: Date.parse(native.endAt), ...(Object.keys(size).length ? { size } : {}) }
        : { observedAt, availability: 'absent', storage: 'lost', billing: BILLING };
    } catch (error) { return projectE2bNativeFailure(error, () => observeMachineProvisionerNativeRead(observedAt, { kind: 'unknown', reason: safeCode(error) })); }
  }
  async function exec(input: ReturnType<typeof ROLE_SCHEMAS.execInput.parse>): Promise<MachineProvisionerNativeExecResultV1> {
    return await withGuestSession(input.resource, input.allowWake, async session => {
      const run = (argv: readonly string[], environment?: Readonly<Record<string, string>>) => executeEnvd(request, signal, session, argv, environment, input.timeoutMs);
      if (input.processConfig) {
        const result = await run(input.processConfig.detachedDaemonStartArgv, input.processConfig.environment);
        assertMachineProvisionerGuestCommandSucceeded(result, details => new E2bNativeError({ code: 'e2b_process_configuration_failed', details }));
        return { kind: 'process-configured' as const };
      }
      let argv = input.argv;
      let environment: Readonly<Record<string, string>> | undefined;
      if (input.inputBase64 !== undefined) {
        const stdinBytes = decodeBase64(input.inputBase64);
        if (stdinBytes.byteLength === 0) {
          argv = ['sh', '-c', `${input.argv.map(quote).join(' ')} < /dev/null`];
        } else if (stdinBytes.byteLength <= E2B_INLINE_STDIN_MAX_BYTES) {
          // Carry small/medium stdin in a transient root-private env var (never argv)
          // and unset it before executing the child command so only 1 envd RTT runs.
          const normalized = encodeBase64(stdinBytes);
          argv = ['sh', '-c', `__h_in="$${E2B_INLINE_STDIN_ENV}"; unset ${E2B_INLINE_STDIN_ENV}; printf '%s' "$__h_in" | base64 -d | ${input.argv.map(quote).join(' ')}`];
          environment = { [E2B_INLINE_STDIN_ENV]: normalized };
        } else {
          // Buffered HTTP cannot obtain a running PID to SendInput. Carry large stdin
          // in a private guest directory, never command-line arguments.
          const temporary = await run(['mktemp', '-d']);
          assertMachineProvisionerGuestCommandSucceeded(temporary, details => new E2bNativeError({ code: 'e2b_guest_command_failed', details }));
          const directory = new TextDecoder().decode(temporary.stdout).trim();
          if (!directory.startsWith('/') || /[\r\n\0]/u.test(directory)) throw invalid();
          await upload(session, directory + '/input', stdinBytes);
          argv = ['sh', '-c', `trap ${quote('rm -rf -- ' + quote(directory))} EXIT; ${input.argv.map(quote).join(' ')} < ${quote(directory + '/input')}`];
        }
      }
      const result = await run(argv, environment);
      return { stdoutBase64: encodeBase64(result.stdout), stderrBase64: encodeBase64(result.stderr),
        termination: { observed: { kind: 'exit' as const, exitCode: result.exitCode }, requestedBy: { kind: 'none' as const } },
        stdoutTruncated: false, stderrTruncated: false };
    });
  }
  async function power(resource: E2bResource, intent: string, deadlineAt?: number): Promise<MachineProvisionerPowerResultV1> {
    if (intent !== 'suspend' && intent !== 'resume') return { kind: 'refused', code: 'e2b_intent_unsupported' };
    evictGuest(resource.sandboxId);
    const current = await read(resource);
    if (!current) return { kind: 'refused', code: 'e2b_resource_absent' };
    if (intent === 'suspend') {
      // Its guest session, which the read above kept, ends with the pause.
      evictGuest(resource.sandboxId);
      if (current.state === 'paused') return { kind: 'confirmed' };
      const response = await http(pathOf(resource) + '/pause', 'POST');
      if (response.status === 204) return { kind: 'confirmed' };
      if (response.status === 409 && (await read(resource))?.state === 'paused') return { kind: 'confirmed' };
      requireSuccess(response);
    } else {
      if (current.state === 'running') {
        // It may be in its last second. Somebody wants it now, so it gets its full time again.
        // A finite allocation keeps its own end; E2B answers 409 once it is pausing, and connecting then starts it again.
        if (resource.timeoutSeconds !== undefined) return { kind: 'confirmed' };
        const extended = await http(pathOf(resource) + '/timeout', 'POST', { timeout: RUN_SECONDS });
        if (extended.status !== 409) { requireSuccess(extended); return { kind: 'confirmed' }; }
      }
      const response = await http('/v2' + pathOf(resource) + '/connect', 'POST', { timeout: deadlineAt === undefined ? resource.timeoutSeconds ?? RUN_SECONDS : timeoutForDeadline(deadlineAt) });
      const decoded = identitySchema.safeParse(await json(response));
      if (decoded.success && decoded.data.sandboxID === resource.sandboxId) {
        seedGuest(decoded.data.sandboxID, decoded.data.envdAccessToken);
        return { kind: 'confirmed' };
      }
    }
    return { kind: 'unknown', code: 'e2b_power_unconfirmed' };
  }
  /** The Home or a device wants this computer on, so one that E2B paused is connected again. With `allowWake: false`
   *  its unused time is over, or its guest has not said that it is in use: only one that still runs is extended. */
  async function renew(resource: E2bResource, deadlineAt?: number, fromGuest?: true, allowWake?: false): Promise<MachineProvisionerRenewResultV1> {
    const timeout = timeoutForDeadline(deadlineAt);
    async function turn(intent: 'suspend' | 'resume') {
      const result = await power(resource, intent);
      if (result.kind !== 'confirmed') throw new E2bNativeError({ code: result.code ?? 'e2b_power_unconfirmed' });
    }
    async function moveEnd() {
      const moved = await http(pathOf(resource) + '/timeout', 'POST', { timeout });
      // E2B has begun to pause it.
      if (moved.status === 409) return null;
      requireSuccess(moved);
      // E2B shortens the timeout to what the plan still allows and answers 204 all the same; only a read tells the real end.
      const renewed = await read(resource);
      if (renewed?.state === 'paused') return null;
      if (renewed?.state !== 'running') throw new E2bNativeError({ code: 'e2b_power_unconfirmed' });
      const nativeExpiry = Date.parse(renewed.endAt);
      return { nativeExpiry, planEndsIt: nativeExpiry < observedAt + timeout * 1000 - PLAN_END_ROOM_MS };
    }
    const current = await read(resource);
    if (!current) throw new E2bNativeError({ code: 'e2b_resource_absent' });
    // Paused by E2B at its end, or by a renewal whose connect failed.
    if (current.state === 'paused') {
      if (allowWake === false) return { kind: 'unnecessary' };
      await turn('resume');
    }
    let end = await moveEnd();
    if (!end && allowWake !== false) {
      await turn('resume');
      end = await moveEnd();
    }
    if (end && !fromGuest && allowWake !== false && end.planEndsIt && end.nativeExpiry - PLAN_END_ROOM_MS <= observedAt) {
      // A plan's longest run counts from the last start: processes and memory outlive this short break, and the time starts again.
      await turn('suspend');
      await turn('resume');
      end = await moveEnd();
    }
    if (!end) {
      if (allowWake === false) return { kind: 'unnecessary' };
      throw new E2bNativeError({ code: 'e2b_power_unconfirmed' });
    }
    const { nativeExpiry, planEndsIt } = end;
    // Paused by itself it could never connect again, so it works until E2B pauses it, and asks again once somebody woke it.
    const renewAt = planEndsIt && fromGuest ? nativeExpiry + PLAN_END_ROOM_MS
      : nativeExpiry - (planEndsIt ? PLAN_END_ROOM_MS : RUN_SECONDS * 1000 / 2);
    return { kind: 'renewed', nativeExpiry, ...(renewAt > observedAt && (deadlineAt === undefined || nativeExpiry < deadlineAt) ? { renewAt } : {}) };
  }
  async function destroy(input: ReturnType<typeof RECONCILIATION.destroyInput.parse>): Promise<Destruction> {
    if ('nativeOperation' in input) {
      const recovered = await recover(input.nativeOperation);
      if (recovered.kind !== 'bound') return { kind: 'unknown',
        code: recovered.kind === 'unknown' && recovered.recovery.reason === 'credential_unavailable'
          ? recovered.recovery.reason : 'e2b_acquisition_unconfirmed' };
      return destroy({ resource: recovered.resource.value });
    }
    if (!await read(input.resource)) return { kind: 'confirmed' };
    evictGuest(input.resource.sandboxId);
    const response = await http(pathOf(input.resource), 'DELETE');
    if (response.status !== 404) requireSuccess(response);
    if (signal.aborted) return { kind: 'unknown', code: 'e2b_delete_unconfirmed' };
    return projectMachineProvisionerDeleteReadback(await inspect(input.resource), 'e2b_delete_unconfirmed');
  }
  return {
    async check(): Promise<MachineProvisionerCheckResultV1> {
      try {
        const value = await json(await http(E2B_ACCESS_PROBE_PATH));
        if (!Array.isArray(value)) throw invalid();
        return { available: true };
      } catch (error) { signal.throwIfAborted(); return projectE2bNativeFailure(error, () => ({ available: false, code: safeCode(error), status: 'E2B unavailable' })); }
    },
    /** `templateId` is the template that has the launch's size. */
    async acquire(choices: E2bLaunch, managedId: string, templateId = choices.templateId,
        options: AcquisitionOptions = {}): Promise<Acquisition> {
      // Vendor Idempotency-Key: lowercase letters/digits/hyphens, 1–255.
      if (!/^[a-z0-9-]{1,255}$/u.test(managedId)) return { kind: 'rejected', code: 'invalid_request' };
      const launch = launchWithDeadline(choices, options);
      const { deadlineAt, homeCompute } = options;
      const operation: E2bOperation = { kind: 'acquire', managedId, launch };
      const pauseAtTimeout = launch.onTimeout !== 'kill';
      try {
            const response = await http('/v2/sandboxes', 'POST', {
                templateID: templateId,
                timeout: deadlineAt === undefined && pauseAtTimeout ? RUN_SECONDS : launch.timeoutSeconds ?? RUN_SECONDS,
                autoPause: pauseAtTimeout,
                ...(pauseAtTimeout ? { autoPauseMemory: true } : {}),
                autoResume: { enabled: false },
                metadata: { 'happier-managed-id': managedId, ...(homeCompute ? inventoryMark(homeCompute) : {}) },
            }, { 'idempotency-key': managedId });
        const credentialRefusal = readMachineProvisionerCredentialRefusal(response.status);
        if (credentialRefusal) return { kind: 'rejected', code: credentialRefusal };
        if (isMachineProvisionerCreateRefusal(response.status, [409, 422])) return { kind: 'rejected', code: 'provider_unavailable' };
        const body = await json(response);
        const identity = sandboxIdentitySchema.safeParse(body);
        if (!identity.success) return pending(operation);
        const guest = identitySchema.safeParse(body);
        if (guest.success) seedGuest(identity.data.sandboxID, guest.data.envdAccessToken);
        return { kind: 'bound', resource: { ...reference(resourceOf(identity.data.sandboxID, managedId, launch)), origin: 'created' as const } };
      } catch (error) { return projectE2bNativeFailure(error, () => safeCode(error) === 'credential_unavailable' ? { kind: 'rejected', code: 'credential_unavailable' } : pending(operation)); }
    },
    recover, inspect, exec, power, renew, destroy,
    inventory: {
      async inspect(scope: Readonly<{ homeId: string; connectionId: string }>, item: Readonly<{ nativeId: string; managedId: string }>) {
        if (!/^[a-zA-Z0-9-]+$/u.test(item.nativeId)) return { kind: 'mismatch' as const };
        const path = '/sandboxes/' + encodeURIComponent(item.nativeId);
        const response = await http(path);
        if (response.status === 404) return { kind: 'missing' as const };
        const current = readInventoryItem(listedSchema.parse(await json(response)), scope);
        if (current?.nativeId !== item.nativeId || current.managedId !== item.managedId) {
          return { kind: 'mismatch' as const };
        }
        return { kind: 'matched' as const, async remove(): Promise<MachineProvisionerInventoryDeleteResultV1> {
          const deleted = await http(path, 'DELETE');
          if (deleted.status !== 404) requireSuccess(deleted);
          return { kind: 'gone' };
        } };
      },
      async *pages(scope: Readonly<{ homeId: string; connectionId: string }>) {
        for await (const page of listSandboxPages(inventoryMark(scope))) {
          yield page.flatMap(entry => {
            const item = readInventoryItem(entry, scope);
            return item ? [item] : [];
          });
        }
      },
    },
    async bootstrap(_resource: E2bResource): Promise<MachineProvisionerBootstrapCarrierV1> {
      return { kind: 'native', transport: { contributionRef: CONTRIBUTION, schemaVersion: 1 }, daemonStartup: 'native-process' };
    },
    async putFile(input: ReturnType<typeof ROLE_SCHEMAS.putFileInput.parse>): Promise<MachineProvisionerPowerResultV1> {
      try {
        const bytes = decodeBase64(input.bytesBase64);
        const mode = (input.mode ?? 0o600).toString(8);
        return await withGuestSession(input.resource, input.allowWake, async session => {
          if (bytes.byteLength === 0) {
            const result = await executeEnvd(request, signal, session, [
              'sh', '-c', 'umask 077; mkdir -p -- "$(dirname -- "$1")" && : > "$1" && chmod "$2" -- "$1"', 'sh', input.guestPath, mode,
            ]);
            return result.exitCode === 0 ? { kind: 'confirmed' as const } : { kind: 'unknown' as const, code: 'e2b_file_unconfirmed' };
          }
          if (bytes.byteLength <= E2B_INLINE_STDIN_MAX_BYTES) {
            const result = await executeEnvd(request, signal, session, [
              'sh', '-c',
              `umask 077; mkdir -p -- "$(dirname -- "$1")" && printf %s "$${E2B_INLINE_STDIN_ENV}" | base64 -d > "$1" && chmod "$2" -- "$1"`,
              'sh', input.guestPath, mode,
            ], { [E2B_INLINE_STDIN_ENV]: input.bytesBase64 });
            return result.exitCode === 0 ? { kind: 'confirmed' as const } : { kind: 'unknown' as const, code: 'e2b_file_unconfirmed' };
          }
          await upload(session, input.guestPath, bytes);
          const result = await executeEnvd(request, signal, session, ['chmod', mode, '--', input.guestPath]);
          return result.exitCode === 0 ? { kind: 'confirmed' as const } : { kind: 'unknown' as const, code: 'e2b_file_unconfirmed' };
        });
      } catch (error) { signal.throwIfAborted(); return projectE2bNativeFailure(error, () => ({ kind: 'unknown', code: safeCode(error) })); }
    },
  };
}

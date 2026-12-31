import { HOSTED_COMPUTE_SIZES, MANAGED_NATIVE_NO_MATCH_V1, projectMachineProvisionerActionFailure,
  quoteMachineProvisionerShellArgument as quote } from '@happier-dev/plugin-sdk/machine-provisioners';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import * as mini from 'zod/mini';
import type { MachineProvisionerInventoryDeleteResultV1, MachineProvisionerNativeCauseV1, MachineProvisionerNativeExecResultV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import {
  BoatAcquireOperationV1Schema,
  BoatDeleteOperationV1Schema,
  BoatLaunchV1Schema,
  BoatNativeError,
  BoatResourceV1Schema,
  isBoatAdmissionRefusalCode,
  parseBoatValue,
  projectBoatMachineRefusalCode,
  type BoatAcquireOperationV1,
  type BoatDeleteOperationV1,
  type BoatLaunchV1,
  type BoatResourceV1,
} from './schemas.js';

const API_ORIGIN = 'https://boat.dev/api/v1';
const text = () => mini.string().check(mini.trim(), mini.minLength(1));
const sandboxId = mini.string().check(mini.regex(/^bx_[23456789abcdefghjkmnpqrstuvwxyz]{8}$/));
const base = { ok: mini.literal(true), type: text() } as const;
const nativeDate = () => mini.optional(mini.nullable(mini.iso.datetime({ offset: true })));
const sandbox = mini.object({ id: sandboxId, name: mini.optional(text()), state: text(),
  labels: mini.optional(mini.nullable(mini.record(mini.string(), mini.unknown()))),
  health: mini.optional(mini.enum(['ok', 'degraded'])),
  ttlSeconds: mini.optional(mini.nullable(mini.number().check(mini.int(), mini.positive()))),
  archiveAfter: nativeDate(), dataExpiredAt: nativeDate(), stoppedAt: nativeDate() });
export const BoatLimitsResponseSchema = mini.object({ ...base, sandboxPlanKey: mini.optional(text()), sandboxPlanDollars: mini.optional(mini.number().check(mini.nonnegative())) });
export const BoatSavedSnapshotSchema = mini.object({
  name: mini.string().check(mini.regex(/^[a-z0-9][a-z0-9-]{0,62}$/)),
  status: mini.enum(['saving', 'ready', 'failed']), sourceSandboxId: sandboxId, createdAt: text(), snapshotId: mini.optional(text()),
});
const snapshotsResponse = mini.object({ ...base, snapshots: mini.array(BoatSavedSnapshotSchema) });
const pageInfo = mini.optional(mini.object({ hasMore: mini.boolean(), nextCursor: mini.nullable(text()) }));
const sandboxesResponse = mini.object({ ...base, sandboxes: mini.array(sandbox), pageInfo });
const recoveryResponse = mini.object({ ...base, sandboxes: mini.array(mini.object({ id: sandboxId })), pageInfo });
const sandboxResponse = mini.object({ ...base, sandbox });
const createResponse = mini.object({ ok: mini.literal(true), sandbox: mini.object({ id: sandboxId }) });
const commandResponse = mini.object({ ok: mini.literal(true), exitCode: mini.nullable(mini.number().check(mini.int())),
  signal: mini.optional(mini.nullable(text())), stdout: mini.string(), stderr: mini.string(),
  stdoutTruncated: mini.optional(mini.boolean()), stderrTruncated: mini.optional(mini.boolean()), timedOut: mini.optional(mini.boolean()) });
const deletionOperation = mini.object({
  id: mini.string().check(mini.regex(/^bdop_[a-f0-9]{32}$/)), kind: mini.literal('sandbox'), targetId: sandboxId,
  status: mini.enum(['pending', 'processing', 'blocked', 'completed']),
});
const deletionResponse = mini.object({ ...base, operation: deletionOperation });
const errorResponse = mini.object({ ok: mini.literal(false), code: text() });

const isRunningState = (state: string) => ['ready', 'idle', 'running'].includes(state);

export type BoatSize = Readonly<{ id: BoatLaunchV1['size']; multiplier: number; cpuCores: number; memoryGb: number; diskGb: number; hourlyUsd: string }>;
export type BoatOptions = Readonly<{
  sandboxPlanKey?: string;
  sizes: readonly BoatSize[];
  snapshots: readonly Readonly<{ name: string; status: 'ready' }>[];
  sandboxes: readonly Readonly<{ id: string; name?: string; state: string }>[];
}>;
export type BoatAcquireResult =
  | Readonly<{ kind: 'bound'; resource: BoatResourceV1; ready: boolean }>
  | Readonly<{ kind: 'pending'; operation: BoatAcquireOperationV1; nativeCause?: MachineProvisionerNativeCauseV1 }>
  | Readonly<{ kind: 'unknown'; code: string; nativeCause?: MachineProvisionerNativeCauseV1 }>
  | Readonly<{ kind: 'refused'; code: string; nativeCause?: MachineProvisionerNativeCauseV1 }>;
export type BoatNativeClientOptions = Readonly<{ fetch?: typeof globalThis.fetch; signal?: AbortSignal }>;

// Boat snapshots/stop.md: archived user disks are deleted 14 days after native Stop. The Home starts the computer
// for a moment before that instead of saving a snapshot: it stays the same computer, with its files and sign-in.
export const BOAT_STOPPED_STORAGE_NOTICE = { kind: 'stopped-storage',
  rule: { kind: 'after-stop', afterMs: 14 * 24 * 60 * 60 * 1000 }, consequence: 'disk-deleted' } as const;

const BASE_SIZES: readonly BoatSize[] = [
  { id: 'small', ...HOSTED_COMPUTE_SIZES.small, diskGb: 51, hourlyUsd: '0.018' },
  { id: 'default', ...HOSTED_COMPUTE_SIZES.standard, diskGb: 51, hourlyUsd: '0.036' },
  { id: 'large', ...HOSTED_COMPUTE_SIZES.large, diskGb: 111, hourlyUsd: '0.072' },
];
const XLARGE: BoatSize = { id: 'xlarge', ...HOSTED_COMPUTE_SIZES.xlarge, diskGb: 251, hourlyUsd: '0.200' };

// Use the two-hour window supported on trial and paid accounts. PATCH resets
// the wall deadline. https://docs.boat.dev/long-running-tasks/auto-stop.md
const AUTO_STOP_TTL_SECONDS = 2 * 60 * 60;
// ExecRequest.timeoutSeconds: 1 to 600, and 30 when omitted.
const COMMAND_TIMEOUT_MAX_SECONDS = 600;
// ExecRequest.stdin: 5 MB, enforced as this many bytes; whole base64 groups, so every piece decodes alone.
const COMMAND_STDIN_MAX_BYTES = 5_242_880;
type BoatHomeComputeOwnership = Readonly<{ homeId: string; connectionId: string }>;
const inventoryLabels = (scope: BoatHomeComputeOwnership) => ({
  'happier-home-id': scope.homeId, 'happier-compute-connection-id': scope.connectionId,
});
function readInventoryItem(entry: ReturnType<typeof sandbox.parse>, scope: BoatHomeComputeOwnership) {
  const { id, labels } = entry;
  const managedId = labels?.['happier-managed-id'];
  if (typeof managedId !== 'string' || managedId.trim().length === 0 || !labels
      || labels['happier-home-id'] !== scope.homeId || labels['happier-compute-connection-id'] !== scope.connectionId) return null;
  return { nativeId: id, managedId };
}
function endpoint(launch: BoatLaunchV1, managedId: string, homeCompute?: BoatHomeComputeOwnership): { path: string; body: Readonly<Record<string, unknown>> } {
  // CreateSandboxRequest.labels and fork labels: https://docs.boat.dev/openapi/boat-v1.yaml
  // failFast: without it Boat keeps a create waiting until it has built a machine, and the person with it.
  const common = { type: launch.size, snapshots: true, noEnv: true, failFast: true, ttlSeconds: AUTO_STOP_TTL_SECONDS,
    labels: { 'happier-managed-id': managedId, ...(homeCompute ? inventoryLabels(homeCompute) : {}) } } as const;
  if (launch.source.kind === 'blank') return { path: '/sandboxes', body: common };
  if (launch.source.kind === 'named-snapshot') return { path: '/sandboxes', body: { ...common, from: launch.source.name } };
  return { path: `/sandboxes/${encodeURIComponent(launch.source.sandboxId)}/fork`, body: common };
}

export function createBoatNativeRequest(options: BoatNativeClientOptions = {}) {
  const transport = options.fetch ?? globalThis.fetch;

  async function request(path: string, init: RequestInit = {}): Promise<unknown> {
    const method = init.method ?? 'GET';
    let response: Response;
    try {
      response = await transport(`${API_ORIGIN}${path}`, { ...init, redirect: 'error', signal: options.signal });
    } catch (error) {
      // The host answers a 401 itself: Boat refused the request, so nothing was made or changed.
      if (method !== 'GET' && isPluginError(error) && error.code === 'credential_unavailable') throw new BoatNativeError(error.code, undefined, 401);
      const transportFailure = (): never => {
          throw new BoatNativeError('native_transport_unavailable');
        };
      return method === 'GET' ? projectMachineProvisionerActionFailure(error, transportFailure) : transportFailure();
    }
    // The response class is observed at the HTTP boundary. Vendor bodies and
    // messages are never diagnostic carriers, including undecodable refusals.
    const nativeCause: MachineProvisionerNativeCauseV1 | undefined = response.ok ? undefined : {
      httpStatusClass: response.status >= 500 ? '5xx' : response.status >= 400 ? '4xx' : response.status >= 300 ? '3xx' : 'other',
    };
    const httpFailure = (code: string) => new BoatNativeError(code, nativeCause, response.status);
    let value: unknown;
    try { value = await response.json(); } catch { throw httpFailure('native_response_invalid'); }
    if (!response.ok) {
      const parsed = errorResponse.safeParse(value);
      if (!parsed.success) throw httpFailure('native_response_invalid');
      const error = parsed.data;
      // The one 5xx that says nothing was made: NoReadyMachine in https://docs.boat.dev/openapi/boat-v1.yaml
      if (response.status === 503 && error.code === 'no_ready_machine') throw httpFailure('provider_unavailable');
      // Only a completed client refusal disproves allocation. A timeout or
      // server failure can follow a committed create, regardless of its code.
      if (response.status === 408) throw httpFailure('native_transport_unavailable');
      if (response.status >= 500) throw httpFailure('native_service_unavailable');
      if (response.status < 400) throw httpFailure('native_response_invalid');
      if (response.status === 401 || error.code === 'unauthorized') throw httpFailure('native_authorization_failed');
      if (error.code === 'idempotency_in_progress') throw httpFailure('native_idempotency_in_progress');
      if (error.code === 'idempotency_key_reused') throw httpFailure('native_idempotency_mismatch');
      const nativeCode = `native_${error.code}`;
      if (isBoatAdmissionRefusalCode(nativeCode)) {
        throw httpFailure(nativeCode);
      }
      if (response.status === 429 || error.code === 'rate_limited') throw httpFailure('native_rate_limited');
      if (response.status === 404 && error.code === 'not_found') throw httpFailure('native_not_found');
      if (response.status === 403 && error.code === 'api_key_org_forbidden') throw httpFailure('native_api_key_org_forbidden');
      throw httpFailure('native_request_failed');
    }
    return value;
  }

  return request;
}

export function createBoatNativeClient(options: BoatNativeClientOptions = {}) {
  const request = createBoatNativeRequest(options);
  async function destroy(input: Readonly<{ resource: BoatResourceV1 }>) {
    const resource = BoatResourceV1Schema.parse(input.resource);
    const response = parseBoatValue(deletionResponse, await request(`/sandboxes/${encodeURIComponent(resource.sandboxId)}`, {
      method: 'DELETE', headers: { 'X-Ascii-Confirm-Delete': resource.sandboxId },
    }));
    if (response.operation.targetId !== resource.sandboxId) throw new BoatNativeError('native_identity_mismatch');
    return { kind: 'pending' as const, operation: BoatDeleteOperationV1Schema.parse({
      kind: 'delete', operationId: response.operation.id, sandboxId: resource.sandboxId,
    }) };
  }
  async function* pages<T extends { sandboxes: unknown[]; pageInfo?: { hasMore: boolean; nextCursor: string | null } }>(
    schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
    query = new URLSearchParams(), firstPage?: unknown,
  ): AsyncGenerator<T['sandboxes']> {
    let value = firstPage;
    for (;;) {
      const suffix = query.size ? '?' + query.toString() : '';
      const response = parseBoatValue(schema, value === undefined ? await request('/sandboxes' + suffix) : value);
      yield response.sandboxes;
      if (!response.pageInfo?.hasMore) return;
      if (!response.pageInfo.nextCursor) throw new BoatNativeError('native_response_invalid');
      query.set('cursor', response.pageInfo.nextCursor);
      value = undefined;
    }
  }
  const client = {
    async check() {
      parseBoatValue(BoatLimitsResponseSchema, await request('/limits'));
      return { available: true as const };
    },
    async options(): Promise<BoatOptions> {
      const [limitsValue, snapshotsValue, firstSandboxesValue] = await Promise.all([
        request('/limits'), request('/saved-snapshots'), request('/sandboxes'),
      ]);
      const limits = parseBoatValue(BoatLimitsResponseSchema, limitsValue);
      const snapshots = parseBoatValue(snapshotsResponse, snapshotsValue).snapshots
        .filter((value): value is typeof value & { status: 'ready' } => value.status === 'ready')
        .map(({ name, status }) => ({ name, status }));
      const sandboxes: BoatOptions['sandboxes'][number][] = [];
      for await (const page of pages(sandboxesResponse, undefined, firstSandboxesValue)) {
        sandboxes.push(...page.filter(value => ['ready', 'idle', 'running', 'archived'].includes(value.state))
          .map(value => ({ id: value.id, ...(value.name ? { name: value.name } : {}), state: value.state })));
      }
      return { ...(limits.sandboxPlanKey ? { sandboxPlanKey: limits.sandboxPlanKey } : {}),
        sizes: limits.sandboxPlanDollars !== undefined && limits.sandboxPlanDollars >= 100 ? [...BASE_SIZES, XLARGE] : BASE_SIZES, snapshots, sandboxes };
    },
    async acquire(input: Readonly<{ launch: BoatLaunchV1; idempotencyKey: string; homeCompute?: BoatHomeComputeOwnership }>): Promise<BoatAcquireResult> {
      const launch = BoatLaunchV1Schema.parse(input.launch);
      if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 255) return { kind: 'refused', code: 'invalid_request' };
      if (launch.source.kind === 'named-snapshot') {
        const source = launch.source;
        // SavedSnapshotListResponse replaces the deprecated named-snapshot list.
        // https://docs.boat.dev/openapi/boat-v1.yaml#/components/schemas/SavedSnapshotListResponse
        const listed = parseBoatValue(snapshotsResponse, await request('/saved-snapshots'));
        if (!listed.snapshots.some(value => value.name === source.name && value.status === 'ready')) {
          return { kind: 'refused', code: 'native_snapshot_not_ready', nativeCause: { localCause: 'native_options_changed' } };
        }
      }
      const selected = endpoint(launch, input.idempotencyKey, input.homeCompute);
      const operation = BoatAcquireOperationV1Schema.parse({
        kind: 'acquire', idempotencyKey: input.idempotencyKey,
      });
      try {
        const value = await request(selected.path, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.idempotencyKey },
          body: JSON.stringify(selected.body),
        });
        const accepted = parseBoatValue(createResponse, value);
        // Creation custody survives malformed or absent readiness facts.
        // Only exact-resource inspection can establish readiness afterwards.
        return { kind: 'bound', resource: { sandboxId: accepted.sandbox.id }, ready: false };
      } catch (error) {
        const cause = error instanceof BoatNativeError && error.nativeCause ? { nativeCause: error.nativeCause } : {};
        if (error instanceof BoatNativeError) {
          const code = projectBoatMachineRefusalCode(error);
          if (code === 'credential_unavailable' || isBoatAdmissionRefusalCode(code)) return { kind: 'refused', code, ...cause };
        }
        // A lost or undecodable reply cannot disprove the submitted effect.
        return { kind: 'pending', operation, ...cause };
      }
    },
    async reconcileAcquire(raw: BoatAcquireOperationV1): Promise<BoatAcquireResult> {
      const operation = BoatAcquireOperationV1Schema.parse(raw);
      if (operation.sandboxId) {
        const observed = await this.inspect({ sandboxId: operation.sandboxId });
        if (observed.kind === 'present' && observed.power === 'running') return { kind: 'bound', resource: { sandboxId: operation.sandboxId }, ready: true };
        if (observed.kind === 'failed') return { kind: 'bound', resource: { sandboxId: operation.sandboxId }, ready: false };
        return observed.kind === 'pending' ? { kind: 'pending', operation }
          : { kind: 'unknown', code: 'native_resource_unavailable' };
      }
      // List-sandboxes label/cursor, https://docs.boat.dev/openapi/boat-v1.yaml.
      // This is read-only even after the idempotency window. No match cannot
      // disprove a submitted create, but the same Idempotency-Key returns that
      // sandbox instead of a second one. Several matches cannot establish identity.
      const query = new URLSearchParams({ label: `happier-managed-id=${operation.idempotencyKey}` });
      let found: string | undefined;
      for await (const page of pages(recoveryResponse, query)) {
        for (const candidate of page) {
          if (found !== undefined && found !== candidate.id) return { kind: 'unknown', code: 'native_identity_ambiguous' };
          found = candidate.id;
        }
      }
      return found ? { kind: 'bound', resource: { sandboxId: found }, ready: false }
        : { kind: 'unknown', code: MANAGED_NATIVE_NO_MATCH_V1 };
    },
    async inspect(raw: BoatResourceV1) {
      const resource = BoatResourceV1Schema.parse(raw);
      try {
        const response = parseBoatValue(sandboxResponse, await request(`/sandboxes/${encodeURIComponent(resource.sandboxId)}`));
        if (response.sandbox.id !== resource.sandboxId) throw new BoatNativeError('native_identity_mismatch');
        const state = response.sandbox.state;
        const facts = {
          storage: response.sandbox.dataExpiredAt ? 'lost' as const
            : state === 'archived' && response.sandbox.dataExpiredAt === undefined ? 'unknown' as const : 'retained' as const,
          ...(response.sandbox.archiveAfter ? { nativeExpiry: Date.parse(response.sandbox.archiveAfter) } : {}),
          deletionNotices: state === 'archived' || state === 'archiving' ? [{ ...BOAT_STOPPED_STORAGE_NOTICE,
            ...(state === 'archived' && response.sandbox.stoppedAt
              ? { at: Date.parse(response.sandbox.stoppedAt) + BOAT_STOPPED_STORAGE_NOTICE.rule.afterMs } : {}),
          }] : [],
        };
        if (state === 'error' || state === 'cancelled') return { kind: 'failed' as const, power: 'unknown' as const,
          reason: 'native_resource_failed', ...facts };
        // Boat confirmed the sandbox ID. Degraded guest health still prevents bootstrap and confirmed resume.
        if (response.sandbox.health === 'degraded') return { kind: 'degraded' as const, power: 'unknown' as const,
          reason: 'native_resource_degraded', ...facts };
        if (isRunningState(state)) return { kind: 'present' as const, power: 'running' as const, ...facts };
        if (state === 'archived') return { kind: 'present' as const, power: 'stopped' as const, ...facts };
        if (state === 'archiving') return { kind: 'present' as const, power: 'unknown' as const, ...facts };
        if (['init', 'provisioning', 'provisioned', 'cloning'].includes(state)) return { kind: 'pending' as const, power: 'unknown' as const,
          ...facts, storage: 'unknown' as const, reason: 'native_resource_creating' };
        return { kind: 'unknown' as const, power: 'unknown' as const };
      } catch (error) {
        if (error instanceof BoatNativeError && error.code === 'native_not_found') return { kind: 'absent' as const, power: 'unknown' as const };
        throw error;
      }
    },
    async renew(raw: BoatResourceV1, deadlineAt?: number) {
      const resource = BoatResourceV1Schema.parse(raw);
      const path = `/sandboxes/${encodeURIComponent(resource.sandboxId)}`;
      const current = parseBoatValue(sandboxResponse, await request(path)).sandbox;
      if (current.id !== resource.sandboxId) throw new BoatNativeError('native_identity_mismatch');
      if (current.ttlSeconds === undefined) throw new BoatNativeError('native_response_invalid');
      if (current.state === 'archived' || current.state === 'archiving') return { kind: 'unnecessary' as const };
      if (!isRunningState(current.state)) throw new BoatNativeError('native_not_ready');
      // Boat's documented integer TTL minimum is one second. The host supplies
      // its selected deadline; only the vendor's mandatory window is decided here.
      const ttlSeconds = deadlineAt === undefined ? AUTO_STOP_TTL_SECONDS
        : Math.max(1, Math.min(AUTO_STOP_TTL_SECONDS, Math.ceil((deadlineAt - Date.now()) / 1000)));
      const updated = parseBoatValue(sandboxResponse, await request(path, { method: 'PATCH',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ttlSeconds }) })).sandbox;
      if (updated.id !== resource.sandboxId) throw new BoatNativeError('native_identity_mismatch');
      if (!isRunningState(updated.state)) throw new BoatNativeError('native_not_ready');
      if (!updated.archiveAfter) throw new BoatNativeError('native_response_invalid');
      const nativeExpiry = Date.parse(updated.archiveAfter);
      const renewalLeadMs = ttlSeconds * 1000 / 2;
      return { kind: 'renewed' as const, nativeExpiry,
        ...(deadlineAt === undefined || nativeExpiry < deadlineAt
          ? { renewAt: nativeExpiry - renewalLeadMs } : {}) };
    },
    /** A new or resumed sandbox takes commands once Boat reports it ready. */
    async waitUntilRunning(raw: BoatResourceV1, wait: () => Promise<unknown>) {
      let observed = await this.inspect(raw);
      while (observed.kind === 'pending') { await wait(); observed = await this.inspect(raw); }
      if (observed.kind !== 'present' || observed.power !== 'running') throw new BoatNativeError('native_resource_unavailable');
    },
    /** One synchronous command as Boat's `user`, who has passwordless sudo. Input travels as stdin, never in the command.
     * https://docs.boat.dev/api-reference/agent/execute-sandbox-command */
    async exec(input: Readonly<{ resource: BoatResourceV1; argv: readonly string[]; inputBase64?: string; timeoutMs?: number | null }>): Promise<Extract<MachineProvisionerNativeExecResultV1, { termination: unknown }>> {
      const resource = BoatResourceV1Schema.parse(input.resource);
      const command = input.argv.map(quote).join(' ');
      const result = parseBoatValue(commandResponse, await request(`/sandboxes/${encodeURIComponent(resource.sandboxId)}/commands`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          ...(input.inputBase64 === undefined ? { command } : { command: `base64 -d | ${command}`, stdin: input.inputBase64 }),
          timeoutSeconds: input.timeoutMs == null ? COMMAND_TIMEOUT_MAX_SECONDS
            : Math.max(1, Math.min(COMMAND_TIMEOUT_MAX_SECONDS, Math.ceil(input.timeoutMs / 1000))),
        }),
      }));
      return {
        termination: {
          observed: result.exitCode !== null ? { kind: 'exit', exitCode: result.exitCode }
            : result.signal ? { kind: 'signal', signal: result.signal }
              : { kind: 'failed', diagnostic: { code: 'native_exec_unconfirmed', severity: 'error' } },
          requestedBy: { kind: result.timedOut ? 'timeout' : 'none' },
        },
        stdoutBase64: encodeBase64(new TextEncoder().encode(result.stdout)), stderrBase64: encodeBase64(new TextEncoder().encode(result.stderr)),
        stdoutTruncated: result.stdoutTruncated === true, stderrTruncated: result.stderrTruncated === true,
      };
    },
    /** Boat's file API only reaches the user's home and /tmp, so files go in through a command's stdin, in as many
     * commands as Boat's limit on one stdin needs. */
    async putFile(input: Readonly<{ resource: BoatResourceV1; guestPath: string; bytesBase64: string; mode?: number }>) {
      let offset = 0;
      do {
        const result = await this.exec({ resource: input.resource, inputBase64: input.bytesBase64.slice(offset, offset + COMMAND_STDIN_MAX_BYTES),
          argv: ['sh', '-c', `umask 077; mkdir -p -- "$(dirname -- "$1")" && cat ${offset === 0 ? '>' : '>>'} "$1" && chmod "$2" -- "$1"`,
            'sh', input.guestPath, (input.mode ?? 0o600).toString(8)] });
        const { observed } = result.termination;
        if (observed.kind !== 'exit' || observed.exitCode !== 0) return { kind: 'unknown' as const, code: 'native_file_unconfirmed' };
        offset += COMMAND_STDIN_MAX_BYTES;
      } while (offset < input.bytesBase64.length);
      return { kind: 'confirmed' as const };
    },
    async power(raw: BoatResourceV1, intent: 'stop' | 'resume' | 'start', wait: () => Promise<unknown>) {
      const resource = BoatResourceV1Schema.parse(raw);
      const nativeIntent = intent === 'start' ? 'resume' : intent;
      await request(`/sandboxes/${encodeURIComponent(resource.sandboxId)}/${nativeIntent}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        ...(nativeIntent === 'resume' ? { body: JSON.stringify({ ttlSeconds: AUTO_STOP_TTL_SECONDS }) } : {}),
      });
      // Boat answers before it is done: a stop saves the disk first, a resume starts the machine again.
      for (;;) {
        const observed = await this.inspect(resource);
        if (observed.kind !== 'present' && observed.kind !== 'pending') return { kind: 'pending' as const };
        if (observed.power === (nativeIntent === 'stop' ? 'stopped' : 'running')) return { kind: 'confirmed' as const };
        await wait();
      }
    },
    inventory: {
      async *pages(scope: BoatHomeComputeOwnership) {
        for await (const page of pages(sandboxesResponse)) {
          yield page.flatMap(entry => {
            const item = readInventoryItem(entry, scope);
            return item ? [item] : [];
          });
        }
      },
      async inspect(scope: BoatHomeComputeOwnership, item: Readonly<{ nativeId: string; managedId: string }>) {
        if (!sandboxId.safeParse(item.nativeId).success) return { kind: 'mismatch' as const };
        try {
          const response = parseBoatValue(sandboxResponse, await request(`/sandboxes/${encodeURIComponent(item.nativeId)}`));
          const current = readInventoryItem(response.sandbox, scope);
          if (current?.nativeId !== item.nativeId || current.managedId !== item.managedId) return { kind: 'mismatch' as const };
          return { kind: 'matched' as const, async remove(): Promise<MachineProvisionerInventoryDeleteResultV1> {
            try {
              return await destroy({ resource: { sandboxId: item.nativeId } });
            } catch (error) {
              if (error instanceof BoatNativeError && error.code === 'native_not_found') return { kind: 'gone' };
              throw error;
            }
          } };
        } catch (error) {
          if (error instanceof BoatNativeError && error.code === 'native_not_found') return { kind: 'missing' as const };
          throw error;
        }
      },
      async reconcileDestroy(raw: unknown): Promise<MachineProvisionerInventoryDeleteResultV1> {
        const operation = BoatDeleteOperationV1Schema.parse(raw);
        const result = await client.reconcileDestroy(operation);
        if (result.kind === 'confirmed') return { kind: 'gone' };
        if (result.kind === 'failed') return { kind: 'blocked', code: result.code };
        return { kind: 'pending', operation };
      },
    },
    destroy,
    async reconcileDestroy(raw: BoatDeleteOperationV1) {
      const operation = BoatDeleteOperationV1Schema.parse(raw);
      try {
        const response = parseBoatValue(deletionResponse, await request(`/deletion-operations/${encodeURIComponent(operation.operationId)}`));
        if (response.operation.id !== operation.operationId || response.operation.targetId !== operation.sandboxId) throw new BoatNativeError('native_identity_mismatch');
        if (response.operation.status === 'completed') return { kind: 'confirmed' as const };
        if (response.operation.status === 'blocked') return { kind: 'failed', code: 'native_delete_blocked' } as const;
        return { kind: 'pending' as const };
      } catch (error) {
        if (error instanceof BoatNativeError && (error.code === 'native_api_key_org_forbidden' || error.code === 'native_not_found')) {
          const observed = await this.inspect({ sandboxId: operation.sandboxId });
          return observed.kind === 'absent' ? { kind: 'confirmed' as const } : { kind: 'pending' as const };
        }
        throw error;
      }
    },
  };
  return client;
}

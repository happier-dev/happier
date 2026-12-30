import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod/mini';

import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { ActionRequestAttributionV1Schema, isFromAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SessionScheduledWakeV1Schema, SessionWakeCancelInputV1Schema, SessionWakeScheduleInputV1Schema } from '@happier-dev/protocol/actions/specs/session/control';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { AGENT_PERMISSION_INTENTS_V1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { buildTrustedHostSessionInputAdmissionV1, type SessionInputAdmissionResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { readProtectedLocalStateFile, writeProtectedLocalStateFileAtomic } from '@/utils/fs/protectedLocalState';

type WakeControl = NonNullable<ActionExecutorDeps['sessionWakeControl']>;

const StoreSchema = z.strictObject({
  wakes: z.array(z.extend(SessionScheduledWakeV1Schema, {
    actionRequestAttributionV1: z.optional(ActionRequestAttributionV1Schema),
    effectivePermissionCeiling: z.optional(z.enum(AGENT_PERMISSION_INTENTS_V1)),
  })),
  batch: z.optional(z.strictObject({ localId: z.string(), wakeIds: z.array(z.string()) })),
});
type Store = z.infer<typeof StoreSchema>;
type StoredWake = Store['wakes'][number];
const purpose = 'session_scheduled_wakes';
/** The Agent sees its wake; the scheduling turn's attribution and authority stay with the host. */
const agentWake = ({ actionRequestAttributionV1: _attribution, effectivePermissionCeiling: _ceiling, ...wake }: StoredWake) => wake;

export function createScheduledSessionWakes(options: Readonly<{
  homeDir: string;
  deviceKeyFile: string;
  home: string;
  accountId: string;
  sessionId: string;
  connection: Readonly<{ readEpoch: () => number; subscribe: (listener: () => void) => () => void }>;
  onError: (cause: unknown) => void;
  onRefusal: (localId: string, refusal: Extract<SessionInputAdmissionResultV1, { status: 'rejected' }>) => Promise<void>;
}>) {
  const scope = JSON.stringify([options.home, options.accountId, options.sessionId]);
  const key = createHash('sha256').update(scope).digest('hex');
  const statePath = join(options.homeDir, 'scheduled-session-wakes', `${key}.sealed`);
  let loaded: Promise<Store> | undefined;
  let tail = Promise.resolve();
  let failedAdmissionEpoch: number | undefined;
  let storageFailed = false;
  const changeWaiters = new Set<() => void>();
  const batchKey = (wake: StoredWake) => JSON.stringify([
    wake.actionRequestAttributionV1?.requester, wake.actionRequestAttributionV1?.fromAnotherPerson, wake.effectivePermissionCeiling,
  ]);

  function read(): Promise<Store> {
    loaded ??= (async () => {
      let ciphertext: string;
      try {
        ciphertext = await readProtectedLocalStateFile(statePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { wakes: [] };
        throw error;
      }
      const storage = await readOrCreateDeviceLocalSecretStorage({ path: options.deviceKeyFile });
      const opened = z.strictObject({ scope: z.literal(scope), state: StoreSchema }).parse(storage.openJson({ purpose, ciphertext }));
      return opened.state;
    })();
    return loaded;
  }

  async function write(state: Store): Promise<void> {
    const storage = await readOrCreateDeviceLocalSecretStorage({ path: options.deviceKeyFile });
    await writeProtectedLocalStateFileAtomic(statePath, storage.sealJson({ purpose, value: { scope, state } }));
    loaded = Promise.resolve(state);
    storageFailed = false;
    for (const changed of changeWaiters) changed();
  }

  function serialize<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = tail.then(operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  const control: WakeControl = async ({ actionId, sessionId, input, requestId, signal, actionRequestAttributionV1, effectivePermissionCeiling }) => {
    if (sessionId !== options.sessionId) return { ok: false, errorCode: 'not_authenticated' };
    return await serialize(async () => {
      signal?.throwIfAborted();
      const state = await read();
      signal?.throwIfAborted();
      if (actionId === 'session.wake.list') return { wakes: state.wakes.map(agentWake) };
      if (actionId === 'session.wake.cancel') {
        const { wakeId } = SessionWakeCancelInputV1Schema.parse(input);
        if (state.batch?.wakeIds.includes(wakeId)) return { cancelled: false };
        const wakes = state.wakes.filter(wake => wake.wakeId !== wakeId);
        if (wakes.length === state.wakes.length) return { cancelled: false };
        await write({ ...state, wakes });
        return { cancelled: true };
      }
      const request = SessionWakeScheduleInputV1Schema.parse(input);
      const wakeId = requestId ?? randomUUID();
      const existing = state.wakes.find(wake => wake.wakeId === wakeId);
      if (existing) return agentWake(existing);
      const now = Date.now();
      const deadline = new Date('at' in request ? request.at : now + request.inMinutes * 60_000);
      if (!Number.isFinite(deadline.getTime()) || deadline.getTime() <= now) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'Wake time must be in the future' };
      }
      const wake = { wakeId, scheduledAt: deadline.toISOString(), ...(request.reason ? { reason: request.reason } : {}) };
      const stored: StoredWake = { ...wake, ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
        ...(isFromAnotherPersonV1(actionRequestAttributionV1, options.accountId)
          ? { effectivePermissionCeiling: effectivePermissionCeiling ?? 'default' } : {}) };
      const wakes = [...state.wakes, stored].sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
      await write({ ...state, wakes });
      return wake;
    });
  };

  async function waitForDue(signal: AbortSignal): Promise<boolean> {
    while (!signal.aborted) {
      const reading = read();
      const state = await reading.catch(error => {
        if (!storageFailed) options.onError(error);
        storageFailed = true;
        return null;
      });
      if (signal.aborted) return false;
      if (reading !== loaded) continue;
      const earliest = storageFailed ? undefined : state?.wakes[0];
      const blockedOnConnection = failedAdmissionEpoch === options.connection.readEpoch();
      const deadline = blockedOnConnection || !earliest ? undefined : Date.parse(earliest.scheduledAt);
      if (deadline !== undefined && deadline <= Date.now()) return true;
      const due = await new Promise<boolean>(resolve => {
        let stopTimer: (() => void) | undefined;
        let stopObservingConnection: (() => void) | undefined;
        function finish(value: boolean) {
          stopTimer?.();
          stopObservingConnection?.();
          changeWaiters.delete(onChange);
          signal.removeEventListener('abort', onChange);
          resolve(value);
        }
        const onChange = () => finish(false);
        changeWaiters.add(onChange);
        signal.addEventListener('abort', onChange, { once: true });
        if (blockedOnConnection) {
          const onReconnect = () => {
            if (failedAdmissionEpoch !== options.connection.readEpoch()) finish(false);
          };
          stopObservingConnection = options.connection.subscribe(onReconnect);
          onReconnect();
        } else if (deadline !== undefined) stopTimer = armDeadlineTimer(deadline, () => finish(true));
      });
      if (due) return true;
    }
    return false;
  }

  async function flushDue(
    admit: (input: Readonly<{ localId: string; text: string;
      inputAdmission: ReturnType<typeof buildTrustedHostSessionInputAdmissionV1> }>) => Promise<SessionInputAdmissionResultV1>,
    signal: AbortSignal,
  ): Promise<void> {
    await serialize(async () => {
      if (signal.aborted || storageFailed || failedAdmissionEpoch === options.connection.readEpoch()) return;
      const state = await read();
      if (signal.aborted) return;
      let batch = state.batch;
      if (!batch) {
        const now = Date.now();
        const [first, ...later] = state.wakes.filter(wake => Date.parse(wake.scheduledAt) <= now);
        if (!first) return;
        const key = batchKey(first);
        const wakeIds = [first, ...later.filter(wake => batchKey(wake) === key)].map(wake => wake.wakeId);
        batch = { localId: `scheduled-session-wake:${randomUUID()}`, wakeIds };
        await write({ ...state, batch });
      }
      if (signal.aborted) return;
      const batchIds = new Set(batch.wakeIds);
      const due = state.wakes.filter(wake => batchIds.has(wake.wakeId));
      const connectionEpoch = options.connection.readEpoch();
      try {
        const first = due[0];
        const result = await admit({ localId: batch.localId, text: `Scheduled Session wake\n${JSON.stringify(due.map(agentWake))}`,
          inputAdmission: buildTrustedHostSessionInputAdmissionV1(null, first?.actionRequestAttributionV1, first?.effectivePermissionCeiling) });
        if (result.status === 'held' || result.status === 'outcomeUnknown') {
          failedAdmissionEpoch = connectionEpoch;
          options.onError(result.code);
          return;
        }
        if (result.status === 'rejected') await options.onRefusal(batch.localId, result);
      } catch (error) {
        failedAdmissionEpoch = connectionEpoch;
        options.onError(error);
        return;
      }
      failedAdmissionEpoch = undefined;
      await write({ wakes: state.wakes.filter(wake => !batchIds.has(wake.wakeId)) });
    }).catch(error => {
      if (!storageFailed) options.onError(error);
      storageFailed = true;
    });
  }

  // Only an open Session delivers these wakes. A replacement must take over even
  // when the first wake has not reached its deadline.
  const hasScheduledWake = () => serialize(async () => (await read()).wakes.length > 0);

  return { control, waitForDue, flushDue, hasScheduledWake };
}

import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, ApprovalExecutionOriginV1 } from '@happier-dev/protocol';
import { projectWorkflowRequesterScopeTargets } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { isSuccessfulDeploymentReceiptEventV1, readDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { isMachineHealthCheckEventSourceV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { bindMachineAccessActionHttpRequestV1 } from '@happier-dev/protocol/actions/machineAccessActionFamily';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MachineAccessGrantsListResultV1Reader, type MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import axios from '@/api/client/credentialAxios';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { rethrowRequesterHomeReadFailure } from '@/daemon/sessionEncryption/requesterCurrentness';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { WorkflowActionAdmission } from './workflowActionAdmission';
import { bindHeldWorkflowRun, type StoredCredentials } from '@/persistence';
import { lendStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';
import { removeProtectedLocalStateAtomicScratchSiblings } from '@/utils/fs/protectedLocalState';
import { AsyncLock } from '@happier-dev/agent-session-host/asyncLock';
import { z } from 'zod/mini';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getAutomationDefinition } from '@/api/automations';
import { observeAccountChanges, type AccountChangeNotification } from '@/api/observeAccountChanges';
import { ChangeKindSchema } from '@happier-dev/protocol/changes';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { WorkflowRunSummaryV1Reader } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { SessionInitialTriggerAdmissionV1 } from '@happier-dev/protocol/sessions/creation/sessionInitialTriggerAdmissionV1';
import type { WatchedDeploymentChange } from '../automation/requesterHealthChecks';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import { replacePrivateBearerFile } from '../privateBearerFile';
import { logger } from '@/utils/logger';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import { encodeRequesterCustodyForDisk, readRequesterCredentialCustodyRecord } from '../sessionEncryption/requesterSessionCustody';
import { attachOwnMachineAccountKeys } from '../sessionEncryption/ownMachineAccountKeys';
import { createRequesterSessionCredentialCustody, lendRequesterSessionBootstrap, listRequesterSessionCredentialBindings, prepareRequesterSessionBootstrap, requesterSessionCredentialPath, resolveRequesterSessionCredentialContext, resolveRequesterSessionCredentials, retireRequesterSessionCredentialCustody, type AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

type ScopeBinding = Readonly<{ happyHomeDir: string; serverId: string; machineId: string; installationId: string; scopeId: string;
  accountId?: string; homeServerIdentityId?: string; serverHttpBaseUrl?: string; signal?: AbortSignal }>;
type ActiveScope = {
  count: number;
  retire: boolean;
  machineSetupPreset?: NonNullable<StoredCredentials['heldWorkflowRun']>['machineSetupPreset'];
};
const activeScopes = new Map<string, ActiveScope>();
// Serialize local edits while the Home inventory read runs outside the lock.
const custodyMutation = new AsyncLock();
const custodyChanges = new Set<(changedAccountId?: string) => void>();
const notifyCustodyChange = (changedAccountId?: string) => {
  for (const listener of custodyChanges) listener(changedAccountId);
};
const binding = (input: ScopeBinding, attribution: RequesterWorkAttributionV1) => ({ happyHomeDir: input.happyHomeDir,
  sessionId: input.scopeId, attribution, scope: 'workflow_trigger' as const });

/** Join mutations already in flight after the worker has cancelled custody observation. */
export async function waitForWorkflowRequesterCredentialWrites(): Promise<void> {
  await custodyMutation.inLock(() => {});
}

function holdExecutionScope(input: ScopeBinding, value: ReturnType<typeof binding>, retire = false) {
  const path = requesterSessionCredentialPath(value);
  const active = activeScopes.get(path) ?? { count: 0, retire };
  active.count++;
  activeScopes.set(path, active);
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    active.count--;
    if (active.count) return;
    if (active.retire) await settleWorkflowRequesterCredentialRetirement(input);
    else if (!active.machineSetupPreset) activeScopes.delete(path);
  };
}

export async function listWorkflowRequesterCredentialScopes(input: Omit<ScopeBinding, 'scopeId'> & Readonly<{ scopeId?: string }>) {
  return await listRequesterSessionCredentialBindings({
    ...input,
    ...(input.scopeId !== undefined ? { sessionId: input.scopeId } : {}),
    scope: 'workflow_trigger',
  });
}

type AutomationScopeBinding = Omit<ScopeBinding, 'scopeId'> & Readonly<{ automationId: string; accountId: string }>;

async function listAutomationRequesterScopeIds(input: AutomationScopeBinding): Promise<readonly string[]> {
  const scopes = await listWorkflowRequesterCredentialScopes(input);
  if (scopes.status === 'unavailable') throw new Error(scopes.reason);
  return scopes.bindings.filter(scope => scope.automationId === input.automationId
    && scope.attribution.accountId === input.accountId).map(scope => scope.sessionId);
}

type RetainedWorkflowRequester = Readonly<{
  scopeId: string; credentials: StoredCredentials; attribution: RequesterWorkAttributionV1; happyHomeDir: string; homeServerIdentityId?: string; automationId?: string;
  machineAdmission?: NonNullable<SavedSecretOperationContextV1['machineAdmission']> & Readonly<{ encryptionMode?: 'plain' | 'e2ee' }>;
  fromRunClaim?: true;
  /** An encrypted Account's schedule, sealed for this installation. */
  armedWorkflow?: string;
}>;

type RetainedRequesterCredentials = Awaited<ReturnType<typeof createRequesterSessionCredentialCustody>>;
const readRetainedWorkflowRequesterBinding = (input: RetainedWorkflowRequester) =>
  readBinding({ ...input.attribution, happyHomeDir: input.happyHomeDir,
    scopeId: input.scopeId, homeServerIdentityId: input.homeServerIdentityId });

async function retainWorkflowRequesterCredentialsLocked(
  input: RetainedWorkflowRequester, original: Awaited<ReturnType<typeof readRetainedWorkflowRequesterBinding>>,
): Promise<RetainedRequesterCredentials> {
  if (input.machineAdmission && input.machineAdmission.actorAccountId !== input.attribution.accountId) {
    throw new Error('requester_session_custody_mismatch');
  }
  const alreadyPublished = original && original.stored.automationId === input.automationId
    && !original.stored.automationScopePending && !original.stored.retireWhenIdle;
  // The receiving Action seeds custody before admission. Only an exact
  // Home Run claim can replace a Run's captured role with its admitted role.
  const record = await createRequesterSessionCredentialCustody({ ...input,
    ...(input.automationId && !alreadyPublished ? { automationScopePending: true } : {}),
    machineAdmission: !input.fromRunClaim && !input.automationId && original ? original.stored.machineAdmission : input.machineAdmission,
    sessionId: input.scopeId, scope: 'workflow_trigger' });
  const active = activeScopes.get(record.path);
  if (active) active.retire = false;
  const held = input.credentials.heldWorkflowRun;
  if (!input.automationId && held?.runId === input.scopeId && held.machineSetupPreset) {
    const scope: ActiveScope = active ?? { count: 0, retire: false };
    scope.machineSetupPreset = held.machineSetupPreset;
    activeScopes.set(record.path, scope);
    return { ...record, cleanup: async () => {
      delete scope.machineSetupPreset;
      if (!scope.count && activeScopes.get(record.path) === scope) activeScopes.delete(record.path);
      await record.cleanup();
    } };
  }
  return record;
}

type ArmedWorkflowOrder = Readonly<{
  templateVersion: number;
  readSaved: (sealedStart: string) => Promise<Readonly<{ templateVersion: number; signIns?: import('@happier-dev/protocol/workflows/workflowRunSignInsV1').WorkflowRunSignInsV1 }> | undefined>;
  preserveContent?: (saved: Awaited<ReturnType<ArmedWorkflowOrder['readSaved']>>) => Promise<string>;
}>;

export function retainWorkflowRequesterCredentials(input: RetainedWorkflowRequester): Promise<RetainedRequesterCredentials>;
export function retainWorkflowRequesterCredentials(input: RetainedWorkflowRequester, order: ArmedWorkflowOrder): Promise<RetainedRequesterCredentials | undefined>;
export async function retainWorkflowRequesterCredentials(input: RetainedWorkflowRequester, order?: ArmedWorkflowOrder): Promise<RetainedRequesterCredentials | undefined> {
  if (input.machineAdmission && input.machineAdmission.actorAccountId !== input.attribution.accountId) {
    throw new Error('requester_session_custody_mismatch');
  }
  const retained = await custodyMutation.inLock(async () => {
    const original = await readRetainedWorkflowRequesterBinding(input);
    const saved = order && original?.stored.armedWorkflow && original.stored.automationId === input.automationId
      ? await order.readSaved(original.stored.armedWorkflow) : undefined;
    // The Home's commit order survives a slow delivery to the same scope.
    if (order && saved && saved.templateVersion > order.templateVersion) return;
    const armedWorkflow = order?.preserveContent ? await order.preserveContent(saved) : input.armedWorkflow;
    return await retainWorkflowRequesterCredentialsLocked({ ...input, armedWorkflow }, original);
  });
  if (!retained) return;
  notifyCustodyChange(input.attribution.accountId);
  return { ...retained, cleanup: async () => {
    await custodyMutation.inLock(retained.cleanup);
    notifyCustodyChange(input.attribution.accountId);
  } };
}

export type CliWorkflowRequesterCustody = NonNullable<import('@happier-dev/protocol').WorkflowAccountRunActionDeps['workflowRequesterCustody']>
  & Readonly<{ readRunCredentials?: (runId: string) => Promise<StoredCredentials | undefined> }>;

/** Action owners know only their admitted requester and the execution target. */
export function createWorkflowRequesterCustody(input: Omit<Parameters<typeof retainWorkflowRequesterCredentials>[0], 'scopeId'>
  & Readonly<{ serverHttpBaseUrl: string }>) {
  const isReceiver = ({ machineId, machineInstallationId }: Parameters<CliWorkflowRequesterCustody['retain']>[0]) =>
    machineId === input.attribution.machineId && (machineInstallationId === undefined
      || machineInstallationId === input.attribution.installationId);
  return {
    retainInitialTriggers: async (initialTriggers: readonly SessionInitialTriggerAdmissionV1[]) =>
      await retainWorkflowInitialTriggerCredentials({ ...input, initialTriggers }),
    retain: async scope => {
      if (isReceiver(scope)) await retainWorkflowRequesterCredentials({ ...input,
        scopeId: scope.scopeId, automationId: scope.automationId });
    },
    retire: async (scope, options) => {
      if (isReceiver(scope)) await retireWorkflowRequesterCredentials({ ...input,
        ...input.attribution, scopeId: scope.scopeId, signal: options?.signal });
    },
    readRunCredentials: async runId => {
      const incoming = input.credentials.heldWorkflowRun;
      if (incoming && incoming.runId !== runId) return undefined;
      const held = await readHeldWorkflowRun({ ...input.attribution, happyHomeDir: input.happyHomeDir,
        homeServerIdentityId: input.homeServerIdentityId, scopeId: runId });
      if (!held) return undefined;
      // A repeated start can carry a fresh birth for an already accepted Run.
      // Keep the admitted requester's bearer and use the accepted Run's birth.
      const { heldWorkflowRun: _incoming, ...descriptors } = Object.getOwnPropertyDescriptors(input.credentials);
      const credentials = lendStoredCredentialRecoveryHistory(input.credentials,
        Object.defineProperties({ ...input.credentials }, descriptors));
      return bindHeldWorkflowRun(credentials, { runId, birth: held.birth, requesterAccountId: input.attribution.accountId });
    },
  } satisfies CliWorkflowRequesterCustody;
}

/** Reuse the same trigger custody with the already admitted standing Session requester. */
export function createWorkflowSessionRequesterCustody(happyHomeDir: string, requester: AdmittedRequesterSessionBootstrap) {
  return createWorkflowRequesterCustody({
    happyHomeDir, credentials: requester.credentials, attribution: requester.attribution,
    homeServerIdentityId: requester.homeServerIdentityId, serverHttpBaseUrl: requester.serverHttpBaseUrl,
    machineAdmission: requester.savedSecretOperationContext.machineAdmission,
  });
}

type InitialTrigger = SessionInitialTriggerAdmissionV1['triggers'][number];
export async function retainWorkflowInitialTriggerCredentials(input: Omit<Parameters<typeof retainWorkflowRequesterCredentials>[0], 'scopeId'>
  & Readonly<{ initialTriggers: readonly (Pick<SessionInitialTriggerAdmissionV1, 'automationId' | 'enabled' | 'assignments'> & {
    triggers: readonly (Pick<InitialTrigger, 'triggerId'> & { trigger: Pick<InitialTrigger['trigger'], 'enabled'> })[];
  })[] }>): Promise<Readonly<{ cleanupOnFailure(): Promise<void> }>> {
  const rawCleanups: (() => Promise<void>)[] = [];
  const cleanupOnFailure = async () => {
    if (rawCleanups.length === 0) return;
    await custodyMutation.inLock(async () => {
      await Promise.all(rawCleanups.map((cleanup) => cleanup()));
    });
    notifyCustodyChange(input.attribution.accountId);
  };
  const targetsByScope = new Map<string, Array<Readonly<{ scopeId: string; automationId: string }>>>();
  for (const admission of input.initialTriggers) {
    if (!admission.enabled || !admission.assignments?.some(assignment => assignment.machineId === input.attribution.machineId
      && assignment.enabled !== false)) continue;
    for (const trigger of admission.triggers) {
      if (!trigger.trigger.enabled) continue;
      const bucket = targetsByScope.get(trigger.triggerId);
      if (bucket) bucket.push({ scopeId: trigger.triggerId, automationId: admission.automationId });
      else targetsByScope.set(trigger.triggerId, [{ scopeId: trigger.triggerId, automationId: admission.automationId }]);
    }
  }
  if (targetsByScope.size === 0) return { cleanupOnFailure };
  await custodyMutation.inLock(async () => {
    const settled = await Promise.allSettled([...targetsByScope.values()].map(async (bucket) => {
      const bucketCleanups: (() => Promise<void>)[] = [];
      try {
        for (const target of bucket) {
          const requester = { ...input, ...target };
          const retained = await retainWorkflowRequesterCredentialsLocked(requester, await readRetainedWorkflowRequesterBinding(requester));
          bucketCleanups.push(retained.cleanup);
        }
        return bucketCleanups;
      } catch (error) {
        rawCleanups.push(...bucketCleanups);
        throw error;
      }
    }));
    let firstError: unknown;
    let failed = false;
    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') rawCleanups.push(...outcome.value);
      else if (!failed) { failed = true; firstError = outcome.reason; }
    }
    if (failed) {
      await Promise.all(rawCleanups.map((cleanup) => cleanup()));
      rawCleanups.length = 0;
      throw firstError;
    }
  });
  if (rawCleanups.length > 0) notifyCustodyChange(input.attribution.accountId);
  return { cleanupOnFailure };
}

async function readBinding(input: ScopeBinding, automationId?: string) {
  const path = requesterSessionCredentialPath({ happyHomeDir: input.happyHomeDir, sessionId: input.scopeId,
    attribution: { serverId: input.serverId }, scope: 'workflow_trigger' });
  try {
    const stored = await readRequesterCredentialCustodyRecord(path, input.happyHomeDir);
    if (!stored || stored.v !== 1 || stored.attribution.serverId !== input.serverId || stored.attribution.machineId !== input.machineId
      || stored.attribution.installationId !== input.installationId
      || input.accountId !== undefined && stored.attribution.accountId !== input.accountId
      || input.homeServerIdentityId !== undefined && stored.homeServerIdentityId !== input.homeServerIdentityId) return null;
    if (stored.scope !== 'workflow_trigger' || stored.sessionId !== input.scopeId
      || automationId !== undefined && stored.automationId !== automationId) return null;
    return { path, stored, value: binding(input, stored.attribution) };
  } catch (error) {
    const { code, name } = error as NodeJS.ErrnoException;
    // Only the kind of failure: the text of a parse error can quote the file.
    if (code !== 'ENOENT') logger.warn('[REQUESTER CUSTODY] Workflow requester custody was not readable', { scopeId: input.scopeId, reason: code ?? name });
    return null;
  }
}

/** The key an encrypted guest's Run already has here, with their public key. */
export async function readHeldWorkflowRun(input: ScopeBinding): Promise<Readonly<{ birth: WorkflowRunBirthV1; accountXWingPublicKey: Uint8Array }> | undefined> {
  const stored = (await readBinding(input))?.stored;
  return stored?.workflowRunBirth && stored.credentials.accountXWingPublicKey !== undefined
    ? { birth: stored.workflowRunBirth, accountXWingPublicKey: decodeBase64(stored.credentials.accountXWingPublicKey) } : undefined;
}

async function markWorkflowRequesterCredentialsForRetirement(record: NonNullable<Awaited<ReturnType<typeof readBinding>>>): Promise<void> {
  const active = activeScopes.get(record.path) ?? { count: 0, retire: true };
  active.retire = true;
  activeScopes.set(record.path, active);
  await replacePrivateBearerFile({ path: record.path, contents: await encodeRequesterCustodyForDisk({ ...record.stored, retireWhenIdle: true }, record.value.happyHomeDir) });
}

export async function retireWorkflowRequesterCredentials(input: ScopeBinding): Promise<void> {
  await custodyMutation.inLock(async () => {
    input.signal?.throwIfAborted();
    const record = await readBinding(input);
    if (record) await markWorkflowRequesterCredentialsForRetirement(record);
  });
  await settleWorkflowRequesterCredentialRetirement(input);
}

/**
 * The Home said this person's sign-in may no longer be here, so their saved triggers start nothing here any more.
 * A Run that already started keeps its sign-in until it ends; this settles once none is left.
 */
export async function retireWorkflowTriggerRequesterCredentials(input: Omit<ScopeBinding, 'scopeId'> & Readonly<{ accountId: string }>): Promise<void> {
  const readScopeIds = async () => {
    const scopes = await listWorkflowRequesterCredentialScopes(input);
    if (scopes.status === 'unavailable') throw new Error(scopes.reason);
    return scopes.bindings.filter(scope => scope.attribution.accountId === input.accountId).map(scope => scope.sessionId);
  };
  let changed = false;
  let wake = () => {};
  const onChange = () => { changed = true; wake(); };
  custodyChanges.add(onChange);
  input.signal?.addEventListener('abort', onChange, { once: true });
  try {
    await Promise.all((await readScopeIds()).map(async scopeId => await retireWorkflowRequesterCredentials({ ...input, scopeId })));
    for (;;) {
      input.signal?.throwIfAborted();
      changed = false;
      if ((await readScopeIds()).length === 0) return;
      if (!changed) await new Promise<void>(resolve => { wake = resolve; });
    }
  } finally {
    custodyChanges.delete(onChange);
    input.signal?.removeEventListener('abort', onChange);
  }
}

const RunPageSchema = z.object({ runs: z.array(z.pipe(z.unknown(), z.transform(WorkflowRunSummaryV1Reader.parse))), nextCursor: z.optional(z.string()) });

/**
 * Reconnect consumes the exact saved schedule; an unknown pending admission is retained.
 * Returns the revision of a published saved check that this Machine watches for the scope's Account, and for
 * a check that starts after a deploy also its Environment.
 */
export async function reconcileWorkflowRequesterCredentialScope(input: ScopeBinding): Promise<Readonly<{
  revision: number; deploysOf?: string }> | undefined> {
  const stored = await readBinding(input);
  if (!stored) return;
  if (stored.stored.retireWhenIdle) {
    await settleWorkflowRequesterCredentialRetirement(input);
    return;
  }
  const serverHttpBaseUrl = input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const credentials = await resolveRequesterSessionCredentials({ ...stored.value, serverHttpBaseUrl,
    verifyMachineAdmissionCurrent: async () => true, signal: input.signal });
  if (!credentials) return;
  const automationId = stored.stored.automationId;
  if (automationId) {
    const automation = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => getAutomationDefinition({
      token: credentials.token, automationId, signal: input.signal,
    }));
    const trigger = automation?.triggers.find(row => row.id === input.scopeId);
    const published = automation !== null && automation !== undefined && trigger !== undefined
      && projectWorkflowRequesterScopeTargets({ ...automation,
        triggers: [{ id: trigger.id, enabled: trigger.enabled, definition: trigger }],
      }).some(scope => scope.machineId === input.machineId
        && (scope.machineInstallationId === undefined || scope.machineInstallationId === input.installationId));
    const deploysOf = trigger?.kind === 'pluginEvent' && isSuccessfulDeploymentReceiptEventV1(trigger)
      ? automation?.deploymentEnvironment?.environmentId : undefined;
    const watched = published && trigger.kind === 'pluginEvent' && (deploysOf !== undefined || isMachineHealthCheckEventSourceV1(trigger))
      && trigger.observation.kind === 'checkpointedPull' && trigger.observation.watcher?.machineId === input.machineId
      ? { revision: trigger.revision, ...(deploysOf !== undefined ? { deploysOf } : {}) } : undefined;
    // Until Home has published this exact binding, absence could mean either
    // an in-flight Save or an unresolved write. The author rolls back refusals.
    const pending = stored.stored.automationScopePending === true;
    if (pending ? !published : published) return watched;
    const retired = await custodyMutation.inLock(async () => {
      input.signal?.throwIfAborted();
      const current = await readBinding(input);
      if (!current || !sameStrictJsonValue(current.stored, stored.stored)) return false;
      if (published) {
        await replacePrivateBearerFile({
          path: current.path, contents: JSON.stringify({ ...current.stored, automationScopePending: undefined }),
        });
        return false;
      }
      await markWorkflowRequesterCredentialsForRetirement(current);
      return true;
    });
    if (retired) await settleWorkflowRequesterCredentialRetirement(input);
    return watched;
  }
  const storage = createWorkflowRunStorageClient({ token: credentials.token, serverHttpBaseUrl });
  let cursor: string | undefined;
  do {
    const page = RunPageSchema.parse(await storage.execute({ operation: 'list', request: {
      runId: input.scopeId, machineId: input.machineId, projection: 'membership' as const, ...(cursor ? { cursor } : {}),
    }, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }, { signal: input.signal }));
    if (page.runs.some(run => run.id === input.scopeId && isTerminalAutomationRunStateV3(run.state)
      && run.workflowCustodyState !== 'pending')) {
      const active = activeScopes.get(stored.path);
      if (active) delete active.machineSetupPreset;
      await retireWorkflowRequesterCredentials(input);
      return;
    }
    cursor = page.nextCursor;
  } while (cursor);
  return undefined;
}

/** Disabled or deleted triggers retire when idle. A Run admitted before retirement settles may still use that custody. */
export async function settleWorkflowRequesterCredentialRetirement(input: ScopeBinding, automationId?: string): Promise<void> {
  const stored = await readBinding(input, automationId);
  if (!stored?.stored.retireWhenIdle) return;
  const active = activeScopes.get(stored.path) ?? { count: 0, retire: true };
  activeScopes.set(stored.path, active);
  if (!active.retire || active.count) return;
  const serverHttpBaseUrl = input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const credentials = await resolveRequesterSessionCredentials({ ...stored.value, serverHttpBaseUrl,
    verifyMachineAdmissionCurrent: async () => true, signal: input.signal });
  // The shared resolver already removes the file on a definitive Home authentication refusal.
  if (!credentials) { activeScopes.delete(stored.path); notifyCustodyChange(stored.value.attribution.accountId); return; }
  const storage = createWorkflowRunStorageClient({ token: credentials.token, serverHttpBaseUrl });
  const savedAutomationId = stored.stored.automationId;
  let cursor: string | undefined;
  do {
    const page = RunPageSchema.parse(await storage.execute({ operation: 'list', request: {
      ...(savedAutomationId ? { automationId: savedAutomationId } : { runId: input.scopeId }),
      machineId: input.machineId, projection: 'membership' as const, ...(cursor ? { cursor } : {}),
    }, activeOrPendingCustody: true, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }, { signal: input.signal }));
    if (page.runs.some(run => {
      if (!savedAutomationId) return true;
      const cause = run.origin.kind === 'automation' ? run.origin.cause : undefined;
      return cause?.kind === 'manual' || cause?.triggerId === input.scopeId;
    })) return;
    cursor = page.nextCursor;
  } while (cursor);
  // A re-save clears this same scope's retirement intent, including while the
  // admitted-work inventory was in flight.
  await custodyMutation.inLock(async () => {
    if (activeScopes.get(stored.path) !== active || !active.retire || active.count) return;
    const removed = await retireRequesterSessionCredentialCustody(stored.value);
    activeScopes.delete(stored.path);
    notifyCustodyChange(stored.value.attribution.accountId);
    if (removed) await removeProtectedLocalStateAtomicScratchSiblings(stored.path);
  });
}

export async function settleWorkflowAutomationRequesterRetirement(input: AutomationScopeBinding): Promise<void> {
  const scopeIds = await listAutomationRequesterScopeIds(input);
  if (scopeIds.length === 0) return;
  if (scopeIds.length === 1) {
    await settleWorkflowRequesterCredentialRetirement({ ...input, scopeId: scopeIds[0]! }, input.automationId);
    return;
  }
  // Share one search for blocking Runs across the retiring trigger scopes.
  type RetiringEntry = Readonly<{
    scopeId: string;
    stored: NonNullable<Awaited<ReturnType<typeof readBinding>>>;
    active: { count: number; retire: boolean };
  }>;
  const retiring: RetiringEntry[] = [];
  const loadedBindings = await Promise.all(
    scopeIds.map(async (scopeId) => ({
      scopeId,
      stored: await readBinding({ ...input, scopeId }, input.automationId),
    })),
  );
  for (const { scopeId, stored } of loadedBindings) {
    if (!stored?.stored.retireWhenIdle) continue;
    const active = activeScopes.get(stored.path) ?? { count: 0, retire: true };
    activeScopes.set(stored.path, active);
    if (!active.retire || active.count) continue;
    retiring.push({ scopeId, stored, active });
  }
  if (retiring.length === 0) return;
  const serverHttpBaseUrl = input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  let credentials: StoredCredentials | null = null;
  for (const entry of retiring) {
    credentials = await resolveRequesterSessionCredentials({ ...entry.stored.value, serverHttpBaseUrl,
      verifyMachineAdmissionCurrent: async () => true, signal: input.signal });
    if (credentials) break;
    activeScopes.delete(entry.stored.path);
  }
  if (!credentials) return;
  const storage = createWorkflowRunStorageClient({ token: credentials.token, serverHttpBaseUrl });
  const retiringScopeIds = new Set(retiring.map(entry => entry.scopeId));
  const blockedScopeIds = new Set<string>();
  let blockedAll = false;
  let cursor: string | undefined;
  do {
    const page = RunPageSchema.parse(await storage.execute({ operation: 'list', request: {
      automationId: input.automationId,
      machineId: input.machineId, projection: 'membership' as const, ...(cursor ? { cursor } : {}),
    }, activeOrPendingCustody: true, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }, { signal: input.signal }));
    for (const run of page.runs) {
      const cause = run.origin.kind === 'automation' ? run.origin.cause : undefined;
      if (cause?.kind === 'manual') {
        blockedAll = true;
        break;
      }
      if (cause?.triggerId && retiringScopeIds.has(cause.triggerId)) {
        blockedScopeIds.add(cause.triggerId);
      }
    }
    if (blockedAll || blockedScopeIds.size === retiringScopeIds.size) return;
    cursor = page.nextCursor;
  } while (cursor);
  let retiredAny = false;
  await custodyMutation.inLock(async () => {
    const eligible = retiring.filter((entry) =>
      !blockedScopeIds.has(entry.scopeId)
      && activeScopes.get(entry.stored.path) === entry.active
      && entry.active.retire
      && !entry.active.count,
    );
    await Promise.all(eligible.map(async (entry) => {
      const removed = await retireRequesterSessionCredentialCustody(entry.stored.value);
      activeScopes.delete(entry.stored.path);
      retiredAny = true;
      if (removed) await removeProtectedLocalStateAtomicScratchSiblings(entry.stored.path);
    }));
  });
  if (retiredAny) notifyCustodyChange(input.accountId);
}

/** The incumbent guest Account socket lives only while this installation holds its custody. */
export function observeWorkflowRequesterCredentialCustody(input: Omit<ScopeBinding, 'scopeId'> & Readonly<{
  hostAccountId: string; onError(error: unknown): void;
  /** Every read of one Account's scopes reports its published saved checks (scope id and revision). A changed
   * deployment of an Environment that one of them follows reports them too. */
  onHealthChecks?(accountId: string, watched: ReadonlyMap<string, number>, deployments: readonly WatchedDeploymentChange[]): void;
}>): Readonly<{ dispose(): void }> {
  type Scope = Extract<Awaited<ReturnType<typeof listWorkflowRequesterCredentialScopes>>, { status: 'ready' }>['bindings'][number];
  type Observation = { token: string; dispose(): Promise<void>; updateScopes(scopes: readonly Scope[]): void };
  const observations = new Map<string, Observation>();
  let disposed = false;
  let refreshing = false;
  let refreshPending = false;
  const refresh = async () => {
    refreshPending = true;
    if (refreshing) return;
    refreshing = true;
    try {
      while (refreshPending && !disposed) {
        refreshPending = false;
        const inventory = await listWorkflowRequesterCredentialScopes(input);
        if (inventory.status !== 'ready') throw new Error(inventory.reason);
        const accounts = new Map<string, Array<(typeof inventory.bindings)[number]>>();
        for (const scope of inventory.bindings) if (scope.attribution.accountId !== input.hostAccountId) {
          const account = accounts.get(scope.attribution.accountId) ?? [];
          account.push(scope);
          accounts.set(scope.attribution.accountId, account);
        }
        const removedObservations: Observation[] = [];
        for (const [accountId, observation] of observations) if (!accounts.has(accountId)) {
          observations.delete(accountId);
          removedObservations.push(observation);
        }
        if (removedObservations.length > 0) {
          await Promise.all(removedObservations.map((observation) => observation.dispose()));
        }
        for (const [accountId, scopes] of accounts) {
          if (disposed) break;
          const previous = observations.get(accountId);
          // Reuse an already-live guest observation when its custody token is
          // unchanged, avoiding per-wake /v1/account/profile HTTP storms across
          // every unrelated guest Account.
          if (previous) {
            const bindings = await Promise.all(scopes.map((scope) => readBinding({ ...input, accountId, scopeId: scope.sessionId })));
            const matchesExistingToken = bindings.some((stored) => stored && stored.stored.credentials.token === previous.token);
            if (disposed) break;
            if (matchesExistingToken) {
              previous.updateScopes(scopes);
              continue;
            }
          }
          let credentials: StoredCredentials | null = null;
          for (const scope of scopes) {
            const stored = await readBinding({ ...input, accountId, scopeId: scope.sessionId });
            if (stored) credentials = await resolveRequesterSessionCredentials({ ...stored.value,
              serverHttpBaseUrl: input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), verifyMachineAdmissionCurrent: async () => true, signal: input.signal });
            if (credentials || disposed) break;
          }
          if (disposed) break;
          if (!credentials || previous && previous.token !== credentials.token) {
            observations.delete(accountId);
            await previous?.dispose();
          }
          if (!credentials) continue;
          const existing = observations.get(accountId);
          if (existing) { existing.updateScopes(scopes); continue; }
          let running = false;
          const cancellation = new AbortController();
          let accountScopes = new Map(scopes.map(scope => [scope.sessionId, scope]));
          const pending = new Set<string>();
          const watched = new Map<string, Readonly<{ revision: number; deploysOf?: string }>>();
          let deployments: WatchedDeploymentChange[] = [];
          let deploymentsMissed = false;
          const report = (onlyDeployments = false) => {
            const followed = new Set([...watched.values()].flatMap(scope => scope.deploysOf ?? []));
            const changed = deploymentsMissed ? [...followed].map(environmentId => ({ environmentId }))
              : deployments.filter(change => followed.has(change.environmentId));
            deployments = [];
            deploymentsMissed = false;
            if (onlyDeployments && !changed.length) return;
            input.onHealthChecks?.(accountId, new Map([...watched].map(([scopeId, scope]) => [scopeId, scope.revision])), changed);
          };
          const enqueue = (targets: Iterable<Scope>) => {
            for (const scope of targets) pending.add(scope.sessionId);
            if (!pending.size || running || cancellation.signal.aborted) return;
            running = true;
            void (async () => {
              while (pending.size && !cancellation.signal.aborted) {
                const scopeId = pending.values().next().value!;
                pending.delete(scopeId);
                if (!accountScopes.has(scopeId)) continue;
                const scope = await reconcileWorkflowRequesterCredentialScope({ ...input, accountId, scopeId, signal: cancellation.signal });
                if (scope === undefined) watched.delete(scopeId);
                else watched.set(scopeId, scope);
              }
              if (!cancellation.signal.aborted) report();
            })().catch(error => { if (!cancellation.signal.aborted) input.onError(error); }).finally(() => {
              running = false;
              if (pending.size && !cancellation.signal.aborted) enqueue([]);
            });
          };
          const invalidate = (change?: AccountChangeNotification) => {
            if (change && change.t !== 'account-change') return;
            // Missing or future hints are coarse gaps. Known typed changes
            // select only custody already associated with their producer ids.
            if (!change || !change.changeKinds || !change.entityIds
              || change.changeKinds.some(kind => !ChangeKindSchema.safeParse(kind).success)) {
              deploymentsMissed = true;
              enqueue(accountScopes.values());
              return;
            }
            const kinds = change.changeKinds;
            const ids = new Set(change.entityIds);
            enqueue([...accountScopes.values()].filter(scope => scope.automationId
              ? kinds.includes('automation') && ids.has(scope.automationId)
              : kinds.includes('account') && ids.has(`workflow-run:${scope.sessionId}`)));
            for (const entityId of kinds.includes('account') ? ids : []) {
              const changed = readDeploymentAccountChangeV1({ kind: 'account', entityId });
              if (changed?.deploymentId) deployments.push({ environmentId: changed.environmentId, deploymentId: changed.deploymentId });
            }
            // A running read reports them when it ends, with the checks it found.
            if (deployments.length && !running) report(true);
          };
          const observation = observeAccountChanges({ token: credentials.token, serverUrl: input.serverHttpBaseUrl },
            { onChange: invalidate, onError: input.onError });
          if (disposed) { await observation.dispose(); break; }
          observations.set(accountId, { token: credentials.token, dispose: async () => {
            cancellation.abort();
            input.onHealthChecks?.(accountId, new Map(), []);
            await observation.dispose();
          }, updateScopes: next => {
            const added = next.filter(scope => !accountScopes.has(scope.sessionId)
              || accountScopes.get(scope.sessionId)?.automationId !== scope.automationId);
            accountScopes = new Map(next.map(scope => [scope.sessionId, scope]));
            const ended = [...watched.keys()].filter(scopeId => !accountScopes.has(scopeId));
            for (const scopeId of ended) watched.delete(scopeId);
            if (ended.length) report();
            enqueue(added);
          } });
        }
      }
    } finally { refreshing = false; }
  };
  const changed = (changedAccountId?: string) => {
    if (changedAccountId !== undefined && changedAccountId === input.hostAccountId) return;
    void refresh().catch(input.onError);
  };
  custodyChanges.add(changed);
  changed();
  return { dispose: () => {
    disposed = true;
    custodyChanges.delete(changed);
    for (const observation of observations.values()) void observation.dispose().catch(input.onError);
    observations.clear();
  } };
}

type WorkflowRequesterCredentialBoundary = Readonly<{ serverHttpBaseUrl: string; installedCredentials?: StoredCredentials }>;

export async function acquireWorkflowRequesterCredentials(input: ScopeBinding & WorkflowRequesterCredentialBoundary, automationId?: string) {
  const stored = await readBinding(input, automationId);
  if (!stored) return null;
  const requester = await resolveRequesterSessionCredentialContext({ ...stored.value, serverHttpBaseUrl: input.serverHttpBaseUrl,
    verifyMachineAdmissionCurrent: async () => true, signal: input.signal });
  if (!requester) return null;
  let { credentials } = requester;
  let currentRole: MachineAccessRoleV1;
  // A Run claim fixes the occurrence's authority. The requester can still restrict
  // the installation from opening their retained Account custody for a new use.
  try {
    const request = bindMachineAccessActionHttpRequestV1('machines.access.grants.list', {
      serverId: input.serverId, machineId: input.machineId, includeAccessClass: true,
    });
    const response = await axios.get(
      `${input.serverHttpBaseUrl}${request.path}`,
      { headers: { Authorization: `Bearer ${credentials.token}` }, signal: input.signal, validateStatus: () => true },
    );
    input.signal?.throwIfAborted();
    if (response.status !== 200) throw createHttpStatusError(response.status, 'Machine access class unavailable');
    const access = MachineAccessGrantsListResultV1Reader.safeParse(response.data);
    if (!access.success || 'kind' in access.data || access.data.machineId !== input.machineId
      || access.data.access.effectiveAccessClass !== 'full'
      || (stored.stored.machineAdmission && access.data.custodian.accountId !== stored.stored.machineAdmission.custodianAccountId)) return null;
    currentRole = access.data.access.role;
    // A Full Machine route authorizes the Run's placement. Only the matching
    // installed credential and retained Account proof can supply own content keys.
    if (access.data.custodian.accountId === stored.value.attribution.accountId && requester.accountEncryptionMode === 'e2ee') {
      credentials = await attachOwnMachineAccountKeys({ requester: credentials,
        requesterAccountId: stored.value.attribution.accountId, evidence: { kind: 'custody' },
        installed: input.installedCredentials });
      input.signal?.throwIfAborted();
    }
  } catch (error) {
    input.signal?.throwIfAborted();
    rethrowRequesterHomeReadFailure(error);
    if (parseActionExecuteFailure(error)) throw error;
    return null;
  }
  const machineSetupPreset = activeScopes.get(stored.path)?.machineSetupPreset;
  return { credentials, attribution: stored.value.attribution, currentRole,
    ...(machineSetupPreset ? { machineSetupPreset } : {}),
    ...(stored.stored.armedWorkflow ? { armedWorkflow: { triggerId: input.scopeId, sealedStart: stored.stored.armedWorkflow } } : {}),
    ...(stored.stored.machineAdmission ? { machineAdmission: {
      actorAccountId: stored.value.attribution.accountId, ...stored.stored.machineAdmission } } : {}),
    release: holdExecutionScope(input, stored.value, stored.stored.retireWhenIdle) };
}

/** Manual Run now borrows the credential from its saved trigger set. The Run claim owns its role. */
export async function acquireWorkflowAutomationRequesterCredentials(input: AutomationScopeBinding & WorkflowRequesterCredentialBoundary) {
  for (const scopeId of await listAutomationRequesterScopeIds(input)) {
    const requester = await acquireWorkflowRequesterCredentials({ ...input, scopeId }, input.automationId);
    if (requester) return requester;
  }
  return null;
}


export type AdmittedWorkflowApprovalRequester = Readonly<{
  serverId: string;
  homeServerIdentityId: string;
  accountId: string;
  machineId: string;
  runId: string;
  requestId: string;
  /** A host-principal Run is a host Workflow requester; other principals keep their own source. */
  principal: 'host' | 'requester';
  admittedWorkflowStepStart?: ActionExecutorContext['admittedWorkflowStepStart'];
  workflowRoleReferences?: ActionExecutorContext['workflowRoleReferences'];
}>;

/** Both replay consumers use the requester from the same accepted Run. */
export function readAdmittedWorkflowApprovalRequester(
  origin: ApprovalExecutionOriginV1,
  admission: WorkflowActionAdmission,
  receivingServerProfileId: string,
): AdmittedWorkflowApprovalRequester | null {
  const { run, accepted } = admission;
  if (origin.caller.kind !== 'workflowRun' || origin.caller.runId !== run.id || !origin.accountId || !origin.machineId
    || !origin.serverIdentityId || run.ownerAccountId !== origin.accountId || run.machineId !== origin.machineId) return null;
  // The receiving daemon stores this Run under its local profile, independently of the signed Home.
  return { serverId: receivingServerProfileId, homeServerIdentityId: origin.serverIdentityId,
    accountId: run.ownerAccountId, machineId: run.machineId, runId: run.id, requestId: origin.requestId,
    principal: accepted.authorization.principal.kind === 'host' ? 'host' : 'requester' };
}

/**
 * Durable native consent reopens the original Run's private custody, never the deciding person's context.
 * Replay spends the same requester custody the live Run transport spends: the Run's Machine admission and
 * its requester bootstrap. Only a host-principal Run is a host Workflow requester.
 */
export async function acquireWorkflowApprovalRequester(input: Readonly<{
  requester: AdmittedWorkflowApprovalRequester; happyHomeDir: string; installationId: string; signal?: AbortSignal;
}> & WorkflowRequesterCredentialBoundary): Promise<Readonly<{ context: Pick<ActionExecutorContext, 'admittedHostWorkflowRequester' | 'verifyMachineAdmissionCurrent'
  | 'executionRunWorkflowRunId' | 'actionRequestId' | 'machineAdmission' | 'requesterWorkAttributionV1'
  | 'admittedWorkflowStepStart' | 'workflowRoleReferences'>
  & Readonly<{ requesterSessionBootstrap: AdmittedRequesterSessionBootstrap }>; credentials: StoredCredentials;
  release(): Promise<void> }> | null> {
  const { serverId, machineId, runId, accountId, homeServerIdentityId, requestId, principal } = input.requester;
  const retained = await acquireWorkflowRequesterCredentials({ happyHomeDir: input.happyHomeDir, serverId,
    machineId, installationId: input.installationId, scopeId: runId, accountId, homeServerIdentityId,
    serverHttpBaseUrl: input.serverHttpBaseUrl, installedCredentials: input.installedCredentials, signal: input.signal });
  if (!retained) return null;
  const releaseUnacquired = () => retained.release().catch(() => {
    logger.warnLocalFile('[ExternalAction] Replay Workflow requester release failed');
  });
  const { role, encryptionMode } = retained.machineAdmission ?? {};
  if (!retained.machineAdmission || !role || !encryptionMode) { await releaseUnacquired(); return null; }
  // Allowing an Ask is new admission, so the role Home names now counts. The Run's own steps keep the claimed one.
  const machineAdmission = { ...retained.machineAdmission, role: retained.currentRole, encryptionMode,
    machineId: retained.attribution.machineId, installationId: retained.attribution.installationId };
  // Origin currentness verified the exact admission. Replay follows its local cancellation signal.
  const verifyMachineAdmissionCurrent = async (signal?: AbortSignal) => !input.signal?.aborted && !signal?.aborted;
  const bootstrap = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials: retained.credentials,
    attribution: retained.attribution, homeServerIdentityId, machineAdmission, verifyMachineAdmissionCurrent,
    boundary: { serverId, serverHttpBaseUrl: input.serverHttpBaseUrl, happyHomeDir: input.happyHomeDir },
    ...(input.signal ? { signal: input.signal } : {}) }).catch(async error => { await releaseUnacquired(); throw error; });
  if (!bootstrap) { await releaseUnacquired(); return null; }
  // The approval ends when its Start is answered. A Run it started keeps this custody until the Run ends.
  const lent = lendRequesterSessionBootstrap(bootstrap, () => retained.release());
  return { credentials: retained.credentials, context: { executionRunWorkflowRunId: runId, actionRequestId: requestId, machineAdmission,
    requesterWorkAttributionV1: retained.attribution, requesterSessionBootstrap: lent.bootstrap,
    ...(input.requester.admittedWorkflowStepStart ? { admittedWorkflowStepStart: input.requester.admittedWorkflowStepStart } : {}),
    ...(input.requester.workflowRoleReferences ? { workflowRoleReferences: input.requester.workflowRoleReferences } : {}),
    ...(principal === 'host' ? { admittedHostWorkflowRequester: machineAdmission } : {}),
    verifyMachineAdmissionCurrent }, release: lent.release };
}

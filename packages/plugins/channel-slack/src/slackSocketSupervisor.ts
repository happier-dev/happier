import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { projectPluginEventSourceConnectionStatusV1, type PluginEventSourceConnectionStatusV1 } from '@happier-dev/plugin-sdk/events';
import {
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationProviderConnectionsSnapshotV1Schema,
  ConversationTransportFactReportResultV1Schema,
  type ConversationProviderConnectionReconciliationSnapshotV1,
  type ConversationTransportFactReportInputV1,
  classifyConversationProviderAdmissionFailureV1,
} from '@happier-dev/channels-protocol/v1';
import { materializeExactSlackCredentials, readSlackConnectionConfiguration } from './slackActions.js';
import { createSlackApi } from './slackApi.js';
import { SLACK_CREDENTIAL_PURPOSE, SLACK_PLUGIN_ID, SLACK_SOCKET_BACKGROUND_SERVICE_ID, SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID,
  SLACK_AUTOMATION_MESSAGE_EVENT_ID, SLACK_AUTOMATION_MESSAGE_SOURCE_CONTRACT_VERSION, createSlackConnectionKey } from './slackPluginConstants.js';
import { startSlackSocketWorker, type SlackSocketWorker, type SlackSocketWorkerResult } from './slackSocketWorker.js';

// Repair failed authority/fact reads at the existing CHAN-28 cadence. Settled
// workers wait for invalidation; failed attempts retain provider Retry-After.
const RECOVERY_INTERVAL_MS = 30_000;
type Snapshot = ConversationProviderConnectionReconciliationSnapshotV1;
type Fact = ConversationTransportFactReportInputV1['fact'];
type WorkerEntry = {
  snapshot: Snapshot;
  fingerprint: string;
  controller: AbortController;
  worker: SlackSocketWorker | null;
  completion: Promise<void>;
  stopIntent: 'reconcile' | 'generationRetired' | null;
  replacement: Snapshot | null;
};

function sameFact(left: Fact, right: Fact): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'providerReadiness') {
    if (right.kind !== 'providerReadiness' || left.status !== right.status) return false;
    if (left.status === 'ready') return true;
    return right.status === 'attention'
      && left.code === right.code
      && left.diagnostic === right.diagnostic;
  }
  return right.kind === left.kind && left.reason === right.reason;
}

function factKey(snapshot: Snapshot): string { return `${snapshot.connectionId}\0${snapshot.authorityEpoch}`; }
function eligible(
  snapshot: Snapshot,
  configuration: ReturnType<typeof readSlackConnectionConfiguration> = readSlackConnectionConfiguration(snapshot),
): boolean {
  if (!snapshot.enabled || snapshot.deletionState !== 'none') return false;
  return 'kind' in configuration || configuration.transport !== 'durablePush';
}
function connectionFingerprint(
  snapshot: Snapshot,
  configuration: ReturnType<typeof readSlackConnectionConfiguration> = readSlackConnectionConfiguration(snapshot),
): string {
  return JSON.stringify({ connectionId: snapshot.connectionId, providerConnectionKey: snapshot.providerConnectionKey,
    providerConfigVersion: snapshot.providerConfigVersion, credentialRef: snapshot.credentialRef,
    enabled: snapshot.enabled, deletionState: snapshot.deletionState,
    configuration: 'kind' in configuration ? configuration
      : [configuration.teamId, configuration.appId, configuration.botUserId, configuration.botId],
  });
}

/** Socket health stays with this supervisor; the SDK projects current Workflow sources. */
async function projectSourceConnectionStatus(
  snapshot: Snapshot,
  status: PluginEventSourceConnectionStatusV1,
  context: PluginInvocationContext,
  configuration: ReturnType<typeof readSlackConnectionConfiguration> = readSlackConnectionConfiguration(snapshot),
): Promise<void> {
  if ('kind' in configuration) return;
  await projectPluginEventSourceConnectionStatusV1({
    eventRef: { pluginId: SLACK_PLUGIN_ID, localId: SLACK_AUTOMATION_MESSAGE_EVENT_ID },
    sourceContractVersion: SLACK_AUTOMATION_MESSAGE_SOURCE_CONTRACT_VERSION,
    sourceInstanceIdPrefix: `${createSlackConnectionKey(configuration)}:channel:`,
    scope: { kind: 'socket' }, status,
  }, context);
}

/** Process-local socket custody only. Core Actions remain the Account authority. */
export function createSlackSocketSupervisor() {
  const workers = new Map<string, WorkerEntry>();
  const pendingFacts = new Map<string, Readonly<{ connectionId: string; facts: Fact[] }>>();
  const retryAt = new Map<string, number>();
  let wake: (connectionId?: string) => void = () => {};
  let running: Promise<void> | null = null;
  let abortRun: AbortController | null = null;
  let disposed = false;
  let recoveryAt: number | undefined;
  let updateRequired = false;

  const stopOnCollectionUpdateRequired = (error: unknown, context: PluginInvocationContext): boolean => {
    // A same-version contract conflict is as final for this generation; only
    // the update-required refusal names updating this machine as its repair.
    if (!isPluginError(error) || (error.code !== 'collection_update_required'
      && error.code !== 'plugin_collection_contract_conflict')) return false;
    if (!updateRequired) {
      updateRequired = true;
      abortRun?.abort(error);
      for (const entry of workers.values()) stopEntry(entry, 'generationRetired');
      wake();
      context.services.logger.warn('[Channels] Account Collection requires an update', {
        code: error.code, retryable: false,
        ...(error.code === 'collection_update_required' ? { recovery: 'updateHappierOnThisMachine' } : {}),
      });
    }
    return true;
  };

  const retryReconciliation = (): void => {
    recoveryAt = Date.now() + RECOVERY_INTERVAL_MS;
  };

  const addFact = (snapshot: Snapshot, fact: Fact): void => {
    const key = factKey(snapshot);
    const existing = pendingFacts.get(key);
    if (existing) {
      if (!existing.facts.some(value => sameFact(value, fact))) {
        existing.facts.push(fact);
      }
    } else {
      pendingFacts.set(key, { connectionId: snapshot.connectionId, facts: [fact] });
    }
    wake();
  };
  const stopEntry = (entry: WorkerEntry, intent: NonNullable<WorkerEntry['stopIntent']>): void => {
    if (entry.stopIntent === null) entry.stopIntent = intent;
    entry.controller.abort();
    entry.worker?.stop();
  };
  const stopAll = async (intent: NonNullable<WorkerEntry['stopIntent']>): Promise<void> => {
    const entries = [...workers.values()];
    for (const entry of entries) stopEntry(entry, intent);
    await Promise.allSettled(entries.map(entry => entry.completion));
  };
  const recordResult = (entry: WorkerEntry, result: SlackSocketWorkerResult): void => {
    if (result.kind === 'stopped' && entry.stopIntent === null) {
      // A routine Socket Mode refresh or a changed account is ready for immediate reconciliation.
      retryAt.set(entry.snapshot.connectionId, Date.now());
    }
    if (result.kind === 'historyGap') addFact(entry.snapshot, result);
    if (result.kind === 'notReady') {
      if (result.transportFact) addFact(entry.snapshot, result.transportFact);
      const failure = result.failure;
      const code = failure.reason === 'credentialInvalid' ? 'providerCredentialInvalid'
        : failure.reason === 'permissionMissing' ? 'providerPermissionMissing'
          : failure.reason === 'invalidConfiguration' ? 'providerConfigurationInvalid' : null;
      if (code !== null) addFact(entry.snapshot, { kind: 'providerReadiness', status: 'attention', code,
        ...(failure.diagnostic === undefined ? {} : { diagnostic: failure.diagnostic }) });
      retryAt.set(entry.snapshot.connectionId, Date.now() + (failure.retryAfterMs ?? RECOVERY_INTERVAL_MS));
    }
    if (result.kind === 'stopped' && result.unprovenContinuity) {
      if (entry.stopIntent === 'reconcile' && entry.replacement) addFact(entry.replacement, { kind: 'historyGap', reason: 'providerHistoryUnavailable' });
      if (entry.stopIntent === 'generationRetired') {
        addFact(entry.snapshot, { kind: 'historyGap', reason: 'applicationAdmissionLost' });
      }
    }
  };

  const runWorkerAttempt = async (snapshot: Snapshot, context: PluginInvocationContext): Promise<void> => {
    const caller = context.caller;
    if (caller?.kind !== 'plugin' || caller.pluginId !== SLACK_PLUGIN_ID || caller.originSurface !== 'background'
      || caller.contribution.id !== SLACK_SOCKET_BACKGROUND_SERVICE_ID
      || caller.contribution.qualifiedId !== `${SLACK_PLUGIN_ID}/backgroundServices/${SLACK_SOCKET_BACKGROUND_SERVICE_ID}`) {
      throw new Error('Slack socket worker attempts require the current background supervisor.');
    }
    const entry = workers.get(snapshot.connectionId);
    const configuration = readSlackConnectionConfiguration(snapshot);
    if (!entry || entry.fingerprint !== connectionFingerprint(snapshot, configuration) || entry.controller.signal.aborted || context.signal.aborted) return;
    let result: SlackSocketWorkerResult = { kind: 'stopped' };
    try {
      if ('kind' in configuration) { result = { kind: 'notReady', failure: configuration }; return; }
      if (!snapshot.credentialRef) { result = { kind: 'notReady', failure: { kind: 'notReady', reason: 'credentialInvalid' } }; return; }
      const credentials = await materializeExactSlackCredentials(context, snapshot.credentialRef, true);
      if ('kind' in credentials) { result = { kind: 'notReady', failure: credentials }; return; }
      const api = createSlackApi({ credentials, http: context.services.http });
      const identity = await api.getIdentity({ signal: context.signal });
      if ('kind' in identity) { result = { kind: 'notReady', failure: identity }; return; }
      if (identity.teamId !== configuration.teamId || identity.appId !== configuration.appId
        || identity.botUserId !== configuration.botUserId || identity.botId !== configuration.botId) {
        result = { kind: 'notReady', failure: { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: 'The Slack credential no longer matches this connection.' } };
        return;
      }
      if (context.signal.aborted || entry.controller.signal.aborted) return;
      entry.worker = startSlackSocketWorker({
        connection: { connectionId: snapshot.connectionId, get authorityEpoch() { return entry.snapshot.authorityEpoch; }, identity }, api,
        webSockets: context.services.http, signal: context.signal,
        async admitObservation(value, options) {
          try {
            await context.services.actions.execute({ pluginId: 'happier.channels', localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest }, value, options);
          } catch (error) { stopOnCollectionUpdateRequired(error, context); throw error; }
        },
        reportConnectionStatus() {
          if (workers.get(snapshot.connectionId) === entry && !context.signal.aborted && !entry.controller.signal.aborted) {
            retryAt.delete(snapshot.connectionId);
            addFact(entry.snapshot, { kind: 'providerReadiness', status: 'ready' });
          }
        },
      });
      // A socket has no natural end, so it closes when this connection's account is removed or replaced.
      const account = context.services.connectedAccounts.watch(SLACK_CREDENTIAL_PURPOSE, event => {
        if (event.authorityChanged) entry.worker?.stop();
      });
      try { result = await entry.worker.result; } finally { account.dispose(); }
    } catch (error) {
      if (!stopOnCollectionUpdateRequired(error, context) && !context.signal.aborted && !entry.controller.signal.aborted) result = { kind: 'notReady', failure: {
        kind: 'notReady', reason: 'network', diagnostic: 'Slack Socket Mode could not be initialized.' } };
    } finally {
      recordResult(entry, result);
      if (result.kind === 'notReady' && workers.get(snapshot.connectionId) === entry
        && !entry.controller.signal.aborted && !context.signal.aborted) {
        await projectSourceConnectionStatus(snapshot, 'reconnecting', context, configuration);
      }
    }
  };

  const publishFacts = async (
    snapshot: Snapshot,
    context: BackgroundServiceContext,
    configuration: ReturnType<typeof readSlackConnectionConfiguration> = readSlackConnectionConfiguration(snapshot),
  ): Promise<boolean> => {
    if (updateRequired || context.signal.aborted) return false;
    const key = factKey(snapshot);
    const pendingEntry = pendingFacts.get(key);
    if (!pendingEntry || pendingEntry.facts.length === 0) return true;
    const facts = [...pendingEntry.facts];
    const reported = new Set<Fact>();
    const statusesToProject: PluginEventSourceConnectionStatusV1[] = [];
    const retainUnreported = (): void => {
      if (reported.size === 0) return;
      const latest = pendingFacts.get(key);
      if (!latest) return;
      const remaining = latest.facts.filter(fact => !reported.has(fact));
      if (remaining.length) pendingFacts.set(key, { connectionId: latest.connectionId, facts: remaining });
      else pendingFacts.delete(key);
    };
    for (const fact of facts) {
      if (updateRequired || context.signal.aborted) { retainUnreported(); return false; }
      try {
        const result = ConversationTransportFactReportResultV1Schema.parse(await context.services.actions.execute({
          pluginId: 'happier.channels', localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.transportFactReport,
        }, { connectionId: snapshot.connectionId, authorityEpoch: snapshot.authorityEpoch, fact }, { signal: context.signal }));
        if (result.kind === 'staleAuthority') { pendingFacts.delete(key); return false; }
        reported.add(fact);
        if (fact.kind === 'historyGap' && !statusesToProject.includes('historyGap')) statusesToProject.push('historyGap');
        else if (fact.kind === 'providerReadiness' && fact.status === 'ready' && !statusesToProject.includes('ready')) statusesToProject.push('ready');
      } catch (error) { retainUnreported(); if (!stopOnCollectionUpdateRequired(error, context)) retryReconciliation(); return false; }
    }
    for (const status of statusesToProject) {
      if (updateRequired || context.signal.aborted) { retainUnreported(); return false; }
      try {
        await projectSourceConnectionStatus(snapshot, status, context, configuration);
      } catch (error) { retainUnreported(); if (!stopOnCollectionUpdateRequired(error, context)) retryReconciliation(); return false; }
    }
    // Preserve any newer fact queued while publication was in flight.
    retainUnreported();
    return true;
  };

  const reconcile = async (context: BackgroundServiceContext, connectionId?: string): Promise<void> => {
    if (updateRequired || context.signal.aborted) return;
    if (connectionId === undefined) recoveryAt = undefined;
    let listed: ReturnType<typeof ConversationProviderConnectionsSnapshotV1Schema.parse>;
    try {
      listed = ConversationProviderConnectionsSnapshotV1Schema.parse(await context.services.actions.execute({
        pluginId: 'happier.channels', localId: connectionId === undefined
          ? CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionsList : CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead,
      }, connectionId === undefined ? {} : { connectionId }, { signal: context.signal }));
    } catch (error) {
      if (stopOnCollectionUpdateRequired(error, context)) return;
      retryReconciliation(); return;
    }
    const current = new Set<string>();
    const retainedFactKeys = new Set<string>();
    const readyForFacts: Array<Readonly<{
      snapshot: Snapshot;
      configuration: ReturnType<typeof readSlackConnectionConfiguration>;
      fingerprint: string;
    }>> = [];
    // The caller-scoped list is the authoritative census. Each snapshot already
    // includes current authority and demand; the next push reconciles changes.
    for (const snapshot of Object.values(listed)) {
      current.add(snapshot.connectionId);
      retainedFactKeys.add(factKey(snapshot));
      const configuration = readSlackConnectionConfiguration(snapshot);
      const fingerprint = connectionFingerprint(snapshot, configuration);
      const entry = workers.get(snapshot.connectionId);
      if (entry && entry.fingerprint !== fingerprint) {
        entry.replacement = snapshot;
        stopEntry(entry, 'reconcile');
        // Only this connection waits for its predecessor. Other connections
        // keep reconciling while cancellation settles at the host boundary.
        continue;
      }
      if (entry) entry.snapshot = snapshot;
      readyForFacts.push({ snapshot, configuration, fingerprint });
    }
    const factResults = await Promise.all(readyForFacts.map(({ snapshot, configuration }) => (
      publishFacts(snapshot, context, configuration)
    )));
    for (let index = 0; index < readyForFacts.length; index += 1) {
      const { snapshot, configuration, fingerprint } = readyForFacts[index]!;
      const factsReady = factResults[index]!;
      if (!eligible(snapshot, configuration) || !factsReady) {
        const active = workers.get(snapshot.connectionId);
        if (active) stopEntry(active, 'reconcile');
        continue;
      }
      if (workers.has(snapshot.connectionId) || (retryAt.get(snapshot.connectionId) ?? 0) > Date.now()) continue;
      retryAt.delete(snapshot.connectionId);
      const controller = new AbortController();
      const next: WorkerEntry = { snapshot, fingerprint, controller, worker: null, completion: Promise.resolve(), stopIntent: null, replacement: null };
      workers.set(snapshot.connectionId, next);
      next.completion = (async () => {
        try {
          await context.services.actions.execute({ pluginId: SLACK_PLUGIN_ID, localId: SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID }, snapshot, { signal: controller.signal });
        } catch (error) {
          if (!controller.signal.aborted) recordResult(next, { kind: 'notReady', failure: classifyConversationProviderAdmissionFailureV1(error) });
        } finally {
          if (workers.get(snapshot.connectionId) === next) workers.delete(snapshot.connectionId);
          if (!controller.signal.aborted && !retryAt.has(snapshot.connectionId)) retryAt.set(snapshot.connectionId, Date.now() + RECOVERY_INTERVAL_MS);
          wake();
        }
      })();
    }
    for (const [id, entry] of workers) {
      if ((connectionId === undefined || connectionId === id) && !current.has(id)) stopEntry(entry, 'reconcile');
    }
    for (const [key, record] of pendingFacts) {
      if (retainedFactKeys.has(key)) continue;
      if (connectionId === undefined || connectionId === record.connectionId) pendingFacts.delete(key);
    }
    for (const id of retryAt.keys()) {
      if ((connectionId === undefined || connectionId === id) && !current.has(id)) retryAt.delete(id);
    }
  };

  const run = async (context: BackgroundServiceContext): Promise<void> => {
    if (disposed || running) throw new Error('Slack socket supervisor is unavailable.');
    if (updateRequired) return;
    const controller = new AbortController();
    abortRun = controller;
    let discoverAll = true;
    const changedConnections = new Set<string>();
    const invalidated = () => discoverAll || changedConnections.size > 0;
    let resume: (() => void) | undefined;
    wake = connectionId => {
      if (connectionId === undefined) discoverAll = true;
      else changedConnections.add(connectionId);
      resume?.();
    };
    const abort = () => { controller.abort(); wake(); };
    context.signal.addEventListener('abort', abort, { once: true });
    if (context.signal.aborted) abort();
    const credentials = context.services.connectedAccounts.watch(SLACK_CREDENTIAL_PURPOSE, event => {
      if (!event.authorityChanged) return;
      retryAt.clear();
      wake();
    });
    running = (async () => {
      try {
        while (!controller.signal.aborted) {
          const selected = discoverAll || changedConnections.size === 0 ? [undefined] : [...changedConnections];
          discoverAll = false;
          changedConnections.clear();
          const current = { ...context, signal: controller.signal };
          if (selected.length === 1) await reconcile(current, selected[0]);
          else await Promise.all(selected.map((connectionId) => reconcile(current, connectionId)));
          if (controller.signal.aborted) break;
          const now = Date.now();
          let deadline = recoveryAt;
          for (const [connectionId, at] of retryAt) {
            if (at > now) {
              if (deadline === undefined || at < deadline) deadline = at;
            } else if (!workers.has(connectionId)) {
              // A targeted refresh can outlast another connection's retry.
              retryAt.delete(connectionId);
              changedConnections.add(connectionId);
            }
          }
          if (invalidated()) continue;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await new Promise<void>(resolve => {
              resume = resolve;
              if (deadline !== undefined) timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
              if (invalidated() || controller.signal.aborted) resolve();
            });
          } finally { clearTimeout(timer); resume = undefined; }
        }
      } finally {
        await credentials.dispose();
        context.signal.removeEventListener('abort', abort);
        await stopAll('generationRetired');
        wake = () => {};
        abortRun = null;
      }
    })();
    try { await running; } finally { running = null; }
  };

  return {
    run,
    invalidateConnections(connectionId?: string): void { wake(connectionId); },
    runWorkerAttempt,
    async dispose(): Promise<void> {
      disposed = true;
      abortRun?.abort();
      wake();
      await stopAll('generationRetired');
    },
  };
}

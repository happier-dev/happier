import { admitNativeActionCompletion, type NativeActionCompletionHost } from './automationActionCompletion';
import { randomBytes as nodeRandomBytes } from 'node:crypto';

import axios from '@/api/client/credentialAxios';

import { AutomationEventActionHttpPathsV1, AutomationEventActionHttpRequestSchemasV1, AutomationEventAdmitHttpRequestV1Schema } from '@happier-dev/protocol/automations/event';
import { AUTOMATION_EVENT_ACTION_IDS_V1, AutomationEventActionOutputSchemasV1, AutomationEventAdmitHttpResultV1Schema, AutomationEventAdmitInputV1Schema, AutomationEventAdmitResultV1Schema, AutomationEventSourceStatusReportV1Schema, AutomationEventSourcesListInputV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { PluginMachineMaterializationRefV1Schema } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { AutomationEventAdmitInputV1, AutomationEventSourceDefinitionV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import type { ActionExecutorDeps, AutomationEventActionHttpCallerV1, AutomationEventActionHttpRequestByIdV1, AutomationEventAdmitHttpRequestV1, AutomationEventAdmitItemResultV1, AutomationEventAdmitResultV1, AutomationEventActionIdV1, AutomationEventSourceStatusReportV1, AutomationEventSourcesListInputV1, AutomationEventSourcesListTransportV1, PluginMachineMaterializationRefV1, PluginWebhookInvocationReferenceV1 } from '@happier-dev/protocol';

import { fetchChangesAccountId } from '@/api/changes';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration } from '@/configuration';
import { canUseLocalRuntimeAccount, carriesNonLocalRequesterAuthority, readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import {
  createPluginActionCallerCurrentnessCheck,
  type RevalidatePluginActionCallerMaterialization,
  type RevalidatePluginActionCallerOccurrence,
} from '@/plugins/runtime/invocation/services/actionCaller';
import {
  admissionKey as automationEventAdmissionSelectorKey,
  type AutomationEventAdoptedDefinitionSetV1,
} from '@/plugins/runtime/automations/automationEventAdoptedDefinitionSet';
import { isRetryableAccountEncryptionCurrentnessError } from '@/api/client/accountEncryptionCurrentness';
import type { StoredCredentials } from '@/persistence';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';

import { resolveRequesterPluginEventPublication } from './requesterAutomationEventPublication';
import {
  invalidateCurrentPluginWebhookAutomationAdmissionResultV1,
  readCurrentPluginWebhookInvocationReferenceV1,
  readCurrentPluginWebhookInvocationSignalV1,
  recordCurrentPluginWebhookAutomationAdmissionResultV1,
} from '../webhooks/pluginWebhookInvocationReference';

const automationEventAdmitHttpAnswer = answerReader(AutomationEventAdmitHttpResultV1Schema);
const automationEventSourceStatusAnswer = answerReader(AutomationEventActionOutputSchemasV1['automation.event.source.status.report']);

type AutomationEventActionArgs = Parameters<NonNullable<ActionExecutorDeps['automationEventAction']>>[0];
type ExecuteAutomationEventAction = (args: Omit<AutomationEventActionArgs, 'input'> & { input: unknown }) => Promise<unknown>;

const INSTALLED_AUTOMATION_EVENT_ACTION_PRODUCERS_V1: ReadonlySet<AutomationEventActionIdV1> = new Set(AUTOMATION_EVENT_ACTION_IDS_V1);

/**
 * Resolves the one generation-local adopted set that owns Event definitions
 * for an exact host-stamped caller. The resolver holds no definitions itself.
 */
export type ResolveAutomationEventAdoptedDefinitionSetV1 = (
  caller: PluginMachineMaterializationRefV1,
  occurrenceId: string,
  transport: AutomationEventSourcesListTransportV1,
) => AutomationEventAdoptedDefinitionSetV1 | null;

export type AutomationEventActionTransport = Readonly<{
  execute<TActionId extends AutomationEventActionIdV1>(
    actionId: TActionId,
    request: AutomationEventActionHttpRequestByIdV1[TActionId],
    signal?: AbortSignal,
  ): Promise<unknown>;
}>;

export type CommittedAutomationEventObservationV1 = Readonly<{
  /** Whether the committed occurrence created or rejoined an executable Run. */
  admitted: boolean;
  caller: PluginMachineMaterializationRefV1;
  /** Original host-stamped caller for subsequent independently admitted Actions. */
  actionCaller: Parameters<ExecuteAutomationEventAction>[0]['caller'];
  definition: AutomationEventSourceDefinitionV1;
  observation: AutomationEventAdmitInputV1;
  signal: AbortSignal;
  /** Another person's admitted Action: its projections belong to that person, not to the installed Account. */
  requesterContext?: RpcActionExecutorContext;
  /** The admitted local observer's context for native subject reads after commit. */
  localObserverContext?: RpcActionExecutorContext;
}>;

type StatusPublication = {
  acknowledged: string | null;
  active: number;
  latest: Readonly<{ signature: string | null; result: Promise<unknown> }> | null;
};

function failure(
  errorCode: string,
  error: string = errorCode,
): Readonly<{ ok: false; errorCode: string; error: string }> {
  return { ok: false, errorCode, error };
}

function readCurrentCatalogStatus(input: AutomationEventSourceStatusReportV1): Readonly<{
  revision: string;
  transport: AutomationEventSourcesListTransportV1;
}> | null {
  if (
    input.kind !== 'catalogReconciliation'
    || input.state !== 'current'
    || input.adoptedRevision !== input.observedRevision
  ) return null;
  return {
    revision: input.observedRevision,
    // The catalog scope kinds are exactly the source-list transports.
    transport: { kind: input.scope.kind },
  };
}

function isSameAutomationEventAdmissionCaller(
  left: AutomationEventActionHttpCallerV1,
  right: AutomationEventActionHttpCallerV1,
): boolean {
  return left.pluginId === right.pluginId
    && left.contributionLocalId === right.contributionLocalId
    && left.occurrenceId === right.occurrenceId
    && left.materialization.pluginId === right.materialization.pluginId
    && left.materialization.machineId === right.materialization.machineId
    && left.materialization.materializationId === right.materialization.materializationId;
}

function readAdmissionRequestSelectors(
  request: AutomationEventAdmitHttpRequestV1,
): ReadonlyArray<Readonly<{
  automationId: string;
  triggerId: string;
  triggerRevision: number;
  sourceSelectorId: string;
}>> {
  return 'input' in request
    ? request.input.definitions
    : request.hostEvidence.definitions.map((definition) => ({
      automationId: definition.automationId,
      triggerId: definition.triggerId,
      triggerRevision: definition.triggerRevision,
      sourceSelectorId: definition.sourceSelectorId,
    }));
}

function isSameAdmissionSelector(
  left: Readonly<{ automationId: string; triggerId: string; triggerRevision: number; sourceSelectorId: string }>,
  right: Readonly<{ automationId: string; triggerId: string; triggerRevision: number; sourceSelectorId: string }>,
): boolean {
  return left.automationId === right.automationId
    && left.triggerId === right.triggerId
    && left.triggerRevision === right.triggerRevision
    && left.sourceSelectorId === right.sourceSelectorId;
}

function statusReportCallerKey(caller: AutomationEventActionHttpCallerV1): string {
  return createCanonicalJsonSigningInput({
    ...(caller.requesterOperation ? { requesterOperation: caller.requesterOperation } : {}),
    pluginId: caller.pluginId,
    materialization: caller.materialization,
    occurrenceId: caller.occurrenceId,
    sourceCustody: caller.sourceCustody,
  });
}

async function awaitWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await promise;
  signal.throwIfAborted();
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('Aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function createDefaultTransport(credentials: Pick<StoredCredentials, 'token'>): AutomationEventActionTransport {
  return Object.freeze({
    async execute(actionId, request, signal) {
      const path = AutomationEventActionHttpPathsV1[actionId];
      // E2 owns the strict HTTP request boundary. Sign and post the exact
      // normalized object it was given; transports never reconstruct a body
      // from raw Event semantics.
      const body = AutomationEventActionHttpRequestSchemasV1[actionId].parse(request);
      const publisherHeader = await createDefaultPluginInstallationPublisherHeader({
        method: 'POST',
        path,
        body,
      });
      if (!publisherHeader) {
        return failure('automation_event_publisher_proof_unavailable');
      }
      signal?.throwIfAborted();
      const response = await axios.post(`${resolveServerHttpBaseUrl()}${path}`, body, {
        headers: {
          ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
          Authorization: `Bearer ${credentials.token}`,
          [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherHeader,
        },
        timeout: configuration.sessionControlHttpTimeoutMs,
        validateStatus: (status) => status >= 200 && status < 300,
        ...(signal ? { signal } : {}),
      });
      // Admission alone has a private server continuation that E2 consumes
      // before projecting the public Action result back to the plugin.
      if (actionId === 'automation.event.admit') return automationEventAdmitHttpAnswer.parse(response.data);
      if (actionId === 'automation.event.source.status.report') return automationEventSourceStatusAnswer.parse(response.data);
      return AutomationEventActionOutputSchemasV1[actionId].parse(response.data);
    },
  });
}

/**
 * CLI binding for plugin-authored Automation Event Actions. Account, Machine,
 * and installation identity are supplied by authenticated transport; the
 * plugin can neither choose nor override those host-owned facts in Action input.
 */
export function createAutomationEventActionExecutor(params: Readonly<{
  credentials: StoredCredentials;
  /** Physical installation bearer carries the existing requester admission. */
  publisherCredentials?: Pick<StoredCredentials, 'token'>;
  requesterOperation?: AutomationEventActionHttpCallerV1['requesterOperation'];
  requesterSession?: RpcActionExecutorContext['requesterSessionBootstrap'];
  transport?: AutomationEventActionTransport;
  revalidateCallerMaterialization?: RevalidatePluginActionCallerMaterialization;
  /** Rechecks the exact host-stamped admitted bytes; it never substitutes one. */
  revalidateCallerOccurrence?: RevalidatePluginActionCallerOccurrence;
  resolveAccountId?: (signal?: AbortSignal) => Promise<string>;
  resolveAdoptedDefinitionSet?: ResolveAutomationEventAdoptedDefinitionSetV1;
  /** Commits source-owned projections before the runner may advance its checkpoint. */
  onCommittedObservation?(input: CommittedAutomationEventObservationV1): Promise<void>;
  nativeCompletion?: NativeActionCompletionHost;
  randomBytes?: (length: number) => Uint8Array;
}>): ExecuteAutomationEventAction {
  const transport = params.transport ?? createDefaultTransport(params.publisherCredentials ?? params.credentials);
  const revalidateCallerMaterialization = params.revalidateCallerMaterialization;
  const revalidateCallerOccurrence = params.revalidateCallerOccurrence;
  const resolveAccountId = params.resolveAccountId
    ?? (async (signal?: AbortSignal) => await fetchChangesAccountId({
      token: params.credentials.token,
      ...(signal ? { signal } : {}),
    }));
  const randomBytes = params.randomBytes ?? nodeRandomBytes;
  const statusPublications = new Map<string, StatusPublication>();

  return async (args) => {
    const admissionFailure = (errorCode: string, error?: string) => {
      if (args.actionId === 'automation.event.admit') {
        invalidateCurrentPluginWebhookAutomationAdmissionResultV1();
      }
      return failure(errorCode, error);
    };
    if (!INSTALLED_AUTOMATION_EVENT_ACTION_PRODUCERS_V1.has(args.actionId)) {
      return failure('unsupported_action', `unsupported_action:${args.actionId}`);
    }
    if (args.caller.kind !== 'plugin') {
      return admissionFailure('automation_event_caller_materialization_unavailable');
    }
    const materialization = PluginMachineMaterializationRefV1Schema.safeParse(
      args.caller.materialization,
    );
    if (!materialization.success || materialization.data.pluginId !== args.caller.pluginId) {
      return admissionFailure('automation_event_caller_materialization_unavailable');
    }
    if (!revalidateCallerMaterialization) {
      return admissionFailure('automation_event_caller_materialization_unavailable');
    }
    const occurrenceId = args.caller.occurrenceId;
    const sourceCustody = args.caller.sourceCustody;
    if (occurrenceId === undefined || sourceCustody === undefined) {
      return admissionFailure('automation_event_caller_occurrence_unavailable');
    }
    if (!revalidateCallerOccurrence) {
      return admissionFailure('automation_event_caller_occurrence_unavailable');
    }
    const revalidateCaller = createPluginActionCallerCurrentnessCheck({
      caller: {
        pluginId: args.caller.pluginId,
        occurrenceId,
        materialization: materialization.data,
      },
      revalidateMaterialization: revalidateCallerMaterialization,
      ...(revalidateCallerOccurrence
        ? { revalidateOccurrence: revalidateCallerOccurrence }
        : {}),
    });
    const initialCallerCurrentness = await revalidateCaller();
    if (initialCallerCurrentness.kind === 'materializationUnavailable') {
      return admissionFailure('automation_event_caller_materialization_unavailable');
    }
    if (initialCallerCurrentness.kind === 'occurrenceUnavailable') {
      return admissionFailure('automation_event_caller_occurrence_unavailable');
    }
    const webhookInvocationSignal = args.actionId === 'automation.event.admit'
      ? readCurrentPluginWebhookInvocationSignalV1()
      : null;
    const webhookInvocationReference = args.actionId === 'automation.event.admit'
      ? readCurrentPluginWebhookInvocationReferenceV1()
      : null;
    if (webhookInvocationSignal !== null && webhookInvocationReference === null) {
      return admissionFailure('automation_event_host_evidence_unavailable');
    }
    const signal = args.signal && webhookInvocationSignal
      ? AbortSignal.any([args.signal, webhookInvocationSignal])
      : args.signal ?? webhookInvocationSignal ?? new AbortController().signal;
    const context: RpcActionExecutorContext | undefined = args.context;
    const caller: AutomationEventActionHttpCallerV1 = {
      ...(params.requesterOperation ? { requesterOperation: params.requesterOperation } : {}),
      pluginId: args.caller.pluginId,
      ...(args.caller.contributionLocalId ? { contributionLocalId: args.caller.contributionLocalId } : {}),
      occurrenceId,
      sourceCustody,
      materialization: materialization.data,
    };
    const admittedAccountId = readAdmittedActionRequesterAccountId(context);
    const requester = params.requesterSession;
    const selectedRequester = requester && requester === context?.requesterSessionBootstrap ? requester : undefined;
    let delegatedPublisher: Awaited<ReturnType<typeof resolveRequesterPluginEventPublication>> = null;
    let accountRead: Promise<string> | undefined;
    const readLocalAccountId = () => accountRead ??= selectedRequester
      ? selectedRequester.isCurrent(signal).then(current => {
        if (!current) throw new Error('requester_account_context_unavailable');
        return selectedRequester.attribution.accountId;
      })
      : resolveAccountId(signal);
    if (context && !params.requesterOperation && (admittedAccountId !== undefined || carriesNonLocalRequesterAuthority(context))) {
      try {
        const accountId = await readLocalAccountId();
        const authorized = selectedRequester
          ? admittedAccountId === accountId
          : await canUseLocalRuntimeAccount({ ...context, signal }, accountId);
        signal.throwIfAborted();
        if (!authorized) {
          delegatedPublisher = await resolveRequesterPluginEventPublication({
            context, caller, publisherCredentials: params.publisherCredentials ?? params.credentials,
            revalidateCallerMaterialization: async reference => revalidateCallerMaterialization(reference),
            revalidateCallerOccurrence: async reference => revalidateCallerOccurrence(reference),
            signal,
          });
          if (!delegatedPublisher) return admissionFailure('automation_event_requester_unavailable');
        }
      } catch {
        signal.throwIfAborted();
        return admissionFailure('automation_event_requester_unavailable');
      }
    }
    const readAccountId = () => delegatedPublisher ? Promise.resolve(delegatedPublisher.accountId) : readLocalAccountId();
    const delegatedDefinitionSet = delegatedPublisher?.definitionSet;
    const resolveAdoptedDefinitionSet: ResolveAutomationEventAdoptedDefinitionSetV1 | undefined = delegatedDefinitionSet
      ? (_caller, _occurrence, transport) => transport.kind === 'checkpointedPull' ? delegatedDefinitionSet : null
      : params.resolveAdoptedDefinitionSet;
    const publicationCaller = delegatedPublisher
      ? { ...caller, requesterOperation: delegatedPublisher.requesterOperation }
      : caller;
    const parsedStatusInput = args.actionId === 'automation.event.source.status.report'
      ? AutomationEventSourceStatusReportV1Schema.safeParse(args.input)
      : null;
    const currentCatalogStatus = parsedStatusInput?.success
      ? readCurrentCatalogStatus(parsedStatusInput.data)
      : null;
    let sourceListInput: AutomationEventSourcesListInputV1 | null = null;
    let sourceListWebhookInvocationReference: PluginWebhookInvocationReferenceV1 | null = null;
    if (args.actionId === 'automation.event.sources.list') {
      const parsed = AutomationEventSourcesListInputV1Schema.safeParse(args.input);
      if (!parsed.success) return failure('automation_event_adopted_definitions_unavailable');
      sourceListInput = parsed.data;
      if (sourceListInput.transport.kind === 'durablePush') {
        sourceListWebhookInvocationReference = readCurrentPluginWebhookInvocationReferenceV1();
        // Background monitoring uses the endpoint's existing exact target.
        // A delivery invocation still carries its private claim and may never
        // fall back to background disclosure after that claim becomes stale.
        if (readCurrentPluginWebhookInvocationSignalV1() !== null
          && sourceListWebhookInvocationReference === null) {
          return failure('automation_event_adopted_definitions_unavailable');
        }
      }
    }
    const adoptedTransport = args.actionId === 'automation.event.sources.list'
      ? sourceListInput?.transport ?? null
      : args.actionId === 'automation.event.admit'
        ? (webhookInvocationReference
          ? { kind: 'durablePush' as const }
          // Watcher-scope admits (checkpointed pull and session socket) carry
          // no caller-selectable transport; the owning adopted set is resolved
          // by deterministic selector membership in the admit branch below.
          : null)
        : currentCatalogStatus?.transport ?? null;
    let adoptedDefinitionSet: AutomationEventAdoptedDefinitionSetV1 | null = null;
    if (adoptedTransport !== null) {
      try {
        adoptedDefinitionSet = resolveAdoptedDefinitionSet?.(
          materialization.data,
          occurrenceId,
          adoptedTransport,
        ) ?? null;
      } catch {
        adoptedDefinitionSet = null;
      }
      if (!adoptedDefinitionSet) {
        return admissionFailure('automation_event_adopted_definitions_unavailable');
      }
    }

    if (currentCatalogStatus !== null) {
      let projection: ReturnType<AutomationEventAdoptedDefinitionSetV1['readPublicProjection']>;
      try {
        projection = adoptedDefinitionSet?.readPublicProjection({ definitions: [] }) ?? { kind: 'initializing' };
      } catch {
        return failure('automation_event_adopted_definitions_unavailable');
      }
      if (
        projection.kind !== 'available'
        || projection.revision !== currentCatalogStatus.revision
      ) return failure('automation_event_adopted_definitions_unavailable');
    }

    if (args.actionId === 'automation.event.sources.list') {
      if (!adoptedDefinitionSet || !sourceListInput) {
        return failure('automation_event_adopted_definitions_unavailable');
      }
      let accountId: string;
      try {
        accountId = await readAccountId();
      } catch {
        return failure('automation_event_adopted_definitions_unavailable');
      }
      let result;
      try {
        result = await adoptedDefinitionSet.listPublicProjection({
          accountId,
          input: sourceListInput,
          ...(sourceListWebhookInvocationReference === null
            ? {}
            : { webhookInvocationReference: sourceListWebhookInvocationReference }),
          signal,
        });
      } catch {
        return failure('automation_event_adopted_definitions_unavailable');
      }
      if (result.kind === 'unavailable') {
        return result.retryable === false
          ? {
            ok: false as const,
            errorCode: 'automation_event_adopted_definitions_unavailable',
            error: result.conflictCode ?? 'automation_event_adopted_definitions_unavailable',
            details: { retryable: false as const },
          }
          : failure('automation_event_adopted_definitions_unavailable');
      }
      return result;
    }

    let admissionInput: ReturnType<typeof AutomationEventAdmitInputV1Schema.safeParse> | null = null;
    let admissionAccountId: string | null = null;
    if (args.actionId === 'automation.event.admit') {
      admissionInput = AutomationEventAdmitInputV1Schema.safeParse(args.input);
      if (!admissionInput.success) return admissionFailure('automation_event_host_evidence_unavailable');
      if (admissionInput.data.definitions.length === 0) {
        if (delegatedPublisher || !admissionInput.data.sourceInstanceId || !params.nativeCompletion
          || admissionInput.data.eventRef.pluginId !== args.caller.pluginId) {
          return admissionFailure('automation_event_host_evidence_unavailable');
        }
        try {
          const notices = await admitNativeActionCompletion(params.nativeCompletion, { ...admissionInput.data,
            sourceInstanceId: admissionInput.data.sourceInstanceId, machineId: materialization.data.machineId },
          // A shared trigger runs on the computer that saw the end of the work.
          { signal, defaultSessionMachineId: materialization.data.machineId });
          return notices.length ? { ...admissionFailure('automation_event_host_evidence_unavailable'),
            automationNotices: notices } : { results: [] };
        } catch {
          signal.throwIfAborted();
          return admissionFailure('automation_event_host_evidence_unavailable');
        }
      }
      if (adoptedDefinitionSet === null) {
        // Exactly one watcher-scope generation-local adopted set can contain
        // the requested selectors: a trigger persists exactly one observation
        // transport. Membership in an available projection decides whenever it
        // can; only when no projection can decide does the fixed watcher order
        // fall back to the checkpointed-pull owner, whose prepareAdmission is
        // the exact membership validator either way.
        const selectorKeys = new Set(admissionInput.data.definitions.map(automationEventAdmissionSelectorKey));
        const watcherCandidates: AutomationEventAdoptedDefinitionSetV1[] = [];
        let resolved: AutomationEventAdoptedDefinitionSetV1 | null = null;
        for (const watcherTransport of [
          { kind: 'checkpointedPull' } as const,
          { kind: 'socket' } as const,
        ]) {
          const candidate = resolveAdoptedDefinitionSet?.(
            materialization.data,
            occurrenceId,
            watcherTransport,
          ) ?? null;
          if (!candidate) continue;
          watcherCandidates.push(candidate);
          let projection: ReturnType<AutomationEventAdoptedDefinitionSetV1['readPublicProjection']>;
          try {
            projection = candidate.readPublicProjection({ definitions: admissionInput.data.definitions });
          } catch {
            return admissionFailure('automation_event_adopted_definitions_unavailable');
          }
          if (projection.kind !== 'available') continue;
          const definitionKeys = new Set(projection.definitions.map((definition) => automationEventAdmissionSelectorKey({
            automationId: definition.automationId,
            triggerId: definition.triggerId,
            triggerRevision: definition.triggerRevision,
            sourceSelectorId: definition.sourceSelectorId,
          })));
          if (![...selectorKeys].every((key) => definitionKeys.has(key))) continue;
          if (resolved !== null) return admissionFailure('automation_event_host_evidence_unavailable');
          resolved = candidate;
        }
        adoptedDefinitionSet = resolved
          ?? watcherCandidates[0]
          ?? null;
      }
      if (!adoptedDefinitionSet) {
        return admissionFailure('automation_event_host_evidence_unavailable');
      }
      let accountId: string;
      try {
        accountId = await readAccountId();
      } catch {
        return admissionFailure('automation_event_host_evidence_unavailable');
      }
      admissionAccountId = accountId;
    }
    try {
      const transportSignal = args.signal || webhookInvocationSignal ? signal : undefined;
      const executeTransport = <TActionId extends AutomationEventActionIdV1>(
        actionId: TActionId,
        request: AutomationEventActionHttpRequestByIdV1[TActionId],
      ): Promise<unknown> => transportSignal === undefined
        ? transport.execute(actionId, request)
        : transport.execute(actionId, request, transportSignal);
      if (args.actionId === 'automation.event.admit') {
        if (!adoptedDefinitionSet || !admissionInput?.success || admissionAccountId === null) {
          return admissionFailure('automation_event_host_evidence_unavailable');
        }
        // A provider may legitimately name the same definition more than once
        // in one admission — the public input schema allows it and a batched
        // observation naturally produces it. Group identical selectors here,
        // admit each distinct one exactly once, and expand its outcome back to
        // every original position. This is the one place that decision is
        // made: downstream preparation and the server's own grouping both see
        // a deduplicated, positionally faithful request.
        const requestedDefinitions = admissionInput.data.definitions;
        const preparedGroupByPosition: number[] = [];
        const preparedDefinitions: typeof requestedDefinitions[number][] = [];
        const preparedGroupIndexByKey = new Map<string, number>();
        for (const selector of requestedDefinitions) {
          const key = automationEventAdmissionSelectorKey(selector);
          let group = preparedGroupIndexByKey.get(key);
          if (group === undefined) {
            group = preparedDefinitions.length;
            preparedGroupIndexByKey.set(key, group);
            preparedDefinitions.push(selector);
          }
          preparedGroupByPosition.push(group);
        }
        const preparedInput = preparedDefinitions.length === requestedDefinitions.length
          ? admissionInput.data
          : { ...admissionInput.data, definitions: preparedDefinitions };
        const mergedResults: AutomationEventAdmitItemResultV1[] = [];
        const unavailableAdmission = {
          kind: 'blocked', reason: 'temporarilyUnavailable', checkpointSafe: false,
        } satisfies AutomationEventAdmitItemResultV1;
        const appendUnavailableTail = () => {
          mergedResults.push(...Array.from(
            { length: preparedInput.definitions.length - mergedResults.length },
            () => unavailableAdmission,
          ));
        };
        let prepared;
        try {
          prepared = await adoptedDefinitionSet.prepareAdmission({
            caller: publicationCaller,
            input: preparedInput,
            accountId: admissionAccountId,
            randomBytes,
            signal,
          }) ?? null;
        } catch (cause) {
          if (!signal.aborted && isRetryableAccountEncryptionCurrentnessError(cause)) {
            return { results: requestedDefinitions.map(() => unavailableAdmission) } satisfies AutomationEventAdmitResultV1;
          }
          prepared = null;
        }
        if (prepared === null) {
          return admissionFailure('automation_event_host_evidence_unavailable');
        }
        // Preparation owns first-use adoption. Read its public projection only
        // after that owner has acquired the source snapshot.
        const { onCommittedObservation } = params;
        const projection = onCommittedObservation
          ? adoptedDefinitionSet.readPublicProjection({ definitions: preparedInput.definitions }) : null;
        if (projection && projection.kind !== 'available') {
          return admissionFailure('automation_event_adopted_definitions_unavailable');
        }

        while (mergedResults.length < preparedInput.definitions.length) {
          if (signal.aborted) {
            appendUnavailableTail();
            break;
          }
          let next;
          try {
            next = await prepared.next();
          } catch {
            appendUnavailableTail();
            break;
          }
          if (next.done) {
            appendUnavailableTail();
            break;
          }
          const request = AutomationEventAdmitHttpRequestV1Schema.safeParse(next.value);
          const selectors = request.success ? readAdmissionRequestSelectors(request.data) : null;
          const expectedSelectors = selectors === null
            ? null
            : preparedInput.definitions.slice(
              mergedResults.length,
              mergedResults.length + selectors.length,
            );
          if (
            !request.success
            || !isSameAutomationEventAdmissionCaller(request.data.caller, publicationCaller)
            || selectors === null
            || selectors.length === 0
            || expectedSelectors === null
            || selectors.length !== expectedSelectors.length
            || !selectors.every((selector, index) => {
              const expected = expectedSelectors[index];
              return expected !== undefined && isSameAdmissionSelector(selector, expected);
            })
          ) {
            appendUnavailableTail();
            break;
          }
          // Every complete request gets a fresh exact-caller check immediately
          // before transport. A stale caller cannot substitute newer authority.
          const finalCallerCurrentness = await revalidateCaller();
          if (finalCallerCurrentness.kind !== 'current') {
            appendUnavailableTail();
            break;
          }
          if (signal.aborted) {
            appendUnavailableTail();
            break;
          }
          let callResult: ReturnType<typeof automationEventAdmitHttpAnswer.safeParse>;
          try {
            callResult = automationEventAdmitHttpAnswer.safeParse(
              await executeTransport('automation.event.admit', request.data),
            );
          } catch {
            // Earlier calls are already durable/rejoinable. Preserve their
            // exact outcomes and expose only the current unsent suffix as
            // retryable checkpoint-unsafe results.
            appendUnavailableTail();
            break;
          }
          if (!callResult.success || callResult.data.results.length !== selectors.length) {
            appendUnavailableTail();
            break;
          }
          mergedResults.push(...callResult.data.results);
          if (callResult.data.continuation.kind === 'stopped') {
            appendUnavailableTail();
            break;
          }
        }
        const orderedResults = preparedGroupByPosition.map((group) => {
          const result = mergedResults[group];
          if (result === undefined) {
            throw new Error('Automation Event admission result mapping is incomplete');
          }
          return result;
        });
        const result: AutomationEventAdmitResultV1 = AutomationEventAdmitResultV1Schema.parse({
          results: orderedResults,
        });
        if (result.results.some(outcome => outcome.kind === 'refreshDefinition' && outcome.reason === 'definitionStale')) {
          adoptedDefinitionSet.invalidate?.();
        }
        if (onCommittedObservation && projection?.kind === 'available') {
          const definitionsBySelector = new Map(projection.definitions.map(definition =>
            [automationEventAdmissionSelectorKey(definition), definition]));
          const committedSources = new Set<string>();
          for (const [index, selector] of preparedDefinitions.entries()) {
            const outcome = mergedResults[index];
            if (!outcome?.checkpointSafe) continue;
            const definition = definitionsBySelector.get(automationEventAdmissionSelectorKey(selector));
            if (!definition || outcome.kind === 'skipped') continue;
            const sourceKey = createCanonicalJsonSigningInput({ eventRef: definition.eventRef,
              sourceInstanceId: definition.sourceInstanceId, sourceContractVersion: definition.sourceContractVersion,
              sourceConfig: definition.sourceConfig, observationTransport: definition.observationTransport });
            if (committedSources.has(sourceKey)) continue;
            committedSources.add(sourceKey);
            await onCommittedObservation({ admitted: outcome.kind === 'admitted' || outcome.kind === 'rejoined',
              caller: materialization.data, actionCaller: args.caller, definition,
              observation: admissionInput.data, signal,
              ...(delegatedPublisher && context ? { requesterContext: context } : {}),
              ...(!delegatedPublisher && definition.observationTransport.kind === 'checkpointedPull'
                && args.caller.originSurface === 'background' && !args.caller.initiatingCaller && context?.requesterWorkAttributionV1
                ? { localObserverContext: context } : {}) });
          }
        }
        recordCurrentPluginWebhookAutomationAdmissionResultV1({ input: admissionInput.data, result });
        return result;
      }
      // Recheck after local projection work and immediately before the one
      // non-admission outward server write.
      const finalCallerCurrentness = await revalidateCaller();
      if (finalCallerCurrentness.kind === 'materializationUnavailable') {
        return admissionFailure('automation_event_caller_materialization_unavailable');
      }
      if (finalCallerCurrentness.kind === 'occurrenceUnavailable') {
        return admissionFailure('automation_event_caller_occurrence_unavailable');
      }
      const request = AutomationEventActionHttpRequestSchemasV1[
        'automation.event.source.status.report'
      ].parse({
        v: 1,
        caller: publicationCaller,
        input: parsedStatusInput?.success ? parsedStatusInput.data : args.input,
      });
      if (delegatedPublisher) return await executeTransport('automation.event.source.status.report', request);
      const key = createCanonicalJsonSigningInput({
        caller: statusReportCallerKey(caller),
        target: request.input.kind === 'catalogReconciliation'
          ? request.input.scope
          : request.input.triggerId,
      });
      const signature = request.input.kind === 'catalogReconciliation'
        ? createCanonicalJsonSigningInput({
          observedRevision: request.input.observedRevision,
          adoptedRevision: request.input.adoptedRevision,
          state: request.input.state,
          nextRetryAt: request.input.nextRetryAt,
        })
        : request.input.observedDelta === 0 && request.input.admittedDelta === 0 && request.input.skippedDelta === 0
          ? createCanonicalJsonSigningInput(request.input)
          : null;
      const publication = statusPublications.get(key) ?? { acknowledged: null, active: 0, latest: null };
      if (signature !== null) {
        if (publication.acknowledged === signature) return {};
        if (publication.latest?.signature === signature) {
          return await awaitWithAbortSignal(publication.latest.result, transportSignal);
        }
      }
      // A delta or different report supersedes the earlier acknowledgement.
      // Overlapping writes can settle in either order, so only a standalone
      // acknowledged write can establish the next locally known status.
      const standalone = publication.active === 0;
      publication.acknowledged = null;
      publication.active += 1;
      const flight = { signature, result: executeTransport('automation.event.source.status.report', request) };
      publication.latest = flight;
      statusPublications.set(key, publication);
      try {
        const response = await flight.result;
        if (standalone && publication.latest === flight
          && (!response || typeof response !== 'object' || !('ok' in response) || response.ok !== false)) {
          publication.acknowledged = signature;
        }
        return response;
      } finally {
        if (publication.latest === flight) publication.latest = null;
        publication.active -= 1;
        if (publication.active === 0 && publication.acknowledged === null) statusPublications.delete(key);
      }
    } catch (error) {
      if (args.actionId === 'automation.event.admit') {
        invalidateCurrentPluginWebhookAutomationAdmissionResultV1();
      }
      throw error;
    }
  };
}

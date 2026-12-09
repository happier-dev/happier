import { ExternalSessionOperationAuthorIntentV1Schema } from '@happier-dev/protocol/sessions/external/operationV1';
import { ExternalSessionRefSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { ExternalSessionTakeoverStartInputV1Schema } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import type { ExternalSessionOperationAuthorIntentV1, ExternalSessionOperationReferenceV1, ExternalSessionTakeoverStartInputV1, ExternalSessionsAgentId, ExternalSessionsSource, PluginAgentExternalLinkedTakeoverWriterSafetyV1, PluginContributionIdentityV1 } from '@happier-dev/protocol';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';

import {
  captureExternalSessionOperationAccountAdmission,
  resolveExternalSessionPluginOperationPreflightAdmission,
  type ExternalSessionPluginOperationPreflightAdmission,
} from '@/session/actions/externalSessions/operationRecordStore';
import type { ExternalSessionPluginTakeoverStartActionExecutor } from '@/session/actions/externalSessions/takeoverStartAction';
import type {
  ExternalSessionMaterializeAccountAdmission,
  ExternalSessionMaterializeSourceAdmission,
} from '@/session/actions/externalSessions/materializeAction';

import type { HostExternalSessionRef } from './privateContract';
import { deriveExternalSessionPluginOperationDurableKey } from './pluginOperationDurableKey';

export type ContextualExternalSessionTakeoverRequest = Readonly<{
  targetStorageMode: 'external-linked' | 'persisted';
  idempotencyKey: string;
}>;

export type ContextualExternalSessionTakeoverResolution = Readonly<{
  source: ExternalSessionsSource;
  /**
   * Static Agent-leaf evidence for the continuing single-writer contract of an
   * external-linked takeover (C2). It is resolved with the source because both
   * are facts of the same current configured source, and it must be known
   * before any link or durable Start effect: an `unsupported` Agent may never
   * reach the admitting phase runner with a committed link behind it.
   */
  externalLinkedTakeoverWriterSafety:
    PluginAgentExternalLinkedTakeoverWriterSafetyV1;
}>;

export type ContextualExternalSessionTakeoverAdapter = Readonly<{
  takeover(
    ref: HostExternalSessionRef,
    request: ContextualExternalSessionTakeoverRequest,
    options?: ContextualExternalSessionTakeoverOptions,
  ): Promise<ExternalSessionOperationReferenceV1>;
}>;

export type ContextualExternalSessionTakeoverOptions = Readonly<{
  signal?: AbortSignal;
  retirementSignal?: AbortSignal;
  isCurrent?: () => boolean;
}>;

export type ContextualExternalSessionTakeoverSourceOps = Readonly<{
  captureAccount?(): Promise<ExternalSessionMaterializeAccountAdmission>;
  resolveCurrentSource(
    ref: HostExternalSessionRef,
    options?: Readonly<{ signal?: AbortSignal; accountAdmission?: ExternalSessionMaterializeAccountAdmission }>,
  ): Promise<ContextualExternalSessionTakeoverResolution>;
  ensureLink(input: Readonly<{
    ref: HostExternalSessionRef;
    source: ExternalSessionsSource;
    signal?: AbortSignal;
    accountAdmission?: ExternalSessionMaterializeAccountAdmission;
  }>): Promise<Readonly<{ sessionId: string }>>;
  /**
   * Projects one durable `{pluginId, localId}` Agent identity onto the host
   * routing id public refs carry. The derived private request names the Agent
   * by its durable identity while `ref.agentId` is the routing id, and only
   * the plugin registry relates them: an installed Agent is routed by its
   * qualified key while a bundled one keeps its unqualified released id.
   * Comparing the two directly silently only ever matched bundled Agents.
   */
  resolveAgentRoutingId(
    agent: PluginContributionIdentityV1,
  ): Promise<ExternalSessionsAgentId | null>;
  deriveTakeoverStartRequest(input: Readonly<{
    ref: HostExternalSessionRef;
    source: ExternalSessionsSource;
    sessionId: string;
    targetStorageMode: 'external-linked' | 'persisted';
    durableIdempotencyKey: string;
    signal?: AbortSignal;
    accountAdmission?: ExternalSessionMaterializeAccountAdmission;
  }>): Promise<Readonly<{
    request: ExternalSessionTakeoverStartInputV1['request'];
    sourceAdmission?: ExternalSessionMaterializeSourceAdmission;
  }>>;
}>;

export type ContextualExternalSessionTakeoverDependencies = Readonly<{
  activeServerDir: string;
  pluginId: string;
  resolveSourceOps(): ContextualExternalSessionTakeoverSourceOps | null;
  activateConfiguredSources?(agentId: ExternalSessionsAgentId): Promise<void>;
  startDurableTakeover:
    ExternalSessionPluginTakeoverStartActionExecutor['startPluginTakeover'];
}>;

export function createContextualExternalSessionTakeoverAdapter(
  dependencies: ContextualExternalSessionTakeoverDependencies,
): ContextualExternalSessionTakeoverAdapter {
  const resolvePreflight = async (
    durableIdempotencyKey: string,
    authorIntent: ContextualExternalSessionTakeoverAuthorIntent,
    accountAdmission?: ExternalSessionMaterializeAccountAdmission,
  ) => await resolveExternalSessionPluginOperationPreflightAdmission({
    activeServerDir: dependencies.activeServerDir,
    durableIdempotencyKey,
    authorIntent,
    ...(accountAdmission?.accountScope ? { accountScope: accountAdmission.accountScope } : {}),
  });

  return Object.freeze({
    async takeover(rawRef, rawRequest, options) {
      const ref = readStableRef(rawRef);
      const request = readTakeoverRequest(rawRequest);
      assertAdmissionCurrent(options);
      const operationSignal = options?.signal;
      const currentSourceOps = dependencies.resolveSourceOps();
      const accountAdmission = await currentSourceOps?.captureAccount?.()
        ?? await captureExternalSessionOperationAccountAdmission(dependencies.activeServerDir);
      const durableIdempotencyKey =
        deriveExternalSessionPluginOperationDurableKey({
          pluginId: dependencies.pluginId,
          callerKey: request.idempotencyKey,
        });
      const authorIntent = ExternalSessionOperationAuthorIntentV1Schema.parse({
        v: 1,
        surface: 'plugin',
        kind: 'takeover',
        agentId: ref.agentId,
        sourceId: ref.sourceId,
        remoteSessionId: ref.remoteSessionId,
        targetStorageMode: request.targetStorageMode,
      }) as ContextualExternalSessionTakeoverAuthorIntent;

      let preflight: ExternalSessionPluginOperationPreflightAdmission;
      try {
        preflight = await resolvePreflight(
          durableIdempotencyKey,
          authorIntent,
          accountAdmission,
        );
      } catch (error) {
        throw pluginFailure(
          'plugin_external_takeover_failed',
          error,
        );
      }
      const replay = referenceFromPreflight(preflight);
      if (replay) return replay;
      if (preflight.kind === 'conflict') {
        throw pluginFailure(
          'plugin_external_takeover_idempotency_conflict',
        );
      }

      // Only a new takeover needs Agent activation. Activation can publish a
      // new source owner, so keep the admitted Account and read the new owner.
      const activateConfiguredSources = dependencies.activateConfiguredSources;
      let sourceOps = currentSourceOps;
      if (activateConfiguredSources) {
        assertAdmissionCurrent(options);
        await activateConfiguredSources(ref.agentId);
        assertAdmissionCurrent(options);
        sourceOps = dependencies.resolveSourceOps();
      }
      if (!sourceOps) throw pluginFailure('plugin_external_sources_unavailable');

      const resolved = await runWhileNotStopped(
        options,
        async () => await sourceOps.resolveCurrentSource(
          ref,
          {
            ...(operationSignal ? { signal: operationSignal } : {}),
            ...(accountAdmission ? { accountAdmission } : {}),
          },
        ),
      );
      // Writer safety is a precondition of the requested storage mode, not a
      // late phase-runner check. Resolving it here keeps an unsupported
      // external-linked takeover from committing a canonical link and a
      // durable operation it can never legally admit.
      if (
        request.targetStorageMode === 'external-linked'
        && resolved.externalLinkedTakeoverWriterSafety !== 'native_prevention'
      ) {
        throw pluginFailure(
          'plugin_external_takeover_writer_safety_unsupported',
        );
      }
      const linked = await runWhileNotStopped(
        options,
        async () => await sourceOps.ensureLink({
          ref,
          source: resolved.source,
          ...(operationSignal ? { signal: operationSignal } : {}),
          ...(accountAdmission ? { accountAdmission } : {}),
        }),
      );
      const sessionId = readCanonicalBoundedString(
        linked.sessionId,
        191,
        'plugin_external_takeover_link_invalid',
      );
      // A committed canonical link is independently idempotent and is not
      // rolled back if cancellation or durable Start fails after this point.
      const derived = await runWhileNotStopped(
        options,
        async () => await sourceOps.deriveTakeoverStartRequest({
          ref,
          source: resolved.source,
          sessionId,
          targetStorageMode: request.targetStorageMode,
          durableIdempotencyKey,
          ...(operationSignal ? { signal: operationSignal } : {}),
          ...(accountAdmission ? { accountAdmission } : {}),
        }),
      );
      const parsedStart = ExternalSessionTakeoverStartInputV1Schema.safeParse({
        request: derived.request,
      });
      // The derived request names the Agent by its durable identity, so the
      // ref's routing id is compared against the routing id that identity
      // currently resolves to. An identity the catalog no longer contributes
      // resolves to null and is refused.
      const derivedAgentRoutingId = parsedStart.success
        ? await runWhileNotStopped(
            options,
            async () => await sourceOps.resolveAgentRoutingId(
              parsedStart.data.request.source.qualifiedIdentity.agent,
            ),
          )
        : null;
      if (
        !parsedStart.success
        || parsedStart.data.request.plan !== 'takeover'
        || parsedStart.data.request.sessionId !== sessionId
        || parsedStart.data.request.idempotencyKey !== durableIdempotencyKey
        || derivedAgentRoutingId !== ref.agentId
        || parsedStart.data.request.source.remoteSessionId
          !== ref.remoteSessionId
        || parsedStart.data.request.targetStorageMode
          !== request.targetStorageMode
      ) {
        throw pluginFailure('plugin_external_takeover_private_request_invalid');
      }

      assertNotStopped(options);
      try {
        const started = await dependencies.startDurableTakeover(
          parsedStart.data,
          {
            authorIntent,
            ...(operationSignal ? { signal: operationSignal } : {}),
            ...(accountAdmission ? { credentials: accountAdmission.credentials } : {}),
            ...(accountAdmission?.accountScope ? { accountScope: accountAdmission.accountScope } : {}),
            ...(derived.sourceAdmission ? { sourceAdmission: derived.sourceAdmission } : {}),
          },
        );
        if (started.ok) return started.operation;
        throw pluginFailure(
          started.error.code === 'operation_conflict'
            ? 'plugin_external_takeover_idempotency_conflict'
            : 'plugin_external_takeover_failed',
        );
      } catch (error) {
        // Start is the commit boundary. If its response is lost, cancellation
        // wins late, or publication fails after the record write, return the
        // canonical committed reference instead of replaying source/link work.
        try {
          const admitted = await resolvePreflight(
            durableIdempotencyKey,
            authorIntent,
            accountAdmission,
          );
          const committed = referenceFromPreflight(admitted);
          if (committed) return committed;
          if (admitted.kind === 'conflict') {
            throw pluginFailure(
              'plugin_external_takeover_idempotency_conflict',
            );
          }
        } catch (readError) {
          if (isPluginError(readError)) throw readError;
        }
        if (isPluginError(error)) throw error;
        assertNotStopped(options);
        throw pluginFailure('plugin_external_takeover_failed', error);
      }
    },
  });
}

export type ContextualExternalSessionTakeoverAuthorIntent = Extract<
  ExternalSessionOperationAuthorIntentV1,
  { kind: 'takeover' }
>;

function pluginFailure(code: string, cause?: unknown): PluginError {
  return new PluginError(
    { code, message: code },
    cause instanceof Error ? { cause } : undefined,
  );
}

function assertAdmissionCurrent(
  options: ContextualExternalSessionTakeoverOptions | undefined,
): void {
  if (options?.signal?.aborted) {
    throw pluginFailure('plugin_operation_aborted');
  }
  let current = true;
  try {
    current = options?.isCurrent?.() ?? true;
  } catch {
    current = false;
  }
  if (options?.retirementSignal?.aborted || !current) {
    throw pluginFailure('plugin_generation_retired');
  }
}

function assertNotStopped(options: ContextualExternalSessionTakeoverOptions | undefined): void {
  if (options?.signal?.aborted) throw pluginFailure('plugin_operation_aborted');
}

async function runWhileNotStopped<T>(
  options: ContextualExternalSessionTakeoverOptions | undefined,
  effect: () => Promise<T>,
): Promise<T> {
  assertNotStopped(options);
  try {
    const result = await effect();
    assertNotStopped(options);
    return result;
  } catch (error) {
    assertNotStopped(options);
    throw error;
  }
}

function readCanonicalBoundedString(
  value: unknown,
  max: number,
  code: string,
): string {
  if (
    typeof value !== 'string'
    || value.length === 0
    || value.length > max
    || value !== value.trim()
  ) {
    throw pluginFailure(code);
  }
  return value;
}

function readStableRef(value: unknown): HostExternalSessionRef {
  const record = readStrictInputRecord(
    value,
    Object.keys(ExternalSessionRefSchema.shape),
    'plugin_external_ref_invalid',
  );
  const parsed = ExternalSessionRefSchema.safeParse(record);
  if (!parsed.success) {
    throw pluginFailure('plugin_external_ref_invalid');
  }
  return Object.freeze(parsed.data);
}

function readTakeoverRequest(
  value: unknown,
): ContextualExternalSessionTakeoverRequest {
  const record = readStrictInputRecord(
    value,
    ['targetStorageMode', 'idempotencyKey'],
    'plugin_external_takeover_request_invalid',
  );
  if (
    record.targetStorageMode !== 'external-linked'
    && record.targetStorageMode !== 'persisted'
  ) {
    throw pluginFailure('plugin_external_takeover_request_invalid');
  }
  return Object.freeze({
    targetStorageMode: record.targetStorageMode,
    idempotencyKey: readCanonicalBoundedString(
      record.idempotencyKey,
      256,
      'plugin_external_takeover_idempotency_key_invalid',
    ),
  });
}

function readInputObject(
  value: unknown,
  code: string,
): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw pluginFailure(code);
  }
  return value as Readonly<Record<string, unknown>>;
}

function readStrictInputRecord(
  value: unknown,
  allowedKeys: readonly string[],
  code: string,
): Readonly<Record<string, unknown>> {
  const record = readInputObject(value, code);
  const prototype = Object.getPrototypeOf(record);
  if (prototype !== Object.prototype && prototype !== null) {
    throw pluginFailure(code);
  }
  const keys = Reflect.ownKeys(record);
  if (keys.some((key) => typeof key !== 'string' || !allowedKeys.includes(key))) {
    throw pluginFailure(code);
  }
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor?.enumerable || !('value' in descriptor)) {
      throw pluginFailure(code);
    }
  }
  return record;
}

function referenceFromPreflight(
  preflight: ExternalSessionPluginOperationPreflightAdmission,
): ExternalSessionOperationReferenceV1 | null {
  if (preflight.kind === 'terminal_receipt') {
    return preflight.receipt.reference;
  }
  if (preflight.kind === 'existing_record') {
    return {
      sessionId: preflight.record.request.sessionId,
      operationId: preflight.record.operationId,
      revision: preflight.record.revision,
    };
  }
  return null;
}

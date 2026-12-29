import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { JsonValue, PluginOperationAvailability } from '@happier-dev/plugin-sdk';
import {
  type SubagentsService,
  type SubagentSummary,
} from '@happier-dev/plugin-sdk/sessions/subagents';
import type { AgentSessionSubagentObservation } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  serializeSessionSubagentCustodyDetailV1,
  SessionSubagentCustodyNativeChildV1Schema,
  type SessionSubagentCustodyNativeChildV1,
} from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import { normalizePluginSourceCustodyV1, PluginSourceCustodyV1Schema } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { PluginSourceCustodyV1, SubagentRefV1 } from '@happier-dev/protocol';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { createHash, randomUUID } from 'node:crypto';

import type { HostSubagentStore } from './hostSubagentStore';

export type PluginSubagentHostIdentity = Readonly<{
  pluginId: string;
  contributionId: string;
  sourceCustody: PluginSourceCustodyV1;
  parentSessionId: string;
}>;

type StoreState = {
  writeTail: Promise<void>;
};

type ListSnapshot = Readonly<{ queryKey: string; items: readonly SubagentSummary[]; offset: number }>;

type SubagentObservation = AgentSessionSubagentObservation;

export type PluginSubagentsHostService = SubagentsService & Readonly<{
  capabilities(): Readonly<{
    list: PluginOperationAvailability;
    watch: PluginOperationAvailability;
    observe: PluginOperationAvailability;
  }>;
  observe(input: SubagentObservation, options?: Readonly<{ signal?: AbortSignal }>): Promise<SubagentSummary>;
}>;

const stateByStore = new WeakMap<object, StoreState>();
const CURSOR_PREFIX = 'plugin_subagents_v1_';
const MAX_CURSOR_SNAPSHOTS = 128;
const subagentStatuses = new Set<SubagentSummary['status']>(['starting', 'running', 'completed', 'failed', 'aborted']);

function fail(code: string, message = code): never {
  throw new PluginError({ code, message });
}

function stateFor(store: HostSubagentStore): StoreState {
  let state = stateByStore.get(store);
  if (!state) {
    state = { writeTail: Promise.resolve() };
    stateByStore.set(store, state);
  }
  return state;
}

function identityKey(identity: PluginSubagentHostIdentity): string {
  return JSON.stringify([identity.pluginId, identity.contributionId, normalizePluginSourceCustodyV1(identity.sourceCustody), identity.parentSessionId]);
}

function qualifiedId(identity: PluginSubagentHostIdentity, localId: string): string {
  const digest = createHash('sha256').update(JSON.stringify([
    identity.pluginId, identity.contributionId, normalizePluginSourceCustodyV1(identity.sourceCustody), identity.parentSessionId, localId,
  ]), 'utf8').digest('hex');
  return `plugin-subagent-v1:sha256:${digest}`;
}

function observationOperationId(input: Readonly<{
  scope: string;
  subagentId: string;
  groupId: string | null;
  status: SubagentSummary['status'];
  detail: JsonValue;
  hasNativeEvidence: boolean;
}>): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([
      input.scope,
      input.subagentId,
      input.groupId,
      input.status,
      serializeSessionSubagentCustodyDetailV1(input.detail),
    ]), 'utf8')
    .digest('hex');
  // Custom detail can have the same shape as native evidence. It keeps its original receipt namespace.
  const namespace = input.hasNativeEvidence ? 'plugin-native-subagent-observation-v1' : 'plugin-subagent-observation-v1';
  return `${namespace}:sha256:${digest}`;
}

function assertDataOnly(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) fail('plugin_subagent_input_invalid');
  seen.add(value);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null && prototype !== Array.prototype) fail('plugin_subagent_input_invalid');
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ('get' in descriptor || 'set' in descriptor) fail('plugin_subagent_input_invalid');
    assertDataOnly(descriptor.value, seen);
  }
  seen.delete(value);
}

function normalizeObservation(input: unknown): SubagentObservation {
  assertDataOnly(input);
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('plugin_subagent_input_invalid');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((key) => !['observationId', 'groupId', 'status', 'detail', 'nativeChild'].includes(key))) {
    fail('plugin_subagent_input_invalid');
  }
  if (
    typeof value.observationId !== 'string' || value.observationId.trim().length === 0
    || typeof value.status !== 'string' || !subagentStatuses.has(value.status as SubagentSummary['status'])
    || (value.groupId !== undefined && typeof value.groupId !== 'string')
  ) fail('plugin_subagent_input_invalid');
  const nativeChild = value.nativeChild === undefined ? undefined : SessionSubagentCustodyNativeChildV1Schema.safeParse(value.nativeChild);
  if (nativeChild !== undefined && !nativeChild.success) fail('plugin_subagent_input_invalid');
  const native = nativeChild?.data;
  const detail = value.detail === undefined
    ? undefined
    : AgentRuntimeJsonValueV1Schema.safeParse(value.detail);
  if (detail !== undefined && !detail.success) fail('plugin_subagent_input_invalid');
  return Object.freeze({
    observationId: value.observationId,
    ...(value.groupId !== undefined ? { groupId: value.groupId as string } : {}),
    status: value.status as SubagentSummary['status'],
    ...(native === undefined ? {} : { nativeChild: {
      ...(native.vendorSessionId === undefined ? {} : { vendorSessionId: native.vendorSessionId }),
      ...(native.sidechainId === undefined ? {} : { sidechainId: native.sidechainId }),
      ...(native.agentKind === undefined ? {} : { agentKind: native.agentKind }),
      ...(native.label === undefined ? {} : { label: native.label }),
    } }),
    ...(detail !== undefined ? { detail: detail.data } : {}),
  });
}

function boundedLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) fail('plugin_subagent_limit_invalid');
  return Math.min(100, Math.trunc(value));
}

async function withWriteLock<T>(state: StoreState, operation: () => Promise<T>): Promise<T> {
  const previous = state.writeTail;
  let release!: () => void;
  state.writeTail = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
}

function normalizeStatus(status: SubagentSummary['status']) {
  return status === 'starting' ? 'pending' as const : status;
}

type PluginServiceMetadata = Readonly<{
  pluginId: string;
  contributionId: string;
  sourceCustody: PluginSourceCustodyV1;
  localId: string;
  revision: string;
  updatedAtMs: number;
}>;

function readMetadata(ref: SubagentRefV1): PluginServiceMetadata | null {
  const raw = ref.agentMetadata?.pluginServiceV1;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.pluginId !== 'string'
    || typeof value.contributionId !== 'string'
    || typeof value.localId !== 'string'
    || typeof value.revision !== 'string'
    || typeof value.updatedAtMs !== 'number'
  ) return null;
  const sourceCustody = PluginSourceCustodyV1Schema.safeParse(value.sourceCustody);
  if (!sourceCustody.success) return null;
  return { ...value, sourceCustody: sourceCustody.data } as PluginServiceMetadata;
}

function projectSummaryFromMetadata(ref: SubagentRefV1, metadata: PluginServiceMetadata): SubagentSummary {
  return Object.freeze({
    id: ref.id,
    parentSessionId: ref.parentSessionId,
    ...(ref.groupRef?.groupId ? { groupId: ref.groupRef.groupId } : {}),
    status: ref.status === 'pending' ? 'starting' : ref.status,
    updatedAtMs: metadata.updatedAtMs,
  });
}

function projectSummary(ref: SubagentRefV1): SubagentSummary | null {
  const metadata = readMetadata(ref);
  return metadata ? projectSummaryFromMetadata(ref, metadata) : null;
}

function projectOwnedSummary(ref: SubagentRefV1, expectedIdentityKey: string): SubagentSummary | null {
  const metadata = readMetadata(ref);
  if (!metadata || expectedIdentityKey !== identityKey({
    pluginId: metadata.pluginId,
    contributionId: metadata.contributionId,
    sourceCustody: metadata.sourceCustody,
    parentSessionId: ref.parentSessionId,
  })) return null;
  return projectSummaryFromMetadata(ref, metadata);
}

export function createPluginSubagentsService(params: Readonly<{
  store: HostSubagentStore;
  identity: PluginSubagentHostIdentity;
  isCurrent: () => boolean;
  durableCustody?: PluginSubagentDurableCustody;
}>): PluginSubagentsHostService {
  const state = stateFor(params.store);
  const snapshots = new Map<string, ListSnapshot>();
  const ownIdentityKey = identityKey(params.identity);

  const current = (): boolean => {
    try { return params.isCurrent() === true; } catch { return false; }
  };
  const assertCurrent = (): void => {
    if (!current()) fail('plugin_generation_retired', 'Plugin generation is retired');
  };
  const assertParent = (parentSessionId: string | undefined): string => {
    const value = parentSessionId?.trim() || params.identity.parentSessionId;
    if (value !== params.identity.parentSessionId) fail('plugin_subagent_parent_forbidden', 'Subagent parent session is outside this invocation');
    return value;
  };
  const mirrorSummary = async (
    summary: PluginSubagentDurableSummary,
    observationId: string,
    existingMetadata: PluginServiceMetadata | null,
  ): Promise<SubagentSummary> => {
    const { revision, nativeChild, replayed, ...receipt } = summary;
    // An immutable operation receipt is not the current projection.
    if (replayed || (existingMetadata && Number(existingMetadata.revision) >= Number(revision))) {
      return Object.freeze(receipt);
    }
    const native = nativeChild !== undefined;
    const agentId = params.identity.contributionId;
    const agentKind = nativeChild?.agentKind;
    const vendorRef = nativeChild?.vendorSessionId
      ? { agentSessionId: nativeChild.vendorSessionId }
      : undefined;
    const transcript = nativeChild?.sidechainId
      ? { parentSessionId: params.identity.parentSessionId, sidechainId: nativeChild.sidechainId }
      : undefined;
    const label = nativeChild?.label;
    const stored = await params.store.materializeCustody({
      actor: { kind: 'plugin', pluginId: params.identity.pluginId, agentId: params.identity.contributionId },
      input: {
        id: summary.id,
        parentSessionId: summary.parentSessionId,
        origin: native ? 'agent' : 'plugin',
        kind: native ? 'native' : 'custom',
        agentRef: { agentId, ...(agentKind === undefined ? {} : { agentKind }) },
        ...(vendorRef === undefined ? {} : { vendorRef }),
        ...(transcript === undefined ? {} : { transcript }),
        ...(label === undefined ? {} : { label }),
        status: normalizeStatus(summary.status),
        ...(summary.groupId ? { groupRef: { groupId: summary.groupId, groupKind: 'custom', memberId: observationId } } : {}),
        agentMetadata: {
          pluginServiceV1: {
            pluginId: params.identity.pluginId,
            contributionId: params.identity.contributionId,
            sourceCustody: params.identity.sourceCustody,
            localId: observationId,
            revision: summary.revision,
            updatedAtMs: summary.updatedAtMs,
          },
        },
        createdAt: summary.updatedAtMs,
      },
    });
    return projectSummary(stored) ?? fail('plugin_subagent_projection_unavailable');
  };
  const reconcile = async (signal?: AbortSignal): Promise<void> => {
    if (!params.durableCustody) return;
    const existingRefs = await params.store.listCustody({ parentSessionId: params.identity.parentSessionId });
    const reconstruct = new Map<string, string>();
    for (const ref of existingRefs) {
      const metadata = readMetadata(ref);
      if (metadata) reconstruct.set(ref.id, metadata.revision);
    }
    const summaries = await params.durableCustody.list({ scope: ownIdentityKey, reconstruct, signal });
    if (signal?.aborted) fail('plugin_operation_aborted');
    assertCurrent();
    if (summaries.length === 0) return;
    await withWriteLock(state, async () => {
      if (signal?.aborted) fail('plugin_operation_aborted');
      assertCurrent();
      for (const summary of summaries) {
        if (Number(reconstruct.get(summary.id) ?? -1) >= Number(summary.revision)) continue;
        // A live observation may have settled while custody was being opened.
        const existing = await params.store.get({ id: summary.id, parentSessionId: summary.parentSessionId });
        await mirrorSummary(summary, summary.id, existing ? readMetadata(existing) : null);
      }
    });
    assertCurrent();
  };
  const reconcileOne = async (id: string, parentSessionId: string, signal?: AbortSignal): Promise<void> => {
    if (!params.durableCustody) return;
    if (!params.durableCustody.get) {
      await reconcile(signal);
      return;
    }
    const existingRef = await params.store.get({ id, parentSessionId });
    if (signal?.aborted) fail('plugin_operation_aborted');
    assertCurrent();
    const existingMetadata = existingRef && projectOwnedSummary(existingRef, ownIdentityKey)
      ? readMetadata(existingRef)
      : null;
    const knownRevision = existingMetadata?.revision;
    const summary = await params.durableCustody.get({
      scope: ownIdentityKey,
      subagentId: id,
      ...(knownRevision === undefined ? {} : { knownRevision }),
      signal,
    });
    if (signal?.aborted) fail('plugin_operation_aborted');
    assertCurrent();
    if (!summary) return;
    if (knownRevision !== undefined && Number(knownRevision) >= Number(summary.revision)) return;
    await withWriteLock(state, async () => {
      if (signal?.aborted) fail('plugin_operation_aborted');
      assertCurrent();
      // A live observation may have settled while custody was being opened.
      const existing = await params.store.get({ id: summary.id, parentSessionId: summary.parentSessionId });
      await mirrorSummary(summary, summary.id, existing ? readMetadata(existing) : null);
    });
    assertCurrent();
  };
  const availability = () => current()
    ? Object.freeze({ status: 'available' as const })
    : Object.freeze({ status: 'unavailable' as const, code: 'plugin_generation_retired' });
  const observeAvailability = () => current()
    ? params.durableCustody
      ? params.durableCustody.availability()
      : Object.freeze({ status: 'unavailable' as const, code: 'plugin_subagent_durable_custody_unavailable' })
    : Object.freeze({ status: 'unavailable' as const, code: 'plugin_generation_retired' });
  const service: PluginSubagentsHostService = {
    capabilities: () => Object.freeze({ list: availability(), observe: observeAvailability(), watch: availability() }),
    async list(query: NonNullable<Parameters<SubagentsService['list']>[0]> = {}) {
      assertCurrent();
      const parentSessionId = assertParent(query.parentSessionId);
      if (query.signal?.aborted) fail('plugin_operation_aborted');
      const limit = boundedLimit(query.limit, 50);
      const groupId = query.groupId === undefined
        ? undefined
        : params.durableCustody?.normalizeGroupId(query.groupId) ?? query.groupId;
      const queryKey = JSON.stringify([parentSessionId, groupId ?? null]);
      let snapshot: ListSnapshot;
      if (query.cursor) {
        if (!query.cursor.startsWith(CURSOR_PREFIX)) fail('plugin_subagent_cursor_invalid');
        snapshot = snapshots.get(query.cursor) ?? fail('plugin_subagent_cursor_invalid');
        snapshots.delete(query.cursor);
        if (snapshot.queryKey !== queryKey) fail('plugin_subagent_cursor_invalid');
      } else {
        await reconcile(query.signal);
        const refs = await params.store.listCustody({ parentSessionId, ...(groupId ? { groupId } : {}) });
        if (query.signal?.aborted) fail('plugin_operation_aborted');
        assertCurrent();
        const items = refs.map((ref) => projectOwnedSummary(ref, ownIdentityKey)).filter((summary): summary is SubagentSummary => summary !== null)
          .sort((a, b) => a.id.localeCompare(b.id));
        snapshot = Object.freeze({ queryKey, items: Object.freeze(items), offset: 0 });
      }
      const items = snapshot.items.slice(snapshot.offset, snapshot.offset + limit);
      const nextOffset = snapshot.offset + items.length;
      let nextCursor: string | undefined;
      if (nextOffset < snapshot.items.length) {
        nextCursor = `${CURSOR_PREFIX}${randomUUID()}`;
        while (snapshots.size >= MAX_CURSOR_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value!);
        snapshots.set(nextCursor, Object.freeze({ ...snapshot, offset: nextOffset }));
      }
      return Object.freeze({
        items: Object.freeze(items),
        ...(nextCursor ? { nextCursor } : {}),
      });
    },
    async get(id: string, options: NonNullable<Parameters<SubagentsService['get']>[1]> = {}) {
      assertCurrent();
      const parentSessionId = assertParent(options.parentSessionId);
      if (options.signal?.aborted) fail('plugin_operation_aborted');
      await reconcileOne(id, parentSessionId, options.signal);
      const ref = await params.store.get({ id, parentSessionId });
      if (options.signal?.aborted) fail('plugin_operation_aborted');
      assertCurrent();
      return ref ? projectOwnedSummary(ref, ownIdentityKey) : null;
    },
    async observe(input: SubagentObservation, options: Readonly<{ signal?: AbortSignal }> = {}) {
      assertCurrent();
      if (options.signal?.aborted) fail('plugin_operation_aborted');
      if (!params.durableCustody) fail('plugin_subagent_durable_custody_unavailable');
      const observation = normalizeObservation(input);
      const id = qualifiedId(params.identity, observation.observationId);
      return await withWriteLock(state, async () => {
        const scope = ownIdentityKey;
        const normalizedGroupId = observation.groupId === undefined
          ? undefined
          : params.durableCustody!.normalizeGroupId(observation.groupId);
        const existing = await params.store.get({ id, parentSessionId: params.identity.parentSessionId });
        const detail = observation.nativeChild
          ? { nativeChild: observation.nativeChild, detail: observation.detail ?? null }
          : observation.detail;
        const summary = await params.durableCustody!.mutate({
          scope,
          operationId: observationOperationId({
            scope,
            subagentId: id,
            groupId: normalizedGroupId ?? null,
            status: observation.status,
            detail: detail ?? null,
            hasNativeEvidence: observation.nativeChild !== undefined,
          }),
          subagentId: id,
          groupId: observation.groupId,
          status: observation.status,
          detail,
          nativeChild: observation.nativeChild,
          signal: options.signal,
        });
        if (options.signal?.aborted) fail('plugin_operation_aborted');
        assertCurrent();
        const mirrored = await mirrorSummary(summary, observation.observationId, existing ? readMetadata(existing) : null);
        if (options.signal?.aborted) fail('plugin_operation_aborted');
        assertCurrent();
        return mirrored;
      });
    },
    watch(query: Parameters<SubagentsService['watch']>[0], listener: Parameters<SubagentsService['watch']>[1]) {
      assertCurrent();
      const parentSessionId = assertParent(query.parentSessionId);
      const ownedIds = new Set<string>();
      const emit = (event: Parameters<typeof listener>[0]): void => {
        try {
          listener(Object.freeze(event));
        } catch {
          // Plugin listeners cannot disrupt the canonical host watcher or sibling subscribers.
        }
      };
      const subscription = params.store.watch(
        { parentSessionId, ...(query.id ? { id: query.id } : {}) },
        (event) => {
          if (!current()) return;
          if (event.kind === 'snapshot') {
            ownedIds.clear();
            for (const ref of event.subagents ?? []) {
              const item = projectOwnedSummary(ref, ownIdentityKey);
              if (item) ownedIds.add(item.id);
            }
            emit({ kind: 'snapshot' });
            return;
          }
          if (event.kind === 'removed') {
            if (event.id && ownedIds.delete(event.id)) emit({ kind: 'removed', id: event.id });
            return;
          }
          const item = event.subagent ? projectOwnedSummary(event.subagent, ownIdentityKey) : null;
          if (item) {
            ownedIds.add(item.id);
            emit({ kind: 'upserted', item });
          }
        },
      );
      void reconcile().catch(() => {
        // Watch has no error channel. Capability/list methods retain the truthful typed failure.
      });
      return Object.freeze({ dispose() { subscription.unsubscribe(); } });
    },
  };
  return Object.freeze(service);
}

export type PluginSubagentDurableCustody = Readonly<{
  availability(): Readonly<{ status: 'available' } | { status: 'unavailable'; code: string }>;
  normalizeGroupId(groupId: string): string;
  list(options: Readonly<{ scope: string; reconstruct?: ReadonlyMap<string, string>; signal?: AbortSignal }>): Promise<readonly PluginSubagentDurableSummary[]>;
  get?(options: Readonly<{ scope: string; subagentId: string; knownRevision?: string; signal?: AbortSignal }>): Promise<PluginSubagentDurableSummary | null>;
  mutate(input: Readonly<{
    scope: string;
    operationId: string;
    subagentId: string;
    groupId?: string;
    status: SubagentSummary['status'];
    detail?: JsonValue;
    nativeChild?: SessionSubagentCustodyNativeChildV1;
    signal?: AbortSignal;
  }>): Promise<PluginSubagentDurableSummary>;
  retire(options?: Readonly<{ signal?: AbortSignal }>): Promise<void>;
}>;

export type PluginSubagentDurableSummary = Readonly<SubagentSummary & {
  revision: string;
  nativeChild?: SessionSubagentCustodyNativeChildV1;
  replayed?: boolean;
}>;

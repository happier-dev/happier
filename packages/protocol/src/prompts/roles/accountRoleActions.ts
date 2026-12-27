import { ROLE_ARTIFACT_KIND_V1 } from '../../artifacts/artifactKindV1.js';
import { ArtifactCallerAccessV1Schema } from '../../artifacts/artifactAccessV1.js';
import { artifactSavedByFromActionContextV1 } from '../../artifacts/artifactBinaryV1.js';
import { canBeLegacyRoleArtifactIdV1, LegacyRolesInventoryIncompleteError, readLegacyRoleInventoryV1, retainLegacyRolesV1, type LegacyRoleArtifactV1 } from '../../account/settings/rolesV1Migration.js';
import type { ActionExecutorDeps } from '../../actions/actionExecutor.js';
import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import type { ActionExecutorContext } from '../../actions/executor/types.js';
import type { WorkflowDefinitionArtifactOperations } from '../../actions/executor/workflowDefinitions.js';
import { BUILT_IN_ROLES_V1 } from './builtInRolesV1.js';
import { buildRoleArtifactHeaderV1, readStoredRoleBodyV1, RoleArtifactV1Schema, type RoleArtifactV1 } from './roleArtifactV1.js';
import { RoleActionInputSchemasV1, type RoleActionEntryV1, type RoleSourceDiagnosticV1 } from './roleActionsV1.js';
import type { PluginRoleContributionV1 } from './rolesV1.js';
import type { AccountRoleOverridesReadV1, RoleOverrideMutationV1 } from './roleOverrideRecordV1.js';
import { listRolesLeftOutV1, type RoleLeftOutV1 } from './roleLeftOutV1.js';
import type { WorkflowArtifactRevisionV1 } from '../../workflows/workflowDefinitionV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { RPC_ERROR_CODES } from '../../rpc/errors.js';
import { isSessionCrewRowActionIdV1 } from './roleActionIdsV1.js';
import { applySessionCrewRowEditV1, readSessionRolesV1, SessionCrewRowV1Schema } from './sessionRolesSnapshot.js';
import { resolveRoleSelectionV1 } from './resolveRoleSelectionV1.js';
import type { z } from '../../zodRuntimePolicy.js';

type SessionCrewRowEditInput = z.output<typeof RoleActionInputSchemasV1['session.roles.add']>
  | z.output<typeof RoleActionInputSchemasV1['session.roles.remove']>;

/** Capture one row identity and its Role's name for the owner metadata CAS, including retries. */
export async function prepareSessionCrewRowMetadataEditV1(input: SessionCrewRowEditInput, host: Readonly<{
  generateId: () => string; readRoleSources: RoleSourceReaderV1; signal?: AbortSignal;
}>) {
  const rowId = 'row' in input ? input.row.rowId ?? host.generateId() : input.rowId;
  const namingRoleId = 'row' in input && !input.row.label ? input.row.roleId : undefined;
  // A saved Role that can't be read leaves the row without its name, as at a Crew's start.
  const roleSourceInventory = namingRoleId && !Object.hasOwn(BUILT_IN_ROLES_V1, namingRoleId)
    ? await host.readRoleSources(host.signal, { roleIds: [namingRoleId] }).catch(() => undefined) : undefined;
  host.signal?.throwIfAborted();
  return <M extends Record<string, unknown>>(metadata: M): M => {
    const row = 'row' in input ? input.row : undefined;
    const selection = row?.roleId && !row.label
      ? resolveRoleSelectionV1({ roleId: row.roleId, roleSourceInventory, sessionRoles: readSessionRolesV1(metadata) ?? undefined })
      : undefined;
    const title = selection?.ok ? selection.selection.name : undefined;
    const edit = row
      ? { kind: 'upsert' as const, row: SessionCrewRowV1Schema.parse({ ...row, rowId, ...(title ? { title } : {}) }) }
      : { kind: 'remove' as const, rowId };
    const next = applySessionCrewRowEditV1(metadata, input.sessionId, edit);
    if (!next) throw new RoleActionRefusalV1('invalid_parameters');
    return next;
  };
}

export type RoleArtifactStoreV1 = Omit<WorkflowDefinitionArtifactOperations, 'create'> & Readonly<{
  create: (input: Parameters<WorkflowDefinitionArtifactOperations['create']>[0]) => Promise<Readonly<{
    artifactId: string; revision: WorkflowArtifactRevisionV1;
    acknowledged?: NonNullable<Awaited<ReturnType<WorkflowDefinitionArtifactOperations['read']>>>;
  }>>;
}>;

/** Reuses the generic host store while obtaining the committed create receipt. */
export function createRoleArtifactStoreV1(operations: RoleArtifactStoreV1): RoleArtifactStoreV1 {
  return operations;
}
export type RoleSourceInventoryV1 = Readonly<{
  status: 'ready' | 'partial';
  entries: readonly RoleActionEntryV1[];
  diagnostics: readonly RoleSourceDiagnosticV1[];
  lockedArtifactIds?: readonly string[];
  /** Roles that stayed behind when this person's Roles went to another computer. */
  leftOut?: readonly RoleLeftOutV1[];
}>;
export type RoleSourceReaderV1 = (signal?: AbortSignal, options?: Readonly<{
  /** Omitted means the complete catalog; otherwise return only the requested Roles. */
  roleIds?: readonly string[];
}>) => Promise<RoleSourceInventoryV1>;
export type RoleSourceReaderParamsV1 = Readonly<{
  artifactStore?: Pick<RoleArtifactStoreV1, 'read' | 'list'>;
  readPluginRoles?: (signal?: AbortSignal) => readonly PluginRoleContributionV1[] | Promise<readonly PluginRoleContributionV1[]>;
  accountId?: string;
  readRawAccountSettings?: () => Promise<Readonly<Record<string, unknown>>>;
}>;

export type RoleArtifactRetentionReceiptV1 = Readonly<{ artifactId: string; expectedRevision: WorkflowArtifactRevisionV1 }>;

/** Typed domain refusal shared by Account and Session Role Action owners. */
export class RoleActionRefusalV1 extends Error {
  constructor(readonly code: string, readonly details?: ActionExecuteFailure['details']) {
    super(code);
  }
}

function refuse(code: string): never {
  throw new RoleActionRefusalV1(code);
}

export type RawRoleSettingsMutationV1 = (mutate: (
  raw: Readonly<Record<string, unknown>>,
) => Readonly<Record<string, unknown>> | Promise<Readonly<Record<string, unknown>>>, signal?: AbortSignal) => Promise<void>;

/** Remove a retained Role's predecessor source through the Account Settings CAS before deleting it. */
export async function prepareAccountRoleArtifactDeletionV1(params: Readonly<{
  artifactId: string;
  readTargetArtifactKind: () => string | undefined | Promise<string | undefined>;
  admittedArtifactKind?: string;
  accountId: string | null;
  rawSettings: Readonly<Record<string, unknown>> | (() => Promise<Readonly<Record<string, unknown>>>);
  mutateRawAccountSettings?: RawRoleSettingsMutationV1;
  expectedRevision?: WorkflowArtifactRevisionV1;
  readTargetArtifactRevision?: () => WorkflowArtifactRevisionV1 | undefined | Promise<WorkflowArtifactRevisionV1 | undefined>;
  signal?: AbortSignal;
}>): Promise<void> {
  if (params.admittedArtifactKind !== undefined && !canBeLegacyRoleArtifactIdV1(params.artifactId)) return;
  const { accountId } = params;
  if (!accountId) refuse('account_settings_content_unavailable');
  const rawSettings = typeof params.rawSettings === 'function' ? await params.rawSettings() : params.rawSettings;
  const inventory = readLegacyRoleInventoryV1(rawSettings, accountId);
  if (inventory.sourceArtifactIds.includes(params.artifactId)) {
    if (!params.mutateRawAccountSettings) refuse('role_source_incomplete');
    if (params.expectedRevision) {
      const current = await params.readTargetArtifactRevision?.();
      if (!current || current.headerVersion !== params.expectedRevision.headerVersion
        || current.bodyVersion !== params.expectedRevision.bodyVersion) refuse('currentness_conflict');
    }
    await params.mutateRawAccountSettings(raw => {
      const current = readLegacyRoleInventoryV1(raw, accountId);
      if (!current.sourceArtifactIds.includes(params.artifactId)) {
        if (!current.sourceIdentitiesComplete) refuse('role_source_incomplete');
        return raw;
      }
      if (!Array.isArray(raw.executionRunsGuidanceEntries)) refuse('role_source_incomplete');
      // Use the migration's stable Account/entry identity, including entries whose
      // payload became malformed after their Artifact was retained. Preserve all neighbors.
      const remaining = raw.executionRunsGuidanceEntries.filter(entry => !readLegacyRoleInventoryV1({
        executionRunsGuidanceEntries: [entry],
      }, accountId).sourceArtifactIds.includes(params.artifactId));
      return { ...raw, executionRunsGuidanceEntries: remaining };
    }, params.signal);
    return;
  }
  if (inventory.sourceIdentitiesComplete) return;
  const targetArtifactKind = params.admittedArtifactKind ?? await params.readTargetArtifactKind();
  if (targetArtifactKind === undefined || targetArtifactKind === ROLE_ARTIFACT_KIND_V1) {
    refuse('role_source_incomplete');
  }
}

/** Internal Action adapter: transport exceptions are not Role-owner refusals. */
export function projectAccountRoleActionRefusalV1(error: unknown): ActionExecuteFailure | null {
  return error instanceof RoleActionRefusalV1 || error instanceof LegacyRolesInventoryIncompleteError
    ? { ok: false, errorCode: error.code, error: error.message,
        ...(error instanceof RoleActionRefusalV1 && error.details !== undefined ? { details: error.details } : {}) }
    : null;
}

/** Session Role writes are served by the live owner of their durable intent outbox. */
export function projectSessionRoleRpcFailureV1(actionId: string, errorCode: string | undefined): ActionExecuteFailure | null {
  if (isSessionCrewRowActionIdV1(actionId) && errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
    return { ok: false, errorCode: 'session_crew_unavailable', error: 'session_crew_unavailable' };
  }
  return actionId.startsWith('session.') && errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
    ? { ok: false, errorCode: 'session_role_runtime_unavailable', error: 'Start or resume the session to change its role.' }
    : null;
}

/** Shared Account source owner; hosts supply only Artifact/settings and plugin projection boundaries. */
export function createRoleSourceReaderV1(params: RoleSourceReaderParamsV1): RoleSourceReaderV1 {
  return async (signal, options) => {
    signal?.throwIfAborted();
    const selectedRoleIds = options?.roleIds === undefined ? undefined : new Set(options.roleIds);
    if (selectedRoleIds?.size === 0) return { status: 'ready', entries: [], diagnostics: [] };
    const customRoleIds = selectedRoleIds ? [...selectedRoleIds]
      .filter(roleId => !Object.hasOwn(BUILT_IN_ROLES_V1, roleId) && !roleId.startsWith('plugin:')) : undefined;
    const artifactEntries: RoleActionEntryV1[] = [];
    const diagnostics: RoleSourceDiagnosticV1[] = [];
    const lockedArtifactIds: string[] = [];
    let artifactCoveragePartial = false;
    let legacyUnavailable = false;
    const appendArtifact = (artifact: Readonly<{
      artifactId: string; header: Readonly<Record<string, unknown>>; body?: unknown; access?: unknown;
    }> & Pick<RoleActionEntryV1, 'owner' | 'ownerDisplayName' | 'canDelete'>, revision: Readonly<{ headerVersion: number; bodyVersion?: number }>) => {
      if (artifact.header.kind !== ROLE_ARTIFACT_KIND_V1) return;
      const role = readStoredRoleBodyV1(artifact.body);
      if (!role || revision.bodyVersion === undefined) {
        diagnostics.push({ source: 'artifact', artifactId: artifact.artifactId, reason: 'invalid_stored_content' });
        return;
      }
      const access = ArtifactCallerAccessV1Schema.parse(artifact.access);
      artifactEntries.push({ roleId: artifact.artifactId, role,
        revision: { headerVersion: revision.headerVersion, bodyVersion: revision.bodyVersion },
        ...(artifact.owner?.kind === 'team' ? { owner: artifact.owner, ownerDisplayName: artifact.ownerDisplayName ?? null,
          ...(artifact.canDelete === undefined ? {} : { canDelete: artifact.canDelete }) } : {}),
        shared: access !== 'owner', viewOnly: access === 'view', migratedFromV0_2: artifact.header.migratedFromV0_2 === true });
    };
    // Full catalogs start independent persistence reads before plugin projection.
    // Merge after sources resolve to retain their canonical precedence and order.
    const artifactRead = (async () => {
      const artifactStore = params.artifactStore;
      if (!artifactStore) return;
      if (customRoleIds) {
        const artifacts = await Promise.all(customRoleIds.map(roleId => artifactStore.read(roleId, signal ? { signal } : undefined)));
        signal?.throwIfAborted();
        for (const artifact of artifacts) if (artifact) appendArtifact(artifact, artifact.revision);
        return;
      }
      let cursor: string | undefined;
      do {
        // The Artifact list owner's maximum page is 500; consume every page.
        const page = await artifactStore.list({ kind: ROLE_ARTIFACT_KIND_V1, coarseKind: 'other', limit: 500, includeBody: true,
          ...(cursor ? { cursor } : {}), ...(signal ? { signal } : {}) });
        if (page.coverage === 'partial') artifactCoveragePartial = true;
        for (const header of page.items) {
          if (header.availability?.kind === 'locked') {
            lockedArtifactIds.push(header.artifactId);
            continue;
          }
          // The Artifact page owns the matching header/body revision and opens
          // their envelopes in a batch. Per-role rereads add latency and can
          // observe a different revision from the listed document.
          appendArtifact(header, header);
        }
        if (page.nextCursor === cursor && page.nextCursor !== undefined) refuse('artifact_list_cursor_invalid');
        cursor = page.nextCursor;
      } while (cursor);
    })();
    const [, rawSettings, pluginRoles] = await Promise.all([
      artifactRead,
      (async (): Promise<Awaited<ReturnType<NonNullable<RoleSourceReaderParamsV1['readRawAccountSettings']>>> | void> => {
        if (!params.accountId || !params.readRawAccountSettings) return;
        if (customRoleIds) {
          // Canonical Artifacts win over retained guidance. Only unresolved
          // selected identities need the legacy Settings fallback.
          await artifactRead;
          if (customRoleIds.every(roleId => artifactEntries.some(entry => entry.roleId === roleId))) return;
        }
        try { return await params.readRawAccountSettings(); }
        catch { signal?.throwIfAborted(); legacyUnavailable = true; }
      })(),
      Promise.resolve().then(() => !selectedRoleIds || [...selectedRoleIds].some(roleId => roleId.startsWith('plugin:'))
        ? params.readPluginRoles?.(signal) ?? [] : []),
    ]);
    const entries: RoleActionEntryV1[] = Object.entries(BUILT_IN_ROLES_V1).map(([roleId, role]) => ({
      roleId, role, shared: false, viewOnly: false, migratedFromV0_2: false,
    }));
    for (const entry of pluginRoles) entries.push({
      roleId: `plugin:${entry.pluginId}/${entry.localId}`, role: entry.role,
      ...(entry.pluginDisplayName ? { pluginDisplayName: entry.pluginDisplayName } : {}),
      shared: false, viewOnly: true, migratedFromV0_2: false,
    });
    for (const entry of artifactEntries) entries.push(entry);
    if (params.accountId && params.readRawAccountSettings) {
      if (legacyUnavailable) diagnostics.push({ source: 'legacy-guidance', reason: 'unavailable' });
      const legacy = rawSettings ? readLegacyRoleInventoryV1(rawSettings, params.accountId) : null;
      diagnostics.push(...(legacy?.diagnostics.map(diagnostic => ({ source: 'legacy-guidance' as const, ...diagnostic })) ?? []));
      for (const entry of legacy?.entries ?? []) {
        if (!entries.some((item) => item.roleId === entry.artifactId)) entries.push({
          roleId: entry.artifactId, role: entry.role, shared: false, viewOnly: false, migratedFromV0_2: true,
        });
      }
    }
    signal?.throwIfAborted();
    return { status: diagnostics.length || artifactCoveragePartial ? 'partial' : 'ready',
      entries: selectedRoleIds ? entries.filter(entry => selectedRoleIds.has(entry.roleId)) : entries, diagnostics,
      ...(lockedArtifactIds.length ? { lockedArtifactIds } : {}) };
  };
}

/** Once retained, the owner's edited Role is authoritative on transfer retry. */
export async function retainAccountRoleArtifactV1(params: LegacyRoleArtifactV1 & Readonly<{
  accountId: string;
  artifactStore: Pick<RoleArtifactStoreV1, 'read' | 'create'>;
  signal?: AbortSignal;
  savedBy?: Parameters<RoleArtifactStoreV1['create']>[0]['savedBy'];
}>): Promise<RoleArtifactRetentionReceiptV1> {
  const { accountId, artifactStore, artifactId, role, signal, savedBy } = params;
  const read = () => artifactStore.read(artifactId, signal ? { signal } : undefined);
  const admitRetained = (artifact: NonNullable<Awaited<ReturnType<typeof read>>>) => {
    if (artifact.header.kind !== ROLE_ARTIFACT_KIND_V1) refuse('artifact_kind_mismatch');
    if (artifact.artifactId !== artifactId || artifact.ownerAccountId !== accountId || artifact.access !== 'owner'
      || !readStoredRoleBodyV1(artifact.body)) refuse('artifact_content_unavailable');
    return { artifactId, expectedRevision: artifact.revision };
  };
  const existing = await read();
  if (existing) return admitRetained(existing);
  try {
    const created = await artifactStore.create({ artifactId,
      header: { ...buildRoleArtifactHeaderV1(role), migratedFromV0_2: true }, body: JSON.stringify(role),
      includeAcknowledgedContent: true,
      ...(savedBy ? { savedBy } : {}), ...(signal ? { signal } : {}) });
    if (!created.acknowledged) refuse('artifact_content_unavailable');
    return admitRetained(created.acknowledged);
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'conflict') throw error;
    const retained = await read();
    if (!retained) throw error;
    return admitRetained(retained);
  }
}

/** One Artifact retention boundary shared by Actions and Account catalog transfer. */
export async function retainLegacyRoleArtifactsV1(params: Readonly<{
  rawSettings: Readonly<Record<string, unknown>>;
  accountId: string;
  artifactStore: Pick<RoleArtifactStoreV1, 'read' | 'create'>;
  signal?: AbortSignal;
  savedBy?: Parameters<RoleArtifactStoreV1['create']>[0]['savedBy'];
}>): Promise<readonly RoleArtifactRetentionReceiptV1[]> {
  const receipts: RoleArtifactRetentionReceiptV1[] = [];
  await retainLegacyRolesV1({ rawSettings: params.rawSettings, accountId: params.accountId,
    ensureRoleArtifact: async entry => { receipts.push(await retainAccountRoleArtifactV1({ ...params, ...entry })); },
  });
  return receipts;
}

export function createAccountRoleActionExecutorV1(params: RoleSourceReaderParamsV1 & Readonly<{
  artifactStore?: RoleArtifactStoreV1;
  readRoleSources?: RoleSourceReaderV1;
  readSettingsOverrides?: (signal?: AbortSignal) => AccountRoleOverridesReadV1 | Promise<AccountRoleOverridesReadV1>;
  generateId: () => string;
  mutateRawAccountSettings?: RawRoleSettingsMutationV1;
  mutateAccountRoleOverrides?: (mutation: RoleOverrideMutationV1, context: ActionExecutorContext) => Promise<void>;
}>): NonNullable<ActionExecutorDeps['roleActionExecute']> {
  const listEntries = params.readRoleSources ?? createRoleSourceReaderV1(params);
  const readWithOverrides = async (signal?: AbortSignal, options?: Parameters<RoleSourceReaderV1>[1]) => {
    const [source, overrides] = await Promise.all([listEntries(signal, options), params.readSettingsOverrides?.(signal)]);
    if (overrides?.status !== 'ready') return source;
    return { ...source, entries: source.entries.map(entry => {
      const override = overrides.overrides[entry.roleId];
      return override ? { ...entry, override } : entry;
    }) };
  };
  const retainLegacy = async (context: ActionExecutorContext) => {
    const { signal } = context;
    const savedBy = artifactSavedByFromActionContextV1(context);
    if (!params.accountId || !params.readRawAccountSettings) return;
    if (!params.artifactStore) refuse('not_authenticated');
    const rawSettings = await params.readRawAccountSettings();
    await retainLegacyRoleArtifactsV1({ rawSettings, accountId: params.accountId, artifactStore: params.artifactStore,
      ...(savedBy ? { savedBy } : {}), ...(signal ? { signal } : {}),
    });
    return rawSettings;
  };
  return async ({ actionId, input, context }) => {
    context.signal?.throwIfAborted();
    RoleActionInputSchemasV1[actionId].parse(input);
    if (actionId === 'roles.list') {
      const { entries, diagnostics, lockedArtifactIds } = await readWithOverrides(context.signal);
      return { items: entries, diagnostics, ...(lockedArtifactIds ? { lockedArtifactIds } : {}) };
    }
    if (actionId === 'roles.get') {
      const request = RoleActionInputSchemasV1[actionId].parse(input);
      const source = await readWithOverrides(context.signal, { roleIds: [request.roleId] });
      const entry = source.entries.find((item) => item.roleId === request.roleId);
      const roleLeftOut = entry ? undefined : listRolesLeftOutV1(source).find(item => item.roleId === request.roleId);
      if (roleLeftOut) throw new RoleActionRefusalV1('role_target_unavailable', { roleLeftOut });
      if (!entry) refuse(source.status === 'partial' ? 'role_source_incomplete' : 'role_target_unavailable');
      return entry;
    }
    if (!actionId.startsWith('roles.')) refuse('unsupported_action');
    if (actionId === 'roles.override.set' || actionId === 'roles.override.reset') {
      if (!params.mutateAccountRoleOverrides) refuse('not_authenticated');
      const request = RoleActionInputSchemasV1[actionId].parse(input);
      await params.mutateAccountRoleOverrides(actionId === 'roles.override.reset'
        ? { kind: 'reset', roleId: request.roleId }
        : { kind: 'set', override: RoleActionInputSchemasV1['roles.override.set'].parse(input) }, context);
      return { updated: true };
    }
    if (!params.artifactStore) refuse('not_authenticated');
    const request = RoleActionInputSchemasV1[actionId].parse(input);
    if ('roleId' in request && request.roleId && (Object.hasOwn(BUILT_IN_ROLES_V1, request.roleId) || request.roleId.startsWith('plugin:'))) refuse('role_read_only');
    // Deletion requires the retained target, not an import of every neighboring
    // guidance entry. Incomplete unrelated payloads must not prevent its removal.
    const retainedRawSettings = actionId === 'roles.delete' && params.accountId && params.readRawAccountSettings
      ? await params.readRawAccountSettings() : await retainLegacy(context);
    if (actionId === 'roles.create') {
      const request = RoleActionInputSchemasV1[actionId].parse(input);
      const roleId = request.roleId ?? params.generateId();
      if (Object.hasOwn(BUILT_IN_ROLES_V1, roleId) || roleId.startsWith('plugin:')) refuse('role_read_only');
      try {
        const created = await params.artifactStore.create({ artifactId: roleId, ...(request.owner ? { owner: request.owner } : {}),
          header: buildRoleArtifactHeaderV1(request.role), body: JSON.stringify(request.role), savedBy: artifactSavedByFromActionContextV1(context), ...(context.signal ? { signal: context.signal } : {}) });
        return { roleId: created.artifactId, revision: created.revision };
      } catch (error) {
        if (readRecord(error).code === 'conflict') refuse('currentness_conflict');
        throw error;
      }
    }
    if (actionId === 'roles.delete') {
      const request = RoleActionInputSchemasV1[actionId].parse(input);
      const existing = await params.artifactStore.read(request.roleId, context.signal ? { signal: context.signal } : undefined);
      if (!existing || existing.header.kind !== ROLE_ARTIFACT_KIND_V1) refuse('role_target_unavailable');
      if (existing.revision.headerVersion !== request.expectedRevision.headerVersion
        || existing.revision.bodyVersion !== request.expectedRevision.bodyVersion) refuse('currentness_conflict');
      if (retainedRawSettings && params.accountId) await prepareAccountRoleArtifactDeletionV1({
        artifactId: request.roleId, readTargetArtifactKind: () => ROLE_ARTIFACT_KIND_V1, accountId: params.accountId, rawSettings: retainedRawSettings,
        expectedRevision: request.expectedRevision, readTargetArtifactRevision: () => existing.revision,
        mutateRawAccountSettings: params.mutateRawAccountSettings,
        signal: context.signal,
      });
      const deleted = await params.artifactStore.delete(request.roleId, { expectedRevision: request.expectedRevision,
        ...(context.signal ? { signal: context.signal } : {}) });
      if (!deleted.ok) refuse(deleted.errorCode === 'version_mismatch' ? 'currentness_conflict' : deleted.errorCode);
      return { deleted: true };
    }
    if (actionId === 'roles.update') {
      const request = RoleActionInputSchemasV1[actionId].parse(input);
      const existing = await params.artifactStore.read(request.roleId, context.signal ? { signal: context.signal } : undefined);
      if (!existing || existing.header.kind !== ROLE_ARTIFACT_KIND_V1) refuse('role_target_unavailable');
      const updated = await params.artifactStore.update({ artifactId: request.roleId, expectedRevision: request.expectedRevision,
        header: { ...existing.header, ...buildRoleArtifactHeaderV1(request.role) }, body: JSON.stringify(request.role), savedBy: artifactSavedByFromActionContextV1(context), ...(context.signal ? { signal: context.signal } : {}) });
      if (!updated.ok) refuse(updated.errorCode === 'version_mismatch' ? 'currentness_conflict' : updated.errorCode);
      return { roleId: request.roleId, revision: updated.revision };
    }
    return refuse('unsupported_action');
  };
}

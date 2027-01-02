import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AxiosResponse } from 'axios';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import axios from '@/api/client/credentialAxios';
import { readWithSessionStartHomeWait } from '@/api/client/silentHomeWait';

import {
  PROJECT_ACCOUNT_ROWS_ROUTE_V1, PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1,
  ProjectAccountRowInvalidParamsResponseV1Schema, ProjectAccountRowInternalErrorResponseV1Schema,
  ProjectAccountRowListResponseV1Schema, ProjectAccountRowReadResponseV1Schema, ProjectAccountRowMutationRequestV1Schema,
  ProjectAccountRowMutationResponseV1Schema,
  assertProjectAccountRowPayloadBindingV1, ProjectAccountWorkspaceRefV1Schema, type ProjectAccountWorkspaceRefV1,
  buildProjectAccountRowPhysicalKeyV1, isProjectAccountDemandOnlyRowKindV1,
  type ProjectAccountRowKeyV1, type ProjectAccountRowPayloadV1,
  type ProjectAccountOrganizationV1,
  type ProjectAccountRowMutationRequestV1, type ProjectAccountRowMutationResponseV1,
  type ProjectAccountRowListRequestV1, type ProjectAccountRowV1,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import {
  assertIndexedProjectAccountSnapshotTransition, assertProjectAccountSnapshotTransition, parseIndexedProjectAccountSnapshotV1, parseProjectAccountSnapshotV1,
  type ProjectAccountSnapshotV1,
} from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import { createProjectAccountRowCipherV1, createProjectAccountRowReaderV1, ProjectAccountRowOpenErrorV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { readAccountEncryptionModeOnce } from '@/api/client/accountEncryptionMode';
import { peekObservedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { logger } from '@/ui/logger';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration } from '@/configuration';
import { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import type { StoredCredentials } from '@/persistence';
import { AccountSettingsEncryptionMaterialUnavailableError, hasUsableAccountSettingsEncryptionMaterial,
  readRotatedSettingsEncryption } from '@/settings/accountSettings/accountSettingsEncryptionMaterial';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveWorkspaceRefById } from '@/workspaces/workspaceRefsV1';
import { createWorkspaceRefResolverV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { isPromptStackSystemAppendPlacementV1 } from '@happier-dev/protocol/prompts/library/promptPlacementV1';
import { migrateStackSkillRulesV1, readStackSkillIdsV1, unconsumedStackSkillEntriesV1 } from '@happier-dev/protocol/prompts/library/skills/convertStackSkillEntriesV1';
import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { readRestrictedProjectCopyRequestRows } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { runTracedExternalActionStage } from '@/daemon/externalActions/externalActionPhase';
import { timeWebLatencyPhase } from '@/daemon/externalActions/webLatencyTrace';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { homeInterruption, type HomeInterruption } from '@/api/client/retryHomeOperation';
import { createHttpStatusError, isAuthenticationError, isAuthenticationStatus, readServerRefusalCode } from '@/api/client/httpStatusError';
import type { ProjectSessionDefaultsV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import { createActionExecuteFailureError, isActionExecuteFailure, readActionErrorCodeV1, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import {
  activeProjectAccountRowsSnapshot as active,
  publishActiveProjectAccountRowsSnapshot,
  withdrawActiveProjectAccountRowsSnapshot,
} from './activeProjectAccountRowsSnapshot';
export { getActiveProjectAccountRowsSnapshot, subscribeActiveProjectAccountRowsSnapshot, withdrawActiveProjectAccountRowsSnapshot,
  type ProjectAccountRowsSnapshotListener } from './activeProjectAccountRowsSnapshot';

const projectRowListAnswer = answerReader(ProjectAccountRowListResponseV1Schema);
const projectRowReadAnswer = answerReader(ProjectAccountRowReadResponseV1Schema);
const projectRowMutationAnswer = answerReader(ProjectAccountRowMutationResponseV1Schema);

export type OpenedProjectAccountRow = Readonly<{ key: ProjectAccountRowKeyV1; revision: number; payload: ProjectAccountRowPayloadV1 | null }>;
function payloadHasKind<K extends ProjectAccountRowKeyV1['kind']>(payload: ProjectAccountRowPayloadV1, kind: K):
  payload is Extract<ProjectAccountRowPayloadV1, { key: { kind: K } }> {
  return payload.key.kind === kind;
}
export type ActiveProjectAccountRowsSnapshot = ProjectAccountSnapshotV1 & Readonly<{
  source: 'network';
  accountMode: 'plain' | 'e2ee';
  organizations: readonly Readonly<{
    key: Extract<ProjectAccountRowKeyV1, { kind: 'project-organization' }>;
    revision: number;
    value: ProjectAccountOrganizationV1;
  }>[];
  rows: readonly OpenedProjectAccountRow[];
  graphRevision: number | 'absent';
  loadedAtMs: number;
  scopeKey: string;
}>;
function replaceProjectFacts<T>(previous: readonly T[], incoming: readonly T[], changed: ReadonlySet<string>, order: Iterable<string>, identity: (value: T) => string): readonly T[] {
  if (changed.size === 0) return previous;
  const facts = new Map(previous.map(value => [identity(value), value]));
  const replacements = new Map(incoming.filter(value => changed.has(identity(value))).map(value => [identity(value), value]));
  for (const key of changed) {
    const replacement = replacements.get(key);
    if (replacement === undefined) facts.delete(key); else facts.set(key, replacement);
  }
  // Tombstones retain their physical slot; restoring one also restores its
  // projection position rather than appending after unaffected facts.
  const result: T[] = [];
  for (const key of order) {
    const fact = facts.get(key);
    if (fact !== undefined) result.push(fact);
  }
  return result;
}
function mergeProjectSnapshots(previous: ActiveProjectAccountRowsSnapshot, incoming: ActiveProjectAccountRowsSnapshot): ActiveProjectAccountRowsSnapshot {
  const rows = new Map(previous.rows.map(row => [buildProjectAccountRowPhysicalKeyV1(row.key), row]));
  const refs = new Set<string>();
  const organizations = new Set<string>();
  let graphChanged = false;
  for (const row of incoming.rows) {
    const identity = buildProjectAccountRowPhysicalKeyV1(row.key);
    const known = rows.get(identity);
    if (!known || row.revision > known.revision) {
      rows.set(identity, row);
      if (row.key.kind === 'workspace-ref') refs.add(identity);
      else if (row.key.kind === 'project-organization') organizations.add(identity);
      else if (row.key.kind === 'relationship-graph') graphChanged = true;
    }
  }
  // Admitted rows and their projected facts are immutable within a revision.
  if (refs.size === 0 && organizations.size === 0 && !graphChanged) return previous;
  const workspaceRefs = replaceProjectFacts(previous.workspaceRefs, incoming.workspaceRefs, refs, rows.keys(),
    ref => buildProjectAccountRowPhysicalKeyV1({ kind: 'workspace-ref', serverId: ref.serverId, id: ref.id }));
  const relationships = graphChanged ? incoming.relationships : previous.relationships;
  // Organization updates cannot change topology. Validate the winning graph
  // and endpoints together only when one of those domains actually changed.
  const topology = refs.size > 0 || graphChanged ? parseProjectAccountSnapshotV1({ workspaceRefs, relationships }) : previous;
  return { ...incoming, workspaceRefs: topology.workspaceRefs, relationships: topology.relationships,
    rows: [...rows.values()], graphRevision: graphChanged ? incoming.graphRevision : previous.graphRevision,
    organizations: replaceProjectFacts(previous.organizations, incoming.organizations, organizations, rows.keys(),
      organization => buildProjectAccountRowPhysicalKeyV1(organization.key)) };
}
function publish(snapshot: ActiveProjectAccountRowsSnapshot): ActiveProjectAccountRowsSnapshot;
function publish(snapshot: null): null;
function publish(snapshot: ActiveProjectAccountRowsSnapshot | null): ActiveProjectAccountRowsSnapshot | null {
  const previous = active;
  if (snapshot === previous) return previous;
  if (snapshot && previous?.scopeKey === snapshot.scopeKey) {
    snapshot = mergeProjectSnapshots(previous, snapshot);
  }
  publishActiveProjectAccountRowsSnapshot(snapshot);
  return snapshot;
}
function rowError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
/** Private admitted Session custody, separate from a finite Action's signed HTTP port. */
export type ProjectAccountSessionCustody = Readonly<{ serverId: string; accountId: string; serverHttpBaseUrl: string; isCurrent(): Promise<boolean> }>;
export type CarriedProjectAccountRows = Readonly<{
  accountId: string;
  accountMode: 'plain' | 'e2ee';
  rows: import('@happier-dev/protocol/projects/projectAccountRowsV1').StartProjectV1['rows'];
  assertCurrent(): Promise<void>;
}>;
export type ProjectAccountRowsInput = Readonly<({ credentials: StoredCredentials; sessionCustody?: ProjectAccountSessionCustody; authorization?: never; effectActionId?: never; carriedProject?: never }
  | { credentials?: never; sessionCustody?: never; authorization: ExternalActionExecutionAuthorizationV1; effectActionId: string; carriedProject?: never }
  | { credentials?: never; sessionCustody?: never; authorization?: never; effectActionId?: never; carriedProject: CarriedProjectAccountRows })
  & { serverId?: string; signal?: AbortSignal;
    /** Installed Account owners may establish or recover the global projection. Other raw reads must match its scope. */
    publication?: 'installed';
    /** A host-owned effect also retains its captured Machine/lifecycle authority at each HTTP admission. */
    assertCurrentAuthority?: () => Promise<void> }>;
export type ProjectLiveAccountRowsInput = Exclude<ProjectAccountRowsInput, { carriedProject: CarriedProjectAccountRows }>;
type ProjectAccountRowKinds = Readonly<NonNullable<ProjectAccountRowListRequestV1['kinds']>>;
type ProjectAccountRowListSelection = Omit<ProjectAccountRowListRequestV1, 'kinds'> & Readonly<{ kinds?: ProjectAccountRowKinds }>;
export type ProjectAccountRowsSelection = Readonly<{ key: ProjectAccountRowKeyV1 }>
  | Readonly<{ kinds: ProjectAccountRowKinds; serverId?: string }>;
export type ProjectAccountRowsReadInput = ProjectAccountRowsInput & (
  Readonly<{ selection: ProjectAccountRowsSelection; changedKeys?: never }>
  // Only the installed owner establishes or recovers completeness. A finite
  // requester must name its projection, even when its Account is installed.
  | Readonly<{ publication: 'installed'; sessionCustody?: never; authorization?: never; carriedProject?: never; selection?: never;
    changedKeys?: readonly ProjectAccountRowKeyV1[] }>
);
export type ProjectRuntimeAccountAccess = Readonly<{ credentials: StoredCredentials; sessionCustody?: ProjectAccountSessionCustody; accountAuthorization?: never; carriedProject?: never }>
  | Readonly<{ credentials?: never; sessionCustody?: never; accountAuthorization: ExternalActionExecutionAuthorizationV1; carriedProject?: never }>
  | Readonly<{ credentials?: never; sessionCustody?: never; accountAuthorization?: never; carriedProject: CarriedProjectAccountRows }>;

export type ProjectLiveRuntimeAccountAccess = Exclude<ProjectRuntimeAccountAccess, { carriedProject: CarriedProjectAccountRows }>;

/** Preparation reads spend the captured root, which may enclose an approved unsigned effect. */
export function projectRuntimeAccountRowsInput(runtime: ProjectRuntimeAccountAccess): ProjectAccountRowsInput {
  if (runtime.carriedProject) return { carriedProject: runtime.carriedProject };
  return runtime.accountAuthorization ? { authorization: runtime.accountAuthorization,
    effectActionId: runtime.accountAuthorization.binding.actionId }
    : { credentials: runtime.credentials, ...(runtime.sessionCustody ? { sessionCustody: runtime.sessionCustody } : {}) };
}
type ReadInput = ProjectAccountRowsInput;
async function assertRequesterCurrent(input: ReadInput): Promise<void> {
  await input.carriedProject?.assertCurrent();
  await input.assertCurrentAuthority?.();
  if (input.sessionCustody && (!await input.sessionCustody.isCurrent()
    || input.serverId && !await isServerProfileHomeIdentity(input.sessionCustody.serverId, input.serverId))) {
    // The person sees this step: the admitted Session custody these rows are read with is no longer current.
    throw Object.assign(rowError('project_requester_authority_unavailable'), { failureCause: { phase: 'project_rows.requester_custody',
      errorClass: 'Error', errorCode: 'project_requester_authority_unavailable', httpStatus: null } });
  }
  input.signal?.throwIfAborted();
  if (!input.authorization) return;
  if (readRestrictedProjectCopyRequestRows(input.authorization)) {
    const binding = input.authorization.binding;
    if (binding.actionId !== input.effectActionId || binding.serverIdentityId !== input.serverId) {
      throw rowError('project_requester_authority_unavailable');
    }
    return;
  }
  const account = input.authorization.requesterAccountProjection;
  const http = input.authorization.requesterHttpProjection;
  // An API-token root carries requester content only when its admission
  // projected it; without that projection the person must grant content access.
  if ('credentialId' in input.authorization.binding && (!account || input.authorization.binding.accountEncryptionMode !== undefined
    && account.accountEncryptionMode !== input.authorization.binding.accountEncryptionMode)) throw rowError('requester_account_material_unavailable');
  if (!account || !http || account.accountId !== input.authorization.binding.accountId || http.accountId !== account.accountId
    || account.serverId !== http.serverId || input.serverId && !await isServerProfileHomeIdentity(account.serverId, input.serverId)
    || http.accountEncryptionMode !== undefined && account.accountEncryptionMode !== http.accountEncryptionMode
    || input.authorization.binding.accountEncryptionMode !== undefined && account.accountEncryptionMode !== input.authorization.binding.accountEncryptionMode
    || !await account.isCurrent() || !await http.isCurrent()) throw rowError('project_requester_authority_unavailable');
  input.signal?.throwIfAborted();
}
async function requestHeaders(input: ReadInput, path: string, body: unknown) {
  await assertRequesterCurrent(input);
  if (input.carriedProject || readRestrictedProjectCopyRequestRows(input.authorization)) throw rowError('requester_account_material_unavailable');
  if (!input.authorization) return headers(input.credentials);
  const result = await input.authorization.requesterHttpProjection!.createRequestHeaders({
    effectActionId: input.effectActionId, method: 'POST', path, body, ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!result) throw rowError('project_requester_authority_unavailable');
  return { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...result, 'Content-Type': 'application/json' };
}
function baseUrl(input: ReadInput) { return input.authorization?.requesterHttpProjection?.serverHttpBaseUrl
  ?? input.sessionCustody?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(); }
function scopeKey(input: ReadInput) {
  return `${input.serverId ?? configuration.activeServerId}:${input.carriedProject?.accountId ?? input.authorization?.binding.accountId ?? input.sessionCustody?.accountId
    ?? resolveAccountSettingsScopeKey(input.credentials!)}`;
}
function canPublish(input: ReadInput): boolean {
  // Credentials alone establish read authority, never a new daemon Account scope.
  return !input.carriedProject && !input.authorization && !input.sessionCustody
    && (input.publication === 'installed' || active?.scopeKey === scopeKey(input));
}
/** Installed consumers may borrow the projection owned by the Machine Account feed. */
export async function readInstalledProjectAccountRowsSnapshot(input: ReadInput): Promise<ActiveProjectAccountRowsSnapshot | null> {
  const snapshot = active;
  const serverId = configuration.activeServerId;
  if (!snapshot || input.authorization || input.sessionCustody || !input.credentials
    || snapshot.scopeKey !== scopeKey({ ...input, serverId })) return null;
  if (input.serverId && input.serverId !== serverId && !await isServerProfileHomeIdentity(serverId, input.serverId)) return null;
  await assertRequesterCurrent(input);
  return active?.scopeKey === snapshot.scopeKey ? active : null;
}

async function withSnapshotReadFailurePolicy<T>(input: ReadInput, read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    // Transient refresh failure retains accepted rows; hard admission/content refusal withdraws them.
    if (!classifyServerEndpointError(error).retryable
      && canPublish(input) && (!active || active.scopeKey === scopeKey(input))) withdrawActiveProjectAccountRowsSnapshot();
    throw error;
  }
}
function acceptSnapshot(input: ReadInput & Readonly<{ selection?: ProjectAccountRowsSelection }>, snapshot: ActiveProjectAccountRowsSnapshot) {
  if (input.selection) {
    // An isolated ref deletion cannot be merged against an older graph. Only
    // complete topology reads may refresh its installed projection; finite
    // refs/organization consumers still receive their freshly admitted rows.
    const selection = input.selection;
    const completeTopology = !('key' in selection) && !selection.serverId
      && selection.kinds.includes('workspace-ref') && selection.kinds.includes('relationship-graph');
    if (completeTopology && canPublish(input) && active?.scopeKey === snapshot.scopeKey) publish(snapshot);
    return snapshot;
  }
  return canPublish(input) ? publish(snapshot) : snapshot;
}
async function acceptMutationSnapshot(input: ReadInput, snapshot: ActiveProjectAccountRowsSnapshot) {
  // A retained requester Session writes with its own Account custody. Its
  // acknowledged rows also settle an already installed projection of that
  // same Account/Home; private reads still cannot establish that projection.
  const installed = active;
  if (input.sessionCustody && installed
    && installed.scopeKey === `${configuration.activeServerId}:${resolveAccountSettingsScopeKey(input.credentials)}`
    && await isServerProfileHomeIdentity(configuration.activeServerId, input.serverId ?? input.sessionCustody.serverId)
    && active?.scopeKey === installed.scopeKey) {
    publish({ ...snapshot, scopeKey: installed.scopeKey });
    return snapshot;
  }
  return acceptSnapshot(input, snapshot);
}
function selectedProjection(snapshot: ActiveProjectAccountRowsSnapshot, selection: ProjectAccountRowsSelection) {
  if ('key' in selection) {
    const key = selection.key;
    if (key.kind === 'workspace-ref') return resolveWorkspaceRefById(snapshot.workspaceRefs, key.id, key.serverId);
    if (key.kind === 'relationship-graph') return snapshot.relationships;
    if (isProjectAccountDemandOnlyRowKindV1(key.kind)) return snapshot.rows.find(row =>
      buildProjectAccountRowPhysicalKeyV1(row.key) === buildProjectAccountRowPhysicalKeyV1(key));
    const identity = buildProjectAccountRowPhysicalKeyV1(key);
    return snapshot.organizations.find(row => buildProjectAccountRowPhysicalKeyV1(row.key) === identity);
  }
  // The installed owner already projects these domains. A refs-only fence must
  // not scan unrelated organization rows merely to observe its selected refs.
  return {
    workspaceRefs: selection.kinds.includes('workspace-ref')
      ? selection.serverId ? snapshot.workspaceRefs.filter(ref => ref.serverId === selection.serverId) : snapshot.workspaceRefs : undefined,
    relationships: selection.kinds.includes('relationship-graph') ? snapshot.relationships : undefined,
    organizations: selection.kinds.includes('project-organization')
      ? selection.serverId ? snapshot.organizations.filter(row => row.key.serverId === selection.serverId) : snapshot.organizations : undefined,
  };
}
function headers(credentials: StoredCredentials) {
  return { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' };
}
/**
 * `identity` (snapshot reads only) borrows the held Account observation.
 * An encrypted mutation admits its writer from fresh Account currentness.
 */
async function readMode(input: ReadInput, usage: 'identity' | 'fresh-authority' = 'fresh-authority'): Promise<'plain' | 'e2ee'> {
  await assertRequesterCurrent(input);
  if (input.authorization) {
    return input.authorization.requesterAccountProjection!.accountEncryptionMode;
  }
  if (input.carriedProject) return input.carriedProject.accountMode;
  const result = await readAccountEncryptionModeOnce({
    credentials: input.credentials, usage,
    ...(input.credentials ? { scope: { token: input.credentials.token, serverBaseUrl: baseUrl(input), signal: input.signal } } : {}),
    request: () => axios.get(`${baseUrl(input)}/v1/account/encryption`, {
    headers: headers(input.credentials), validateStatus: () => true, ...(input.signal ? { signal: input.signal } : {}),
  }) });
  if (result.kind === 'http_error') {
    const { status, refusalCode } = result;
    const message = 'Project Account mode is unavailable';
    if (status < 500) throw createHttpStatusError(status, message, 'project_account_mode_unavailable');
    throw createHttpStatusError(status, message, refusalCode ?? 'project_account_rows_unavailable', refusalCode ?? null);
  }
  if (result.kind !== 'resolved') throw rowError('project_account_mode_unavailable');
  if (result.mode === 'e2ee' && !hasUsableAccountSettingsEncryptionMaterial(input.credentials)) throw new AccountSettingsEncryptionMaterialUnavailableError(
    'These Projects are encrypted, and this computer does not have the key to open them. Run this on a computer signed in with your own Account key to use them.');
  return result.mode;
}
async function resolveProjectRowReadStorage(input: ReadInput, credentials: StoredCredentials) {
  try {
    return await resolveCliAccountContentStorageContext({ credentials, usage: 'identity',
      serverBaseUrl: baseUrl(input), signal: input.signal, predecessor: 'read' });
  } catch (error) {
    if (readActionErrorCodeV1(error) === 'account_storage_currentness_unavailable') throw new PairingContentRelinkRequiredError();
    throw error;
  }
}
async function prepareRowReader(input: ReadInput, mode: 'plain' | 'e2ee') {
  const projection = input.authorization?.requesterAccountProjection?.projectAccountRowCipher;
  if (projection) return projection;
  const credentials = input.credentials;
  if (mode === 'plain') return createProjectAccountRowReaderV1({ mode });
  if (!credentials) throw new AccountSettingsEncryptionMaterialUnavailableError();
  if (!readRotatedSettingsEncryption(credentials)) {
    return createProjectAccountRowReaderV1({ mode, material: resolveCliAccountScopedCryptoMaterial(credentials) });
  }
  const admitted = await resolveProjectRowReadStorage(input, credentials);
  await assertRequesterCurrent(input);
  if (admitted.mode !== mode) throw rowError('project_account_mode_mismatch');
  return createProjectAccountRowReaderV1({ mode, material: admitted.material, readPredecessorHistory: admitted.readPredecessorHistory });
}
async function prepareRowWriter(input: ReadInput, mode: 'plain' | 'e2ee') {
  if (input.authorization) {
    const projected = input.authorization.requesterAccountProjection?.projectAccountRowCipher;
    if (!projected?.seal) throw rowError('project_requester_authority_unavailable');
    return { open: projected.open, seal: projected.seal };
  }
  if (input.carriedProject) throw rowError('requester_account_material_unavailable');
  if (mode === 'plain') return createProjectAccountRowCipherV1({ mode, material: null });
  const admitted = await resolveCliAccountContentStorageContext({ credentials: input.credentials, serverBaseUrl: baseUrl(input),
    signal: input.signal, predecessor: 'read' });
  await assertRequesterCurrent(input);
  if (admitted.mode !== mode) throw rowError('project_account_mode_mismatch');
  return createProjectAccountRowCipherV1({ mode, material: admitted.material,
    writePolicy: admitted.admittedWritePolicy, randomBytes: n => new Uint8Array(randomBytes(n)) });
}
export type OpenedProjectAccountRowMutationRequest = Readonly<{
  mutations: readonly Readonly<{
    key: ProjectAccountRowKeyV1;
    expectedRevision: number | 'absent';
    payload: ProjectAccountRowPayloadV1 | null;
  }>[];
  expectedRefs: ProjectAccountRowMutationRequestV1['expectedRefs'];
  topologyChange: boolean;
}>;
export type OpenedProjectAccountRowMutationResponse = Exclude<ProjectAccountRowMutationResponseV1, { status: 'updated' }>
  | (Extract<ProjectAccountRowMutationResponseV1, { status: 'updated' }> & Readonly<{ openedRows: readonly OpenedProjectAccountRow[] }>);
function projectRowsHttpRefusal(response: Readonly<{ status: number; data: unknown }>, phase: 'project_rows.read' | 'project_rows.write') {
  const routeError = response.status === 400 ? ProjectAccountRowInvalidParamsResponseV1Schema
    : response.status === 500 ? ProjectAccountRowInternalErrorResponseV1Schema : undefined;
  const typedCode = routeError
    ? routeError.safeParse(response.data).data?.error
    : readServerRefusalCode(response.data);
  const errorCode = typedCode ?? 'project_account_rows_unavailable';
  const authReason = isAuthenticationStatus(response.status) && response.data && typeof response.data === 'object'
    ? Reflect.get(response.data, 'authorizationRefusal') : undefined;
  const error = Object.assign(createHttpStatusError(response.status, 'Project rows are unavailable', errorCode, typedCode ?? null), {
    failureCause: readActionFailureCauseV1({ phase, errorClass: 'HttpStatusError', errorCode,
      httpStatus: response.status, nativeErrorReason: authReason }),
  });
  return { typedCode, error };
}

async function submitOpenedRows(input: ReadInput & Readonly<{ request: OpenedProjectAccountRowMutationRequest }>, mode: 'plain' | 'e2ee'): Promise<OpenedProjectAccountRowMutationResponse> {
  if (input.carriedProject) assertProjectAccountRowsWritable(input);
  const cipher = input.request.mutations.some(mutation => mutation.payload !== null) ? await prepareRowWriter(input, mode) : null;
  const request = ProjectAccountRowMutationRequestV1Schema.parse({
    ...input.request,
    mutations: input.request.mutations.map(mutation => ({
      key: mutation.key, expectedRevision: mutation.expectedRevision,
      content: mutation.payload === null ? null : cipher!.seal(assertProjectAccountRowPayloadBindingV1(mutation.key, mutation.payload)),
    })),
  });
  input.signal?.throwIfAborted();
  const path = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`;
  const admittedHeaders = await requestHeaders(input, path, request);
  const response = await axios.post<unknown>(`${baseUrl(input)}${path}`, request, {
    headers: admittedHeaders, validateStatus: () => true, ...(input.signal ? { signal: input.signal } : {}),
  }).catch((error: unknown) => {
    if (isAuthenticationError(error)) throw error;
    throw rowError('project_account_row_outcome_unknown');
  });
  if (response.status !== 200) {
    // The Home authenticates, and strictly decodes for a 400, before it enters the write transaction.
    if (response.status === 400 || isAuthenticationStatus(response.status)) {
      const { typedCode, error } = projectRowsHttpRefusal(response, 'project_rows.write');
      if (typedCode || response.status !== 400) throw createActionExecuteFailureError({
        ok: false, errorCode: typedCode ?? 'project_account_rows_unavailable', error: error.message,
        failureCause: error.failureCause, effectAttempted: false,
      });
    }
    throw rowError('project_account_row_outcome_unknown');
  }
  try {
    const result = projectRowMutationAnswer.parse(response.data);
    if (result.status !== 'updated') return result;
    const pending = new Map(input.request.mutations.map(mutation => [buildProjectAccountRowPhysicalKeyV1(mutation.key), mutation]));
    const openedRows = result.rows.map(row => {
      const identity = buildProjectAccountRowPhysicalKeyV1(row.key);
      const mutation = pending.get(identity);
      if (!mutation || row.revision !== (mutation.expectedRevision === 'absent' ? 0 : mutation.expectedRevision + 1)) {
        throw rowError('project_account_row_acknowledgement_invalid');
      }
      pending.delete(identity);
      if (row.content !== null && !cipher) throw rowError('project_account_row_acknowledgement_invalid');
      const payload = row.content === null ? null : cipher!.open(row.key, row.content);
      if (!isDeepStrictEqual(payload, mutation.payload === null ? null : assertProjectAccountRowPayloadBindingV1(mutation.key, mutation.payload))) {
        throw rowError('project_account_row_acknowledgement_invalid');
      }
      return { key: row.key, revision: row.revision, payload };
    });
    if (pending.size !== 0) throw rowError('project_account_row_acknowledgement_invalid');
    // This validated receipt belongs to the captured admitted write, even if
    // observation retires while it returns. New reads/effects still re-admit.
    return { ...result, openedRows };
  } catch { throw rowError('project_account_row_outcome_unknown'); }
}
/** Physical batch port shared by semantic owners and the bounded retained-data cutover. */
export async function mutateProjectAccountRows(input: ReadInput & Readonly<{
  request: OpenedProjectAccountRowMutationRequest;
  /** A semantic owner can publish its acknowledged transition without reopening the network after commit. */
  snapshot?: ActiveProjectAccountRowsSnapshot;
}>): Promise<OpenedProjectAccountRowMutationResponse> {
  if (input.snapshot && input.snapshot.scopeKey !== scopeKey(input)) throw rowError('project_requester_authority_unavailable');
  return await runWithServerHttpBaseUrl(resolveServerHttpBaseUrl(), async () => {
    const result = await submitOpenedRows(input, await readMode(input));
    if (result.status === 'updated' && input.snapshot) await acceptMutationSnapshot(input, applyAcknowledgedRows(input.snapshot, result.openedRows));
    return result;
  });
}
async function fetchStoredRows(input: ReadInput, selection: ProjectAccountRowListSelection | Readonly<{ key: ProjectAccountRowKeyV1 }>): Promise<readonly ProjectAccountRowV1[]> {
  const path = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/${'key' in selection ? 'read' : 'list'}`;
  const admittedHeaders = await timeWebLatencyPhase('projectRows.requestAdmission', () => requestHeaders(input, path, selection));
  const base = baseUrl(input);
  const send = (signal?: AbortSignal) => readWithSessionStartHomeWait(base, { signal }, timeout =>
    axios.post<unknown>(`${base}${path}`, selection, {
      headers: admittedHeaders, validateStatus: () => true, ...(signal ? { signal } : {}),
      ...(timeout !== undefined ? { timeout } : {}),
    }));
  const response = await timeWebLatencyPhase('projectRows.http', () => 'key' in selection || selection.kinds?.includes('project-keyword-lists')
    ? send(input.signal) : readHeldSessionProjectRowList(input, selection, send));
  // The predecessor Home has no Project-row route. Keep unsupported distinct
  // from an empty census; explicit accepted Project addresses must still refuse.
  if (response.status === 404) throw rowError('project_account_rows_unsupported');
  if (response.status !== 200) throw projectRowsHttpRefusal(response, 'project_rows.read').error;
  let selectedRows: readonly ProjectAccountRowV1[];
  if ('key' in selection) {
    const result = projectRowReadAnswer.parse(response.data);
    if (result.status === 'present') {
      if (buildProjectAccountRowPhysicalKeyV1(result.row.key) !== buildProjectAccountRowPhysicalKeyV1(selection.key)) {
        throw rowError('project_account_row_invalid');
      }
      selectedRows = [result.row];
    } else if (result.status === 'deleted') selectedRows = [{ key: selection.key, revision: result.revision, content: null }];
    else if (result.status === 'absent') selectedRows = [];
    else throw rowError(`project_account_rows_${result.status}`);
  } else {
    const result = projectRowListAnswer.parse(response.data);
    if (result.status !== 'listed') throw rowError(`project_account_rows_${result.status}`);
    selectedRows = result.rows;
  }
  return selectedRows;
}
async function openFetchedRows(input: ReadInput, mode: 'plain' | 'e2ee', selectedRows: readonly ProjectAccountRowV1[]): Promise<readonly OpenedProjectAccountRow[]> {
  await timeWebLatencyPhase('projectRows.responseAdmission', () => assertRequesterCurrent(input));
  const contents = selectedRows.flatMap(row => {
    if (row.content === null) return [];
    if ((mode === 'plain') !== (row.content.t === 'plain')) {
      logger.warnLocalFile('[Project Rows] Open failed', { code: 'project_account_mode_mismatch', rowKind: row.key.kind });
      throw rowError('project_account_mode_mismatch');
    }
    return [{ key: row.key, content: row.content }];
  });
  if (contents.length === 0) return selectedRows.map(row => ({ key: row.key, revision: row.revision, payload: null }));
  const reader = await prepareRowReader(input, mode);
  let payloads: readonly ProjectAccountRowPayloadV1[];
  try {
    payloads = reader.openStoredRows ? await reader.openStoredRows(contents) : contents.map(row => reader.open(row.key, row.content));
  } catch (error) {
    input.signal?.throwIfAborted();
    if (isActionExecuteFailure(error)) throw error;
    if (error instanceof ProjectAccountRowOpenErrorV1) {
      logger.warnLocalFile('[Project Rows] Open failed', { code: error.code, rowKind: error.rowKind });
    }
    // Untagged custody can still open legacy rows. Ask the Account storage owner only after an open fails.
    if (mode === 'e2ee' && !input.authorization && input.credentials && !readRotatedSettingsEncryption(input.credentials)) {
      try {
        await resolveProjectRowReadStorage(input, input.credentials);
      } catch (currentnessError) {
        input.signal?.throwIfAborted();
        if (currentnessError instanceof PairingContentRelinkRequiredError) throw currentnessError;
      }
    }
    throw rowError('project_account_row_invalid');
  }
  if (reader.openStoredRows) await assertRequesterCurrent(input);
  let nextPayload = 0;
  return selectedRows.map(row => ({ key: row.key, revision: row.revision, payload: row.content === null ? null : payloads[nextPayload++]! }));
}
async function fetchRows(input: ReadInput, mode: 'plain' | 'e2ee', selection: ProjectAccountRowListSelection | Readonly<{ key: ProjectAccountRowKeyV1 }>): Promise<readonly OpenedProjectAccountRow[]> {
  return openFetchedRows(input, mode, await fetchStoredRows(input, selection));
}
async function fetchSnapshot(input: ReadInput, mode: 'plain' | 'e2ee', selection: ProjectAccountRowListSelection | Readonly<{ key: ProjectAccountRowKeyV1 }>): Promise<ActiveProjectAccountRowsSnapshot> {
  return projectSnapshotFromRows(await fetchRows(input, mode, selection), scopeKey(input), mode);
}
async function fetchChangedSnapshot(input: ProjectAccountRowsReadInput, mode: 'plain' | 'e2ee', keys: readonly ProjectAccountRowKeyV1[]): Promise<ActiveProjectAccountRowsSnapshot> {
  if (input.publication !== 'installed' || !canPublish(input) || input.selection) throw rowError('project_requester_authority_unavailable');
  // Pinned services and demanded defaults are outside the daemon's Project census.
  const uniqueKeys = [...new Map(keys.filter(key => key.kind !== 'services-organization' && !isProjectAccountDemandOnlyRowKindV1(key.kind))
    .map(key => [buildProjectAccountRowPhysicalKeyV1(key), key])).values()];
  // Graph endpoints and their hints may straddle feed pages. Read their complete
  // domain together, never an isolated graph against potentially missing refs.
  const topologyRequired = uniqueKeys.some(key => key.kind !== 'project-organization');
  const selections: NonNullable<ProjectAccountRowsReadInput['selection']>[] = uniqueKeys
    .filter(key => key.kind === 'project-organization').map(key => ({ key }));
  if (topologyRequired) selections.unshift({ kinds: ['workspace-ref', 'relationship-graph'] });
  const batches = await Promise.all(selections.map(selection => fetchRows(input, mode, selection)));
  await assertRequesterCurrent(input);
  // Keep the fetched delta separate until publication merges it into the
  // then-current admitted projection, preserving concurrent winning revisions.
  if (active?.scopeKey !== scopeKey(input)) throw rowError('project_requester_authority_unavailable');
  return projectSnapshotFromRows(batches.flat(), scopeKey(input), mode);
}
function openedProjectFactsFromRows(rows: readonly OpenedProjectAccountRow[], scopeKey: string,
  accountMode: ActiveProjectAccountRowsSnapshot['accountMode']): ActiveProjectAccountRowsSnapshot {
  const workspaceRefs: ProjectAccountSnapshotV1['workspaceRefs'][number][] = [];
  const relationships: ProjectAccountSnapshotV1['relationships'][number][] = [];
  const organizations: ActiveProjectAccountRowsSnapshot['organizations'][number][] = [];
  const keys = new Set<string>();
  let graphRevision: number | 'absent' = 'absent';
  for (const row of rows) {
    const identity = buildProjectAccountRowPhysicalKeyV1(row.key);
    if (keys.has(identity)) throw rowError('project_account_row_duplicate');
    keys.add(identity);
    const payload = row.payload;
    if (!payload) {
      if (row.key.kind === 'relationship-graph') throw rowError('project_account_graph_deleted');
      continue;
    }
    if (row.key.kind === 'workspace-ref') {
      const bound = assertProjectAccountRowPayloadBindingV1(row.key, payload);
      if ('id' in bound.value) workspaceRefs.push(bound.value);
    } else if (row.key.kind === 'relationship-graph') {
      graphRevision = row.revision;
      if ('relationships' in payload.value) relationships.push(...payload.value.relationships);
    } else if (row.key.kind === 'project-organization') {
      if (payloadHasKind(payload, 'project-organization')) organizations.push({ key: row.key, revision: row.revision, value: payload.value });
    }
  }
  return { workspaceRefs, relationships, source: 'network', accountMode, organizations, rows, graphRevision,
    loadedAtMs: Date.now(), scopeKey };
}
function projectSnapshotFromRows(rows: readonly OpenedProjectAccountRow[], scopeKey: string,
  accountMode: ActiveProjectAccountRowsSnapshot['accountMode'], previous?: ActiveProjectAccountRowsSnapshot): ActiveProjectAccountRowsSnapshot {
  const snapshot = openedProjectFactsFromRows(rows, scopeKey, accountMode);
  return previous ? mergeProjectSnapshots(previous, snapshot)
    : { ...snapshot, ...parseProjectAccountSnapshotV1(snapshot) };
}
function applyAcknowledgedRows(snapshot: ActiveProjectAccountRowsSnapshot, rows: readonly OpenedProjectAccountRow[]): ActiveProjectAccountRowsSnapshot {
  return projectSnapshotFromRows(rows, snapshot.scopeKey, snapshot.accountMode, snapshot);
}
/**
 * Private Session reads held per Account and Home while a live Session owner receives the Account
 * wakes that announce project-row changes (`holdSessionProjectAccountRows`). The owner drops them
 * on a wake naming a project row (or a coarse wake) and on disconnect; with no owner every read goes
 * to the Home as before. Held reads never publish into the daemon's Active Account projection.
 */
type PendingProjectRowList = {
  controller: AbortController;
  response: Promise<AxiosResponse<unknown>>;
  consumers: number;
};
type HeldSessionProjectRows = {
  owners: number;
  generation: number;
  reads: Map<string, ActiveProjectAccountRowsSnapshot>;
  pendingLists: Map<string, PendingProjectRowList>;
};
const heldSessionProjectRows = new Map<string, HeldSessionProjectRows>();
const heldSessionScopeKey = (custody: Readonly<{ serverHttpBaseUrl: string; accountId: string }>) =>
  JSON.stringify([normalizeServerHttpBaseUrl(custody.serverHttpBaseUrl), custody.accountId]);
const heldSelectionKey = (serverId: string, selection: unknown) => JSON.stringify([serverId, selection]);

function invalidateHeldSessionProjectRows(held: HeldSessionProjectRows): void {
  held.generation++;
  held.reads.clear();
  held.pendingLists.clear();
}

/** Share the wire result. Each Session still admits the request and opens the rows under its own custody. */
async function readHeldSessionProjectRowList(input: ReadInput, selection: ProjectAccountRowListSelection,
  send: (signal?: AbortSignal) => Promise<AxiosResponse<unknown>>): Promise<AxiosResponse<unknown>> {
  const held = input.sessionCustody && heldSessionProjectRows.get(heldSessionScopeKey(input.sessionCustody));
  if (!held || !input.credentials) return send(input.signal);

  input.signal?.throwIfAborted();
  const key = JSON.stringify([input.credentials.token, input.serverId, selection]);
  let pending = held.pendingLists.get(key);
  if (!pending) {
    const controller = new AbortController();
    // One stalled Home reply must release all callers within the Session HTTP budget.
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(configuration.sessionControlHttpTimeoutMs)]);
    pending = { controller, response: send(signal), consumers: 0 };
    held.pendingLists.set(key, pending);
  }
  pending.consumers++;
  try {
    return await raceWithAbort(pending.response, input.signal);
  } catch (error) {
    input.signal?.throwIfAborted();
    throw error;
  } finally {
    if (--pending.consumers === 0) {
      if (held.pendingLists.get(key) === pending) held.pendingLists.delete(key);
      pending.controller.abort();
    }
  }
}

export type SessionProjectAccountRowsHold = Readonly<{ invalidate(): void; release(): void }>;
export function holdSessionProjectAccountRows(custody: Readonly<{ serverHttpBaseUrl: string; accountId: string }>): SessionProjectAccountRowsHold {
  const key = heldSessionScopeKey(custody);
  const held = heldSessionProjectRows.get(key)
    ?? { owners: 0, generation: 0, reads: new Map(), pendingLists: new Map() };
  heldSessionProjectRows.set(key, held);
  held.owners++;
  let released = false;
  const invalidate = () => invalidateHeldSessionProjectRows(held);
  return {
    invalidate,
    release() {
      if (released) return;
      released = true;
      invalidate();
      if (--held.owners === 0 && heldSessionProjectRows.get(key) === held) heldSessionProjectRows.delete(key);
    },
  };
}

/** An Account wake that may change project rows: it names a project row, or it names nothing. */
export function isProjectAccountRowsAccountWake(body: unknown): boolean {
  if (!body || typeof body !== 'object' || (body as { t?: unknown }).t !== 'account-change') return false;
  const entityIds = (body as { entityIds?: unknown }).entityIds;
  return !Array.isArray(entityIds)
    || entityIds.some(entityId => typeof entityId === 'string' && entityId.startsWith(PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1));
}

function heldSessionReadSlot(input: ReadInput, serverId: string, selection: unknown) {
  const held = input.sessionCustody ? heldSessionProjectRows.get(heldSessionScopeKey(input.sessionCustody)) : undefined;
  if (!held) return null;
  const key = heldSelectionKey(serverId, selection);
  const generation = held.generation;
  return {
    read: () => held.reads.get(key) ?? null,
    isGenerationCurrent: () => held.generation === generation,
    store(snapshot: ActiveProjectAccountRowsSnapshot) { if (held.generation === generation) held.reads.set(key, snapshot); },
    invalidate() { invalidateHeldSessionProjectRows(held); },
    current: (snapshot: ActiveProjectAccountRowsSnapshot) => held.reads.get(key) === snapshot,
  };
}

export type ProjectAccountRowsObservation = Readonly<{
  snapshot: ActiveProjectAccountRowsSnapshot;
  isCurrent(): Promise<boolean>;
}>;

/** The folders and saved setup an encrypted guest's own device sent for this request. Null: this computer can't open their rows, and none came. */
function readProjectRequestRows(input: Pick<ReadInput, 'authorization' | 'carriedProject'>) {
  const rows = input.carriedProject?.rows;
  return rows ? { sent: rows, current: rows.workspaceRefs }
    : readRestrictedProjectCopyRequestRows(input.authorization) ?? input.authorization?.requesterAccountProjection?.projectRequestRows;
}
function projectRequestRowsSnapshot(input: ReadInput, rows: NonNullable<ReturnType<typeof readProjectRequestRows>>): ActiveProjectAccountRowsSnapshot {
  return { workspaceRefs: rows.current, relationships: [], source: 'network',
    accountMode: input.carriedProject?.accountMode ?? (readRestrictedProjectCopyRequestRows(input.authorization)
      ? input.authorization?.binding.accountEncryptionMode ?? 'e2ee' : 'e2ee'),
    organizations: (rows.sent.setups ?? []).map(setup => ({ ...setup, revision: 0 })), rows: [],
    graphRevision: 'absent', loadedAtMs: Date.now(), scopeKey: scopeKey(input) };
}
/** Refuses before any work when nobody could save the folder in the person's Account afterwards. */
export function assertProjectAccountRowsWritable(input: ReadInput): void {
  if (input.carriedProject || readProjectRequestRows(input) === null) throw Object.assign(rowError('requester_account_material_unavailable'), { effectAttempted: false });
}
/** What this request changed, for the guest's device to save. */
export function readChangedProjectRequestRows(input: ReadInput): { accountRows?: ProjectAccountWorkspaceRefV1[] } {
  const rows = readProjectRequestRows(input);
  const changed = rows?.current.filter(ref => !rows.sent.workspaceRefs.some(sent => isDeepStrictEqual(sent, ref)));
  return changed?.length ? { accountRows: changed } : {};
}

export async function readProjectAccountRowsObservation(input: ProjectAccountRowsReadInput): Promise<ProjectAccountRowsObservation> {
  const sent = readProjectRequestRows(input);
  const { selection } = input;
  if (sent && selection && ('key' in selection ? [selection.key.kind] : selection.kinds)
    .every(kind => kind === 'workspace-ref' || kind === 'project-organization')) {
    await assertRequesterCurrent(input);
    const snapshot = projectRequestRowsSnapshot(input, sent);
    const key = 'key' in selection ? selection.key : null;
    const serverId = 'key' in selection ? selection.key.kind !== 'relationship-graph' && selection.key.serverId : selection.serverId;
    return { snapshot: { ...snapshot,
      workspaceRefs: snapshot.workspaceRefs.filter(ref => (!serverId || ref.serverId === serverId) && (key?.kind !== 'workspace-ref' || ref.id === key.id)),
      organizations: snapshot.organizations.filter(row => (!serverId || row.key.serverId === serverId)
        && (key?.kind !== 'project-organization' || row.key.projectKey === key.projectKey)) },
      isCurrent: () => assertRequesterCurrent(input).then(() => true, () => false) };
  }
  if (input.carriedProject || readRestrictedProjectCopyRequestRows(input.authorization)) throw rowError('requester_account_material_unavailable');
  const bound = { ...input, serverId: input.serverId ?? input.authorization?.requesterAccountProjection?.serverId ?? configuration.activeServerId };
  if (bound.selection ? !('key' in bound.selection) && !bound.selection.kinds
    : bound.publication !== 'installed' || !canPublish(bound)) throw rowError('project_account_rows_selection_required');
  const trace = <T>(stage: string, operation: () => T | Promise<T>) => runTracedExternalActionStage(
    bound.authorization?.binding.actionId ?? '', bound.authorization?.binding.requestId, stage, operation);
  const installedBeforeRead = bound.selection && canPublish(bound) && active?.scopeKey === scopeKey(bound)
    ? { value: selectedProjection(active, bound.selection) } : null;
  // Keyword Lists are demand-only and publish no Account wake. Do not retain
  // a result across Actions where a new association may have been committed.
  const selectedKeywordLists = bound.selection && ('key' in bound.selection
    ? bound.selection.key.kind === 'project-keyword-lists'
    : bound.selection.kinds.includes('project-keyword-lists'));
  const heldSlot = bound.selection && !selectedKeywordLists ? heldSessionReadSlot(bound, bound.serverId, bound.selection) : null;
  const readHeldObservation = async (): Promise<ProjectAccountRowsObservation | null> => {
    const heldSnapshot = heldSlot?.read();
    if (!heldSlot || !heldSnapshot) return null;
    await assertRequesterCurrent(bound);
    return { snapshot: heldSnapshot, isCurrent: async () => {
      try { await assertRequesterCurrent(bound); }
      catch { return false; }
      return heldSlot.current(heldSnapshot);
    } };
  };
  const heldObservation = await readHeldObservation();
  if (heldObservation) return heldObservation;
  const observation = await runWithServerHttpBaseUrl(baseUrl(bound), () => withSnapshotReadFailurePolicy(bound, async () => {
      input.signal?.throwIfAborted();
      const mode = await timeWebLatencyPhase('projectRows.mode', () => trace('project_rows.mode', () => readMode(bound, 'identity')));
      // Another Session may have finished the same list while this one read its Account mode.
      const heldMeanwhile = await readHeldObservation();
      if (heldMeanwhile) return heldMeanwhile;
      // Only a complete installed baseline can consume incremental hints.
      // Connect/reconnect, withdrawn state and a changed Account still recover.
      if (bound.changedKeys && (bound.publication !== 'installed' || !canPublish(bound) || bound.selection)) {
        throw rowError('project_requester_authority_unavailable');
      }
      const changedKeys = active?.scopeKey === scopeKey(bound) ? bound.changedKeys : undefined;
      const snapshot = await trace('project_rows.fetch', () => changedKeys === undefined
        ? fetchSnapshot(bound, mode, bound.selection ?? {}) : fetchChangedSnapshot(bound, mode, changedKeys));
      // Source-backed Projects take their current context from shared attachments;
      // the personal organization remains stored but is not their context layer.
      if (bound.credentials && !bound.selection && canPublish(bound)) {
        const workspaceRefs = changedKeys?.every(key => key.kind === 'project-organization')
          ? active?.workspaceRefs ?? snapshot.workspaceRefs : snapshot.workspaceRefs;
        // Incremental snapshots contain only fetched organizations; recovery
        // snapshots contain the complete organization domain.
        for (const organization of snapshot.organizations) {
          if (workspaceRefs.some(ref => ref.serverId === organization.key.serverId
            && ref.projectKey === organization.key.projectKey && ref.source)) continue;
          await migrateProjectPromptStackSkillRules({ credentials: bound.credentials, serverId: organization.key.serverId,
            projectKey: organization.key.projectKey, entries: organization.value.promptStack ?? [],
            serverHttpBaseUrl: baseUrl(bound), signal: bound.signal });
        }
      }
      input.signal?.throwIfAborted();
      if (changedKeys !== undefined) {
        await assertRequesterCurrent(bound);
        if (active?.scopeKey !== scopeKey(bound)) throw rowError('project_requester_authority_unavailable');
      }
      // Never hand a raw consumer an older response after its admitted facts
      // changed in flight. Check before our own complete-topology publication;
      // an unrelated organization update does not retire a refs observation.
      if (installedBeforeRead && bound.selection) {
        if (!active || active.scopeKey !== snapshot.scopeKey) return null;
        if (!isDeepStrictEqual(selectedProjection(active, bound.selection), installedBeforeRead.value)) return 'outdated';
      }
      const published = !bound.selection && canPublish(bound);
      const accepted = acceptSnapshot(bound, snapshot);
      // Follow the consumed rows, not unrelated organization changes. A finite
      // read never establishes a scope, but keeps its installed-currentness
      // fence when the same Account already has an admitted projection.
      const installedSelection = bound.selection && canPublish(bound) && active?.scopeKey === accepted.scopeKey
        ? { value: selectedProjection(active, bound.selection) } : null;
      return { snapshot: accepted, isCurrent: async () => {
        try { await assertRequesterCurrent(bound); }
        catch { return false; }
        if (installedSelection && bound.selection) return active !== null && active.scopeKey === accepted.scopeKey
          && isDeepStrictEqual(selectedProjection(active, bound.selection), installedSelection.value);
        // A private read without an installed baseline belongs only to its
        // captured invocation. Complete published reads follow topology changes.
        return !published || active !== null && active.scopeKey === accepted.scopeKey
          && isDeepStrictEqual(active.workspaceRefs, accepted.workspaceRefs)
          && isDeepStrictEqual(active.relationships, accepted.relationships);
      } };
  }));
  // The rows moved on while this response was on its way, for example because a new
  // computer published its folder: read them again instead of failing the caller.
  if (observation === 'outdated' || observation && heldSlot && !heldSlot.isGenerationCurrent()) return await readProjectAccountRowsObservation(input);
  // Retirement is not an authentication/content failure: preserve any newer
  // admitted projection instead of withdrawing it through the failure policy.
  if (!observation) throw rowError('project_account_rows_changed');
  heldSlot?.store(observation.snapshot);
  return heldSlot ? { snapshot: observation.snapshot,
    isCurrent: async () => await observation.isCurrent() && heldSlot.current(observation.snapshot) } : observation;
}

export async function readProjectAccountRows(input: ProjectAccountRowsReadInput): Promise<ActiveProjectAccountRowsSnapshot> {
  return (await readProjectAccountRowsObservation(input)).snapshot;
}

export type ProjectStackSkillMigrationResult = Readonly<{ status: 'ready' | 'unavailable' }> & HomeInterruption;

/** Add a viewer's rules through the existing Account CAS; retained entries keep Session exclusion custody. */
export async function migrateProjectPromptStackSkillRules(input: Readonly<{
  credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; projectKey: string;
  entries: readonly PromptStackEntryV1[]; signal?: AbortSignal; operationContext?: SavedSecretOperationContextV1;
}>): Promise<ProjectStackSkillMigrationResult> {
  input.signal?.throwIfAborted();
  if (!input.entries.some(entry => entry.ref.kind === 'bundle' && isPromptStackSystemAppendPlacementV1(entry.placement))) return { status: 'ready' };
  return await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async (): Promise<ProjectStackSkillMigrationResult> => {
    try {
      const [
        { createCliPromptLibraryStore },
        { withCliPromptLibraryArtifactReader },
        { refreshActivePromptLibraryCatalogAfterChange },
      ] = await Promise.all([
        import('@/settings/prompts/promptLibraryStore'),
        import('@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks'),
        import('@/settings/prompts/hydratePromptLibraryCatalog'),
      ]);
      const store = createCliPromptLibraryStore(input);
      const scopeKey = resolveAccountSettingsScopeKey(input.credentials);
      const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
      const catalog = await store.readPromptLibraryCatalog(undefined, { maintainSource: false, demandKey: 'skill-rules' });
      const rules = readPromptLibraryCatalogRecordV1({ catalog, key: 'skill-rules' });
      if (rules.status !== 'ready' || rules.record.key !== 'skill-rules') return { status: 'unavailable' };
      const layer = { kind: 'project' as const, projectKey: input.projectKey };
      const entries = unconsumedStackSkillEntriesV1(input.entries, layer, rules.record.value.consumedLegacyEntryIds);
      if (entries.length === 0) return { status: 'ready' };
      const resolved = await withCliPromptLibraryArtifactReader(reader => readStackSkillIdsV1(entries,
        { readArtifactHeaders: reader.readSettledArtifactHeaders }), input);
      if (resolved.status !== 'ready') return { status: 'unavailable' };
      const next = migrateStackSkillRulesV1(rules.record.value, entries, layer, { skillIds: resolved.skillIds, nowMs: Date.now() });
      if (next === rules.record.value) return { status: 'ready' };
      const result = await store.writeRecord({ record: { key: 'skill-rules', value: next },
        expectedRevision: rules.revision });
      if (result.status !== 'updated') return { status: 'unavailable' };
      if (input.operationContext) {
        const launchRead = input.operationContext.captureLaunchCatalogRead?.('skillRules');
        const catalog = await store.readPromptLibraryCatalog(undefined, { maintainSource: false });
        const snapshot = input.operationContext.readSnapshot();
        if (!snapshot || !await input.operationContext.commitPromptLibraryCatalog({
          expectedSettingsVersion: snapshot.settingsVersion, catalog, launchReads: { skillRules: launchRead },
        })) {
          return { status: 'unavailable' };
        }
      } else {
        const catalog = await refreshActivePromptLibraryCatalogAfterChange({ credentials: input.credentials, scopeKey, lifetimeToken });
        if (readPromptLibraryCatalogRecordV1({ catalog, key: 'skill-rules' }).status !== 'ready') return { status: 'unavailable' };
      }
      return { status: 'ready' };
    } catch (error) { input.signal?.throwIfAborted(); return { status: 'unavailable', ...homeInterruption(error) }; }
  });
}

/** Defaults are opened only on demand; this exact read never establishes a Project census. */
export async function readProjectSessionDefaults(input: ReadInput & Readonly<{
  serverId: string; projectKey: string;
}>): Promise<Readonly<{ revision: number; defaults: ProjectSessionDefaultsV1 | null }> | null> {
  return runWithServerHttpBaseUrl(baseUrl(input), async () => {
    const key = { kind: 'project-session-defaults' as const, serverId: input.serverId, projectKey: input.projectKey };
    const [row] = await fetchRows(input, await readMode(input), { key });
    if (!row) return null;
    if (!row.payload) return { revision: row.revision, defaults: null };
    if (!payloadHasKind(row.payload, 'project-session-defaults')) throw rowError('project_account_row_invalid');
    return { revision: row.revision, defaults: row.payload.value };
  });
}

/** The editor supplies its observed revision, so a changed pick needs no pre-read. */
export async function mutateProjectSessionDefaults(input: ReadInput & Readonly<{
  serverId: string; projectKey: string; expectedRevision: number | 'absent'; defaults: ProjectSessionDefaultsV1 | null;
}>): Promise<Readonly<{ status: 'updated'; revision: number; value: ProjectSessionDefaultsV1 | null }>
  | Readonly<{ status: 'conflict'; revision: number }>> {
  return runWithServerHttpBaseUrl(baseUrl(input), async () => {
    const key = { kind: 'project-session-defaults' as const, serverId: input.serverId, projectKey: input.projectKey };
    const result = await submitOpenedRows({ ...input, request: {
      mutations: [{ key, expectedRevision: input.expectedRevision, payload: input.defaults === null ? null : { key, value: input.defaults } }],
      expectedRefs: [], topologyChange: false,
    } }, await readMode(input));
    if (result.status === 'conflict') return { status: 'conflict', revision: result.revision };
    if (result.status !== 'updated') throw rowError(`project_account_rows_${result.status}`);
    const acknowledged = result.openedRows[0];
    if (!acknowledged) throw rowError('project_account_row_acknowledgement_invalid');
    if (!acknowledged.payload) return { status: 'updated', revision: acknowledged.revision, value: null };
    if (!payloadHasKind(acknowledged.payload, 'project-session-defaults')) throw rowError('project_account_row_invalid');
    return { status: 'updated', revision: acknowledged.revision, value: acknowledged.payload.value };
  });
}

export async function mutateProjectKeywordLists(input: ReadInput & Readonly<{
  serverId: string; projectKey: string; expectedRevision: number | 'absent'; keywordListIds: string[];
}>) {
  const key = { kind: 'project-keyword-lists' as const, serverId: input.serverId, projectKey: input.projectKey };
  const result = await mutateProjectAccountRows({ ...input, request: {
    mutations: [{ key, expectedRevision: input.expectedRevision, payload: { key, value: { keywordListIds: input.keywordListIds } } }],
    expectedRefs: [], topologyChange: false,
  } });
  if (result.status === 'conflict') return { status: 'conflict' as const, revision: result.revision };
  if (result.status !== 'updated') throw rowError(`project_account_rows_${result.status}`);
  const acknowledged = result.openedRows[0];
  if (!acknowledged) throw rowError('project_account_row_acknowledgement_invalid');
  return { status: 'updated' as const, revision: acknowledged.revision };
}

export async function mutateProjectAccountOrganization(input: ReadInput & Readonly<{
  serverId: string;
  projectKey: string;
  /** The installed projection admitted for this invocation can settle a pure no-op. */
  installedSnapshot?: ActiveProjectAccountRowsSnapshot;
}> & Readonly<{
  /** Pure edits may inspect a held row; an async content producer needs an explicit CAS basis. */
  expectedRevision?: number | 'absent';
  mutate(value: ProjectAccountOrganizationV1, mode: ActiveProjectAccountRowsSnapshot['accountMode']): ProjectAccountOrganizationV1;
} | {
  expectedRevision: number | 'absent';
  mutate(value: ProjectAccountOrganizationV1, mode: ActiveProjectAccountRowsSnapshot['accountMode']): ProjectAccountOrganizationV1 | Promise<ProjectAccountOrganizationV1>;
}>): Promise<Readonly<{ status: 'updated'; key: Extract<ProjectAccountRowKeyV1, { kind: 'project-organization' }>; revision: number; value: ProjectAccountOrganizationV1 }> | Readonly<{ status: 'conflict'; revision: number }>> {
  return await runWithServerHttpBaseUrl(resolveServerHttpBaseUrl(), async () => {
    const key = { kind: 'project-organization' as const, serverId: input.serverId, projectKey: input.projectKey };
    const heldSlot = input.expectedRevision === undefined ? heldSessionReadSlot(input, input.serverId, { key }) : null;
    const observedSnapshot = input.expectedRevision === undefined ? input.installedSnapshot ?? heldSlot?.read() : null;
    if (observedSnapshot) {
      // An admitted row this mutation would leave intact needs no fresh read or write.
      const observedRow = observedSnapshot.organizations.find(value => value.key.projectKey === key.projectKey && value.key.serverId === key.serverId);
      if (observedRow && isDeepStrictEqual(await input.mutate(observedRow.value, observedSnapshot.accountMode), observedRow.value)) {
        await assertRequesterCurrent(input);
        return { status: 'updated', key, revision: observedRow.revision, value: observedRow.value };
      }
    }
    const identity = buildProjectAccountRowPhysicalKeyV1(key);
    const readOrganization = async (mode: ActiveProjectAccountRowsSnapshot['accountMode']) => {
      const snapshot = await fetchSnapshot(input, mode, { key });
      return { mode, snapshot,
        row: snapshot.organizations.find(value => buildProjectAccountRowPhysicalKeyV1(value.key) === identity),
        revision: snapshot.rows.find(value => buildProjectAccountRowPhysicalKeyV1(value.key) === identity)?.revision ?? 'absent' as const };
    };
    let borrowedMode = input.expectedRevision === undefined && input.sessionCustody !== undefined && input.credentials !== undefined
      && peekObservedAccountEncryptionCurrentness({ token: input.credentials.token, serverBaseUrl: baseUrl(input) }) !== null;
    let organization = await withSnapshotReadFailurePolicy(input, async () => {
      if (borrowedMode) {
        try {
          return await readOrganization(await readMode(input, 'identity'));
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || (error.code !== 'project_account_mode_mismatch'
            && error.code !== 'project_account_rows_account-mode-mismatch')) throw error;
          logger.infoFile('[projectRows] refresh Account mode after an organization row mode mismatch');
          borrowedMode = false;
        }
      }
      return await readOrganization(await readMode(input));
    });
    if (input.expectedRevision !== undefined && input.expectedRevision !== organization.revision) {
      return { status: 'conflict', revision: organization.revision === 'absent' ? -1 : organization.revision };
    }
    let value = await input.mutate(organization.row?.value ?? {}, organization.mode);
    if (borrowedMode && (!organization.row || !isDeepStrictEqual(value, organization.row.value))) {
      // The admitted mode was sufficient to open the existing row. A real write must acquire fresh sealing authority.
      const writeMode = await withSnapshotReadFailurePolicy(input, () => readMode(input));
      if (writeMode !== organization.mode) {
        organization = await withSnapshotReadFailurePolicy(input, () => readOrganization(writeMode));
        value = await input.mutate(organization.row?.value ?? {}, writeMode);
      }
    }
    const { mode, snapshot, row, revision: observedRevision } = organization;
    if (row && isDeepStrictEqual(value, row.value)) {
      if (active?.scopeKey === snapshot.scopeKey) acceptSnapshot(input, snapshot);
      heldSlot?.store(snapshot);
      return { status: 'updated', key, revision: row.revision, value: row.value };
    }
    // This write changes project rows; held reads of this Account are retired before it lands.
    heldSlot?.invalidate();
    const result = await submitOpenedRows({ ...input, request: {
      mutations: [{ key, expectedRevision: observedRevision, payload: { key, value } }],
      expectedRefs: [], topologyChange: false,
    } }, mode);
    if (result.status === 'conflict') return { status: 'conflict', revision: result.revision };
    if (result.status !== 'updated') throw rowError(`project_account_rows_${result.status}`);
    const acknowledged = result.openedRows.find(value => buildProjectAccountRowPhysicalKeyV1(value.key) === identity);
    if (!acknowledged?.payload) throw rowError('project_account_row_acknowledgement_invalid');
    const payload = acknowledged.payload;
    if (!payloadHasKind(payload, 'project-organization')) throw rowError('project_account_row_invalid');
    await acceptMutationSnapshot(input, applyAcknowledgedRows(snapshot, result.openedRows));
    return { status: 'updated', key, revision: acknowledged.revision, value: payload.value };
  });
}

export type ProjectAccountSnapshotMutationOptions = Readonly<{
  /** Best-effort Project listing piggybacked onto the same `/mutate` batch when opening a Project. */
  ensureProjectListed?: (snapshot: ProjectAccountSnapshotV1) => Readonly<{ serverId: string; projectKey: string }> | null | undefined;
}>;
export type ProjectAccountSnapshotMutationResult<T extends ProjectAccountSnapshotV1 = ProjectAccountSnapshotV1> =
  | Readonly<{ status: 'applied' | 'unchanged'; version: number; snapshot: T; projectListed?: boolean }>
  | Readonly<{ status: 'conflict' | 'cancelled' | 'unavailable' }>
  | Readonly<{ status: 'outcomeUnknown'; lastKnownVersion: number }>;
export type ProjectAccountSnapshotMutation<T extends ProjectAccountSnapshotV1 = ProjectAccountSnapshotV1> = (
  mutate: (snapshot: ProjectAccountSnapshotV1) => ProjectAccountSnapshotV1 | Promise<ProjectAccountSnapshotV1>,
  signal?: AbortSignal,
  options?: ProjectAccountSnapshotMutationOptions,
) => Promise<ProjectAccountSnapshotMutationResult<T>>;

/** The existing semantic owner re-admits on each fresh graph/ref census; the server commits its complete CAS atomically. */
export function createProjectAccountSnapshotMutation(authority: StoredCredentials | ReadInput): ProjectAccountSnapshotMutation<ActiveProjectAccountRowsSnapshot> {
  if (!('token' in authority) && authority.carriedProject) assertProjectAccountRowsWritable(authority);
  const sent = 'token' in authority ? undefined : readProjectRequestRows(authority);
  if (sent && !('token' in authority)) return async (mutate, signal, options) => {
    signal?.throwIfAborted();
    const before = parseProjectAccountSnapshotV1({ workspaceRefs: sent.current, relationships: [] });
    const next = parseProjectAccountSnapshotV1(await mutate(before));
    assertProjectAccountSnapshotTransition(before, next);
    sent.current = next.workspaceRefs.map(ref => ProjectAccountWorkspaceRefV1Schema.parse(ref));
    return { status: 'applied', version: 0, snapshot: projectRequestRowsSnapshot(authority, sent),
      // The person's own device lists the Project when it saves these folders.
      ...(options?.ensureProjectListed ? { projectListed: true } : {}) };
  };
  return async (mutate, signal, options) => runWithServerHttpBaseUrl(resolveServerHttpBaseUrl(), async () => {
    const input: ReadInput = { ...('token' in authority ? { credentials: authority } : authority),
      serverId: 'token' in authority ? configuration.activeServerId : authority.serverId
        ?? authority.authorization?.requesterAccountProjection?.serverId ?? configuration.activeServerId,
      ...(signal ? { signal } : {}) };
    signal?.throwIfAborted();
    const kinds: ProjectAccountRowListRequestV1['kinds'] = options?.ensureProjectListed
      ? ['workspace-ref', 'relationship-graph', 'project-organization'] : ['workspace-ref', 'relationship-graph'];
    const modeRead = readMode(input);
    // Installed Account requests authorize independently. Keep the existing
    // mode refusal first, and open the stored census only after mode admission.
    const stored = !input.authorization && !input.sessionCustody && !input.assertCurrentAuthority
      ? fetchStoredRows(input, { kinds }).then(rows => ({ ok: true as const, rows }), error => ({ ok: false as const, error }))
      : undefined;
    const mode = await modeRead;
    const census = await stored;
    if (census?.ok === false) throw census.error;
    const rows = census ? await openFetchedRows(input, mode, census.rows) : await fetchRows(input, mode, { kinds });
    const opened = openedProjectFactsFromRows(rows, scopeKey(input), mode);
    const base = parseIndexedProjectAccountSnapshotV1(opened);
    const before = { ...opened, ...base.snapshot };
    const proposal = parseIndexedProjectAccountSnapshotV1(await mutate(base.snapshot));
    const { snapshot: next } = proposal;
    assertIndexedProjectAccountSnapshotTransition(base, proposal);
    const byKey = new Map(before.rows.map(row => [buildProjectAccountRowPhysicalKeyV1(row.key), row]));
    const mutations: OpenedProjectAccountRowMutationRequest['mutations'][number][] = [];
    const visited = new Set<string>();
    let topologyChange = !isDeepStrictEqual(before.relationships, next.relationships);
    for (const ref of [...before.workspaceRefs, ...next.workspaceRefs]) {
      const key = { kind: 'workspace-ref' as const, serverId: ref.serverId, id: ref.id };
      const identity = buildProjectAccountRowPhysicalKeyV1(key);
      if (visited.has(identity)) continue;
      visited.add(identity);
      const previousResolution = base.resolveRef(key);
      const nextResolution = proposal.resolveRef(key);
      const prior = previousResolution.kind === 'resolved' ? previousResolution.ref : undefined;
      const value = nextResolution.kind === 'resolved' ? nextResolution.ref : undefined;
      if (isDeepStrictEqual(prior, value)) continue;
      if (!prior || !value || !isDeepStrictEqual(workspaceAddressFromRefV2(prior), workspaceAddressFromRefV2(value))) topologyChange = true;
      mutations.push({ key, expectedRevision: byKey.get(identity)?.revision ?? 'absent', payload: value ? { key, value } : null });
    }
    // Narrow mitigation while retained Home/Artifact repair is owed: a known
    // local-profile checkout must not receive another portable ref/anchor.
    // Unrelated insertions, existing-ref edits and graph retirement stay usable.
    const homeId = input.serverId ? await resolveServerProfileHomeIdentityId(input.serverId) : null;
    if (homeId && homeId !== input.serverId) {
      const retained = before.workspaceRefs.filter(ref => ref.serverId === input.serverId).map(ref => ({ ...ref, serverId: homeId }));
      const resolveRetainedRef = createWorkspaceRefResolverV1(retained);
      for (const ref of next.workspaceRefs) {
        if (ref.serverId !== homeId || base.resolveRef({ serverId: homeId, id: ref.id }).kind === 'resolved') continue;
        const { workspaceId: _id, ...locator } = workspaceAddressFromRefV2(ref);
        const resolution = resolveRetainedRef(locator);
        if (resolution.kind !== 'missing') throw rowError('project_home_reconciliation_required');
      }
    }
    if (topologyChange) {
      const key = { kind: 'relationship-graph' as const };
      mutations.push({ key, expectedRevision: before.graphRevision, payload: { key, value: { relationships: [...next.relationships] } } });
    }
    const listing = options?.ensureProjectListed?.(next) ?? null;
    let orgMutation: OpenedProjectAccountRowMutationRequest['mutations'][number] | undefined;
    let alreadyListed = false;
    if (listing) {
      const orgKey = { kind: 'project-organization' as const, serverId: listing.serverId, projectKey: listing.projectKey };
      const orgIdentity = buildProjectAccountRowPhysicalKeyV1(orgKey);
      const existingOrg = before.organizations.find(row => buildProjectAccountRowPhysicalKeyV1(row.key) === orgIdentity);
      if (existingOrg?.value.hidden === false) {
        alreadyListed = true;
      } else {
        orgMutation = { key: orgKey, expectedRevision: byKey.get(orgIdentity)?.revision ?? 'absent',
          payload: { key: orgKey, value: { ...(existingOrg?.value ?? {}), hidden: false } } };
      }
    }
    const version = before.graphRevision === 'absent' ? -1 : before.graphRevision;
    if (mutations.length === 0) {
      if (orgMutation) {
        let orgResult: OpenedProjectAccountRowMutationResponse | undefined;
        try {
          orgResult = await submitOpenedRows({ ...input, request: { mutations: [orgMutation], topologyChange: false, expectedRefs: [] } }, mode);
        } catch {
          signal?.throwIfAborted();
        }
        if (orgResult?.status === 'updated') {
          const accepted = await acceptMutationSnapshot(input, applyAcknowledgedRows(before, orgResult.openedRows));
          return { status: 'unchanged', version: accepted.graphRevision === 'absent' ? -1 : accepted.graphRevision, snapshot: accepted, projectListed: true };
        }
        await assertRequesterCurrent(input);
        const accepted = acceptSnapshot(input, before);
        return { status: 'unchanged', version: accepted.graphRevision === 'absent' ? -1 : accepted.graphRevision, snapshot: accepted, projectListed: false };
      }
      await assertRequesterCurrent(input);
      const accepted = acceptSnapshot(input, before);
      return { status: 'unchanged', version: accepted.graphRevision === 'absent' ? -1 : accepted.graphRevision, snapshot: accepted,
        ...(listing ? { projectListed: alreadyListed } : {}) };
    }
    const reached = new Map<string, Extract<ProjectAccountRowKeyV1, { kind: 'workspace-ref' }>>();
    const previousRelationships = new Map(before.relationships.map(relationship => [relationship.relationshipId, relationship]));
    const nextRelationships = new Map(next.relationships.map(relationship => [relationship.relationshipId, relationship]));
    const mutatedKeys = new Set(mutations.map(mutation => buildProjectAccountRowPhysicalKeyV1(mutation.key)));
    for (const relationship of [...before.relationships, ...next.relationships]) {
      if (isDeepStrictEqual(previousRelationships.get(relationship.relationshipId), nextRelationships.get(relationship.relationshipId))) continue;
      for (const id of [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId]) {
        const previous = base.resolveRef({ id });
        const resolved = previous.kind === 'resolved' ? previous : proposal.resolveRef({ id });
        if (resolved.kind !== 'resolved') throw rowError('project_account_relationship_ref_invalid');
        const key = { kind: 'workspace-ref' as const, serverId: resolved.ref.serverId, id: resolved.ref.id };
        const identity = buildProjectAccountRowPhysicalKeyV1(key);
        // Touched ref mutations carry their own CAS; only separately reached endpoints need an assertion.
        if (!mutatedKeys.has(identity)) reached.set(identity, key);
      }
    }
    const baseRequest: OpenedProjectAccountRowMutationRequest = { mutations, topologyChange,
      expectedRefs: [...reached.entries()].map(([identity, key]) => ({ key, expectedRevision: byKey.get(identity)?.revision ?? 'absent' })),
    };
    let orgIncluded = orgMutation !== undefined;
    const submit = async (request: OpenedProjectAccountRowMutationRequest) => {
      try {
        return await submitOpenedRows({ ...input, request }, mode);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'project_account_row_outcome_unknown') return null;
        throw error;
      }
    };
    let result = await submit(orgMutation ? { ...baseRequest, mutations: [...mutations, orgMutation] } : baseRequest);
    if (result === null) return { status: 'outcomeUnknown', lastKnownVersion: version };
    // Best-effort org listing must never fail workspace-ref acceptance on org row contention.
    if (result.status === 'conflict' && orgIncluded && orgMutation
      && buildProjectAccountRowPhysicalKeyV1(result.key) === buildProjectAccountRowPhysicalKeyV1(orgMutation.key)) {
      orgIncluded = false;
      result = await submit(baseRequest);
      if (result === null) return { status: 'outcomeUnknown', lastKnownVersion: version };
    }
    if (result.status === 'conflict') return { status: 'conflict' };
    if (result.status !== 'updated') throw rowError(`project_account_rows_${result.status}`);
    const accepted = await acceptMutationSnapshot(input, applyAcknowledgedRows(before, result.openedRows));
    return { status: 'applied', version: accepted.graphRevision === 'absent' ? -1 : accepted.graphRevision, snapshot: accepted,
      ...(listing ? { projectListed: alreadyListed || orgIncluded } : {}) };
  });
}

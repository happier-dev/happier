import { sleepWithSignal } from '@happier-dev/plugin-sdk/async';
import { PluginError, isPluginError, readDeploymentPlatformKeyRefusalV1, type DeploymentTargetPreparationBaseV1 } from '@happier-dev/plugin-sdk';
import { isDeploymentCredentialRefusalV1 } from '@happier-dev/deployment-protocol/v1';
import { projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import type { HttpMethod, HttpService } from '@happier-dev/plugin-sdk/http';
import { SAVED_SECRET_DISPLAY_NAME_MAX_LENGTH_V1, type SecretsService } from '@happier-dev/plugin-sdk/secrets';
import type { BranchListInput, BranchSaveIntent, ConnectionInput, ConnectionResource, ConnectionResult, Correlation, CreateBranchInput, CreatedSaveIntent, SaveIntent } from './schemas.js';

export const origin = 'https://console.neon.tech';
export const api = `${origin}/api/v2`;
export const purpose = 'deploy-manage';
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();
export type Context = Readonly<{ signal: AbortSignal; services: Readonly<{ http: HttpService; secrets?: SecretsService }> }>;
function secrets(context: Context) {
  if (!context.services.secrets) throw new PluginError({ code: 'secret_save_client_required' });
  return context.services.secrets;
}
function sharedAudience(value: SaveIntent['audience']) {
  return { ...(value.accountGrants ? { accountGrants: [...value.accountGrants] } : {}),
    ...(value.teamGrants ? { teamGrants: [...value.teamGrants] } : {}),
    ...(value.groupGrants ? { groupGrants: [...value.groupGrants] } : {}) };
}
type Input = DeploymentTargetPreparationBaseV1;
type RecordValue = Readonly<Record<string, unknown>>;
export function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PluginError({ code: 'provider_response_invalid' });
  return value as RecordValue;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new PluginError({ code: 'provider_response_invalid' });
  return value;
}
function list(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new PluginError({ code: 'provider_response_invalid' });
  return value;
}
function next(value: RecordValue, kind: 'projects' | 'branches') {
  const pagination = value.pagination === undefined ? {} : record(value.pagination);
  const cursor = pagination[kind === 'projects' ? 'cursor' : 'next'];
  return typeof cursor === 'string' && cursor ? { nextCursor: cursor } : {};
}
function httpStatus(error: unknown, status: number) {
  const details = isPluginError(error) ? error.details : undefined;
  return Boolean(details && typeof details === 'object' && !Array.isArray(details) && 'httpStatus' in details && details.httpStatus === status);
}
function schemaInitializationUnavailable(body: Uint8Array): boolean {
  try {
    const { message } = record(JSON.parse(UTF8_DECODER.decode(body)));
    return typeof message === 'string' && /\bparent-schema\b/i.test(message)
      && /\b(?:not available|not supported|unsupported)\b/i.test(message);
  } catch {
    return false;
  }
}
const segment = encodeURIComponent;
const projectPath = (id: string) => `/projects/${segment(id)}`;
function unknownCode(error: unknown) {
  if (!isPluginError(error)) return 'outcome_unknown';
  const details = error.details;
  return details && typeof details === 'object' && !Array.isArray(details) && 'causeCode' in details && typeof details.causeCode === 'string'
    ? details.causeCode : error.code;
}
function account(input: Input) { return input.providerIdentity?.providerAccountId ?? input.providerAccountId!; }
function selection(input: Input) {
  // The canonical role admission has already established these selected-link coordinates.
  const identity = input.providerIdentity!;
  return { providerProjectId: identity.providerResourceId,
    branchId: typeof input.providerEnvironment.selection.branchId === 'string'
      ? input.providerEnvironment.selection.branchId : identity.providerEnvironment };
}
export async function request(context: Context, path: string, method: HttpMethod = 'GET', body?: unknown): Promise<RecordValue> {
  context.signal.throwIfAborted();
  let response;
  try {
    response = await context.services.http.request({ url: `${api}${path}`, method, redirect: 'error',
      credentialBinding: { kind: 'connectedAccountPurpose', purpose, origin, method, headerNames: ['authorization'] },
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: UTF8_ENCODER.encode(JSON.stringify(body)) }) },
    { signal: context.signal });
  } catch (error) {
    if (isDeploymentCredentialRefusalV1(error)) throw error;
    if (method === 'GET') context.signal.throwIfAborted();
    if (method === 'GET' && isPluginError(error)) throw error;
    throw new PluginError({ code: method === 'GET' ? 'provider_request_failed' : 'outcome_unknown',
      ...(isPluginError(error) ? { details: { causeCode: error.code } } : {}),
      failureCause: projectActionFailureCauseV1(error, 'deployment.neon.provider') });
  }
  if (response.finalUrl !== `${api}${path}` || response.status >= 300 && response.status < 400) {
    throw new PluginError({ code: method === 'GET' ? 'provider_response_invalid' : 'outcome_unknown' });
  }
  if (response.status < 200 || response.status >= 300) throw new PluginError({
    code: readDeploymentPlatformKeyRefusalV1(response.status)
      ?? (method !== 'GET' && response.status >= 500 && response.status !== 503 ? 'outcome_unknown' : 'provider_request_failed'),
    details: { httpStatus: response.status,
      ...(method === 'POST' && response.status === 422 && schemaInitializationUnavailable(response.body)
        ? { schemaInitializationUnavailable: true } : {}) },
    failureCause: projectActionFailureCauseV1({ response: { status: response.status } }, 'deployment.neon.provider') });
  if (!response.body.byteLength && method === 'DELETE') return {};
  try { return record(JSON.parse(UTF8_DECODER.decode(response.body))); }
  catch { throw new PluginError({ code: method === 'GET' ? 'provider_response_invalid' : 'outcome_unknown' }); }
}
function projectIdentity(item: RecordValue, organizationId: string) {
  if (item.org_id !== organizationId) throw new PluginError({ code: 'deployment_conflict' });
  return text(item.id);
}
function project(value: unknown, organizationId: string) {
  const item = record(value);
  const id = projectIdentity(item, organizationId);
  return { providerProjectId: id, providerAccountId: organizationId, name: text(item.name), regionId: text(item.region_id),
    engine: 'postgres' as const, ...(typeof item.pg_version === 'number' ? { engineVersion: item.pg_version } : {}),
    providerConsole: { url: `https://console.neon.tech/app/projects/${segment(id)}`, label: 'Open in Neon' } };
}
function branchIdentity(item: RecordValue, projectId: string) {
  if (item.project_id !== projectId) throw new PluginError({ code: 'deployment_conflict' });
  return text(item.id);
}
function branch(value: unknown, projectId: string, operations: readonly { status: string }[] = []) {
  const item = record(value);
  const id = branchIdentity(item, projectId);
  if (typeof item.default !== 'boolean' || typeof item.protected !== 'boolean') throw new PluginError({ code: 'provider_response_invalid' });
  return { branchId: id, providerProjectId: projectId, name: text(item.name), status: text(item.current_state),
    ready: item.current_state === 'ready' && !item.pending_state && operations.every(item => item.status === 'finished' || item.status === 'skipped'),
    ...(typeof item.parent_id === 'string' ? { parentBranchId: item.parent_id } : {}),
    isDefault: item.default === true, protected: item.protected === true };
}
type OperationSource = 'create-reply' | 'mutation-response' | 'branch-list';
function matchesOperationBranch(value: unknown, branchId: string, source: OperationSource) {
  if (value === branchId || (source !== 'branch-list' && value === undefined)) return true;
  // The Create reply can contain operations for other branches. Keep them out of
  // the child's readiness and polling. An addressed read of a retained ID stays strict.
  if (source === 'create-reply' && typeof value === 'string' && value.length > 0) return false;
  throw new PluginError({ code: 'deployment_conflict' });
}
function operations(body: RecordValue, createdBranchId?: string) {
  return list(body.operations ?? []).flatMap(value => {
    const operation = record(value);
    if (createdBranchId !== undefined && !matchesOperationBranch(operation.branch_id, createdBranchId, 'create-reply')) return [];
    return [{ id: text(operation.id), status: text(operation.status) }];
  });
}
const operationFinished = ({ status }: { status: string }) => status === 'finished' || status === 'skipped';
async function readOperation(
  projectId: string,
  branchId: string,
  id: string,
  context: Context,
  source: 'mutation-response' | 'branch-list',
) {
  const body = await request(context, `${projectPath(projectId)}/operations/${segment(id)}`);
  const value = record(body.operation);
  if (value.id !== id || value.project_id !== projectId) throw new PluginError({ code: 'deployment_conflict' });
  // Mutation IDs already belong to this request. Branch list supplies its own IDs.
  matchesOperationBranch(value.branch_id, branchId, source);
  return { id, status: text(value.status) };
}
async function waitForBranchOperations(projectId: string, branchId: string, pending: ReturnType<typeof operations>, context: Context) {
  while (pending.some(operation => !operationFinished(operation))) {
    if (pending.some(({ status }) => !['finished', 'skipped', 'running', 'scheduling', 'cancelling'].includes(status))) {
      throw new PluginError({ code: 'neon_branch_operation_failed' });
    }
    pending = await Promise.all(pending.map(operation => operationFinished(operation) ? operation : readOperation(projectId, branchId, operation.id, context, 'mutation-response')));
    if (pending.some(({ status }) => ['running', 'scheduling', 'cancelling'].includes(status))) {
      // Neon recommends five seconds between reads. The invoking Action owns cancellation.
      await sleepWithSignal(5_000, context.signal);
    }
  }
}
export async function projects(input: Input & { cursor?: string; search?: string; projectId?: string; includeBranches?: boolean }, context: Context) {
  if (input.projectId) {
    const projectId = input.projectId;
    const path = projectPath(projectId);
    const projectRead = request(context, path);
    const branchQuery = input.cursor ? `?${new URLSearchParams({ cursor: input.cursor })}` : '';
    // Start both GETs together while keeping the Project's refusal authoritative.
    const branchRead = input.includeBranches
      ? request(context, `${path}/branches${branchQuery}`).then(
        value => ({ ok: true as const, value }),
        error => ({ ok: false as const, error }),
      ) : null;
    const body = await projectRead;
    const found = project(body.project, account(input));
    if (found.providerProjectId !== projectId) throw new PluginError({ code: 'deployment_conflict' });
    if (!branchRead) return { projects: [found], unavailableProjectIds: [] };
    const observed = await branchRead;
    if (!observed.ok) throw observed.error;
    return { projects: [found], unavailableProjectIds: [], branches: list(observed.value.branches).map(value => branch(value, projectId)),
      ...next(observed.value, 'branches') };
  }
  const query = new URLSearchParams({ org_id: account(input) });
  if (input.cursor) query.set('cursor', input.cursor);
  if (input.search) query.set('search', input.search);
  const body = await request(context, `/projects?${query}`);
  const projects = list(body.projects).map(value => project(value, account(input)));
  return { projects, unavailableProjectIds: list(body.unavailable_project_ids ?? []).map(text),
    ...(projects.length > 0 ? next(body, 'projects') : {}) };
}
export async function options(input: Input, context: Context) {
  const organizationId = account(input);
  const [organization, regions] = await Promise.all([request(context, `/organizations/${segment(organizationId)}`),
    request(context, `/regions?${new URLSearchParams({ org_id: organizationId })}`)]);
  if (organization.id !== organizationId) throw new PluginError({ code: 'deployment_conflict' });
  return { providerAccountId: organizationId, plan: text(organization.plan), price: 'unknown' as const,
    regions: list(regions.regions).map(value => { const item = record(value); return { id: text(item.region_id), title: text(item.name) }; }) };
}
export async function link(input: Input & { projectId: string; branchId: string }, context: Context) {
  const [projectBody, branchBody] = await Promise.all([request(context, projectPath(input.projectId)),
    request(context, `${projectPath(input.projectId)}/branches/${segment(input.branchId)}`)]);
  const foundProject = project(projectBody.project, account(input));
  const foundBranch = branch(branchBody.branch, input.projectId);
  if (foundProject.providerProjectId !== input.projectId || foundBranch.branchId !== input.branchId) throw new PluginError({ code: 'deployment_conflict' });
  return { status: 'configured' as const, providerProjectId: input.projectId, branchId: input.branchId,
    providerIdentity: { providerAccountId: account(input), providerResourceId: input.projectId, providerEnvironment: input.branchId },
    providerEnvironment: { kind: 'native' as const, selection: { branchId: input.branchId } }, serviceName: foundProject.name, engine: foundProject.engine,
    ...(foundProject.engineVersion === undefined ? {} : { engineVersion: foundProject.engineVersion }),
    providerConsole: foundProject.providerConsole, ready: foundBranch.ready };
}
function branchPath(projectId: string, branchId: string): string {
  return `${projectPath(projectId)}/branches/${segment(branchId)}`;
}
async function branchNames(context: Context, selected: ReturnType<typeof selection>, kind: 'databases' | 'roles'): Promise<string[]> {
  const body = await request(context, `${branchPath(selected.providerProjectId, selected.branchId)}/${kind}`);
  return [...new Set(list(body[kind]).map(value => {
    const item = record(value);
    if (item.branch_id !== selected.branchId) throw new PluginError({ code: 'deployment_conflict' });
    return text(item.name);
  }))];
}
export async function branches(input: Input & BranchListInput, context: Context) {
  const selected = selection(input);
  if (input.providerNativePreview) return readProviderPreviewBranch(selected, account(input), input.providerNativePreview, context);
  if (input.previewChoices) {
    const body = await request(context, branchPath(selected.providerProjectId, selected.branchId)).catch((error: unknown) => {
      if (!httpStatus(error, 404)) throw error;
      throw new PluginError({ code: 'deployment_unavailable', details: { httpStatus: 404 },
        failureCause: projectActionFailureCauseV1({ response: { status: 404 } }, 'deployment.neon.branch.preview_parent') });
    });
    const found = branch(body.branch, selected.providerProjectId);
    if (found.branchId !== selected.branchId) throw new PluginError({ code: 'deployment_conflict' });
    const [databases, roles] = await Promise.all([branchNames(context, selected, 'databases'), branchNames(context, selected, 'roles')]);
    return { branches: [found], operations: [], previewParent: {
      parentBranchRef: selected, title: found.name, databases, roles,
    } };
  }
  const path = `${projectPath(selected.providerProjectId)}/branches`;
  const query = new URLSearchParams();
  if (input.cursor) query.set('cursor', input.cursor);
  if (input.search) query.set('search', input.search);
  const [body, observedOperations] = await Promise.all([
    request(context, input.branchId ? `${path}/${segment(input.branchId)}` : `${path}${query.size ? `?${query}` : ''}`).catch((error): RecordValue => {
      // A deleted branch may disappear before its returned delete operation settles.
      if (input.branchId && input.operationIds?.length && httpStatus(error, 404)) return {};
      throw error;
    }),
    Promise.all((input.operationIds ?? []).map(id =>
      readOperation(selected.providerProjectId, input.branchId ?? selected.branchId, id, context, 'branch-list'))),
  ]);
  const found = (input.branchId ? body.branch ? [body.branch] : [] : list(body.branches)).map(value => branch(value, selected.providerProjectId, observedOperations));
  if (input.branchId && found.length && found[0]?.branchId !== input.branchId) throw new PluginError({ code: 'deployment_conflict' });
  return { branches: found, operations: observedOperations, ...next(body, 'branches') };
}
/** Branch and project lifecycle keep their Environment coordinate; only provider inspection may omit it. */
function lifecycleEnvironmentId(input: Input): string {
  if (!input.environmentId) throw new PluginError({ code: 'invalid_parameters' });
  return input.environmentId;
}
const happierEnvironmentAnnotation = 'happier.environment';
const happierPreviewPullRequestAnnotation = 'happier.pullRequest';
function isHappierBranch(value: unknown, branchId: string): boolean {
  if (value === undefined || value === null) return false;
  const branchAnnotation = record(value);
  if (record(branchAnnotation.object).id !== branchId) throw new PluginError({ code: 'provider_response_invalid' });
  const entries = record(branchAnnotation.value);
  return Object.hasOwn(entries, happierPreviewPullRequestAnnotation);
}

async function readProviderPreviewBranch(
  selected: ReturnType<typeof selection>,
  providerAccountId: string,
  preview: NonNullable<BranchListInput['providerNativePreview']>,
  context: Context,
) {
  const name = `preview/${preview.headRef}`;
  const path = `${projectPath(selected.providerProjectId)}/branches`;
  let cursor: string | undefined;
  let found: ReturnType<typeof branch> | undefined;
  do {
    const query = new URLSearchParams({ search: name, ...(cursor ? { cursor } : {}) });
    const page = await request(context, `${path}?${query}`);
    for (const value of list(page.branches)) {
      if (record(value).name !== name) continue;
      const candidate = branch(value, selected.providerProjectId);
      if (candidate.isDefault || candidate.branchId === selected.branchId) continue;
      const detail = await request(context, branchPath(selected.providerProjectId, candidate.branchId)).catch((error: unknown) => {
        if (httpStatus(error, 404)) return null;
        throw error;
      });
      if (!detail) continue;
      const observed = branch(detail.branch, selected.providerProjectId);
      if (observed.branchId !== candidate.branchId) throw new PluginError({ code: 'deployment_conflict' });
      if (observed.name !== name || observed.isDefault || isHappierBranch(detail.annotation, observed.branchId)) continue;
      if (found && found.branchId !== observed.branchId) throw new PluginError({ code: 'deployment_conflict' });
      found = observed;
    }
    cursor = next(page, 'branches').nextCursor;
  } while (cursor);
  if (!found?.ready) throw new PluginError({ code: 'deployment_preview_provider_branch_missing' });
  return { branches: [], operations: [], nativeBranch: {
    providerIdentity: { providerAccountId, providerResourceId: selected.providerProjectId,
      providerEnvironment: found.branchId },
    providerEnvironment: { kind: 'native' as const, selection: { branchId: found.branchId } },
  } };
}

function annotation(input: Input, correlation: Correlation): Record<string, string> {
  // P44 creates the child Environment first, with a same-Environment link to
  // the parent branch. Create returns the preview branch for association there;
  // recovery and teardown keep that child's exact Environment annotation.
  const environment = { [happierEnvironmentAnnotation]: lifecycleEnvironmentId(input) };
  if ('runId' in correlation) {
    return { ...environment, 'happier.run': correlation.runId };
  }
  return { ...environment, 'happier.scm.kind': correlation.repository.kind,
    'happier.scm.deployment': correlation.repository.deployment, 'happier.scm.repository': correlation.repository.repository,
    [happierPreviewPullRequestAnnotation]: correlation.pullRequestId };
}
function matchesEntries(value: unknown, id: string, entries: ReadonlyArray<readonly [string, string]>) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as RecordValue;
  if (!item.object || typeof item.object !== 'object' || record(item.object).id !== id || !item.value || typeof item.value !== 'object') return false;
  const values = record(item.value);
  for (let i = 0; i < entries.length; i += 1) {
    const [key, expectedValue] = entries[i]!;
    if (values[key] !== expectedValue) return false;
  }
  return true;
}
function matches(value: unknown, id: string, expected: Readonly<Record<string, string>>) {
  return matchesEntries(value, id, Object.entries(expected));
}
function savedResult(resource: ConnectionResource, intent: SaveIntent, refs: ConnectionResult['connections'], code?: string): ConnectionResult {
  const incomplete = (['DATABASE_URL', 'DIRECT_URL'] as const).filter(name => !refs[name]);
  return { ...resource, secretId: intent.id, audience: intent.audience, status: incomplete.length ? 'partial' : 'complete',
    connections: refs, incomplete, applicationMode: 'transaction-pooler', migrationMode: 'direct', ...(code ? { code } : {}) };
}
function uri(value: unknown): string {
  const result = text(value);
  let parsed;
  try { parsed = new URL(result); } catch { throw new PluginError({ code: 'provider_response_invalid' }); }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') throw new PluginError({ code: 'provider_response_invalid' });
  return result;
}
function soleWriteEndpoint(value: unknown, branchId: string): string | undefined {
  const endpoints = list(value).map(record).filter(endpoint => endpoint.branch_id === branchId && endpoint.type === 'read_write');
  return endpoints.length === 1 ? text(endpoints[0]!.id) : undefined;
}
function chooseBranchName(names: readonly string[], supplied: string | undefined, code: string): string {
  const chosen = supplied === undefined ? names.length === 1 ? names[0] : undefined : names.find(name => name === supplied);
  if (chosen === undefined) throw new PluginError({ code });
  return chosen;
}
async function connectionResource(selected: ReturnType<typeof selection>,
  input: Pick<ConnectionInput, 'endpointId' | 'database' | 'role'>, context: Context): Promise<ConnectionResource> {
  if (input.endpointId && input.database && input.role) {
    return { ...selected, endpointId: input.endpointId, database: input.database, role: input.role };
  }
  const [endpoints, databases, roles] = await Promise.all([
    input.endpointId ? undefined : request(context, `${branchPath(selected.providerProjectId, selected.branchId)}/endpoints`),
    branchNames(context, selected, 'databases'),
    branchNames(context, selected, 'roles'),
  ]);
  const endpointId = input.endpointId ?? soleWriteEndpoint(endpoints?.endpoints, selected.branchId);
  if (!endpointId) throw new PluginError({ code: 'neon_preview_endpoint_unavailable' });
  const database = chooseBranchName(databases, input.database, 'neon_preview_database_unavailable');
  const role = chooseBranchName(roles, input.role, 'neon_preview_role_unavailable');
  return { ...selected, endpointId, database, role };
}
type ConnectionName = 'DATABASE_URL' | 'DIRECT_URL';
async function readConnection(resource: ConnectionResource, name: ConnectionName, context: Context) {
  const query = new URLSearchParams({ branch_id: resource.branchId, endpoint_id: resource.endpointId,
    database_name: resource.database, role_name: resource.role, pooled: String(name === 'DATABASE_URL') });
  const body = await request(context, `${projectPath(resource.providerProjectId)}/connection_uri?${query}`);
  return uri(body.uri);
}
async function saveConnectionPair(resource: ConnectionResource, input: SaveIntent, context: Context,
  previousRefs?: ConnectionResult['connections'], verified?: Readonly<Record<ConnectionName, string>>) {
  const pendingNames = (['DATABASE_URL', 'DIRECT_URL'] as const).filter(name => !previousRefs?.[name]);
  const settled = await Promise.allSettled(pendingNames.map(async name => {
    const bytes = UTF8_ENCODER.encode(verified?.[name] ?? await readConnection(resource, name, context));
    try {
      context.signal.throwIfAborted();
      return await secrets(context).saveShared(input.id, { label: input.labels[name], bytes, audience: sharedAudience(input.audience) }, { signal: context.signal });
    }
    finally { bytes.fill(0); }
  }));
  const refs: { -readonly [K in keyof ConnectionResult['connections']]: ConnectionResult['connections'][K] } = {};
  const settledByName = new Map(pendingNames.map((name, index) => [name, settled[index]!] as const));
  let firstError: unknown;
  let hasError = false;
  for (const name of ['DATABASE_URL', 'DIRECT_URL'] as const) {
    if (previousRefs?.[name]) {
      refs[name] = previousRefs[name];
      continue;
    }
    const outcome = settledByName.get(name);
    if (!outcome) continue;
    if (outcome.status === 'fulfilled') refs[name] = outcome.value;
    else if (!hasError) {
      hasError = true;
      firstError = outcome.reason;
    }
  }
  if (hasError) {
    if (!refs.DATABASE_URL && !refs.DIRECT_URL) throw firstError;
    return savedResult(resource, input, refs, context.signal.aborted ? 'cancelled' : isPluginError(firstError) ? firstError.code : 'plugin_secret_custody_unavailable');
  }
  return savedResult(resource, input, refs);
}
export async function saveConnections(input: Input & ConnectionInput, context: Context) {
  const selected = selection(input);
  const existing = await request(context, branchPath(selected.providerProjectId, selected.branchId));
  if (branchIdentity(record(existing.branch), selected.providerProjectId) !== selected.branchId) {
    throw new PluginError({ code: 'deployment_conflict' });
  }
  if (isHappierBranch(existing.annotation, selected.branchId)) {
    throw new PluginError({ code: 'neon_preview_connection_requires_create_save', details: {
      remedy: 'Use the connection saved during Create. If no usable connection was saved and the preview branch contains no data, delete that preview branch in Neon and create it again with Save enabled.',
    } });
  }
  const resource = await connectionResource(selected, input, context);
  const previous = input.previous;
  if (previous && (Object.entries(resource).some(([key, value]) => previous[key as keyof ConnectionResource] !== value)
    || previous.secretId !== input.id || JSON.stringify(previous.audience) !== JSON.stringify(input.audience))) {
    throw new PluginError({ code: 'deployment_conflict' });
  }
  return saveConnectionPair(resource, input, context, previous?.connections);
}
async function captureCreated(body: RecordValue, projectId: string, branchId: string, input: CreatedSaveIntent, context: Context) {
  let endpointId: string | undefined;
  const refs: { DATABASE_URL?: { ref: string; resourceRevision: number }; DIRECT_URL?: { ref: string; resourceRevision: number } } = {};
  let rolePassword: { role: string; ref: string; resourceRevision: number } | undefined;
  let code: string | undefined;
  try {
    endpointId = soleWriteEndpoint(body.endpoints ?? [], branchId);
    const returned = list(body.connection_uris ?? []).map(record);
    const selected = returned.filter(item => {
      const parameters = record(item.connection_parameters);
      return parameters.database === input.database && parameters.role === input.role;
    });
    if (selected.length && !endpointId) throw new PluginError({ code: 'provider_response_invalid' });
    // Validate the entire selected set before transferring any one-time bytes.
    const connections: Partial<Record<'DATABASE_URL' | 'DIRECT_URL', string>> = {};
    for (const item of selected) {
      const parameters = record(item.connection_parameters);
      const raw = uri(item.connection_uri);
      const hostname = new URL(raw).hostname;
      const pooled = hostname === parameters.pooler_host;
      const direct = hostname === parameters.host;
      if (pooled === direct) throw new PluginError({ code: 'provider_response_invalid' });
      const name = pooled ? 'DATABASE_URL' : 'DIRECT_URL';
      if (connections[name]) throw new PluginError({ code: 'provider_response_invalid' });
      connections[name] = raw;
    }
    // Neon usually returns one address and names the other host beside it.
    const other = connections.DATABASE_URL ? 'DIRECT_URL' : 'DATABASE_URL';
    if (selected.length === 1) {
      const { host, pooler_host: poolerHost } = record(selected[0]!.connection_parameters);
      const otherHost = other === 'DATABASE_URL' ? poolerHost : host;
      if (typeof otherHost === 'string' && otherHost) {
        const address = new URL(uri(selected[0]!.connection_uri));
        address.hostname = otherHost;
        connections[other] = address.href;
      }
    }
    const roles = selected.length ? [] : list(body.roles ?? []).map(record)
      .filter(role => role.branch_id === branchId && role.name === input.role && role.password !== undefined);
    if (roles.length > 1) throw new PluginError({ code: 'provider_response_invalid' });
    const password = roles.length ? text(roles[0]!.password) : undefined;
    if (returned.length && !selected.length && password === undefined) throw new PluginError({ code: 'provider_response_invalid' });
    const save = async (value: string, label: string) => {
      const bytes = UTF8_ENCODER.encode(value);
      try {
        context.signal.throwIfAborted();
        return await secrets(context).saveShared(input.id, { label, bytes, audience: sharedAudience(input.audience) }, { signal: context.signal });
      } finally { bytes.fill(0); }
    };
    // A URI already preserves the selected password. Roles-only responses need
    // separately reviewed custody, never an invented connection string.
    if (password !== undefined) rolePassword = { role: input.role, ...await save(password, input.rolePasswordLabel) };
    const connectionNames = (['DATABASE_URL', 'DIRECT_URL'] as const).filter(name => connections[name] !== undefined);
    if (connectionNames.length > 0) {
      context.signal.throwIfAborted();
      const settled = await Promise.allSettled(connectionNames.map(name => save(connections[name]!, input.labels[name])));
      let firstError: unknown;
      let hasError = false;
      for (let index = 0; index < connectionNames.length; index += 1) {
        const name = connectionNames[index]!;
        const outcome = settled[index]!;
        if (outcome.status === 'fulfilled') refs[name] = outcome.value;
        else if (!hasError) {
          hasError = true;
          firstError = outcome.reason;
        }
      }
      if (hasError) throw firstError;
    }
  } catch (error) {
    code = context.signal.aborted ? 'cancelled' : isPluginError(error) ? error.code : 'plugin_secret_custody_unavailable';
  }
  return { ...(endpointId ? { endpointId, connectionSave: savedResult({ providerProjectId: projectId, branchId, endpointId,
    database: input.database, role: input.role }, input, refs, code) } : {}), ...(rolePassword ? { rolePassword } : {}), ...(code ? { code } : {}) };
}
function configured(input: Input, projectId: string, branchId: string, value: unknown,
  observedOperations: ReturnType<typeof operations>, recovered = false) {
  const found = branch(value, projectId, observedOperations);
  return { status: 'provisioned' as const, providerProjectId: projectId, branchId, ready: found.ready,
    operationIds: observedOperations.map(item => item.id), recovered, engine: 'postgres' as const,
    providerIdentity: { providerAccountId: account(input), providerResourceId: projectId, providerEnvironment: branchId },
    providerEnvironment: { kind: 'native' as const, selection: { branchId } } };
}
/** A successful write with unusable metadata is not proof that nothing changed. */
function mutationResponse<T>(project: () => T): T {
  try { return project(); }
  catch (error) { throw new PluginError({ code: 'outcome_unknown',
    details: { causeCode: isPluginError(error) ? error.code : 'provider_response_invalid' } }); }
}
function sameKnownNative(known: { providerProjectId?: string; branchId?: string }, recovered: { providerProjectId: string; branchId: string }) {
  return (known.providerProjectId === undefined || known.providerProjectId === recovered.providerProjectId)
    && (known.branchId === undefined || known.branchId === recovered.branchId);
}
type BranchRecoveryUnknown = { status: 'outcome_unknown'; code: string; nextCursor?: string };
function recoverBranch(input: Input & CreateBranchInput, context: Context): Promise<CreatedBranch | BranchRecoveryUnknown>;
function recoverBranch(input: Input & CreateBranchInput, context: Context, checkAbsence: true):
  Promise<CreatedBranch | BranchRecoveryUnknown | { status: 'absent' }>;
async function recoverBranch(input: Input & CreateBranchInput, context: Context, checkAbsence = false) {
  const selected = input.parentBranchRef ?? selection(input);
  const query = new URLSearchParams({ search: input.name });
  if (input.cursor) query.set('cursor', input.cursor);
  const body = await request(context, `${projectPath(selected.providerProjectId)}/branches?${query}`);
  const expected = annotation(input, input.correlation);
  const expectedEntries = Object.entries(expected);
  const initialization = input.initialization ?? 'parent-schema';
  const schemaExpectedEntries = initialization === 'parent-schema'
    ? [...expectedEntries, ['happier.sourceBranch', selected.branchId] as const]
    : null;
  const annotations = record(body.annotations ?? {});
  const candidates = list(body.branches).map(record).filter(item => {
    if (item.project_id !== selected.providerProjectId || item.name !== input.name || item.default !== false || item.protected !== false
      || item.init_source !== undefined && item.init_source !== initialization) return false;
    const id = text(item.id);
    // Neon can omit parent_id from a schema copy. Its atomic create annotation
    // keeps the admitted source exact without accepting a contradictory native parent.
    return (item.parent_id === selected.branchId && matchesEntries(annotations[id], id, expectedEntries))
      || (item.parent_id === undefined && schemaExpectedEntries !== null
        && matchesEntries(annotations[id], id, schemaExpectedEntries));
  });
  const page = next(body, 'branches');
  if (checkAbsence && !input.cursor && !page.nextCursor && !candidates.length) return { status: 'absent' as const };
  if (input.cursor || candidates.length !== 1 || page.nextCursor) return { status: 'outcome_unknown' as const, code: 'outcome_unknown', ...page };
  return { ...configured(input, selected.providerProjectId, text(candidates[0]!.id), candidates[0], [], true),
    correlation: input.correlation, providerResourceOrigin: 'createdBranch' as const };
}
// Admission parsed the union; its base branch structurally includes the save branch.
function hasCreatedSaveIntent(input: CreateBranchInput): input is CreateBranchInput & BranchSaveIntent {
  return 'id' in input;
}
type CreatedBranch = ReturnType<typeof configured> & { correlation: Correlation; providerResourceOrigin: 'createdBranch' };

async function prepareBranchConnections(created: CreatedBranch, body: RecordValue | undefined,
  createOperations: ReturnType<typeof operations>, input: BranchSaveIntent, context: Context) {
  const { providerProjectId, branchId } = created;
  const path = `${projectPath(providerProjectId)}/branches/${segment(branchId)}`;
  if (body) {
    const child = branch(body.branch, providerProjectId);
    if (child.isDefault || child.protected) throw new PluginError({ code: 'deployment_conflict' });
  }
  if (body) {
    await waitForBranchOperations(providerProjectId, branchId, createOperations, context);
  } else if (!created.ready) {
    // Recovery has no operation IDs from the lost reply. Read the exact branch's state.
    for (;;) {
      const current = branch((await request(context, path)).branch, providerProjectId);
      if (current.branchId !== branchId || current.isDefault || current.protected) throw new PluginError({ code: 'deployment_conflict' });
      if (current.ready) break;
      if (current.status !== 'init' && current.status !== 'ready') throw new PluginError({ code: 'neon_branch_operation_failed' });
      await sleepWithSignal(5_000, context.signal);
    }
  }
  const endpointBody = body ?? await request(context, `${path}/endpoints`);
  const endpoints = list(endpointBody.endpoints).map(record)
    .filter(endpoint => endpoint.branch_id === branchId && endpoint.type === 'read_write');
  if (endpoints.length !== 1) throw new PluginError({ code: 'provider_response_invalid' });
  const resource = await connectionResource({ providerProjectId, branchId }, { ...input, endpointId: text(endpoints[0]!.id) }, context);
  const reset = await request(context, `${path}/roles/${segment(resource.role)}/reset_password`, 'POST');
  const password = mutationResponse(() => {
    const role = record(reset.role);
    if (role.branch_id !== branchId || role.name !== resource.role) throw new PluginError({ code: 'deployment_conflict' });
    return text(role.password);
  });
  await waitForBranchOperations(providerProjectId, branchId, mutationResponse(() => operations(reset)), context);

  const [pooled, direct] = await Promise.all([
    readConnection(resource, 'DATABASE_URL', context), readConnection(resource, 'DIRECT_URL', context),
  ]);
  if ([pooled, direct].some(value => decodeURIComponent(new URL(value).password) !== password)) {
    throw new PluginError({ code: 'neon_branch_reset_password_unconfirmed' });
  }
  return { resource, verified: { DATABASE_URL: pooled, DIRECT_URL: direct } };
}

async function cleanUpBranchAfterPasswordFailure(input: Input, created: CreatedBranch, error: unknown, context: Context): Promise<never> {
  const { providerProjectId, branchId, correlation } = created;
  const cause = isPluginError(error) ? error :
    new PluginError({ code: context.signal.aborted ? 'cancelled' : 'provider_response_invalid' });
  let cleanupCode: string | undefined;
  try {
    const deleted = await deleteBranch({ ...input, branchId, correlation,
      providerIdentity: created.providerIdentity, providerEnvironment: created.providerEnvironment }, context);
    if (deleted.status === 'outcome_unknown') cleanupCode = deleted.code;
    else await waitForBranchOperations(providerProjectId, branchId,
      deleted.operationIds.map(id => ({ id, status: deleted.ready ? 'finished' : 'running' })), context);
  } catch (cleanupError) {
    cleanupCode = isPluginError(cleanupError) ? cleanupError.code : context.signal.aborted ? 'cancelled' : 'provider_request_failed';
  }
  if (!cleanupCode) {
    // A confirmed removal resolves uncertainty about the new branch.
    throw cause.code === 'outcome_unknown'
      ? new PluginError({ ...cause.data, code: 'neon_branch_reset_password_unconfirmed' })
      : cause;
  }
  const details = cause.details && typeof cause.details === 'object' && !Array.isArray(cause.details) ? cause.details : {};
  const remedy = `Branch ${branchId} may still exist without a confirmed independent password (cleanup: ${cleanupCode}); delete this branch at Neon if it is still present.`;
  throw new PluginError({ ...cause.data, message: remedy, details: { ...details, branchId, remedy } });
}

export async function createBranch(input: Input & CreateBranchInput, context: Context) {
  // A later observation cannot establish that this Action created the branch or that a prior Save did not finish.
  if (input.recover) return recoverBranch(input, context);
  const selected = input.parentBranchRef ?? selection(input);
  const save = hasCreatedSaveIntent(input) ? input : undefined;
  const privateRunConnection = save && 'runId' in input.correlation
    && !Object.values(save.audience).some(grants => (grants?.length ?? 0) > 0);
  const initialization = input.initialization ?? 'parent-schema';
  // A lost POST reply must never turn a matching pre-existing branch into a reset or cleanup target.
  const before = save && await recoverBranch(input, context, true);
  if (before && before.status === 'provisioned') throw new PluginError({ code: 'deployment_conflict' });
  const known: { providerProjectId: string; branchId?: string } = { providerProjectId: selected.providerProjectId };
  let body: RecordValue | undefined;
  let createOperations: ReturnType<typeof operations> = [];
  let created: CreatedBranch;
  try {
    body = await request(context, `${projectPath(selected.providerProjectId)}/branches`, 'POST', {
      branch: { name: input.name, parent_id: selected.branchId, init_source: initialization },
      endpoints: [{ type: 'read_write' }], annotation_value: { ...annotation(input, input.correlation),
        ...(initialization === 'parent-schema' ? { 'happier.sourceBranch': selected.branchId } : {}) } });
    const branchId = mutationResponse(() => branchIdentity(record(body!.branch), selected.providerProjectId));
    known.branchId = branchId;
    createOperations = mutationResponse(() => operations(body!, branchId));
    created = { ...mutationResponse(() => configured(input, selected.providerProjectId, branchId, body!.branch, createOperations)),
      correlation: input.correlation, providerResourceOrigin: 'createdBranch' as const };
  } catch (error) {
    if (isPluginError(error) && initialization === 'parent-schema' && error.details
      && typeof error.details === 'object' && 'schemaInitializationUnavailable' in error.details) {
      throw new PluginError({ code: 'deployment_data_schema_only_unavailable' });
    }
    if (!isPluginError(error) || error.code !== 'outcome_unknown') throw error;
    if (context.signal.aborted) return { status: 'outcome_unknown' as const, ...known, code: unknownCode(error) };
    try {
      const recovered = await recoverBranch(input, context);
      if (recovered.status === 'outcome_unknown') return { ...known, ...recovered, code: unknownCode(error) };
      if (!sameKnownNative(known, recovered) || before && before.status !== 'absent') {
        return { status: 'outcome_unknown' as const, ...known, code: unknownCode(error) };
      }
      body = undefined;
      created = recovered;
    } catch { return { status: 'outcome_unknown' as const, ...known, code: unknownCode(error) }; }
  }
  if (!save) return created;
  if (created.branchId === selected.branchId || created.branchId === selection(input).branchId) {
    return { status: 'outcome_unknown' as const, ...known, code: 'deployment_conflict' };
  }

  let prepared: Awaited<ReturnType<typeof prepareBranchConnections>>;
  try {
    prepared = await prepareBranchConnections(created, body, createOperations, save, context);
  } catch (error) {
    return cleanUpBranchAfterPasswordFailure(input, created, error, context);
  }
  const endpointId = prepared.resource.endpointId;
  try {
    const suffix = ` (${created.branchId})`;
    const branchLabel = (label: string) => {
      const prefix = label.slice(0, Math.max(0, SAVED_SECRET_DISPLAY_NAME_MAX_LENGTH_V1 - suffix.length));
      return prefix.replace(/[\uD800-\uDBFF]$/u, '') + suffix;
    };
    const intent = privateRunConnection ? { ...save, labels: {
      DATABASE_URL: branchLabel(save.labels.DATABASE_URL),
      DIRECT_URL: branchLabel(save.labels.DIRECT_URL),
    } } : save;
    const connectionSave = await saveConnectionPair(prepared.resource, intent, context, undefined, prepared.verified);
    const bindings = Object.fromEntries(Object.entries(connectionSave.connections).flatMap(([name, reference]) => reference
      ? [[name, { ref: reference.ref, revision: reference.resourceRevision }]] : []));
    return { ...created, endpointId, connectionSave, ...(privateRunConnection && Object.keys(bindings).length > 0
      ? { environmentBindings: { v: 1 as const, bindings } } : {}) };
  } catch (error) {
    const code = context.signal.aborted ? 'cancelled' : isPluginError(error) ? error.code : 'plugin_secret_custody_unavailable';
    return { ...created, endpointId, code, connectionSave: savedResult(prepared.resource, save, {}, code) };
  }
}
export async function deleteBranch(input: Input & { branchId?: string; correlation?: Correlation }, context: Context) {
  const selected = selection(input);
  const targetBranchId = input.branchId ?? selected.branchId;
  if (targetBranchId !== selected.branchId) throw new PluginError({ code: 'deployment_conflict' });
  const path = `${projectPath(selected.providerProjectId)}/branches/${segment(targetBranchId)}`;
  let body: RecordValue;
  try {
    body = await request(context, path);
  } catch (error) {
    if (httpStatus(error, 404)) {
      return { status: 'deleted' as const, providerProjectId: selected.providerProjectId, branchId: targetBranchId, ready: true, operationIds: [] };
    }
    throw error;
  }
  const found = branch(body.branch, selected.providerProjectId);
  const expectedAnnotation = input.correlation
    ? annotation(input, input.correlation)
    : { [happierEnvironmentAnnotation]: lifecycleEnvironmentId(input) };
  if (found.branchId !== selected.branchId || found.isDefault || found.protected
    || !matches(body.annotation, targetBranchId, expectedAnnotation)) throw new PluginError({ code: 'deployment_conflict' });
  try {
    const deleted = await request(context, path, 'DELETE');
    const observed = mutationResponse(() => operations(deleted));
    if (!observed.every(operationFinished)) {
      try {
        await waitForBranchOperations(selected.providerProjectId, targetBranchId, observed, context);
      } catch (waitError) {
        if (!context.signal.aborted) {
          try { await request(context, path); }
          catch (probe) {
            if (httpStatus(probe, 404)) {
              return { status: 'deleted' as const, providerProjectId: selected.providerProjectId,
                branchId: targetBranchId, ready: true, operationIds: observed.map(item => item.id) };
            }
          }
        }
        return { status: 'outcome_unknown' as const, providerProjectId: selected.providerProjectId,
          branchId: targetBranchId, code: unknownCode(waitError) };
      }
    }
    return { status: 'deleted' as const, providerProjectId: selected.providerProjectId,
      branchId: targetBranchId, ready: true, operationIds: observed.map(item => item.id) };
  }
  catch (error) {
    if (!isPluginError(error) || error.code !== 'outcome_unknown') throw error;
    if (!context.signal.aborted) {
      try { await request(context, path); }
      catch (observed) {
        if (httpStatus(observed, 404)) {
          return { status: 'deleted' as const, providerProjectId: selected.providerProjectId, branchId: targetBranchId, ready: true, operationIds: [] };
        }
      }
    }
    return { status: 'outcome_unknown' as const, providerProjectId: selected.providerProjectId, branchId: targetBranchId, code: unknownCode(error) };
  }
}
function projectAbsent() {
  return { v: 1 as const, state: 'succeeded' as const, observedAtMs: Date.now(), providerResourceAbsent: true as const };
}
/** Deletion confirmation and recovery observe the same exact recorded identity. */
export async function observeProject(input: Input, context: Context, priorWriteFailure?: unknown) {
  const path = projectPath(input.providerIdentity!.providerResourceId);
  let failure = priorWriteFailure;
  if (!context.signal.aborted) {
    try { await request(context, path); }
    catch (error) {
      if (httpStatus(error, 404)) return projectAbsent();
      failure ??= error;
    }
  }
  throw new PluginError({ code: 'outcome_unknown',
    failureCause: projectActionFailureCauseV1(failure ?? new PluginError({ code: 'outcome_unknown' }), 'deployment.neon.project.observe'),
  });
}
/** The admitted link owns the exact project identity; names never select deletion. */
export async function deleteProject(input: Input, context: Context) {
  let writeFailure: unknown;
  try { await request(context, projectPath(input.providerIdentity!.providerResourceId), 'DELETE'); }
  catch (error) {
    if (httpStatus(error, 404)) return projectAbsent();
    if (!isPluginError(error) || error.code !== 'outcome_unknown' && !httpStatus(error, 503)) throw error;
    writeFailure = error;
  }
  return observeProject(input, context, writeFailure);
}
async function recoverProject(input: Input & { name: string; requestKey: string; cursor?: string }, context: Context) {
  let page = await projects({ ...input, search: input.name }, context);
  const candidates = [...page.projects];
  const seenCursors = new Set<string>();
  let incomplete = Boolean(input.cursor || page.unavailableProjectIds.length);
  while (!incomplete && page.nextCursor) {
    const cursor = page.nextCursor;
    if (seenCursors.has(cursor)) {
      incomplete = true;
      break;
    }
    seenCursors.add(cursor);
    page = await projects({ ...input, search: input.name, cursor }, context);
    candidates.push(...page.projects);
    incomplete = page.unavailableProjectIds.length > 0;
  }
  context.signal.throwIfAborted();
  const unknown = { status: 'outcome_unknown' as const, code: 'outcome_unknown', ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
  if (incomplete || candidates.length === 0) return unknown;
  const branchBodies = await Promise.all(candidates.map(async candidate => {
    context.signal.throwIfAborted();
    return await request(context, `${projectPath(candidate.providerProjectId)}/branches`);
  }));
  context.signal.throwIfAborted();
  const matchesFound: { projectId: string; branch: RecordValue }[] = [];
  const expectedProjectEntries: ReadonlyArray<readonly [string, string]> = [
    [happierEnvironmentAnnotation, lifecycleEnvironmentId(input)],
    ['happier.operation', input.requestKey],
  ];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    const body = branchBodies[index]!;
    incomplete ||= Boolean(next(body, 'branches').nextCursor);
    const annotations = record(body.annotations ?? {});
    for (const item of list(body.branches).map(record)) {
      const id = text(item.id);
      if (item.project_id === candidate.providerProjectId && matchesEntries(annotations[id], id, expectedProjectEntries)) {
        matchesFound.push({ projectId: candidate.providerProjectId, branch: item });
      }
    }
  }
  if (matchesFound.length !== 1 || incomplete) return unknown;
  const found = matchesFound[0]!;
  return configured(input, found.projectId, text(found.branch.id), found.branch, [], true);
}
export async function provision(input: Input & CreatedSaveIntent & { name: string; regionId: string; requestKey: string; recover?: true; cursor?: string }, context: Context) {
  if (input.recover) return recoverProject(input, context);
  const current = await options(input, context);
  if (!current.regions.some(item => item.id === input.regionId)) throw new PluginError({ code: 'deployment_conflict' });
  const known: { providerProjectId?: string; branchId?: string } = {};
  let captured: Awaited<ReturnType<typeof captureCreated>> = {};
  try {
    const body = await request(context, '/projects', 'POST', { project: { name: input.name, org_id: account(input), region_id: input.regionId,
      branch: { database_name: input.database, role_name: input.role,
        annotations: { [happierEnvironmentAnnotation]: lifecycleEnvironmentId(input), 'happier.operation': input.requestKey } } } });
    const projectId = mutationResponse(() => projectIdentity(record(body.project), account(input)));
    known.providerProjectId = projectId;
    const branchId = mutationResponse(() => branchIdentity(record(body.branch), projectId));
    known.branchId = branchId;
    captured = await captureCreated(body, projectId, branchId, input, context);
    return { ...mutationResponse(() => {
      const created = project(body.project, account(input));
      return { ...configured(input, projectId, branchId, body.branch, operations(body)), serviceName: created.name,
        ...(created.engineVersion === undefined ? {} : { engineVersion: created.engineVersion }), providerConsole: created.providerConsole };
    }), ...captured, providerResourceOrigin: 'created' as const };
  } catch (error) {
    if (!isPluginError(error) || error.code !== 'outcome_unknown') throw error;
    if (context.signal.aborted) return { status: 'outcome_unknown' as const, ...known, ...captured, code: unknownCode(error) };
    try {
      const recovered = await recoverProject(input, context);
      if (recovered.status === 'outcome_unknown') return { ...known, ...recovered, ...captured, code: unknownCode(error) };
      if (!sameKnownNative(known, recovered)) return { status: 'outcome_unknown' as const, ...known, ...captured, code: unknownCode(error) };
      return { ...recovered, ...captured };
    } catch { return { status: 'outcome_unknown' as const, ...known, ...captured, code: unknownCode(error) }; }
  }
}

import { withDatabaseConnectionLogin } from '@happier-dev/databases/connection';
import { projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { sleepWithSignal } from '@happier-dev/plugin-sdk/async';
import { isPluginError, PluginError, readDeploymentPlatformKeyRefusalV1 } from '@happier-dev/plugin-sdk';
import { isDeploymentCredentialRefusalV1 } from '@happier-dev/deployment-protocol/v1';
import { projectMachineProvisionerActionFailure } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { HttpMethod, HttpResponse } from '@happier-dev/plugin-sdk/http';
import type { SharedSecretSaveResult } from '@happier-dev/plugin-sdk/secrets';
import { SUPABASE_DATABASE_ROOT_CA } from './databaseRootCa.js';
import { parseInput } from './schemas.js';
import type { Operands, Operation, Scope } from './schemas.js';

const origin = 'https://api.supabase.com';
const encode = encodeURIComponent;
type Context = PluginAccountActionContext;
type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
function failure(code: string, phase = 'deployment.supabase.provider', caught?: Readonly<{ error: unknown }>): never {
  const result = new PluginError({ code, message: code });
  throw code === 'deployment_unavailable' ? withActionFailureDiagnostic(result, { phase,
    causeKind: caught ? 'native_failure' : 'not_found', error: caught?.error }) : result;
}
function unknownCause(error: unknown): Record<string, JsonValue> {
  if (!isPluginError(error)) return {};
  const code = error.code === 'outcome_unknown'
    ? object(error.details) && text(error.details.code) ? error.details.code : undefined
    : error.code;
  return code ? { code } : {};
}
const uncertainMutation = (error: unknown) => isPluginError(error)
  && ['outcome_unknown', 'provider_response_invalid', 'deployment_conflict'].includes(error.code);
function account(input: Scope): string {
  const id = input.providerIdentity?.providerAccountId ?? input.providerAccountId;
  return id ?? failure('deployment_invalid');
}
export function resource(input: Scope) {
  const { branchId } = input.providerEnvironment.selection;
  if (!input.providerIdentity || typeof branchId !== 'string') return failure('deployment_invalid');
  return { projectRef: input.providerIdentity.providerResourceId, branchRef: branchId };
}
async function readPassword(reference: Operands<'projects-provision'>['password'], context: Context) {
  if (!context.services.secrets) return failure('secret_use_client_required');
  try { return await context.services.secrets.readSavedSecret(reference.ref, { resourceRevision: reference.resourceRevision, signal: context.signal }); }
  catch (error) { return projectMachineProvisionerActionFailure(error, () => failure(context.signal.aborted ? 'operation_cancelled' : 'deployment_unavailable', 'deployment.supabase.secret.read', { error })); }
}

/** Official Management API v1/1.0.0, characterized 2026-10-30 (PROVIDER-API.md).
 * No provider response/error body crosses this boundary without a named projection. */
export async function request(context: Pick<Context, 'signal'> & Readonly<{ services: Pick<Context['services'], 'http'> }>, path: string, method: HttpMethod = 'GET', payload?: unknown, readOnly = false) {
  const readOnlyRequest = method === 'GET' || readOnly;
  context.signal.throwIfAborted();
  if (!context.services.http) return failure('client_required');
  let response: HttpResponse;
  try {
    response = await context.services.http.request({ url: `${origin}${path}`, method, redirect: 'error',
      credentialBinding: { kind: 'connectedAccountPurpose', purpose: 'deploy-manage', origin, method, headerNames: ['authorization'] },
      ...(payload === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(payload)) }),
    }, { signal: context.signal });
  } catch (error) {
    const code = isPluginError(error) ? error.code : undefined;
    if (readOnlyRequest) return projectMachineProvisionerActionFailure(error, () => failure(context.signal.aborted ? 'operation_cancelled' : 'deployment_unavailable', 'deployment.supabase.provider', { error }));
    if (isDeploymentCredentialRefusalV1(error)) throw error;
    throw new PluginError({ code: 'outcome_unknown', message: 'outcome_unknown', ...(code ? { details: { code } } : {}),
      failureCause: projectActionFailureCauseV1(error, 'deployment.supabase.provider') });
  }
  if (response.finalUrl !== `${origin}${path}`) return failure(readOnlyRequest ? 'provider_response_invalid' : 'outcome_unknown');
  if (readOnly && (response.status < 200 || response.status >= 300)) return failure(`provider_http_${response.status}`);
  if (response.status < 200 || response.status >= 300) {
    const error = new PluginError({
      code: readDeploymentPlatformKeyRefusalV1(response.status)
        ?? (response.status === 404 ? 'deployment_unavailable'
          : method !== 'GET' && response.status >= 500 ? 'outcome_unknown' : 'provider_request_failed'),
      details: { httpStatus: response.status },
      failureCause: projectActionFailureCauseV1({ response: { status: response.status } }, 'deployment.supabase.provider'),
    });
    throw response.status === 404 ? withActionFailureDiagnostic(error,
      { phase: 'deployment.supabase.provider', causeKind: 'not_found' }) : error;
  }
  try { return JSON.parse(new TextDecoder().decode(response.body)) as unknown; }
  catch { return failure(readOnlyRequest ? 'provider_response_invalid' : 'outcome_unknown'); }
}

function project(value: unknown, organization: string, expectedRef?: string) {
  if (!object(value) || !text(value.ref) || !text(value.organization_slug) || !text(value.name) || !text(value.status)) return failure('provider_response_invalid');
  if (value.organization_slug !== organization || (expectedRef !== undefined && value.ref !== expectedRef)) return failure('deployment_conflict');
  return { ref: value.ref, organizationSlug: value.organization_slug, name: value.name, status: value.status,
    ...(text(value.region) ? { region: value.region } : {}),
    ...(object(value.database) && text(value.database.version) ? { version: value.database.version } : {}) };
}
function facts(value: ReturnType<typeof project>, branchRef = value.ref) {
  return { state: 'provisioned' as const, ready: value.status === 'ACTIVE_HEALTHY', engine: 'postgres', status: value.status,
    ...(value.version ? { version: value.version } : {}),
    providerIdentity: { providerAccountId: value.organizationSlug, providerResourceId: value.ref, providerEnvironment: branchRef },
    providerEnvironment: { kind: 'native' as const, selection: { branchId: branchRef } },
    providerConsole: { url: `https://supabase.com/dashboard/project/${encode(branchRef)}`, label: 'Open in Supabase' } };
}
function branch(value: unknown, parent: string) {
  if (!object(value) || !text(value.id) || !text(value.project_ref) || !text(value.parent_project_ref) || !text(value.name) || typeof value.persistent !== 'boolean') return failure('provider_response_invalid');
  if (value.parent_project_ref !== parent) return failure('deployment_conflict');
  return { branchId: value.id, projectRef: value.project_ref, parentProjectRef: value.parent_project_ref, name: value.name, persistent: value.persistent,
    ...(text(value.git_branch) ? { gitBranch: value.git_branch } : {}), ...(text(value.preview_project_status) ? { status: value.preview_project_status } : {}) };
}
async function readBranchRecords(projectRef: string, context: Context): Promise<unknown[]> {
  const response = await request(context, `/v1/projects/${encode(projectRef)}/branches`);
  if (!Array.isArray(response)) return failure('provider_response_invalid');
  return response;
}
async function branches(input: Scope, context: Context) {
  const { projectRef } = resource(input);
  return (await readBranchRecords(projectRef, context)).map(value => branch(value, projectRef));
}
async function readProviderPreviewBranch(input: Scope,
  preview: NonNullable<Operands<'branches-list'>['providerNativePreview']>, context: Context) {
  if (preview.repository.kind !== 'github' || preview.repository.deployment !== 'https://github.com' || !preview.repositoryId) {
    return failure('source_mismatch');
  }
  const { projectRef, branchRef } = resource(input);
  const organization = account(input);
  const path = `/v2/organizations/${encode(organization)}/integrations/github/connections`;
  const query = new URLSearchParams({ 'filter[project_ref]': projectRef });
  let pagePath: string | null = `${path}?${query}`;
  let connected = false;
  while (pagePath) {
    const page = await request(context, pagePath);
    if (!object(page) || !Array.isArray(page.data) || !object(page.links)) return failure('provider_response_invalid');
    for (const row of page.data) {
      if (!object(row) || row.type !== 'github_connection' || !object(row.attributes)
        || !object(row.attributes.project) || !object(row.attributes.repository)) return failure('provider_response_invalid');
      if (row.attributes.project.ref !== projectRef) continue;
      const id = row.attributes.repository.id;
      if (typeof id !== 'number' || !Number.isSafeInteger(id)) return failure('provider_response_invalid');
      if (String(id) !== preview.repositoryId) return failure('source_mismatch');
      connected = true;
    }
    const next = page.links.next;
    if (next === null || next === undefined) { pagePath = null; continue; }
    if (typeof next !== 'string' || !next.startsWith(`${path}?`)) return failure('provider_response_invalid');
    const nextPage = new URL(next, origin);
    nextPage.searchParams.set('filter[project_ref]', projectRef);
    pagePath = `${path}?${nextPage.searchParams}`;
  }
  if (!connected) return failure('source_mismatch');
  const matches = (await readBranchRecords(projectRef, context)).flatMap(value =>
    object(value) && value.pr_number === preview.pullRequestNumber && value.git_branch === preview.headRef
      ? [branch(value, projectRef)] : []).filter(candidate => !candidate.persistent
        && candidate.projectRef !== projectRef && candidate.projectRef !== branchRef);
  if (matches.length > 1) return failure('deployment_conflict');
  const match = matches[0];
  if (!match || match.status !== 'ACTIVE_HEALTHY') return failure('deployment_preview_provider_branch_missing');
  return { branches: [], nativeBranch: {
    providerIdentity: { providerAccountId: organization, providerResourceId: projectRef, providerEnvironment: match.projectRef },
    providerEnvironment: { kind: 'native' as const, selection: { branchId: match.projectRef } },
  } };
}
async function availableRegions(input: Scope & Pick<Operands<'provision-options'>, 'desiredInstanceSize' | 'continent'>, context: Context) {
  const organization = account(input);
  const query = new URLSearchParams({ organization_slug: organization });
  if (input.desiredInstanceSize) query.set('desired_instance_size', input.desiredInstanceSize);
  if (input.continent) query.set('continent', input.continent);
  const available = await request(context, `/v1/projects/available-regions?${query}`);
  if (!object(available) || !object(available.all) || !Array.isArray(available.all.smartGroup)
    || !Array.isArray(available.all.specific)) return failure('provider_response_invalid');
  return [...available.all.smartGroup, ...available.all.specific].map(value => {
    if (!object(value) || !text(value.code) || !text(value.name) || !['specific', 'smartGroup'].includes(String(value.type))
      || value.type === 'specific' && !text(value.provider)) return failure('provider_response_invalid');
    return { code: value.code, name: value.name, type: String(value.type), ...(text(value.provider) ? { provider: value.provider } : {}),
      ...(text(value.status) ? { status: value.status } : {}) };
  });
}
async function options(input: Scope & Operands<'provision-options'>, context: Context) {
  const organization = account(input);
  const regions = await availableRegions(input, context);
  return { organizationSlug: organization, regions, subscription: 'organization', price: 'unknown',
    entitlementsObserved: false, ...(input.desiredInstanceSize ? { desiredInstanceSize: input.desiredInstanceSize } : {}) };
}
async function provision(input: Scope & Operands<'projects-provision'>, context: Context): Promise<JsonValue> {
  const organization = account(input);
  const regions = await availableRegions(input, context);
  if (!regions.some(value => value.type === input.regionSelection.type && value.code === input.regionSelection.code && value.status !== 'unavailable')) return failure('deployment_conflict');
  const password = await readPassword(input.password, context);
  if (!password) return { status: 'unavailable', code: 'database_password_required' };
  let response: unknown;
  try {
    response = await request(context, '/v1/projects', 'POST', { organization_slug: organization, name: input.name, db_pass: password,
      region_selection: input.regionSelection, ...(input.desiredInstanceSize ? { desired_instance_size: input.desiredInstanceSize } : {}) });
    return { ...facts(project(response, organization)), providerResourceOrigin: 'created' };
  } catch (error) {
    // A successful write followed by malformed metadata is still an effect.
    // Keep only an exact native ref whose organization is independently present.
    if (uncertainMutation(error)) return { status: 'outcome_unknown', organizationSlug: organization, ...unknownCause(error),
      ...(object(response) && response.organization_slug === organization && text(response.ref) ? { projectRef: response.ref } : {}),
      recovery: 'Observe the organization catalog and explicitly link the exact project ref. Do not repeat create.' };
    throw error;
  }
}

type Pooler = { host: string; port: number; user: string; database: string; mode: 'transaction' | 'session' };
function poolers(value: unknown): Pooler[] {
  if (!Array.isArray(value)) return failure('provider_response_invalid');
  return value.map(entry => {
    if (!object(entry) || !text(entry.db_host) || typeof entry.db_port !== 'number' || !Number.isInteger(entry.db_port)
      || entry.db_port < 1 || entry.db_port > 65535 || !text(entry.db_user) || !text(entry.db_name)
      || (entry.pool_mode !== 'transaction' && entry.pool_mode !== 'session')) return failure('provider_response_invalid');
    try {
      const endpoint = new URL(`postgresql://${entry.db_host}:${entry.db_port}`);
      if (endpoint.hostname !== entry.db_host || endpoint.port !== String(entry.db_port) || endpoint.username || endpoint.password || endpoint.pathname || endpoint.search || endpoint.hash) return failure('provider_response_invalid');
    } catch { return failure('provider_response_invalid'); }
    return { host: entry.db_host, port: entry.db_port, user: entry.db_user, database: entry.db_name, mode: entry.pool_mode };
  });
}
async function readPoolers(context: Context, branchRef: string): Promise<Pooler[]> {
  return poolers(await request(context, `/v1/projects/${encode(branchRef)}/config/database/pooler`));
}
function poolerDatabases(available: readonly Pooler[]): string[] {
  return [...new Set(available.map(value => value.database))];
}
function sessionPooler(candidates: readonly Pooler[], branchRef: string): Pooler | undefined {
  const session = candidates.filter(value => value.mode === 'session');
  const projectLogin = `postgres.${branchRef}`;
  if (session.length > 0) return session.length === 1 && session[0].user === projectLogin ? session[0] : undefined;
  const transaction = candidates.filter(value => value.mode === 'transaction');
  if (transaction.length !== 1) return undefined;
  const [shared] = transaction;
  // Supabase documents the same provider-published Supavisor host and login
  // on port 5432 for sessions and 6543 for transactions. Free project's pooler
  // config can list only the transaction row. Keep the provider's exact host.
  // https://supabase.com/docs/guides/database/connecting-to-postgres#endpoints-and-ip-versions
  if (shared.port !== 6543 || !shared.host.endsWith('.pooler.supabase.com') || shared.user !== projectLogin) return undefined;
  return { ...shared, port: 5432, mode: 'session' };
}
function poolerAddress(endpoint: Pick<Pooler, 'host' | 'port' | 'database'>): URL {
  const url = new URL(`postgresql://${endpoint.host}:${endpoint.port}`);
  url.pathname = `/${encode(endpoint.database)}`;
  return url;
}
async function readSupersededDirectAddress(input: Scope, database: string, context: Context): Promise<string> {
  const { projectRef, branchRef } = resource(input);
  if (branchRef === projectRef) {
    const selected = await request(context, `/v1/projects/${encode(projectRef)}`);
    project(selected, account(input), projectRef);
    if (!object(selected) || !object(selected.database) || !text(selected.database.host)) return failure('database_connection_unavailable');
    return poolerAddress({ host: selected.database.host, port: 5432, database }).href;
  }
  const config = await request(context, `/v1/branches/${encode(branchRef)}`);
  if (!object(config) || config.ref !== branchRef || !text(config.db_host) || typeof config.db_port !== 'number'
    || !Number.isInteger(config.db_port) || config.db_port < 1 || config.db_port > 65535) return failure('provider_response_invalid');
  return poolerAddress({ host: config.db_host, port: config.db_port, database }).href;
}
/** Native Workbench access uses the same published session route as DIRECT_URL. */
export async function readSupabaseSessionPooler(input: Scope, database: string, context: Context) {
  const { branchRef } = resource(input);
  const available = await readPoolers(context, branchRef);
  const endpoint = sessionPooler(available.filter(value => value.database === database), branchRef);
  if (!endpoint) throw new PluginError({ code: 'database_connection_unavailable',
    message: 'Supabase did not provide a session pooler for this database. Check the linked project and its session pooler in Supabase, then try again.' });
  return { connectionString: poolerAddress(endpoint).href, loginUsernameSuffix: `.${branchRef}`,
    trust: 'verified' as const, ca: SUPABASE_DATABASE_ROOT_CA,
    readSupersededConnectionString: () => readSupersededDirectAddress(input, database, context) };
}
function uri(endpoint: Pooler, password: string) {
  const url = poolerAddress(endpoint);
  url.searchParams.set('sslmode', 'require');
  return withDatabaseConnectionLogin(url.href, endpoint.user, password);
}
// Management API v1 Get branch config reports the exact branch's startup status.
async function waitForBranchConnectionConfig(branchRef: string, context: Context) {
  const path = `/v1/branches/${encode(branchRef)}`;
  for (;;) {
    const config = await request(context, path);
    if (!object(config) || config.ref !== branchRef) return failure('provider_response_invalid');
    switch (config.status) {
      case 'ACTIVE_HEALTHY': return config;
      case 'COMING_UP': case 'RESTORING': case 'UPGRADING': case 'RESTARTING': case 'RESIZING': case 'PROMOTING':
        // The existing Action signal owns cancellation and the execution deadline.
        await sleepWithSignal(1_000, context.signal);
        break;
      case 'INIT_FAILED': case 'RESTORE_FAILED': case 'PAUSE_FAILED': case 'REMOVED': case 'INACTIVE':
      case 'ACTIVE_UNHEALTHY': case 'UNKNOWN': case 'GOING_DOWN': case 'PAUSING':
        throw new PluginError({ code: 'supabase_preview_branch_not_ready', details: { providerStatus: config.status } });
      default: return failure('provider_response_invalid');
    }
  }
}
async function save(input: Scope & Operands<'connections-save'>, context: Context): Promise<JsonValue> {
  const selected = resource(input);
  if (input.previous && (input.previous.resource.projectRef !== selected.projectRef || input.previous.resource.branchRef !== selected.branchRef
    || input.database !== undefined && input.previous.resource.database !== input.database)) return failure('deployment_conflict');
  if (input.previous?.connections.DATABASE_URL && input.previous.connections.DIRECT_URL) return { status: 'complete', resource: input.previous.resource,
    connections: input.previous.connections, incomplete: [], modes: input.previous.modes };
  const config = !input.password && selected.branchRef !== selected.projectRef
    ? await waitForBranchConnectionConfig(selected.branchRef, context) : undefined;
  const database = input.database ?? input.previous?.resource.database;
  // The database name comes from the selected provider pooler record. With no
  // user selection, only one unambiguous native database can be offered.
  const available = await readPoolers(context, selected.branchRef);
  const databases = poolerDatabases(available);
  if (input.database !== undefined && !databases.includes(input.database)) {
    return failure('supabase_preview_database_unavailable');
  }
  const selectedDatabase = database ?? (databases.length === 1 ? databases[0] : undefined);
  if (!selectedDatabase) return { status: 'unavailable', code: 'connection_modes_unavailable', resource: selected, connections: { ...input.previous?.connections } };
  const target = { ...selected, database: selectedDatabase };
  if (input.previous && input.previous.resource.database !== target.database) return failure('deployment_conflict');
  const connections: { DATABASE_URL?: SharedSecretSaveResult; DIRECT_URL?: SharedSecretSaveResult } = { ...input.previous?.connections };
  const modes = { DATABASE_URL: 'Transaction pooler; prepared statements are unavailable', DIRECT_URL: 'Session connection (for migrations)' };
  const output = (code?: string) => {
    const incomplete = (['DATABASE_URL', 'DIRECT_URL'] as const).filter(name => !connections[name]);
    return { status: incomplete.length ? 'partial' as const : 'complete' as const, resource: target, connections, incomplete, modes, ...(code ? { code } : {}) };
  };
  if (!context.services.secrets) return failure('secret_save_client_required');
  let password: string | undefined;
  if (input.password) password = await readPassword(input.password, context);
  else if (text(config?.db_pass)) password = config.db_pass;
  if (!password) return { status: 'unavailable', code: 'database_password_required', resource: target, connections };
  const candidates = available.filter(value => value.database === target.database);
  const application = candidates.filter(value => value.mode === 'transaction');
  const migration = sessionPooler(candidates, selected.branchRef);
  if (application.length !== 1 || !migration) return { status: 'unavailable', code: 'connection_modes_unavailable', resource: target, connections };
  const endpoints = { DATABASE_URL: application[0], DIRECT_URL: migration };
  const pendingNames = (['DATABASE_URL', 'DIRECT_URL'] as const).filter(name => !connections[name]);
  const audience = {
    ...(input.audience.accountGrants ? { accountGrants: [...input.audience.accountGrants] } : {}),
    ...(input.audience.teamGrants ? { teamGrants: [...input.audience.teamGrants] } : {}),
    ...(input.audience.groupGrants ? { groupGrants: [...input.audience.groupGrants] } : {}),
  };
  const settled = await Promise.allSettled(pendingNames.map(async name => {
    const bytes = new TextEncoder().encode(uri(endpoints[name], password));
    try {
      return await context.services.secrets!.saveShared(input.id, { label: input.secrets[name].label,
        bytes, audience }, { signal: context.signal });
    } finally {
      bytes.fill(0);
    }
  }));
  let firstError: unknown;
  let hasError = false;
  for (let index = 0; index < pendingNames.length; index += 1) {
    const name = pendingNames[index]!;
    const outcome = settled[index]!;
    if (outcome.status === 'fulfilled') connections[name] = outcome.value;
    else if (!hasError) {
      hasError = true;
      firstError = outcome.reason;
    }
  }
  if (hasError) {
    // Existing completed refs remain authoritative even if cancellation or
    // custody/storage failure interrupts an independent save.
    return withActionFailureDiagnostic(output(isPluginError(firstError) ? firstError.code : context.signal.aborted ? 'operation_cancelled' : 'deployment_unavailable'),
      { phase: 'deployment.supabase.secret.save', causeKind: 'native_failure', error: firstError });
  }
  return output();
}

function projectAbsent() {
  return { v: 1 as const, state: 'succeeded' as const, observedAtMs: Date.now(), providerResourceAbsent: true as const };
}
const projectNotFound = (error: unknown) => isPluginError(error) && object(error.details) && error.details.httpStatus === 404;
const PROJECT_DELETE_ABSENCE_DELAYS_MS = [250, 500, 1_000, 1_500, 2_000] as const;

function waitForAbsenceCheck(delayMs: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function observeProject(
  input: Scope,
  context: Context,
  priorWriteFailure?: unknown,
  retryAfterCleanDelete = false,
) {
  const path = `/v1/projects/${encode(input.providerIdentity!.providerResourceId)}`;
  let failure = priorWriteFailure;
  const maxAttempts = retryAfterCleanDelete && priorWriteFailure === undefined
    ? PROJECT_DELETE_ABSENCE_DELAYS_MS.length + 1 : 1;
  for (let attempt = 0; attempt < maxAttempts && !context.signal.aborted; attempt += 1) {
    if (attempt > 0 && !await waitForAbsenceCheck(PROJECT_DELETE_ABSENCE_DELAYS_MS[attempt - 1]!, context.signal)) break;
    try { await request(context, path); }
    catch (error) {
      if (projectNotFound(error)) return projectAbsent();
      failure ??= error;
      break;
    }
  }
  throw new PluginError({ code: 'outcome_unknown',
    failureCause: projectActionFailureCauseV1(failure ?? new PluginError({ code: 'outcome_unknown' }), 'deployment.supabase.project.observe'),
  });
}
async function deleteProject(input: Scope, context: Context) {
  let writeFailure: unknown;
  try { await request(context, `/v1/projects/${encode(input.providerIdentity!.providerResourceId)}`, 'DELETE'); }
  catch (error) {
    if (projectNotFound(error)) return projectAbsent();
    if (!isPluginError(error) || error.code !== 'outcome_unknown') throw error;
    writeFailure = error;
  }
  return observeProject(input, context, writeFailure, writeFailure === undefined);
}

export async function run<K extends Operation>(operation: K, value: JsonValue, context: Context): Promise<JsonValue> {
  const input = parseInput(operation, value);
  if (context.signal.aborted) return failure('operation_cancelled');
  switch (operation) {
    case 'projects-delete': return deleteProject(input, context);
    case 'projects-observe': return observeProject(input, context);
    case 'projects-list': {
      const response = await request(context, '/v1/projects');
      if (!Array.isArray(response)) return failure('provider_response_invalid');
      return { projects: response.filter(value => object(value) && value.organization_slug === account(input)).map(value => project(value, account(input))) };
    }
    case 'provision-options': return options(input as Scope & Operands<'provision-options'>, context);
    case 'projects-provision': return provision(input as Scope & Operands<'projects-provision'>, context);
    case 'projects-link': {
      const { projectRef } = input as Scope & Operands<'projects-link'>;
      const branchRef = typeof input.providerEnvironment.selection.branchId === 'string'
        ? input.providerEnvironment.selection.branchId : projectRef;
      const projectRead = request(context, `/v1/projects/${encode(projectRef)}`);
      // Start both GETs together while keeping the Project's refusal authoritative.
      const branchesRead = branchRef !== projectRef
        ? request(context, `/v1/projects/${encode(projectRef)}/branches`).then(
          value => ({ ok: true as const, value }),
          error => ({ ok: false as const, error }),
        ) : null;
      const observed = project(await projectRead, account(input), projectRef);
      if (branchesRead) {
        const observedBranches = await branchesRead;
        if (!observedBranches.ok) throw observedBranches.error;
        if (!Array.isArray(observedBranches.value)) return failure('provider_response_invalid');
        const selected = observedBranches.value.map(value => branch(value, projectRef)).find(value => value.projectRef === branchRef);
        if (!selected) return failure('deployment_unavailable', 'deployment.supabase.branch.link');
        return { ...facts(observed, branchRef), ready: selected.status === 'ACTIVE_HEALTHY', status: selected.status ?? 'unknown' };
      }
      return facts(observed);
    }
    case 'branches-list': {
      const operand = input as Scope & Operands<'branches-list'>;
      if (operand.providerNativePreview) return readProviderPreviewBranch(input, operand.providerNativePreview, context);
      const observed = await branches(input, context);
      if (!operand.previewChoices) return { branches: observed };
      const { projectRef, branchRef } = resource(input);
      const parent = observed.find(candidate => candidate.projectRef === branchRef);
      if (!parent) return failure('deployment_unavailable', 'deployment.supabase.branch.preview_parent');
      const databases = poolerDatabases(await readPoolers(context, branchRef));
      return { branches: [parent], previewParent: {
        parentBranchRef: { providerProjectId: projectRef, branchId: branchRef }, title: parent.name, databases,
      } };
    }
    case 'branches-create': {
      const operand = input as Scope & Operands<'branches-create'>;
      // Supabase identifies the source database by its project ref, including child databases.
      const selected = { projectRef: operand.parentBranchRef?.branchId ?? resource(input).branchRef };
      let response: unknown;
      try {
        response = await request(context, `/v1/projects/${encode(selected.projectRef)}/branches`, 'POST', {
          branch_name: operand.name, ...(operand.gitBranch ? { git_branch: operand.gitBranch } : {}), persistent: false, with_data: false,
        });
        const created = branch(response, selected.projectRef);
        return { ...created, status: 'provisioned', providerStatus: created.status ?? 'unknown', ready: created.status === 'ACTIVE_HEALTHY',
          providerResourceOrigin: 'createdBranch',
          providerIdentity: { providerAccountId: account(input), providerResourceId: selected.projectRef, providerEnvironment: created.projectRef },
          providerEnvironment: { kind: 'native', selection: { branchId: created.projectRef } } };
      } catch (error) {
        if (uncertainMutation(error)) return { status: 'outcome_unknown', parentProjectRef: selected.projectRef, ...unknownCause(error),
          ...(object(response) && response.parent_project_ref === selected.projectRef && text(response.project_ref) ? { projectRef: response.project_ref } : {}),
          recovery: 'Observe branches and explicitly adopt an exact known project ref. A name does not prove ownership.' };
        throw error;
      }
    }
    case 'branches-delete': {
      const selected = resource(input);
      if (selected.branchRef === selected.projectRef) return failure('deployment_conflict');
      // Host admission already proved the P44 preview relation and exact data
      // link. Provider metadata supplies native lineage, never caller proof.
      const observed = (await branches(input, context)).find(value => value.projectRef === selected.branchRef);
      if (!observed) return { status: 'deleted', branchProjectRef: selected.branchRef };
      if (observed.persistent) return failure('deployment_conflict');
      try {
        const response = await request(context, `/v1/branches/${encode(selected.branchRef)}`, 'DELETE');
        if (!object(response) || response.message !== 'ok') return failure('outcome_unknown');
        return { status: 'deleted', branchProjectRef: selected.branchRef };
      } catch (error) {
        if (projectNotFound(error)) return { status: 'deleted', branchProjectRef: selected.branchRef };
        if (isPluginError(error) && error.code === 'outcome_unknown') {
          if (context.signal.aborted) return { status: 'outcome_unknown', branchProjectRef: selected.branchRef, ...unknownCause(error) };
          try {
            const remaining = await branches(input, context);
            if (!remaining.some(value => value.projectRef === selected.branchRef)) return { status: 'deleted', branchProjectRef: selected.branchRef };
            return { status: 'outcome_unknown', branchProjectRef: selected.branchRef, ...unknownCause(error) };
          } catch (observeError) {
            return withActionFailureDiagnostic({ status: 'outcome_unknown', branchProjectRef: selected.branchRef, code: isPluginError(observeError) ? observeError.code : 'deployment_unavailable' },
              { phase: 'deployment.supabase.branch.observe', causeKind: 'native_failure', error: observeError });
          }
        }
        throw error;
      }
    }
    case 'connections-save': return save(input as Scope & Operands<'connections-save'>, context);
  }
  return failure('unsupported_action');
}

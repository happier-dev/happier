import { readDeploymentPlatformKeyRefusalV1 } from '@happier-dev/plugin-sdk';
import { decodeVercelProjectsPage, vercelProjectsPageUrl } from '@happier-dev/vercel-api';
import { PluginError, projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { DeploymentTargetPreparationBaseV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import type { DefinePluginInput, JsonValue } from '@happier-dev/plugin-sdk';
import type { InputOption, PluginAccountActionContext, PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { createDeploymentTargetOptionsResource } from '@happier-dev/plugin-sdk/resources';
import { readVercelProjectCoordinates, vercelAccountIo, vercelEndpoint, vercelRequest, type VercelAccountIo, type VercelPlatformContext } from './operations.js';
import { vercelRoleSchema } from './selection.js';
import { pluginIdentity } from '../identity.js';

const DEPLOYED_DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const pluginId = pluginIdentity.id;
const execution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } as const;
const base = vercelRoleSchema(DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema).properties!;
const paths = ['providerAccountId', 'projectId', 'providerEnvironment'] as const;
export const productionEnvironment = { kind: 'native', selection: { kind: 'production' } } as const;
type OptionsInput = Readonly<{ fieldPath: typeof paths[number]; providerAccountId?: string; providerResourceId?: string; gitBranch?: string; query?: string; cursor?: string }>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function invalid(): never { throw new PluginError({ code: 'provider_response_invalid' }); }
function matches(option: InputOption, query?: string) {
  return !query || option.label.toLowerCase().includes(query.toLowerCase());
}
async function read(url: URL, context: VercelAccountIo): Promise<unknown> {
  const response = await vercelRequest(vercelAccountIo(context), url.href, ['read', 'GET']);
  const keyRefusal = readDeploymentPlatformKeyRefusalV1(response.status);
  if (response.status < 200 || response.status >= 300) throw withActionFailureDiagnostic(new PluginError({ retryable: false, code: keyRefusal ?? (response.status === 404 ? 'deployment_unavailable' : 'provider_request_failed'),
    failureCause: projectActionFailureCauseV1(response, 'deployment.vercel.options') }), { phase: 'deployment.vercel.options', causeKind: response.status === 404 ? 'not_found'
      : keyRefusal ? 'access_denied' : 'native_failure' });
  try { return JSON.parse(new TextDecoder().decode(response.body)); } catch { return invalid(); }
}

/** Finite provider pages, not a scan or a background source. Primary contracts checked 2026-11-07:
 * https://vercel.com/docs/accounts/access-tokens (scoped tokens infer their team, not the personal user).
 * https://vercel.com/docs/rest-api/projects/retrieve-a-list-of-projects
 * https://vercel.com/docs/rest-api/environment/retrieve-custom-environments
 * https://openapi.vercel.sh/ (numeric timestamp and string continuation pagination variants).
 */
async function options(input: OptionsInput, context: VercelAccountIo,
  connectedAccount?: () => Promise<InputOption>) {
  context.signal.throwIfAborted();
  if (input.fieldPath === paths[0]) {
    if (connectedAccount) {
      const option = await connectedAccount();
      return { options: matches(option, input.query) ? [option] : [] };
    }
    // A hosted token has no connected Account configuration. Vercel selects its
    // default scope for an unqualified project list. Read the owner of that page.
    const url = vercelProjectsPageUrl({ ...(input.cursor ? { cursor: input.cursor } : {}) });
    if (!url) throw new PluginError({ code: 'invalid_parameters' });
    const page = decodeVercelProjectsPage(await read(url, context));
    if (!page) return invalid();
    const owner = page.accountId;
    return { options: owner && matches({ value: owner, label: owner }, input.query) ? [{ value: owner, label: owner }] : [],
      ...(!owner && page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
  }
  if (!input.providerAccountId) {
    throw new PluginError({ code: 'missing_option_dependency', details: { requiredDraftPath: 'providerAccountId' } });
  }
  if (input.fieldPath === paths[1]) {
    const url = vercelProjectsPageUrl({ accountId: input.providerAccountId,
      ...(input.query ? { search: input.query } : {}), ...(input.cursor ? { cursor: input.cursor } : {}) });
    if (!url) throw new PluginError({ code: 'invalid_parameters' });
    const page = decodeVercelProjectsPage(await read(url, context), input.providerAccountId);
    if (!page) return invalid();
    return { options: page.choices.map((project): InputOption => {
      const latest = project.latestDeployment;
      // What tells two projects apart at a glance, in one short line: when it last deployed, in words (never a raw
      // timestamp, framework id or full host; DESIGN-REVIEW-WIZARD-1130 D17, DESIGN-ACCEPT-WIZARD-1201 #11).
      const description = latest ? `Deployed ${DEPLOYED_DAY.format(new Date(latest.createdAt))}` : undefined;
      return { value: project.id, label: project.name, icon: 'asset', ...(description ? { description } : {}) };
    }),
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
  }
  if (!input.providerResourceId) {
    throw new PluginError({ code: 'missing_option_dependency', details: { requiredDraftPath: 'projectId' } });
  }
  const value = await read(new URL(vercelEndpoint(`/v9/projects/${encodeURIComponent(input.providerResourceId)}/custom-environments`, input.providerAccountId)), context);
  if (!record(value) || !Array.isArray(value.environments)) return invalid();
  const result: InputOption[] = [{ value: productionEnvironment, label: 'Production', icon: 'globe' }, { value: { kind: 'native', selection: { kind: 'preview' } }, label: 'Preview', icon: 'preview' }];
  if (input.gitBranch) result.push({ value: { kind: 'native', selection: { kind: 'preview', gitBranch: input.gitBranch } }, label: `Preview: ${input.gitBranch}`, icon: 'preview' });
  for (const environment of value.environments) {
    if (!record(environment) || !text(environment.id) || !text(environment.slug)) return invalid();
    result.push({ value: { kind: 'native', selection: { kind: 'custom', id: environment.id } }, label: environment.slug, icon: 'target' });
  }
  return { options: result.filter(option => matches(option, input.query)) };
}

export const targetOptionsAction: PluginActionDefinition<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>> = {
  title: { key: 'plugins.deployVercel.text.readVercelTargetOptions', fallback: 'Read Vercel target options' }, execution, scopes: ['global'], surfaces: ['cli', 'plugin'], placementBindings: [],
  hostAccess: ['vercel-api', 'deploy.manage'], connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }],
  dangerLevel: 'safe', readOnly: true, readsAccountContent: true, returnsContent: 'none',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    credentialRef: base.credentialRef!, credentialPrincipal: base.credentialPrincipal!,
    fieldPath: { type: 'string', enum: [...paths] }, providerAccountId: { type: 'string', minLength: 1 },
    providerResourceId: { type: 'string', minLength: 1 }, gitBranch: { type: 'string', minLength: 1 }, query: { type: 'string' }, cursor: { type: 'string' } },
  required: ['credentialRef', 'credentialPrincipal', 'fieldPath'] },
  resultSchema: { type: 'object', additionalProperties: false, properties: { options: { type: 'array', items: {
    type: 'object', properties: { value: {}, label: { type: 'string' }, description: { type: 'string' }, icon: { type: 'string' } },
    required: ['value', 'label'], additionalProperties: false } },
  nextCursor: { type: 'string' } }, required: ['options'] },
  run(input: JsonValue, context: PluginAccountActionContext) {
    return options(input as unknown as OptionsInput, context, async () => {
      // Connection configuration owns the BYO scope.
      const binding = await context.services.connectedAccounts.getBinding('deploy.manage', { signal: context.signal });
      const material = await context.services.connectedAccounts.materialize('deploy.manage',
        { kind: 'environment', keys: ['VERCEL_TEAM_ID'] }, { signal: context.signal });
      context.signal.throwIfAborted();
      if (!binding || material.kind !== 'environment' || !text(material.env.VERCEL_TEAM_ID)) {
        throw new PluginError({ code: 'credential_unavailable' });
      }
      return { value: material.env.VERCEL_TEAM_ID, label: binding.target.displayName };
    });
  },
};

function projectDraft(draft: Readonly<Record<string, JsonValue>>) {
  const carrier = draft.providerEnvironment;
  const environment = record(carrier) && record(carrier.selection) ? carrier.selection : {};
  const coordinates = readVercelProjectCoordinates(draft);
  return {
    ...(text(coordinates.providerAccountId) ? { providerAccountId: coordinates.providerAccountId } : {}),
    ...(text(coordinates.providerResourceId) ? { providerResourceId: coordinates.providerResourceId } : {}),
    ...(environment.kind === 'preview' && text(environment.gitBranch) ? { gitBranch: environment.gitBranch } : {}),
  };
}
export function readVercelHostedTargetOptions(input: Readonly<{ fieldPath: string; fields: Readonly<Record<string, JsonValue>>;
  query?: string; cursor?: string }>, context: VercelPlatformContext): Promise<{ options: readonly InputOption[]; nextCursor?: string }> {
  const fieldPath = paths.find(path => path === input.fieldPath);
  if (!fieldPath) throw new PluginError({ code: 'invalid_parameters' });
  return options({ ...projectDraft(input.fields), fieldPath, query: input.query, cursor: input.cursor },
    { services: { http: context.http }, signal: context.signal, now: context.now });
}

const runtime = createDeploymentTargetOptionsResource({ pluginId, localId: 'target-options-read' }, 'deployment.vercel.options', projectDraft);
export const targetOptionsResources = { 'target-options': { source: 'dynamic', kind: 'config', scope: 'global', execution,
  optionsAction: 'target-options-read', contentType: 'application/json', runtime } } satisfies NonNullable<DefinePluginInput['resources']>;
export const targetInputTypes = {
  'new-project-environment': { title: { key: 'plugins.deployVercel.text.vercelProjectEnvironment', fallback: 'Vercel project environment' }, semantic: 'vercelNewProjectEnvironment', valueSchema: base.providerEnvironment! },
  'provider-account': { title: { key: 'plugins.deployVercel.text.vercelAccountOrTeam', fallback: 'Vercel account or Team' }, semantic: 'vercelAccount', valueSchema: { type: 'string', minLength: 1 }, options: { resource: 'target-options' } },
  'provider-project': { title: { key: 'plugins.deployVercel.text.vercelProject', fallback: 'Vercel project' }, semantic: 'vercelProject', valueSchema: { type: 'string', minLength: 1 }, options: { resource: 'target-options' } },
  'provider-environment': { title: { key: 'plugins.deployVercel.text.vercelEnvironment', fallback: 'Vercel environment' }, semantic: 'vercelEnvironment', valueSchema: base.providerEnvironment!, options: { resource: 'target-options' } },
} satisfies NonNullable<DefinePluginInput['inputTypes']>;
export const targetInputHints = { fields: [
  { path: paths[0], title: { key: 'plugins.deployVercel.text.vercelAccountOrTeam', fallback: 'Vercel account or Team' }, widget: 'select', required: true, optionsDraftDependencies: [], inputType: { pluginId, localId: 'provider-account' } },
  { path: paths[1], title: { key: 'plugins.deployVercel.text.vercelProject', fallback: 'Vercel project' }, widget: 'select', required: true, optionsDraftDependencies: [], inputType: { pluginId, localId: 'provider-project' } },
  { path: paths[2], title: { key: 'bundledPlugins.shared.environment', fallback: 'Environment' }, widget: 'select', required: true, defaultValue: productionEnvironment,
    optionsDraftDependencies: ['projectId', 'providerIdentity.providerResourceId', 'providerEnvironment.selection.kind', 'providerEnvironment.selection.gitBranch'],
    inputType: { pluginId, localId: 'provider-environment' } },
] } as const;

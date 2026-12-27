import { PluginError, isPluginError, projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { DeploymentTargetPreparationBaseV1ProtocolSchema, projectNativeJsonValueForTransport, type PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { DeploymentTargetRoleInputProtocolSchemasV1, type DefinePluginInput, type DeploymentTargetRoleFailureV1, type JsonValue } from '@happier-dev/plugin-sdk';
import type { InputOption, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { createDeploymentTargetOptionsResource } from '@happier-dev/plugin-sdk/resources';
import { isObject } from '../connectedAccounts/probe.js';
import { request, requestAccounts, type DeploymentContext } from './deploymentHttp.js';
import { cloudflareHasNextPage, CloudflareProviderRefusal } from './cloudflareRoutes.js';
import { readWorkerScripts, resolveWorkerTag } from './workers.js';
import { cloudflareRoleSchema } from './targetSelection.js';
import { readConnectedCloudflareAccount } from './connectedCloudflareAccount.js';
import { readWorkerBuildTokenChoices, workerBuildTokenChoicePath } from './buildTokens.js';

const pluginId = 'happier.deploy.cloudflare';
const text = { type: 'string', minLength: 1 } as const;
const base = DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema;
const providerIdentity = { type: 'object', additionalProperties: false, properties: {
  providerAccountId: text, providerResourceId: text, providerEnvironment: text } } as const;
const product: PluginJsonSchema = { type: 'string', enum: ['workers', 'pages'] };
const inputSchema: PluginJsonSchema = { type: 'object', additionalProperties: false, properties: {
  credentialRef: base.properties!.credentialRef!, credentialPrincipal: base.properties!.credentialPrincipal!,
  product, providerIdentity, providerAccountId: base.properties!.providerAccountId!,
  resourceName: DeploymentTargetRoleInputProtocolSchemasV1.create.jsonSchema.properties!.resourceName!, scriptName: text, workerTag: text, gitBranch: text, fieldPath: text, query: { type: 'string' }, cursor: { type: 'string', pattern: '^[1-9][0-9]*$' },
}, required: ['credentialRef', 'credentialPrincipal', 'fieldPath'] };
type Input = Readonly<{ product?: 'workers' | 'pages'; providerIdentity?: { providerAccountId?: string; providerResourceId?: string };
  providerAccountId?: string; resourceName?: string; scriptName?: string; workerTag?: string; gitBranch?: string;
  fieldPath: string; query?: string; cursor?: string }>;
type Option = Pick<InputOption, 'value' | 'label' | 'description' | 'icon'>;
function invalid(): never { throw new PluginError({ code: 'provider_response_invalid' }); }
function missingDependency(requiredDraftPath: string): never {
  throw new PluginError({ code: 'missing_option_dependency', details: { requiredDraftPath } });
}
function refuse(failure: DeploymentTargetRoleFailureV1): never {
  throw withActionFailureDiagnostic(new PluginError({ code: failure.code, retryable: failure.retryable, details: { phase: failure.phase },
    failureCause: projectActionFailureCauseV1(failure, `deployment.cloudflare.${failure.phase}`) }),
  { phase: `deployment.cloudflare.${failure.phase}`, causeKind: 'native_failure', error: failure });
}
function name(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function options(rows: readonly Option[], query?: string) {
  const search = query?.toLocaleLowerCase();
  return rows.filter(row => !search || row.label.toLocaleLowerCase().includes(search));
}

function workerScriptOption({ scriptName, workerTag }: { scriptName: string; workerTag: string }): Option {
  return { label: scriptName, icon: 'terminal', value: { kind: 'native', selection: { kind: 'script', scriptName, workerTag } } };
}

/** One explicit request reads one provider page. Scripts are an unpaged vendor endpoint;
 * Pages and Accounts use vendor result_info. No prefetch, cache, polling or secret projection.
 * Evidence: Cloudflare API Accounts/List, Workers/Scripts/List and Pages/Projects/List (2026-11-03).
 */
async function read(input: Input, context: DeploymentContext) {
  context.signal.throwIfAborted();
  if (input.fieldPath === 'product') return { options: options([
    { value: 'workers', label: 'Workers' }, { value: 'pages', label: 'Pages' },
  ], input.query) };
  const params = new URLSearchParams();
  if (input.cursor) params.set('page', input.cursor);
  let reply;
  let selectedScript: string | undefined;
  let selectedScriptOption: Option | undefined;
  if (input.fieldPath === 'providerIdentity.providerAccountId' || input.fieldPath === 'providerAccountId') {
    if (input.query) params.set('name', input.query);
    reply = await requestAccounts(context, params.size ? `?${params}` : '');
  } else if (input.product === 'pages' && input.fieldPath === 'providerEnvironment') {
    // Pages environments are fixed; a pre-Create draft names one before any Account is chosen.
    return { options: options([
      { value: { kind: 'native', selection: { kind: 'production' } }, label: 'Production', icon: 'globe' },
      { value: { kind: 'native', selection: { kind: 'preview' } }, label: 'Preview', icon: 'preview' },
      ...(input.gitBranch ? [{
        value: { kind: 'native', selection: { kind: 'preview', gitBranch: input.gitBranch } },
        label: `Preview: ${input.gitBranch}`, icon: 'preview' as const,
      }] : []),
    ], input.query) };
  } else if (input.product === 'workers' && input.fieldPath === 'providerEnvironment' && input.resourceName) {
    // A name in a Create draft is a new selection, so there is no provider resource to query.
    return { options: options([
      { value: { kind: 'native', selection: { kind: 'script', scriptName: input.resourceName } }, label: input.resourceName, icon: 'terminal' },
    ], input.query) };
  } else {
    const accountId = input.providerIdentity?.providerAccountId ?? input.providerAccountId;
    if (!accountId) missingDependency(input.fieldPath.startsWith('providerIdentity.') ? 'providerIdentity.providerAccountId' : 'providerAccountId');
    if (input.fieldPath === workerBuildTokenChoicePath && input.product === 'workers') {
      return readWorkerBuildTokenChoices(context, accountId, Number(input.cursor ?? 1), input.query);
    }
    if (input.fieldPath === 'triggerUuid') {
      const workerTag = input.providerIdentity?.providerResourceId ?? input.workerTag ?? (input.scriptName
        ? await resolveWorkerTag(accountId, input.scriptName, context)
        : missingDependency(input.providerIdentity ? 'providerIdentity.providerResourceId' : 'providerEnvironment'));
      if (typeof workerTag !== 'string') refuse(workerTag);
      reply = await request(context, accountId, `/builds/workers/${encodeURIComponent(workerTag)}/triggers`, 'link');
    } else if (input.product === 'pages') {
      reply = await request(context, accountId, `/pages/projects${params.size ? `?${params}` : ''}`, 'link');
    } else if (input.product === 'workers') {
      if (input.fieldPath === 'providerEnvironment.selection.scriptName') {
        if (!input.resourceName) return missingDependency('resourceName');
        return { options: options([{ value: input.resourceName, label: input.resourceName, icon: 'terminal' }], input.query) };
      }
      selectedScript = input.fieldPath === 'providerEnvironment' ? input.scriptName : undefined;
      if (!selectedScript) {
        const scripts = await readWorkerScripts(accountId, context);
        if ('code' in scripts) refuse(scripts);
        return { options: options(scripts.map(script => input.fieldPath === 'providerEnvironment'
          ? workerScriptOption(script) : { value: script.workerTag, label: script.scriptName, icon: 'terminal' }), input.query) };
      }
      const needsSelectedScriptOption = !input.cursor
        && (!input.query || selectedScript.toLocaleLowerCase().includes(input.query.toLocaleLowerCase()));
      if (input.query) params.set('name', input.query);
      const previewsPath = `/workers/workers/${encodeURIComponent(selectedScript)}/previews${params.size ? `?${params}` : ''}`;
      if (needsSelectedScriptOption) {
        // The preview list is scoped to one script. Keep the original script
        // choice and its immutable ID while
        // overlapping tag resolution with the preview list read.
        const [workerTag, previewsReply] = await Promise.all([
          resolveWorkerTag(accountId, selectedScript, context),
          request(context, accountId, previewsPath, 'link'),
        ]);
        if (typeof workerTag !== 'string') refuse(workerTag);
        selectedScriptOption = workerScriptOption({ scriptName: selectedScript, workerTag });
        reply = previewsReply;
      } else {
        reply = await request(context, accountId, previewsPath, 'link');
      }
    } else return missingDependency('product');
  }
  if ('code' in reply) refuse(reply);
  if (!Array.isArray(reply.value)) invalid();
  const rows: Option[] = reply.value.map((row: unknown): Option => {
    if (!isObject(row)) return invalid();
    if (input.fieldPath === 'providerIdentity.providerAccountId' || input.fieldPath === 'providerAccountId') {
      if (!name(row.id) || !name(row.name)) return invalid();
      return { value: row.id, label: row.name };
    }
    if (input.fieldPath === 'triggerUuid') {
      if (!name(row.trigger_uuid)) return invalid();
      return { value: row.trigger_uuid, label: row.trigger_uuid };
    }
    if (selectedScript) {
      if (!name(row.id) || !name(row.name)) return invalid();
      return { value: { kind: 'native', selection: { kind: 'preview', scriptName: selectedScript, previewName: row.name } }, label: row.name, icon: 'preview' };
    }
    if (input.product === 'pages') {
      if (!name(row.id) || !name(row.name)) return invalid();
      const deployedAt = isObject(row.latest_deployment) ? row.latest_deployment.created_on : undefined;
      const description = [row.subdomain, row.framework, name(deployedAt) ? `Last deploy ${deployedAt}` : undefined]
        .filter(name).join(' · ');
      return { value: input.fieldPath === 'preparedNative.projectName' ? row.name : row.id, label: row.name, icon: 'globe',
        ...(description ? { description } : {}) };
    }
    return invalid();
  });
  let nextCursor: string | undefined;
  // Worker scripts and triggers are unpaged. Collection endpoints may omit all page metadata.
  if (input.fieldPath !== 'triggerUuid') {
    const page = Number(input.cursor ?? 1);
    try {
      if (cloudflareHasNextPage({ result: rows,
        ...(reply.resultInfo === undefined ? {} : { result_info: projectNativeJsonValueForTransport(reply.resultInfo) }),
      }, page, 'target options')) nextCursor = String(page + 1);
    } catch (error) {
      if (error instanceof CloudflareProviderRefusal) invalid();
      throw error;
    }
  }
  if (selectedScriptOption) rows.unshift(selectedScriptOption);
  return { options: options(rows, input.query), ...(nextCursor ? { nextCursor } : {}) };
}

export const targetOptionsRead = {
  title: { key: 'bundledPlugins.deployCloudflare.text.readCloudflareTargetChoices', fallback: 'Read Cloudflare target choices' }, execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin'], placementBindings: [], dangerLevel: 'safe', readOnly: true, readsAccountContent: true, returnsContent: 'none',
  hostAccess: ['cloudflare-workers', 'cloudflare-pages', 'deploy.manage'],
  connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }], inputSchema,
  async run(value: JsonValue, context: PluginAccountActionContext) {
    if (!context.services.http) throw new PluginError({ code: 'client_required' });
    const input = value as unknown as Input & { credentialRef: QualifiedConnectedAccountRef | { teamId: string; selection: JsonValue } };
    const readOptions = () => read(input, { http: context.services.http!, signal: context.signal, now: () => Date.now() });
    if (input.cursor || (input.fieldPath !== accountField.path && input.fieldPath !== 'providerAccountId')) return readOptions();
    let listed: Awaited<ReturnType<typeof read>> | undefined;
    let refusal: unknown;
    try {
      listed = await readOptions();
      if (listed.options.length > 0) return listed;
    } catch (error) {
      if (!isPluginError(error) || error.data.failureCause?.httpStatus !== 403) throw error;
      refusal = error;
    }
    // A sign-in limited to one account may not list accounts; the account it was verified against is still known.
    // Without that fact, or behind a Team credential that names no account here, Cloudflare's own answer stands.
    const connected = 'service' in input.credentialRef
      ? await readConnectedCloudflareAccount(input.credentialRef, context).catch(() => null) : null;
    context.signal.throwIfAborted();
    if (connected) return { options: options([{ value: connected.accountId, label: connected.displayName ?? connected.accountId }], input.query) };
    if (listed) return listed;
    throw refusal;
  },
} as const;

function draftProduct(draft: Readonly<Record<string, JsonValue>>): JsonValue | undefined {
  if (draft.product !== undefined) return draft.product;
  const carrier = draft.providerEnvironment;
  if (!isObject(carrier) || !isObject(carrier.selection)) return undefined;
  const environment = carrier.selection;
  if (typeof environment.scriptName === 'string') return 'workers';
  if (environment.kind === 'production' || environment.kind === 'preview') return 'pages';
  return undefined;
}

function projectDraft(draft: Readonly<Record<string, JsonValue>>, product?: 'workers' | 'pages') {
  const input: Record<string, JsonValue> = {};
  for (const key of ['providerIdentity', 'providerAccountId', 'resourceName']) {
    if (draft[key] !== undefined) input[key] = draft[key];
  }
  const selectedProduct = product ?? draftProduct(draft);
  if (selectedProduct !== undefined) input.product = selectedProduct;
  const carrier = draft.providerEnvironment;
  if (isObject(carrier) && isObject(carrier.selection)) {
    const selection = carrier.selection;
    if (typeof selection.scriptName === 'string') {
      input.scriptName = selection.scriptName;
      if (selectedProduct === 'workers' && selection.kind === 'script' && !selection.workerTag
        && draft.providerAccountId === undefined && draft.providerIdentity === undefined
        && (draft.sourceMethod === 'upload' || draft.sourceMethod === 'gitIntegration')) {
        // Pre-Create Inspect names the draft script in the selector and carries no provider coordinates.
        input.resourceName ??= selection.scriptName;
      }
    }
    if (selectedProduct === 'workers' && selection.kind === 'script' && name(selection.workerTag)) input.workerTag = selection.workerTag;
    if (selectedProduct === 'pages' && selection.kind === 'preview' && name(selection.gitBranch)) input.gitBranch = selection.gitBranch;
  }
  return input;
}

function targetOptionsFor(product?: 'workers' | 'pages') {
  return createDeploymentTargetOptionsResource({ pluginId, localId: 'target-options-read' }, 'deployment.cloudflare.options',
    draft => projectDraft(draft, product));
}

export function readCloudflareHostedTargetOptions(product: 'workers' | 'pages',
  { fieldPath, fields, query, cursor }: Readonly<{ fieldPath: string; fields: Readonly<Record<string, JsonValue>>;
    query?: string; cursor?: string }>, context: DeploymentContext): Promise<{ options: readonly InputOption[]; nextCursor?: string }> {
  if (fieldPath !== accountField.path && fieldPath !== 'providerAccountId' && fieldPath !== environmentField.path
    && !(product === 'pages' && fieldPath === projectField.path)
    && !(product === 'workers' && fieldPath === workerTriggerField.path)) {
    throw new PluginError({ code: 'invalid_parameters' });
  }
  if (cursor && !/^[1-9][0-9]*$/u.test(cursor)) throw new PluginError({ code: 'invalid_parameters' });
  const draft = projectDraft(fields, product);
  // A hosted Worker choice is a Git-integrated script. The other modes of the
  // shared reader serve upload previews and drafts for new scripts.
  delete draft.resourceName;
  if (fieldPath === 'providerEnvironment' && product === 'workers') delete draft.scriptName;
  return read({ ...draft, product, fieldPath, query, cursor }, context);
}

export const targetOptions = targetOptionsFor();
const resource = { source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'global',
  optionsAction: 'target-options-read',
  execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } } as const;
export const targetOptionResources = {
  'target-options': { ...resource, runtime: targetOptions },
  'workers-target-options': { ...resource, runtime: targetOptionsFor('workers') },
  'pages-target-options': { ...resource, runtime: targetOptionsFor('pages') },
} satisfies NonNullable<DefinePluginInput['resources']>;

const choiceSchema: PluginJsonSchema = { anyOf: [{ type: 'string' }, { type: 'object' }] };
export const targetOptionInputTypes = {
  'new-pages-environment': { title: { key: 'bundledPlugins.deployCloudflare.text.cloudflarePagesEnvironment', fallback: 'Cloudflare Pages environment' }, semantic: 'cloudflare-new-pages-environment',
    valueSchema: cloudflareRoleSchema(base, 'pages').properties!.providerEnvironment! },
  'target-choice': { title: { key: 'bundledPlugins.deployCloudflare.text.cloudflareTargetChoice', fallback: 'Cloudflare target choice' }, semantic: 'cloudflare-target-choice',
    valueSchema: choiceSchema, options: { resource: 'target-options' } },
  'workers-target-choice': { title: { key: 'bundledPlugins.deployCloudflare.text.cloudflareWorkersChoice', fallback: 'Cloudflare Workers choice' }, semantic: 'cloudflare-workers-choice',
    valueSchema: choiceSchema, options: { resource: 'workers-target-options' } },
  'pages-target-choice': { title: { key: 'bundledPlugins.deployCloudflare.text.cloudflarePagesChoice', fallback: 'Cloudflare Pages choice' }, semantic: 'cloudflare-pages-choice',
    valueSchema: choiceSchema, options: { resource: 'pages-target-options' } },
} as const;
const accountField = { path: 'providerIdentity.providerAccountId', title: { key: 'bundledPlugins.deployCloudflare.text.cloudflareAccount', fallback: 'Cloudflare Account' }, optionsDraftDependencies: [],
  required: true, widget: 'select', inputType: { pluginId, localId: 'target-choice' } } as const;
const environmentField = { path: 'providerEnvironment', title: { key: 'bundledPlugins.shared.environment', fallback: 'Environment' },
  optionsDraftDependencies: ['product', 'resourceName', 'providerEnvironment.selection.kind', 'providerEnvironment.selection.scriptName'],
  required: true, widget: 'select', inputType: { pluginId, localId: 'target-choice' } } as const;
const projectField = { path: 'preparedNative.projectName', title: { key: 'bundledPlugins.deployCloudflare.text.pagesProjectName', fallback: 'Pages project name' }, widget: 'select',
  optionsDraftDependencies: ['product', 'providerEnvironment.selection.kind', 'providerEnvironment.selection.scriptName'],
  inputType: { pluginId, localId: 'target-choice' } } as const;
// Which Workers Builds trigger a push runs is a rare choice (one trigger is chosen for the person): it sits in More
// settings beside the build token, never as a row at rest under the Worker (DESIGN-ACCEPT-WIZARD-1201 #5).
const workerTriggerField = { path: 'triggerUuid', title: { key: 'bundledPlugins.deployCloudflare.text.buildTrigger', fallback: 'Build trigger' }, widget: 'select', visibleWhenContextSlot: 'moreSettings',
  optionsDraftDependencies: ['providerIdentity.providerResourceId', 'providerEnvironment.selection.scriptName', 'providerEnvironment.selection.workerTag'], inputType: { pluginId, localId: 'target-choice' },
  // Inspect prepares the sole live trigger itself; several ask for this choice, none declares the trigger Create.
  visibleWhen: { op: 'and', all: [{ op: 'eq', path: 'providerEnvironment.selection.kind', value: 'script' },
    { op: 'not', predicate: { op: 'eq', path: 'sourceMethod', value: 'upload' } }] } } as const;
export const targetOptionInputHints = { fields: [
  accountField,
  { path: 'providerIdentity.providerResourceId', title: { key: 'bundledPlugins.deployCloudflare.text.projectOrWorker', fallback: 'Project or Worker' }, required: true, widget: 'select',
    optionsDraftDependencies: ['product', 'providerEnvironment.selection.kind', 'providerEnvironment.selection.scriptName'],
    inputType: { pluginId, localId: 'target-choice' } },
  { ...environmentField, optionsDraftDependencies: [...environmentField.optionsDraftDependencies, 'providerEnvironment.selection.gitBranch'] },
  { ...projectField, requiredWhen: { op: 'not', predicate: { op: 'truthy', path: 'providerEnvironment.selection.scriptName' } } },
  workerTriggerField,
] } as const;
export const targetProductSchema = product;

export function targetProductInputHints(product: 'workers' | 'pages') {
  // The product sheet selects native coordinates. Inspect resolves the exact comparison identity.
  const fields = [{ ...accountField, path: 'providerAccountId' }, ...(product === 'pages' ? [
    { ...projectField, required: true, optionsDraftDependencies: [] },
    { ...environmentField, optionsDraftDependencies: [projectField.path, 'providerEnvironment.selection.gitBranch'] },
  ] : [environmentField, workerTriggerField])];
  return { fields: fields.map(field => ({ ...field, inputType: { pluginId, localId: `${product}-target-choice` } })) };
}

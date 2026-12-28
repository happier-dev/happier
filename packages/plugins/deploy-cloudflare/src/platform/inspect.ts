import { DeploymentTargetDraftInspectResultV1ProtocolSchema, DeploymentTargetPreparationBaseV1ProtocolSchema, type DeploymentTargetPreparationBaseV1, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import type { PluginAccountActionContext, PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { workersPrepare, workerPrepareInput, workerLinkSchema } from './workersActions.js';
import { pagesPrepare, pagesPrepareInput, pagesLinkSchema } from './pagesPrepare.js';
import { cloudflareRoleSchema } from './targetSelection.js';
import { cloudflareGitGrantUrl } from './pagesSource.js';

import { targetOptionInputHints, targetProductInputHints } from './targetOptions.js';
import { cloudflareReviewNotice } from './reviewNotice.js';
import { CLOUDFLARE_BUILD_IMAGE_PIN, CLOUDFLARE_BUILD_NODE_VERSION, CLOUDFLARE_WRANGLER_VERSION } from './cloudflareToolchain.js';

const base = DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema;
const noticeResult = DeploymentTargetDraftInspectResultV1ProtocolSchema.jsonSchema;

/** Draft inspection reports what can be established before the provider creates the resource. */
function withPreCreateNotice(action: typeof workersPrepare & { inputSchema: PluginJsonSchema; resultSchema: PluginJsonSchema }, product?: 'workers' | 'pages') {
  const draft: PluginJsonSchema = { type: 'object', additionalProperties: false, properties: {
    ...Object.fromEntries((base.required ?? []).map(key => [key, base.properties![key]!])),
    providerEnvironment: cloudflareRoleSchema(base, product ?? 'both').properties!.providerEnvironment!,
    sourceMethod: base.properties!.sourceMethod!,
    product: product ? { const: product } : { type: 'string', enum: ['workers', 'pages'] },
  }, required: [...base.required ?? [], 'sourceMethod', ...(product ? [] : ['product'])] };
  return { ...action,
    inputSchema: { type: 'object', additionalProperties: false,
      properties: { ...action.inputSchema.properties, ...draft.properties }, required: base.required,
      anyOf: [action.inputSchema, draft] } satisfies PluginJsonSchema,
    resultSchema: { anyOf: [action.resultSchema, noticeResult] } satisfies PluginJsonSchema,
    async run(input: JsonValue, context: PluginAccountActionContext) {
      // Admission distinguishes a source-choice draft from an existing-resource input: the draft names no account
      // (native coordinates) and no identity.
      const request = input as unknown as DeploymentTargetPreparationBaseV1 & { product: 'workers' | 'pages' };
      if (!request.providerIdentity && !request.providerAccountId) {
        const target = product ?? request.product;
        const sourceMethod = request.sourceMethod!;
        // Pages creates its Git link when it creates the project. The requester’s Forge
        // read does not authenticate as that Pages App installation.
        if (target === 'pages' && sourceMethod === 'gitIntegration') {
          throw new PluginError({ code: 'repository_access_unobservable', retryable: false,
            details: { grantUrl: cloudflareGitGrantUrl('pages') } });
        }
        return { preparedNative: {
          reviewNotice: cloudflareReviewNotice(target, sourceMethod),
          ...(sourceMethod === 'upload' ? { buildRuntime: {
            name: 'Node.js', version: CLOUDFLARE_BUILD_NODE_VERSION, pin: CLOUDFLARE_BUILD_IMAGE_PIN,
            tool: 'Wrangler', toolVersion: CLOUDFLARE_WRANGLER_VERSION,
          } } : {}),
        } };
      }
      return action.run(input, context);
    },
  };
}

/** One discovered Connect / Check again Action; product handlers retain their own preparation. */
export const inspect = withPreCreateNotice({
  ...workersPrepare,
  title: { key: 'bundledPlugins.deployCloudflare.text.inspectTheSelectedCloudflareTarget', fallback: 'Inspect the selected Cloudflare target' },
  description: "Read the selected Worker or Pages project and prepare its deployment link, or return review facts for a new target.",
  surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'],
  hostAccess: ['cloudflare-workers', 'cloudflare-pages', 'deploy.manage'],
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: { ...pagesPrepareInput.properties, ...workerPrepareInput.properties,
      providerEnvironment: cloudflareRoleSchema(base, 'both').properties!.providerEnvironment! },
    required: workerPrepareInput.required,
    anyOf: [workerPrepareInput, pagesPrepareInput],
  },
  resultSchema: cloudflareRoleSchema(workerLinkSchema, 'both'),
  inputHints: targetOptionInputHints,
  async run(input: JsonValue, context: PluginAccountActionContext) {
    // Action admission validated the selected product's closed input schema.
    const request = input as unknown as DeploymentTargetPreparationBaseV1;
    return 'scriptName' in request.providerEnvironment.selection
      ? workersPrepare.run(input, context) : pagesPrepare.run(input, context);
  },
} satisfies typeof workersPrepare);

/** Each selected target supplies its product; preparation and provider reads retain their owners. */
export const productInspectActions: Readonly<Record<'workers-inspect' | 'pages-inspect',
  PluginActionDefinition<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>>>> = {
  'workers-inspect': withPreCreateNotice({ ...workersPrepare, title: { key: 'bundledPlugins.deployCloudflare.text.inspectTheSelectedCloudflareWorker', fallback: 'Inspect the selected Cloudflare Worker' },
  description: "Check the selected script and source method before linking it, or describe what creating the Worker will configure.",
    inputSchema: workerPrepareInput, resultSchema: workerLinkSchema,
    surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], inputHints: targetProductInputHints('workers') }, 'workers'),
  'pages-inspect': withPreCreateNotice({ ...pagesPrepare, title: { key: 'bundledPlugins.deployCloudflare.text.inspectTheSelectedCloudflarePagesProject', fallback: 'Inspect the selected Cloudflare Pages project' },
  description: "Check the selected project and source method before linking it, or describe what creating the project will configure.",
    inputSchema: pagesPrepareInput, resultSchema: pagesLinkSchema,
    surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], inputHints: targetProductInputHints('pages') }, 'pages'),
};

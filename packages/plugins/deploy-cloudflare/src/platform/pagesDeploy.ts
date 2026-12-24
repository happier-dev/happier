import { DeploymentTargetRoleInputProtocolSchemasV1 as inputs, DeploymentTargetRoleResultV1ProtocolSchema as output,
  DeploymentTargetFindPreviewResultV1ProtocolSchema as findPreviewOutput,
  PluginError, settleDeploymentTargetResourceRemovalV1, type DeploymentTargetDeployInputV1, type DeploymentTargetFindPreviewInputV1,
  type DeploymentTargetRoleFailureV1,
  type DeploymentTargetRoleResultV1, type DeploymentTargetObserveInputV1, type DeploymentTargetUploadDeployInputV1, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isObject } from '../connectedAccounts/probe.js';
import { failure, refuseCloudflareRole, request, requestTeardownResource, type CloudflareAccountIo, type DeploymentContext } from './deploymentHttp.js';
import { findPagesPreviewDeployment, observePagesDeployment, pagesDeploymentResult } from './pages.js';
import { pagesCommon, pagesIo } from './pagesPrepare.js';
import { cloudflareRoleSchema, type CloudflareRoleInput, type PagesSelection } from './targetSelection.js';

export function pagesResult(value: DeploymentTargetRoleResultV1 | DeploymentTargetRoleFailureV1): DeploymentTargetRoleResultV1 {
  if ('code' in value) refuseCloudflareRole(value);
  return value;
}

/** The captured production branch or explicit Preview branch decides the native Pages environment. */
export function pagesBranch(input: Pick<CloudflareRoleInput<DeploymentTargetDeployInputV1, PagesSelection>, 'providerEnvironment' | 'preparedNative'>): string | null {
  const pages = input.preparedNative?.pages;
  if (!pages) return null;
  if (input.providerEnvironment.selection.kind === 'production') return pages.productionBranch;
  if (input.providerEnvironment.selection.kind === 'preview'
    && input.providerEnvironment.selection.gitBranch && input.providerEnvironment.selection.gitBranch !== pages.productionBranch) return input.providerEnvironment.selection.gitBranch;
  return null;
}

export async function createPagesDeployment(input: CloudflareRoleInput<DeploymentTargetDeployInputV1 | DeploymentTargetUploadDeployInputV1, PagesSelection>,
  form: FormData, context: DeploymentContext): Promise<DeploymentTargetRoleResultV1 | DeploymentTargetRoleFailureV1> {
  const branch = pagesBranch(input);
  const source = input.sourceIntent;
  if (!branch || (source.kind !== 'repository' && source.kind !== 'repositoryRef')
    || (source.kind === 'repositoryRef' && (source.commitSha || (source.branch && source.branch !== branch)))) {
    return failure('unsupported_action', 'admission');
  }
  form.set('branch', branch);
  // Git builds branch HEAD; commit_hash only labels the deployment. Uploads
  // contain the exact reviewed checkout and can truthfully carry that label.
  if (input.sourceMethod === 'upload') {
    if (source.kind !== 'repository') return failure('unsupported_action', 'admission');
    form.set('commit_hash', source.sha);
    form.set('commit_dirty', 'false');
  }
  const encoded = new Response(form);
  const reply = await request(context, input.providerIdentity.providerAccountId,
    `/pages/projects/${encodeURIComponent(input.preparedNative!.projectName)}/deployments`, 'send', ['write', 'POST'],
    new Uint8Array(await encoded.arrayBuffer()), encoded.headers.get('content-type')!);
  if ('code' in reply) return reply;
  if (!isObject(reply.value) || typeof reply.value.id !== 'string') return failure('outcome_unknown', 'send');
  const result = pagesDeploymentResult(reply.value, { ...input, providerDeploymentId: reply.value.id }, context, 'send');
  return 'code' in result ? { v: 1, state: 'outcome_unknown', providerDeploymentId: reply.value.id, observedAtMs: context.now() } : result;
}

type TeardownSelection = Pick<CloudflareRoleInput<DeploymentTargetObserveInputV1, PagesSelection>,
  'providerIdentity' | 'providerEnvironment' | 'preparedNative'>;

async function teardownPages(input: TeardownSelection, context: DeploymentContext, observeOnly = false): Promise<DeploymentTargetRoleResultV1> {
  // Deleting a Pages project removes every branch. Preview links only address a branch.
  if (input.providerEnvironment.selection.kind !== 'production') {
    throw new PluginError({ code: 'unsupported_action', details: { phase: 'teardown' } });
  }
  const name = input.preparedNative?.projectName;
  if (!name) throw new PluginError({ code: 'deployment_content_unavailable', details: { phase: 'teardown' } });

  const { providerAccountId, providerResourceId } = input.providerIdentity;
  // Pages addresses projects by name. Compare the captured project ID before deleting that name.
  const path = `/pages/projects/${encodeURIComponent(name)}`;
  return settleDeploymentTargetResourceRemovalV1({
    ...(observeOnly ? {} : { remove: async () => {
      const current = await requestTeardownResource(context, providerAccountId, path, ['read', 'GET']);
      if (current.kind === 'absent') return true;
      if (!isObject(current.value) || typeof current.value.id !== 'string' || typeof current.value.name !== 'string') {
        throw new PluginError({ code: 'provider_response_invalid', details: { phase: 'teardown' } });
      }
      if (current.value.id !== providerResourceId || current.value.name !== name) {
        throw new PluginError({ code: 'deployment_conflict', details: { phase: 'teardown' } });
      }
      return (await requestTeardownResource(context, providerAccountId, path, ['write', 'DELETE'])).kind === 'absent';
    } }),
    observeAbsent: async () => (await requestTeardownResource(context, providerAccountId, path, ['read', 'GET'])).kind === 'absent',
    now: context.now,
  });
}

export const pagesLifecycleActions = {
  'pages-deploy': { ...pagesCommon, title: { key: 'bundledPlugins.deployCloudflare.text.deployTheCloudflarePagesGitBranch', fallback: 'Deploy the Cloudflare Pages Git branch' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'bundledPlugins.deployCloudflare.text.deployTheLatestCommitOnThisCloudflareQuestion', fallback: 'Deploy the latest commit on this Cloudflare Pages branch?' } }, inputSchema: cloudflareRoleSchema(inputs.deploy.jsonSchema, 'pages'), resultSchema: output.jsonSchema,
    async run(value: JsonValue, context: CloudflareAccountIo) {
      const input = value as unknown as CloudflareRoleInput<DeploymentTargetDeployInputV1, PagesSelection>, io = pagesIo(context);
      if (input.providerDeploymentId) return pagesResult(await observePagesDeployment(input, io));
      if (input.preparedNative?.pages?.projectMode !== 'gitIntegration') {
        throw new PluginError({ code: 'unsupported_action', details: { phase: 'source' } });
      }
      return pagesResult(await createPagesDeployment(input, new FormData(), io));
    } },
  'pages-observe': { ...pagesCommon, title: { key: 'bundledPlugins.deployCloudflare.text.observeTheSelectedCloudflarePagesDeployment', fallback: 'Observe the selected Cloudflare Pages deployment' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: cloudflareRoleSchema(inputs.observe.jsonSchema, 'pages'), resultSchema: output.jsonSchema,
    async run(value: JsonValue, context: CloudflareAccountIo) {
      const input = value as unknown as CloudflareRoleInput<DeploymentTargetObserveInputV1, PagesSelection>;
      const io = pagesIo(context);
      if (input.operation === 'teardown') return teardownPages(input, io, true);
      return pagesResult(await observePagesDeployment(input, io));
    } },
  'pages-find-preview': { ...pagesCommon, title: { key: 'bundledPlugins.deployCloudflare.text.findAMatchingCloudflarePagesPreviewDeployment', fallback: 'Find a matching Cloudflare Pages preview deployment' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: cloudflareRoleSchema(inputs.findPreview.jsonSchema, 'pages'), resultSchema: findPreviewOutput.jsonSchema,
    async run(value: JsonValue, context: CloudflareAccountIo) {
      const input = value as unknown as CloudflareRoleInput<DeploymentTargetFindPreviewInputV1, PagesSelection>;
      const outcome = await findPagesPreviewDeployment(input, pagesIo(context));
      if ('code' in outcome) refuseCloudflareRole(outcome);
      return outcome;
    } },
  'pages-teardown': { ...pagesCommon, title: { key: 'bundledPlugins.deployCloudflare.text.deleteTheLinkedCloudflarePagesProject', fallback: 'Delete the linked Cloudflare Pages project' }, dangerLevel: 'writesRemote', readOnly: false, changesAccount: true,
    confirmation: { title: { key: 'bundledPlugins.deployCloudflare.text.deleteThisCloudflarePagesProjectAndAllQuestion', fallback: 'Delete this Cloudflare Pages project and all of its deployments?' } },
    inputSchema: cloudflareRoleSchema(inputs.teardown.jsonSchema, 'pages'), resultSchema: output.jsonSchema,
    run: (value: JsonValue, context: PluginAccountActionContext) => teardownPages(value as unknown as TeardownSelection, pagesIo(context)) },
} as const;

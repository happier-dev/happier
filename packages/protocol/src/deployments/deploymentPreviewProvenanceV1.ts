import type { DeploymentDomainHeaderV1 } from './deploymentDomainV1.js';
import type { DeploymentEnvironmentHeaderV1, DeploymentReceiptHeaderV1 } from './deploymentHeadersV1.js';
import type { DeploymentEnvironmentListInputV1, DeploymentTargetLinkHeaderV1 } from './deploymentActionsV1.js';
import type { ScmHostingRepositoryIdentityV1 } from '../scm/hostingRepositoryIdentity.js';
import { z } from '../zodRuntimePolicy.js';
import type { DeploymentTargetLinkProviderContentV1 } from '../plugins/contributions/deploymentTargetRolesV1.js';
import { requiresPrivateBrokerDeploymentCustodyV1 } from './vercelDeploymentIdentityV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { ScmHostingRepositoryIdentityV1Schema } from '../scm/hostingRepositoryIdentity.js';
import { deploymentInProgressStates, deploymentSettledReceiptStateV1 } from './deploymentStateV1.js';
import { DeploymentIdentifierV1Schema as id } from './deploymentIdentifiersV1.js';

/** Marks the Deploy that starts only a preview's database, before its data is in. */
export const PREVIEW_DATA_PROVISION_REQUEST = '-provision-';

/** Such a Deploy succeeds without the app: the preview serves nothing yet. */
export function startsOnlyPreviewDatabase(receipt: Readonly<{ requestKey: string }>): boolean {
    return receipt.requestKey.includes(PREVIEW_DATA_PROVISION_REQUEST);
}

/** Protected provenance only; the admitted template relation owns live Action preferences. */
export const DeploymentPreviewProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), templateEnvironmentId: id, runtimeTargetLinkId: id,
  repository: ScmHostingRepositoryIdentityV1Schema,
  pullRequestId: id, pullRequestNumber: z.number().check(z.int(), z.positive()),
  author: z.strictObject({ id, login: z.string().check(z.trim(), z.minLength(1)) }),
  headRepository: ScmHostingRepositoryIdentityV1Schema,
}));
export type DeploymentPreviewProvenanceV1 = z.infer<typeof DeploymentPreviewProvenanceV1Schema>;
export const DeploymentPreviewProvenanceV1ProtocolSchema = projectZodProtocolSchema(DeploymentPreviewProvenanceV1Schema);

/** Shared for received and polled head observations. An unserved head still needs a deployment. */
export function deploymentPreviewHeadNeedsRedeployV1(servingSha: string | null, observedSha: string): boolean {
    return servingSha?.toLowerCase() !== observedSha.toLowerCase();
}

/** For one PR, an active child supersedes an older tombstone for the same template target. */
export function selectCurrentPreviewEnvironmentsV1<T extends Pick<DeploymentEnvironmentHeaderV1,
  'previewTemplateEnvironmentId' | 'previewTargetLinkId' | 'deletedAtMs'>>(items: readonly T[]): T[] {
  const current = new Map<string, Map<string, T>>();
  for (const item of items) {
    if (!item.previewTemplateEnvironmentId || !item.previewTargetLinkId) continue;
    let targets = current.get(item.previewTemplateEnvironmentId);
    if (!targets) { targets = new Map(); current.set(item.previewTemplateEnvironmentId, targets); }
    const previous = targets.get(item.previewTargetLinkId);
    if (!previous || previous.deletedAtMs !== undefined && item.deletedAtMs === undefined) targets.set(item.previewTargetLinkId, item);
  }
  return items.filter(item => !item.previewTemplateEnvironmentId || !item.previewTargetLinkId
    || current.get(item.previewTemplateEnvironmentId)?.get(item.previewTargetLinkId) === item);
}

export function isOwnServerPreviewTargetV1(link: Pick<DeploymentTargetLinkHeaderV1, 'source' | 'targetKind'>): boolean {
  return link.source.kind === 'host' && link.source.id === 'own-server' && link.targetKind === 'ownServer';
}

export function vercelDeploymentPreviewBranchScopeV1(branch: string): string {
    return `preview:${JSON.stringify(branch)}`;
}

export function readDeploymentManagedPreviewRuntimeV1(link: Pick<DeploymentTargetLinkHeaderV1, 'source' | 'targetKind'>): 'ownServer' | 'vercel' | null {
    if (isOwnServerPreviewTargetV1(link)) return 'ownServer';
    return link.source.kind === 'plugin' && requiresPrivateBrokerDeploymentCustodyV1(link.source.contribution.pluginId, link.targetKind)
        ? 'vercel' : null;
}

export function readDeploymentHostedPreviewReadinessV1<T extends Pick<DeploymentTargetLinkProviderContentV1,
    'repositoryAccess' | 'sourceMethod' | 'preparedNative'>>(
    environment: Pick<DeploymentEnvironmentHeaderV1, 'controllerMachineId'>,
    provider: T | undefined,
) {
    if (!environment.controllerMachineId) return { kind: 'needsController' } as const;
    if (provider?.repositoryAccess?.status !== 'ready' || provider.sourceMethod === 'upload' || !provider.preparedNative?.gitSource)
        return { kind: 'needsGitConnection' } as const;
    return { kind: 'ready', provider: { ...provider, repositoryAccess: provider.repositoryAccess,
        preparedNative: provider.preparedNative } } as const;
}

export function readDeploymentManagedHostedPreviewCleanupV1(
    environment: Pick<DeploymentEnvironmentHeaderV1, 'id' | 'purpose' | 'previewTemplateEnvironmentId' | 'runtimeTargetLinkId'>,
    link: Pick<DeploymentTargetLinkHeaderV1, 'id' | 'source' | 'targetKind'>,
    provider: Partial<DeploymentTargetLinkProviderContentV1> | undefined,
) {
    const selection = provider?.providerEnvironment?.kind === 'native' ? provider.providerEnvironment.selection : null;
    if (readDeploymentManagedPreviewRuntimeV1(link) !== 'vercel' || environment.purpose !== 'preview'
        || !environment.previewTemplateEnvironmentId || environment.runtimeTargetLinkId !== link.id
        || provider?.preparedNative?.managedPreviewEnvironmentId !== environment.id || selection?.kind !== 'preview'
        || typeof selection.gitBranch !== 'string' || !selection.gitBranch) return undefined;
    return { environmentId: environment.id };
}

type PreviewDomain = Pick<DeploymentDomainHeaderV1, 'environmentId' | 'targetLinkId' | 'state' | 'deletedAtMs'>;
type PreviewLink = Pick<DeploymentTargetLinkHeaderV1, 'id' | 'environmentId'>;
type PreviewDomainState = 'ready' | 'pending' | 'failed' | 'domainless';

function belongsToPreviewLink(domain: PreviewDomain, link: PreviewLink): boolean {
    return domain.environmentId === link.environmentId && domain.targetLinkId === link.id
        && domain.deletedAtMs === undefined;
}

export function isReadyDeploymentPreviewDomainV1(domain: PreviewDomain, link: PreviewLink): boolean {
    return domain.state === 'active' && belongsToPreviewLink(domain, link);
}

/** A serving Domain wins; a failure is final only when every attached Domain has failed. */
export function projectDeploymentPreviewDomainStateV1(
    domains: readonly PreviewDomain[],
    link: PreviewLink,
    previous: PreviewDomainState = 'domainless',
): PreviewDomainState {
    if (previous === 'ready') return previous;
    let state: PreviewDomainState = previous;
    for (const domain of domains) {
        if (!belongsToPreviewLink(domain, link)) continue;
        if (domain.state === 'active') return 'ready';
        if (domain.state !== 'failed') state = 'pending';
        else if (state === 'domainless') state = 'failed';
    }
    return state;
}

export function projectDeploymentPreviewStateV1(deployment: Pick<DeploymentReceiptHeaderV1, 'operation' | 'state'>,
  targetUrl: string | null, domainless?: true) {
  if (deployment.operation === 'teardown' && deployment.state === 'succeeded') return 'removed';
  if (deployment.state === 'failed' || deployment.state === 'cancelled') return 'failed';
  if (deployment.state === 'outcome_unknown') return 'outcome_unknown';
  return deploymentSettledReceiptStateV1(deployment.state) === 'succeeded' && (targetUrl !== null || domainless) ? 'ready' : 'deploying';
}

/** The current deployment facts which can produce a repository commit status. */
export function projectDeploymentPreviewPublicationStatusV1(
  deployment: Pick<DeploymentReceiptHeaderV1, 'operation' | 'state'>,
  targetUrl: string | null, domainless?: true, domainFailed?: true,
): 'pending' | 'ready' | 'failed' | 'removed' | null {
  const state = projectDeploymentPreviewStateV1(deployment, targetUrl, domainless);
  if (state === 'outcome_unknown') return null;
  if (state !== 'deploying') return state;
  if (deployment.operation === 'teardown') return null;
  const deployed = deploymentSettledReceiptStateV1(deployment.state) === 'succeeded';
  if (deployed && domainFailed) return 'failed';
  return deployed || deploymentInProgressStates().includes(deployment.state) ? 'pending' : null;
}

export function applyDeploymentPreviewHeadV1(preview: Readonly<{
  operation?: DeploymentReceiptHeaderV1['operation'];
  state: ReturnType<typeof projectDeploymentPreviewStateV1>;
  servingSha: string;
  targetUrl: string | null;
}>, headSha: string): Readonly<{
  state: ReturnType<typeof projectDeploymentPreviewStateV1> | 'outdated';
  targetUrl: string | null;
}> {
  // Only an already-ready preview can be serving an older head.
  const state = preview.operation !== 'teardown' && preview.state === 'ready' && deploymentPreviewHeadNeedsRedeployV1(preview.servingSha, headSha)
    ? 'outdated' : preview.state;
  return { state, targetUrl: state === 'ready' ? preview.targetUrl : null };
}

/** Preview reads include tombstones so a finished cleanup can still be presented. */
export function buildDeploymentPreviewEnvironmentQueryV1(
    serverId: string, previewRepository: ScmHostingRepositoryIdentityV1, pullRequestIds: readonly string[],
): DeploymentEnvironmentListInputV1 {
    return { serverId, includeDeleted: true, previewRepository, previewPullRequestIds: [...pullRequestIds] };
}

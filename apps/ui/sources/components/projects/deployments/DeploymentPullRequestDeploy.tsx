import * as React from 'react';
import { ScmPullRequestReferenceSchema, type ScmPullRequestSummary } from '@happier-dev/protocol/scm/pullRequests';
import type { DeploymentReadControllerV1, DeploymentReadDemandV1 } from '@happier-dev/deployments';
import type { DeploymentEnvironmentListInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { projectDeploymentRepositoryBuildSelectionV1, type DeploymentSourceIntentV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { GitPullRequestProviderMark } from '@/components/sessions/panes/git/pullRequest/GitPullRequestProviderMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Typography } from '@/constants/Typography';
import { useOpenResource } from '@/utils/url/openResource';
import { DeploymentSourceCheckoutRow, useOwnSourceCheckout } from './DeploymentSourceCheckoutRow';
import { deploymentRevisionLabel, readDeploymentRefusalRecovery } from './deploymentPresentation';
import { useDeploymentCollection } from './useDeploymentReads';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { machineScmPullRequestGet } from '@/sync/ops/scm/machineScm';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { t } from '@/text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { getScmUserFacingError } from '@/scm/scmUserFacingErrors';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { GITHUB_CONNECTED_SERVICE_ROUTE } from '@/sync/domains/connectedServices/githubConnectedServiceRoute';

type RepositorySource = Extract<DeploymentSourceIntentV1, { kind: 'repository' }>;
type HostedPreview = Readonly<{
  environmentId: string;
  targetLinkId: string;
  platformName: string;
  repository: NonNullable<DeploymentEnvironmentListInputV1['previewRepository']>;
  controller: DeploymentReadControllerV1;
  demand: DeploymentReadDemandV1;
  onCheckGitAccess?: () => void;
}>;

function DeploymentHostedPullRequestPreview({ lookup, pullRequest, serverId, accountId }: Readonly<{
  lookup: HostedPreview;
  pullRequest: ScmPullRequestSummary & { number: number; headSha: string };
  serverId: string;
  accountId: string;
}>) {
  const { environmentId, targetLinkId, repository: { kind, deployment, repository } } = lookup;
  const { providerNativeId, number, headBranch, headSha } = pullRequest;
  const key = providerNativeId ?? String(number);
  const query = React.useMemo(() => ({
    previewRepository: { kind, deployment, repository }, previewPullRequestIds: [key],
    findPreview: { environmentId, pullRequests: [{ key, pullRequestNumber: number, headBranch, headSha }] },
  }), [kind, deployment, repository, environmentId, key, number, headBranch, headSha]);
  const { snapshot } = useDeploymentCollection(lookup.controller, lookup.demand, query);
  if (snapshot.status !== 'ready') return null;
  const link = snapshot.value?.nativePreviews?.find(row => row.environmentId === environmentId && row.targetLinkId === targetLinkId);
  if (!link || 'candidate' in link) return null;
  if ('failure' in link) {
    const { errorCode, failureCause, details, requestId } = link.failure;
    return <SurfaceStateCard testID="project-deployments.pr.hosted.refused" size="line" kind="unavailable"
      title={t('projects.deployments.editors.prUnavailable')}
      reason={readDeploymentRefusalRecovery(errorCode, details, undefined, failureCause?.errorCode, failureCause === undefined ? undefined : { failureCause })?.remedy}
      diagnosticCode={errorCode} diagnosticDetail={requestId} />;
  }
  if (link.result.kind === 'needs_git_access') {
    return <SurfaceStateCard testID="project-deployments.pr.hosted.gitAccess" size="line" kind="warning"
      title={t('projects.deployments.platformLink.needsGit', { platform: lookup.platformName })}
      reason={t('projects.deployments.platformLink.needsGitBody')}
      action={lookup.onCheckGitAccess ? { testID: 'project-deployments.pr.hosted.gitAccess.check',
        label: t('projects.deployments.platformLink.checkAgain'), onPress: lookup.onCheckGitAccess } : undefined} />;
  }
  const match = link.result.kind === 'batch' ? link.result.results.find(row => row.key === key)?.result : undefined;
  return match?.kind === 'matched' ? <Item testID="project-deployments.pr.hosted" title={lookup.platformName}
    subtitle={match.url} onPress={() => { void requestOpenExternalUrl(match.url, { serverId, expectedAccountId: accountId }); }} /> : null;
}
/** The SCM reader selects the displayed head. Deploy admission still fetches and verifies that exact base-repository PR head. */
export function DeploymentPullRequestDeploy(props: Readonly<{
  workspaceRef?: WorkspaceRefV1 | null;
  projectSourceId: string;
  sourceRevision: number | null;
  compose: RepositorySource['compose'];
  railpack?: RepositorySource['railpack'];
  serverId: string;
  accountId: string;
  disabled: boolean;
  hostedPreview?: HostedPreview;
  /** The page's Version section already leads to a checkout (a serving repository version), so this one doesn't. */
  checkoutLedByVersion: boolean;
  onDeploy: ((source: RepositorySource) => Promise<void>) | null;
}>) {
  const ownCheckout = useOwnSourceCheckout(props.projectSourceId, props.serverId);
  const { openResource } = useOpenResource({ serverId: props.serverId });
  const [reference, setReference] = React.useState('');
  const [candidate, setCandidate] = React.useState<Readonly<{ pullRequest: ScmPullRequestSummary; source: RepositorySource | null }> | null>(null);
  const [pending, setPending] = React.useState(false);
  /** The number a successful read found no pull request for. */
  const [notFoundNumber, setNotFoundNumber] = React.useState<number | null>(null);
  const [readFailure, setReadFailure] = React.useState<string | null>(null);
  /** The read refused for a missing forge sign-in: on GitHub, connecting it is the fix (the prerequisite, not a retry). */
  const [authRequired, setAuthRequired] = React.useState(false);
  const router = useRouter();
  const read = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => read.current?.abort(), []);
  const workspace = props.workspaceRef;
  const parsedReference = ScmPullRequestReferenceSchema.safeParse({ number: Number(reference) });
  const exactSource = candidate?.source ?? null;
  const pullRequest = candidate?.pullRequest ?? null;
  const load = async () => {
    if (!workspace?.machineId || !parsedReference.success) return;
    const requestedNumber = Number(reference);
    const abort = new AbortController();
    read.current = abort;
    setPending(true);
    setNotFoundNumber(null);
    setReadFailure(null);
    setAuthRequired(false);
    try {
      const result = await machineScmPullRequestGet(workspace.machineId, { cwd: workspace.rootPath, prReference: parsedReference.data },
        { serverId: props.serverId, accountId: props.accountId, signal: abort.signal });
      if (abort.signal.aborted) return;
      const pullRequest = result.success ? result.pullRequest : null;
      const source: RepositorySource | null = pullRequest?.headSha && pullRequest.number && props.sourceRevision !== null ? {
        kind: 'repository', projectSourceId: props.projectSourceId, sourceRevision: props.sourceRevision,
        sha: pullRequest.headSha, pullRequestHead: { number: pullRequest.number }, ...projectDeploymentRepositoryBuildSelectionV1(props),
      } : null;
      setCandidate(pullRequest ? { pullRequest, source } : null);
      if (result.success) {
        setNotFoundNumber(result.pullRequest === null ? requestedNumber : null);
        setReadFailure(null);
      } else {
        setNotFoundNumber(null);
        setAuthRequired(result.errorCode === SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED);
        setReadFailure(getScmUserFacingError({ ...result, errorCode: result.errorCode, error: result.error,
          fallback: t('projects.deployments.editors.prUnavailable'), subject: 'pullRequest' }));
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        setCandidate(null);
        setNotFoundNumber(null);
        setReadFailure(getScmUserFacingError({ error: error instanceof Error ? error.message : undefined,
          fallback: t('projects.deployments.editors.prUnavailable'), subject: 'pullRequest' }));
      }
    }
    finally { if (!abort.signal.aborted) setPending(false); }
  };
  // A pull request head is read from a checkout. Without one here, Version says where it is and leads there when it
  // shows; otherwise this section is the one place that does (VISUAL-136 D9: never the same row twice).
  if (!workspace) return props.checkoutLedByVersion ? null : <ItemGroup testID="project-deployments.pr" title={t('projects.deployments.editors.pullRequest')}>
    <DeploymentSourceCheckoutRow testID="project-deployments.pr.checkout" projectSourceId={props.projectSourceId} serverId={props.serverId}
      checkout={ownCheckout} purpose={ownCheckout ? t('projects.deployments.editors.compareInCheckout') : t('projects.deployments.editors.comparisonNeedsCheckout')} />
  </ItemGroup>;
  // Reading the head is an operation beside its field; the pull request it finds is a row of this sheet, not a card in it.
  return <ItemGroup testID="project-deployments.pr" title={t('projects.deployments.editors.pullRequest')}>
    {workspace ? <>
      <Item title={t('projects.deployments.editors.pullRequestNumber')} accessoryLayout="stacked" showChevron={false}
        rightElement={<View style={styles.read}>
          <View style={styles.number}>
            <FieldTextInput testID="project-deployments.pr.number" accessibilityLabel={t('projects.deployments.editors.pullRequestNumber')}
              value={reference} keyboardType="number-pad" editable={!pending}
              onChangeText={value => { setReference(value); setCandidate(null); setNotFoundNumber(null); setReadFailure(null); setAuthRequired(false); }} />
          </View>
          <RoundButton testID="project-deployments.pr.load" size="small" display="secondary" title={t('projects.deployments.editors.loadPrHead')}
            loading={pending} disabled={pending || !parsedReference.success} onPress={() => { void load(); }} />
        </View>} />
      {pullRequest ? <Item testID="project-deployments.pr.summary" title={pullRequest.title}
        // The provider mark rides the facts line, so the section keeps one title edge before and after the read.
        subtitleLeading={<GitPullRequestProviderMark kind={pullRequest.provider.kind} size={14} />}
        subtitle={[pullRequest.number ? t('sessionGitPullRequest.card.number', { number: pullRequest.number }) : null,
          t(`sessionGitPullRequest.card.state.${pullRequest.state}` as const),
          pullRequest.baseBranch ? t('sessionGitPullRequest.card.intoBase', { base: pullRequest.baseBranch }) : null].filter(Boolean).join(' · ')}
        showChevron={false} rightElement={<RoundButton testID="project-deployments.pr.open" size="small" display="secondary"
          title={t('common.open')} onPress={() => { void openResource({ kind: 'pullRequest', url: pullRequest.url }); }} />} /> : null}
      {pullRequest?.headSha ? <Item testID="project-deployments.pr.head" title={t('projects.deployments.editors.prHead')}
        subtitle={deploymentRevisionLabel({ kind: 'repository', sha: pullRequest.headSha })} subtitleStyle={styles.sha} showChevron={false}
        rightElement={props.onDeploy ? <RoundButton testID="project-deployments.pr.deploy" size="small" display="secondary"
          title={t('projects.deployments.editors.deployPrHead')} disabled={props.disabled || pending || exactSource === null}
          onPress={() => { if (exactSource) void props.onDeploy?.(exactSource); }} /> : undefined} /> : null}
      {props.hostedPreview && pullRequest?.state === 'open' && pullRequest.number && pullRequest.headSha
        ? <DeploymentHostedPullRequestPreview lookup={props.hostedPreview}
          pullRequest={{ ...pullRequest, number: pullRequest.number, headSha: pullRequest.headSha }}
          serverId={props.serverId} accountId={props.accountId} /> : null}
      {readFailure && authRequired && workspace.repositoryIdentity?.kind === 'github' ? (
        <SurfaceStateCard testID="project-deployments.pr.connect" size="line" kind="unavailable"
          title={t('projects.deployments.editors.prNeedsGithub')}
          action={{ label: t('files.sourceControlOperations.update.publishRepository.remediation.connectGitHub'),
            testID: 'project-deployments.pr.connect.action', onPress: () => router.push(GITHUB_CONNECTED_SERVICE_ROUTE as never) }} />
      ) : readFailure ? <SurfaceStateCard testID="project-deployments.pr.unavailable" size="line" kind="error" title={readFailure} /> : null}
      {notFoundNumber !== null ? <SurfaceStateCard testID="project-deployments.pr.empty" size="line" kind="empty"
        title={t('projects.deployments.editors.prNotFound', { number: notFoundNumber })} /> : null}
      {candidate && exactSource === null ? <SurfaceStateCard testID="project-deployments.pr.sourceUnavailable" size="line" kind="unavailable"
        title={t('projects.deployments.editors.prUnavailable')} /> : null}
    </> : null}
  </ItemGroup>;
}

const styles = StyleSheet.create((theme) => ({
  read: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  number: { flex: 1, minWidth: 0 },
  sha: Typography.mono(),
}));

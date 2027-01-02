import * as React from 'react';
import type { DeploymentEnvironmentDefinitionV1, DeploymentSourceIntentV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentReceiptReadDetailV1 } from '@happier-dev/deployments';
import type { DeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { deploymentRevisionLabelV1, type DeploymentReadDemandV1 } from '@happier-dev/deployments';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildProjectRouteHref } from '@/components/projects/detail/projectRouteState';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { DeploymentSourceCheckoutRow, useOwnSourceCheckout } from './DeploymentSourceCheckoutRow';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { t } from '@/text';
import { storedComposeDocumentText } from './storedComposeDocumentText';
import { useDeploymentRepositoryComparison, type DeploymentRepositoryComparisonInput, type DeploymentRepositoryComparisonState } from './useDeploymentRepositoryComparison';

type Props = Readonly<{
  /** A deploy through the Git provider records the reference it asked for; the revision says what it built. */
  source: DeploymentSourceIntentV1 | NonNullable<NonNullable<DeploymentReceiptReadDetailV1['content']>['sourceIntent']>;
  current: DeploymentEnvironmentDefinitionV1 | null;
  revision: DeploymentReviewRevisionV1 | null;
  workspaceRef?: WorkspaceRefV1 | null;
  serverId: string;
  accountId: string;
  demand: DeploymentReadDemandV1;
  /** `summary`: the Environment Overview, where the deployed document waits one press away; the Receipt keeps it open. */
  presentation?: 'summary' | 'detail';
}>;

/** Definitions stay in their protected receipt; repository comparison stays with the SCM reader/viewer. */
export function DeploymentVersionComparison(props: Props) {
  if (props.source.kind === 'stored') return <StoredDefinitionHistory source={props.source}
    current={props.current?.kind === 'stored' ? props.current : null} summary={props.presentation === 'summary'} />;
  if (props.source.kind === 'folder') return <ItemGroup title={t('projects.deployments.review.version')}>
    <Item title={props.revision ? deploymentRevisionLabelV1(props.revision) : t('common.unknown')} showChevron={false} />
  </ItemGroup>;
  if (props.revision?.kind !== 'repository') {
    const branch = props.source.kind === 'repositoryRef' ? props.source.branch : undefined;
    return <ItemGroup title={t('projects.deployments.review.version')}>
      <Item testID="project-deployments.comparison.status" title={branch ? t('projects.deployments.branch') : t('common.unknown')}
        detail={branch} showChevron={false} />
    </ItemGroup>;
  }
  return <RepositoryComparison key={`${props.serverId}:${props.accountId}:${props.source.projectSourceId}:${props.source.sourceRevision}:${props.revision.sha}:${props.workspaceRef?.id}:${props.workspaceRef?.source?.sourceId}:${props.workspaceRef?.source?.revision}:${props.current?.kind === 'repository' ? props.current.ref : ''}`}
    {...props} source={{ projectSourceId: props.source.projectSourceId, sourceRevision: props.source.sourceRevision, sha: props.revision.sha }} />;
}

function StoredDefinitionHistory(props: Readonly<{
  source: Extract<DeploymentSourceIntentV1, { kind: 'stored' }>;
  current: Extract<DeploymentEnvironmentDefinitionV1, { kind: 'stored' }> | null;
  summary: boolean;
}>) {
  const [compare, setCompare] = React.useState(false);
  // The receipt opens the document; the Overview's summary keeps it one press away. Both put it under its own Compose
  // file row, so the code stands on the rows' edge and never reads as the selector row above it (UI-FIDELITY-R2 N5).
  const [documentOpen, setDocumentOpen] = React.useState(!props.summary);
  const { source, current } = props;
  const different = current !== null && source.contentRevision !== current.contentRevision;
  const currentFiles = new Map(current?.publicFiles?.map(file => [file.path, file.content]) ?? []);
  const deployedFiles = new Map(source.publicFiles?.map(file => [file.path, file.content]) ?? []);
  const filePaths = [...new Set([...deployedFiles.keys(), ...currentFiles.keys()])];
  return <ItemGroup title={t('projects.deployments.editors.versionDeployed')}
    testID="project-deployments.receipt.definition"
    description={t('projects.deployments.review.versionStored', { revision: source.contentRevision })}
    action={different ? <SectionActionButton testID="project-deployments.receipt.definition.compare"
      icon="git-diff" title={t('projects.scripts.definition.compare')} onPress={() => setCompare(value => !value)} /> : undefined}>
    <DefinitionSelectors definition={source} />
    <ExpandableItem testID="project-deployments.receipt.definition.document" expanded={documentOpen} onExpandedChange={setDocumentOpen}
      header={state => <Item {...state.headerProps} testID="project-deployments.receipt.definition.documentToggle" title={t('projects.deployments.composeFile')} />}>
      <DeployedDocument source={source} />
    </ExpandableItem>
    {compare && current ? <ItemGroup title={t('projects.deployments.editors.versionCurrent')}
      description={t('projects.deployments.review.versionStored', { revision: current.contentRevision })} surface="none">
      <DefinitionSelectors definition={current} />
      <DiffViewer mode="text" oldText={storedComposeDocumentText(source.document)} newText={storedComposeDocumentText(current.document)} filePath="compose.yaml" wrapLines />
      {filePaths.filter(path => deployedFiles.get(path) !== currentFiles.get(path)).map(path => <ItemGroup key={path} title={path} surface="none">
        <DiffViewer mode="text" oldText={deployedFiles.get(path) ?? ''} newText={currentFiles.get(path) ?? ''} filePath={path} wrapLines />
      </ItemGroup>)}
    </ItemGroup> : null}
  </ItemGroup>;
}

function DeployedDocument({ source }: Readonly<{ source: Extract<DeploymentSourceIntentV1, { kind: 'stored' }> }>) {
  // The document belongs to its Compose file row: it stands on that row's text edge, never on the sheet's edge past
  // the column (UI-FIDELITY-R3 R3-11).
  return <SectionContentRow continuesRow showDivider={false}>
    {/* Code scrolls sideways, never wraps mid-token (D24: "postgres-⏎data:" read as two keys on a phone). */}
    <CodeBlockView code={storedComposeDocumentText(source.document)} language="yaml" showHeaderRow={false} showCopyButton />
    {source.publicFiles?.map(file => <ItemGroup key={file.path} title={file.path} surface="none">
      <CodeBlockView code={file.content} showHeaderRow={false} showCopyButton />
    </ItemGroup>)}
  </SectionContentRow>;
}

function DefinitionSelectors({ definition }: Readonly<{ definition: Extract<DeploymentSourceIntentV1, { kind: 'stored' }> }>) {
  return <>
    <Item title={t('projects.deployments.editors.definitionServices')} detail={definition.services.join(', ') || t('common.all')} showChevron={false} />
    {/* No profile chosen is the Compose default, not a value to show as a dash. */}
    {definition.profiles.length ? <Item title={t('projects.deployments.editors.definitionProfiles')} detail={definition.profiles.join(', ')} showChevron={false} /> : null}
    {definition.primaryService ? <Item title={t('projects.deployments.editors.definitionPrimaryService')} detail={definition.primaryService} showChevron={false} /> : null}
  </>;
}

function RepositoryComparison(props: DeploymentRepositoryComparisonInput) {
  const comparisonState = useDeploymentRepositoryComparison(props);
  return <DeploymentRepositoryComparisonView {...props} comparisonState={comparisonState} />;
}

/** Lift the hook once to share its newer-commit fact with Overview and this Compare presenter. */
export function DeploymentRepositoryComparisonView(props: DeploymentRepositoryComparisonInput & Readonly<{
  comparisonState: DeploymentRepositoryComparisonState;
}>) {
  const router = useRouter();
  const { comparison, history, proven, pending, unavailable, unreadable, newerCommitCount, refresh } = props.comparisonState;
  const workspace = props.workspaceRef;
  const ownCheckout = useOwnSourceCheckout(props.source.projectSourceId, props.serverId);
  const machineIds = React.useMemo(() => workspace ? [workspace.machineId] : [], [workspace]);
  const machineName = useMachineDisplayNamesById(machineIds)[workspace?.machineId ?? ''];
  const sourceRef = props.current?.kind === 'repository' ? props.current.ref : null;
  // A page opened without a checkout says where one is; a checkout that exists but can't be read says so, with Refresh,
  // never "open a checkout" (VISUAL-136 D9).
  const subtitle = !workspace ? (ownCheckout ? t('projects.deployments.editors.compareInCheckout') : t('projects.deployments.editors.comparisonNeedsCheckout'))
    : unreadable ? t('projects.deployments.editors.checkoutUnreadable', { machine: machineName ?? workspace.rootPath })
    : !sourceRef ? (props.current === null ? t('common.loading') : t('projects.deployments.editors.comparisonUnavailable'))
    : proven && history?.graphRelation === 'forward' && newerCommitCount !== null
      ? t('projects.deployments.editors.commitsNewer', { count: newerCommitCount })
      : proven && history?.graphRelation === 'equal' ? t('projects.deployments.editors.sameVersion')
      : proven && history?.graphRelation === 'diverged' ? t('projects.deployments.editors.versionsDiffer')
      : pending ? t('common.loading') : t('projects.deployments.editors.comparisonUnavailable');
  return <ItemGroup testID="project-deployments.comparison" title={t('projects.deployments.review.version')}
    action={workspace ? <SectionActionButton testID="project-deployments.comparison.refresh" icon="arrows-clockwise" title={t('common.refresh')}
      disabled={pending} onPress={refresh} /> : undefined}>
    <Item testID="project-deployments.comparison.status" title={props.source.sha.slice(0, 7)} subtitle={unreadable?.code ? undefined : subtitle}
      detail={comparison?.range.headOid.slice(0, 7)} showChevron={comparison !== null}
      onPress={comparison && workspace ? () => router.push(buildProjectRouteHref({ workspaceRefId: workspace.id,
        serverId: props.serverId, segment: 'changes', activeRootPath: workspace.rootPath, defaultRootPath: workspace.rootPath,
        details: { kind: 'scmReview', comparison: comparison.range, view: 'files', explain: false } }) as never) : undefined} />
    {unreadable?.code ? <SurfaceStateCard kind="unavailable" size="line" title={subtitle}
      testID="project-deployments.comparison.failure" diagnosticCode={unreadable.code} /> : null}
    {!workspace || (unavailable && !unreadable) ? <DeploymentSourceCheckoutRow testID="project-deployments.comparison.checkout"
      projectSourceId={props.source.projectSourceId} serverId={props.serverId} checkout={workspace ? null : ownCheckout} /> : null}
  </ItemGroup>;
}

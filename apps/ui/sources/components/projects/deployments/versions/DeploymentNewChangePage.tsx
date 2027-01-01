import * as React from 'react';

import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useOpenPageEditor } from '@/components/browser/pageEditor/openPageEditor';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import { deploymentInsightsPath } from '../deploymentInsightsNavigation';
import { deploymentEnvironmentRoute } from '../deploymentNavigation';
import { useDeploymentPlatformTargets } from '../DeploymentPlatformTargetSheet';
import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentCollection, useDeploymentEnvironmentRecord } from '../useDeploymentReads';
import type { PagePictures } from './newChange/PageChoice';
import { NEW_FLAG_START_PARAM, readNewFlagStart, type NewFlagStart } from './newChange/newFlagStart';
import { NewChangeView, type NewChangeAround, type NewChangeSay } from './newChange/NewChangeView';
import { pageCanChange } from './newChange/pageCanChange';
import { askedValues, readyChanges, type ReadyChange } from './newChange/ReadyChoices';
import { buildFinishedDesign } from './newChange/useFinishedDesigns';
import { VisitorChangeComposer } from './newChange/VisitorChangeComposer';
import { useVisitorChangeDrafts } from './newChange/useVisitorChangeDraft';
import { openTestStart } from './openTestStart';
import { useAddEvent } from './useAddEvent';
import { useDeploymentPagePictures, useDeploymentPictureMachineId } from './useDeploymentPagePictures';
import { presentPageEditorOpening } from './presentPageEditorOpening';
import { DeploymentVersionPictures } from './DeploymentVersionPictures';
import { useVersionPictureChoices } from './useDeploymentVersionPicture';
import { useDeploymentPages } from './useDeploymentPages';
import { useDeploymentChanges, useDeploymentVersionActions } from './useDeploymentVersions';
import { requiresTestDeploymentEvidence } from './useTestNextStep';

const NO_PAGES: readonly string[] = [];

/** New test and New flag for one Environment: one question after the other, then the agent, the page or what is there already. */
export function DeploymentNewChangePage(props: Props) {
    const params = useLocalSearchParams<Record<string, string | string[] | undefined>>();
    const asked = props.kind === 'flag' ? readNewFlagStart(props.lifetime, params[NEW_FLAG_START_PARAM]) : null;
    return <DeploymentVersionPictures lifetime={props.lifetime} projectSourceId={props.projectSourceId}><NewChangePage key={asked ? String(params[NEW_FLAG_START_PARAM]) : 'ask'} {...props} asked={asked} /></DeploymentVersionPictures>;
}

type Props = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    environmentId: string;
    kind: 'test' | 'flag';
    goalEvent?: string;
    /** It stands in the place of the empty list. */
    first?: boolean;
    open: (subPath: string) => void;
}>;

function NewChangePage({ lifetime, projectSourceId, environmentId, kind, goalEvent, first, open, asked }: Props & Readonly<{ asked: NewFlagStart | null }>) {
    const { serverId, accountId } = lifetime.scope;
    const router = useRouter();
    const presented = useLayoutPresentationActive();
    const demand = React.useMemo(() => ({ mounted: true, visible: presented, focused: presented }), [presented]);
    const { controller } = useDeploymentProject(lifetime, projectSourceId, demand);
    const { snapshot, refresh: readAgain } = useDeploymentEnvironmentRecord(controller, environmentId, demand);
    const environment = snapshot.value;
    const inventory = useDeploymentCollection(kind === 'flag' ? controller : null, demand, { namesOnly: true }).snapshot.value;
    const places = React.useMemo(() => (inventory?.items ?? []).flatMap(({ environment: candidate, title }) =>
        candidate.deletedAtMs === undefined && candidate.capabilities.deploy ? [{ environmentId: candidate.id, name: title }] : []), [inventory]);
    const pages = useDeploymentPages(lifetime, { projectSourceId, environmentId });
    const [inView, setInView] = React.useState<readonly string[]>(NO_PAGES);
    const pictureMachineId = useDeploymentPictureMachineId(serverId, projectSourceId);
    const siteAddress = pages.address;
    const pageAddresses = React.useMemo(() => siteAddress === null ? NO_PAGES : inView.map((path) => new URL(path, siteAddress).href), [inView, siteAddress]);
    const taken = useDeploymentPagePictures(lifetime, pictureMachineId, pageAddresses);
    const pictures = React.useMemo((): PagePictures => pictureMachineId === null ? {} : Object.fromEntries(pageAddresses.flatMap((address, index) => {
        const picture = taken.get(address);
        return picture === null ? [] : [[inView[index]!, picture ?? null]];
    })), [inView, pageAddresses, pictureMachineId, taken]);
    const { items, closedEnvironments, refresh } = useDeploymentChanges(lifetime, { projectSourceId }, demand);
    const actions = useDeploymentVersionActions(lifetime, projectSourceId);
    const approval = useActionApprovalContinuation({ scopeKey: `${serverId}:${accountId}:new-change:${environmentId}`, serverId, onExecuted: () => { void refresh(); } });
    const { requestApproval } = approval;
    const address = React.useMemo(() => ({ id: environmentId, projectSourceId }), [environmentId, projectSourceId]);
    const lens = kind === 'test' ? 'tests' : 'flags';
    const counted = Boolean(environment?.environment.telemetryPlacement);
    const link = environment?.runtimeTargetLink;
    const platform = link?.source.kind === 'plugin' ? link.source.contribution : null;
    const targets = useDeploymentPlatformTargets(platform && presented ? lifetime : null).state;
    const target = platform && targets.status === 'ready'
        ? targets.targets.find((candidate) => candidate.pluginId === platform.pluginId && candidate.targetId === platform.localId && candidate.targetKind === link?.targetKind) : undefined;
    // Until the address has been read, nothing is said about it.
    const reach = pages.address === null && pages.status === 'loading' ? 'yes' : pageCanChange({ address: pages.address, runtimeTarget: target ?? null, released: Boolean(link?.activeDeploymentId) });
    const designs = React.useMemo(() => ({ lifetime, projectSourceId }), [lifetime, projectSourceId]);
    const navigateToSession = useNavigateToSession();
    const openEditor = useOpenPageEditor(lifetime);
    const pictureChoices = useVersionPictureChoices();
    const ready = React.useMemo(() => readyChanges(items, environmentId).map(({ change, version }) => ({
        change, version: { ...version, choices: pictureChoices(version, version.choices) },
    })), [environmentId, items, pictureChoices]);
    const values = React.useMemo(() => askedValues(items, environmentId), [environmentId, items]);
    const event = useAddEvent(lifetime, { projectSourceId, environmentId });
    const start = React.useCallback(async ({ change, version }: ReadyChange) => {
        if (requiresTestDeploymentEvidence(version)) {
            open(deploymentInsightsPath(address, 'tests', change.key));
            return;
        }
        const result = await openTestStart({ change, version, counted, actions, goalEvent, pageAddress: version.pageAddress ?? siteAddress ?? undefined,
            numberSource: { lifetime, projectSourceId, demand }, onTurnOnInsights: () => open(deploymentInsightsPath(address, 'enable')),
            ...(siteAddress === null ? {} : { onAddEvent: () => event.add(siteAddress) }),
            onOpenApproval: (id) => router.pushRetainingCurrent(buildApprovalHref(id, serverId)) });
        if (result?.status === 'approval') requestApproval(result.approvalId);
        if (result?.status === 'done') open(deploymentInsightsPath(address, 'tests', change.key));
    }, [actions, address, counted, demand, event, goalEvent, lifetime, open, projectSourceId, requestApproval, router, serverId, siteAddress]);
    const changePage = React.useCallback(async (pageAddress: string) => {
        presentPageEditorOpening(await openEditor({ projectSourceId, environmentId, address: pageAddress, flag: kind === 'flag', goalEvent }), requestApproval);
    }, [environmentId, goalEvent, kind, openEditor, projectSourceId, requestApproval]);
    const buildDesign = React.useCallback(async (designId: string) => {
        const result = await buildFinishedDesign(designId, { lifetime, projectSourceId, environmentId, navigateToSession });
        if (result.kind === 'approvalNeeded') requestApproval(result.approvalId);
        if (result.kind === 'outcomeUnknown') void Modal.alert(t('plugins.design.ui.deliveryCouldNotBeConfirmed'));
        if (result.kind === 'unavailable') {
            const fallback = t('pageChanges.designNotOpenedBody');
            const reason = resolveActionExecutionFailureMessage(result.failure, fallback) ?? fallback;
            void Modal.alert(t('pageChanges.designNotOpened'), reason);
        }
    }, [environmentId, lifetime, navigateToSession, projectSourceId, requestApproval]);
    const drafts = useVisitorChangeDrafts(lifetime);
    const renderComposer = React.useCallback((say: NewChangeSay, around: NewChangeAround) =>
        <VisitorChangeComposer lifetime={lifetime} drafts={drafts} input={{ projectSourceId, environmentId, ...say }} {...around} />, [drafts, environmentId, lifetime, projectSourceId]);
    const fromEvent = kind === 'test' ? goalEvent : undefined;
    const backLabel = t(fromEvent ? 'visitorVersions.events' : kind === 'test' ? 'visitorVersions.tests' : 'visitorVersions.flags');
    const toList = () => open(fromEvent ? deploymentInsightsPath(address, 'events', fromEvent) : deploymentInsightsPath(address, lens));
    if (!environment) {
        const loading = snapshot.status !== 'unavailable';
        return <SurfaceStateCard kind={loading ? 'loading' : 'unavailable'} title={loading ? t('common.loading') : t('projects.deployments.allLoadErrorTitle')}
            diagnosticCode={snapshot.failure?.code} action={snapshot.failure?.retryable ? { label: t('common.retry'), onPress: () => void readAgain() } : undefined} />;
    }
    if (environment.environment.capabilities.deploy !== true) {
        return <SurfaceStateCard testID="new-change.noRight" kind="denied" title={t('visitorVersions.noRight', { environment: closedEnvironments.find((candidate) => candidate.environmentId === environmentId)?.environmentName ?? environment.content?.name ?? environmentId })}
            action={{ label: backLabel, onPress: toList }} />;
    }
    return <NewChangeView kind={kind} first={first} asked={asked} pages={pages} outOfReach={reach === 'yes' ? null : reach} ready={ready} values={values} designs={designs} pictures={pictures} onPagesInView={setInView}
        places={places} placeId={environmentId} onPlace={(id) => open(deploymentInsightsPath({ id, projectSourceId }, 'newFlag'))}
        onBack={toList} backLabel={backLabel} onChangePage={(pageAddress) => void changePage(pageAddress)}
        {...(environment.environment.capabilities.manage ? { onOpenDomains: () => router.pushRetainingCurrent(deploymentEnvironmentRoute({ serverId, projectSourceId, environmentId, tab: 'domains' })) } : {})} onStartReady={(entry) => void start(entry)}
        onOpenValue={(entry) => open(deploymentInsightsPath(address, 'flags', entry.change.key))} onBuildDesign={(designId) => void buildDesign(designId)}
        onTurnOnInsights={() => open(deploymentInsightsPath(address, 'enable'))} renderComposer={renderComposer} />;
}

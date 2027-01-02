import * as React from 'react';
import type { DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useOpenPageEditor } from '@/components/browser/pageEditor/openPageEditor';
import { RouteBarTitle } from '@/components/ui/layout/RouteBarTitle';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { deploymentFlagEnvironmentId, deploymentInsightsPath } from '../deploymentInsightsNavigation';
import { deploymentPosthogService } from '../deploymentPosthogProjects';
import { useDeploymentLiveAddress } from '../useDeploymentLiveAddress';
import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentEnvironmentRecord } from '../useDeploymentReads';
import { useFirstConnection } from '../useFirstConnection';
import { openAppServerKey } from './AppServerKey';
import { ClosedChange } from './ClosedChange';
import { ClosedEnvironment } from './ClosedEnvironment';
import { ConnectedFlagPage } from './ConnectedFlagPage';
import type { ConnectedFlagsView } from './ConnectedFlags';
import { DeploymentDraftView } from './DeploymentDraftView';
import { DeploymentFlagsView } from './DeploymentFlagsView';
import { DeploymentFlagPage } from './DeploymentFlagPage';
import { DeploymentNewChangePage } from './DeploymentNewChangePage';
import { DeploymentTestsView, deploymentTestEntries } from './DeploymentTestsView';
import { DeploymentTestPage } from './DeploymentTestPage';
import { DeploymentVersionPictures } from './DeploymentVersionPictures';
import type { DeploymentVersionActions, DeploymentVersionEffectResult } from './deploymentVersionViews';
import { flagTidy } from './flagTidy';
import { loadFlagCodeLines } from './loadFlagCodeLines';
import { openFlagAgentSession } from './openFlagAgentSession';
import { openFlagsRemoval } from './openFlagsRemoval';
import { openTestStart } from './openTestStart';
import { TestMaking } from './TestMaking';
import { presentPageEditorOpening } from './presentPageEditorOpening';
import { useAddEvent } from './useAddEvent';
import { useConnectedReleases } from './useConnectedReleases';
import { useChangeOnPage } from './useChangeOnPage';
import { useDeploymentTestReading } from './useDeploymentTestReading';
import { useVersionPictureChoices } from './useDeploymentVersionPicture';
import type { DeploymentVersionView } from './deploymentVersionViews';
import { choiceByResults, versionNow } from './testNow';
import { useDeploymentChanges, useDeploymentVersionActions } from './useDeploymentVersions';
import { changeTitle } from './versionWords';

/** A flag that stands in PostHog has its own place in the address, apart from the keys of one's own flags. */
const POSTHOG_KEY = 'posthog:';

type Props = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    demand: DeploymentReadDemandV1;
    projectSourceId: string;
    environmentId: string;
    lens: 'tests' | 'flags';
    /** The one change that is open. */
    changeKey: string | undefined;
    round?: number;
    fromEvent?: string;
    open: (subPath: string) => void;
}>;

/** Every press reads the Home again once it settled, so the page shows what visitors get now and never a guess. */
function useSettledActions(actions: DeploymentVersionActions, refresh: () => Promise<void>, requestApproval: (id: string) => void): DeploymentVersionActions {
    return React.useMemo(() => {
        const settled = <Input,>(effect: (input: Input) => Promise<DeploymentVersionEffectResult>) => async (input: Input) => {
            const result = await effect(input);
            if (result.status === 'approval') requestApproval(result.approvalId);
            else if (result.status !== 'changedMeanwhile') await refresh();
            return result;
        };
        return { save: settled(actions.save), saveDraft: settled(actions.saveDraft), start: settled(actions.start), pause: settled(actions.pause), stop: settled(actions.stop), keep: settled(actions.keep),
            moveStep: settled(actions.moveStep), turnOff: settled(actions.turnOff), setAudience: settled(actions.setAudience), keepOnPurpose: settled(actions.keepOnPurpose), ask: settled(actions.ask) };
    }, [actions, refresh, requestApproval]);
}

/** Tests and flags of one Environment, with or without Analytics. */
export function DeploymentVersionsPage(props: Props) {
    return <DeploymentVersionPictures lifetime={props.lifetime} projectSourceId={props.projectSourceId}><VersionsPage {...props} /></DeploymentVersionPictures>;
}

function VersionsPage({ lifetime, demand, projectSourceId, environmentId, lens, changeKey, round: asked, fromEvent, open }: Props) {
    const { serverId, accountId } = lifetime.scope;
    const router = useRouter();
    const project = useDeploymentProject(lifetime, projectSourceId, demand);
    const environment = useDeploymentEnvironmentRecord(project.controller, environmentId, demand);
    const read = useDeploymentChanges(lifetime, { projectSourceId }, demand);
    const { refresh, drafts, items: changes } = read;
    const approval = useActionApprovalContinuation({ scopeKey: `${serverId}:${accountId}:versions:${environmentId}`, serverId, onExecuted: () => { void refresh(); } });
    const { requestApproval } = approval;
    const actions = useSettledActions(useDeploymentVersionActions(lifetime, projectSourceId), refresh, requestApproval);
    const openApproval = React.useCallback((id: string) => { router.pushRetainingCurrent(buildApprovalHref(id, serverId)); }, [router, serverId]);
    const address = React.useMemo(() => ({ id: environmentId, projectSourceId }), [environmentId, projectSourceId]);
    const openKey = React.useCallback((key: string) => {
        const places = lens === 'flags' ? changes.find((change) => change.key === key)?.environments ?? [] : [];
        open(deploymentInsightsPath({ ...address, id: deploymentFlagEnvironmentId(address.id, places) }, lens, key));
    }, [address, changes, lens, open]);
    const mayDeploy = environment.snapshot.value?.environment.capabilities.deploy === true;
    const create = React.useCallback(() => open(deploymentInsightsPath(address, lens === 'tests' ? 'newTest' : 'newFlag')), [address, lens, open]);
    const nowMs = React.useMemo(() => Date.now(), [changes]);
    const pictureChoices = useVersionPictureChoices();
    const items = React.useMemo(() => changes.map((change) => ({ ...change, environments: change.environments.map((version) => ({
        ...versionNow(version, nowMs), choices: pictureChoices(version, version.choices),
    })) })), [changes, nowMs, pictureChoices]);
    const entries = React.useMemo(() => deploymentTestEntries(items, environmentId), [environmentId, items]);
    const { address: live } = useDeploymentLiveAddress(project.controller, environmentId, environment.snapshot.value?.runtimeTargetLink?.activeDeploymentId ?? null, demand);
    const openEditor = useOpenPageEditor(lifetime);
    const liveUrl = live?.url;
    const event = useAddEvent(lifetime, { projectSourceId, environmentId });
    const onAddEvent = mayDeploy && liveUrl ? () => event.add(liveUrl) : undefined;
    const changePage = mayDeploy && liveUrl ? () => void openEditor({ projectSourceId, environmentId, address: liveUrl }).then((result) => presentPageEditorOpening(result, requestApproval)) : undefined;
    const counted = Boolean(environment.snapshot.value?.environment.telemetryPlacement);
    const readingAddress = React.useMemo(() => ({ projectSourceId, environmentId }), [projectSourceId, environmentId]);
    const numberSource = { lifetime, projectSourceId, demand };
    const change = items.find(candidate => candidate.key === changeKey);
    const version = change?.environments.find(candidate => candidate.environmentId === environmentId);
    // A roundless link can open either kind of change. Only a test has a round to open.
    const detailLens = lens === 'tests' && asked === undefined && version && !version.test ? 'flags' : lens;
    const back = React.useCallback(() => open(fromEvent ? deploymentInsightsPath(address, 'events', fromEvent) : deploymentInsightsPath(address, detailLens)), [address, detailLens, fromEvent, open]);
    // A link to the round that still runs opens the test itself.
    const round = asked !== undefined && version?.test?.reading?.state === 'live' && version.test.reading.comparison.round === asked ? undefined : asked;
    const frozen = round === undefined ? undefined : version?.countedRounds?.find(({ comparison }) => comparison.round === round);
    const showLive = detailLens === 'tests' && round === undefined && Boolean(version);
    const latest = useDeploymentTestReading(showLive ? lifetime : null, readingAddress, showLive ? version ?? null : null, demand);

    const posthogId = lens === 'flags' && changeKey?.startsWith(POSTHOG_KEY) ? changeKey.slice(POSTHOG_KEY.length) : null;
    const environmentContent = environment.snapshot.value?.content;
    const environmentName = environmentContent?.name;
    // Nothing is asked from PostHog for an Environment without a project, or while neither the list nor one of its flags is open.
    const followsPosthog = Boolean(environmentContent?.posthogProject) && lens === 'flags' && (changeKey === undefined || posthogId !== null);
    const posthogDemand = React.useMemo(() => followsPosthog ? demand : { ...demand, visible: false }, [demand, followsPosthog]);
    const posthog = useConnectedReleases(lifetime, { projectSourceId, environmentId }, 'flags', posthogDemand);
    const connection = useFirstConnection(followsPosthog ? lifetime : null, followsPosthog ? deploymentPosthogService : null, () => { void posthog.refresh(); });
    const posthogFlag = posthogId === null ? undefined : posthog.rows.find((row) => row.id === posthogId);
    const readsOn = posthogId !== null && !posthogFlag && posthog.status === 'ready' && posthog.hasMore && !posthog.readingMore;
    const { more: morePosthog } = posthog;
    // An address of a flag further down the list reads on until it is there.
    React.useEffect(() => { if (readsOn) void morePosthog(); }, [morePosthog, readsOn]);
    const connected: ConnectedFlagsView | null = followsPosthog && environmentName ? {
        environment: { id: environmentId, name: environmentName, production: environment.snapshot.value?.environment.protection === 'production' },
        read: posthog, onMore: () => void posthog.more(), onRetry: () => void posthog.retry(), onConnect: () => void connection.connect(),
        onOpen: (row) => open(deploymentInsightsPath(address, 'flags', `${POSTHOG_KEY}${row.id}`)),
    } : null;

    const askAgent = async (kind: 'removePrompt' | 'askPrompt', keys: readonly string[]) => {
        const flags = items.filter((change) => keys.includes(change.key)).map((change) => `${changeTitle(change)} (${change.key})`).join(', ');
        const opened = await openFlagAgentSession(lifetime, { projectSourceId, prompt: t(`visitorVersions.${kind}`, { flags }) });
        if (opened.status === 'refused') Modal.alert(t('visitorVersions.removeFromCode'), t('visitorVersions.codeAway'));
    };
    const removeFlags = (keys: readonly string[]) => openFlagsRemoval({ nowMs,
        flags: items.filter((change) => keys.includes(change.key)).map((change) => ({ change, version: change.environments.find((candidate) => candidate.production) ?? change.environments.at(-1)! })),
        loadLines: (wanted) => loadFlagCodeLines(lifetime, { projectSourceId, keys: wanted }), onRemove: (wanted) => askAgent('removePrompt', wanted) });

    if (posthogId !== null) {
        if (posthogFlag) return <ConnectedFlagPage flag={posthogFlag} environmentName={environmentName ?? ''} onBack={back} />;
        const loading = posthog.status === 'loading' || (posthog.status === 'ready' && posthog.hasMore);
        return <SurfaceStateCard kind={loading ? 'loading' : posthog.status === 'unavailable' ? 'unavailable' : 'empty'}
            title={loading ? t('common.loading') : posthog.status === 'unavailable' ? t('visitorVersions.posthogSilent') : t('visitorVersions.missing')}
            diagnosticCode={posthog.status === 'unavailable' ? posthog.failure.code : undefined}
            action={loading ? undefined : posthog.status === 'unavailable' ? { label: t('visitorVersions.tryAgain'), onPress: () => void posthog.retry() } : { label: t('visitorVersions.flags'), onPress: back }} />;
    }
    if (items.length === 0 && drafts.length === 0 && read.status !== 'ready') {
        const loading = read.status === 'loading';
        return <SurfaceStateCard kind={loading ? 'loading' : read.status === 'denied' ? 'denied' : 'unavailable'}
            title={loading ? t('common.loading') : t('projects.deployments.allLoadErrorTitle')} diagnosticCode={read.code ?? undefined}
            action={read.failure?.retryable ? { label: t('common.retry'), onPress: read.retry } : undefined} />;
    }
    if (read.openingEnvironmentIds.includes(environmentId)) return <SurfaceStateCard kind="loading" title={t('common.loading')} />;
    const complete = read.closedEnvironments.length === 0 && read.failure === null;
    const closed = read.closedEnvironments.find((candidate) => candidate.environmentId === environmentId);
    const openName = closed ? items.flatMap((change) => change.environments).find((candidate) => candidate.environmentId !== environmentId)?.environmentName : undefined;
    const removable = new Set(items.filter((candidate) => flagTidy(candidate, nowMs, complete) === 'removable').map((candidate) => candidate.key));
    if (changeKey === undefined) {
        const here = closed ? undefined : items.flatMap((change) => change.environments).find((candidate) => candidate.environmentId === environmentId);
        if (closed && (lens === 'tests' || items.length + drafts.length === 0)) return <ClosedEnvironment environment={closed} openName={openName} />;
        // The empty page of flags asks the question of New flag.
        if (lens === 'flags' && mayDeploy && !connected && items.length + drafts.length === 0) return <DeploymentNewChangePage lifetime={lifetime} projectSourceId={projectSourceId} environmentId={environmentId} kind="flag" first open={open} />;
        return <>
            <RouteBarTitle title={t(lens === 'tests' ? 'visitorVersions.tests' : 'visitorVersions.flags')} subtitle={environment.snapshot.value?.content?.name} />
            {lens === 'tests'
            ? <DeploymentTestsView entries={entries} readingSource={{ lifetime, address: readingAddress, demand }} nowMs={nowMs} visible={demand.visible} onOpen={openKey} onNew={mayDeploy ? create : undefined} onChangePage={changePage} onTakeOut={(key) => removeFlags([key])} removable={removable} />
            : <DeploymentFlagsView changes={items} drafts={drafts} nowMs={nowMs} closedEnvironments={read.closedEnvironments} complete={complete} visible={demand.visible} onOpen={openKey} onNew={mayDeploy ? create : undefined} connected={connected}
                onOpenDraft={(key, id) => open(deploymentInsightsPath({ id, projectSourceId }, 'flags', key))}
                onRemoveFromCode={removeFlags} onAskAgent={(keys) => void askAgent('askPrompt', keys)}
                {...(here ? { onSetUpGroups: () => void openAppServerKey(lifetime, { id: environmentId, name: here.environmentName }) } : {})} />}
        </>;
    }
    const askable = closed?.askable?.find((candidate) => candidate.key === changeKey);
    if (closed && change && askable) {
        return <ClosedChange key={`${environmentId}:${changeKey}`} change={change} lens={lens} environment={closed} openName={openName} asked={askable.asked === true}
            onAsk={() => actions.ask({ environmentId, key: changeKey })} onBack={back} onOpenApproval={openApproval}
            onSelectEnvironment={(id) => open(deploymentInsightsPath({ id, projectSourceId }, lens, changeKey))} />;
    }
    // The list of tests is closed with it; the list of flags still shows the other Environments.
    if (closed) return <ClosedEnvironment environment={closed} openName={openName} {...(lens === 'flags' && items.length + drafts.length > 0 ? { action: { label: t('visitorVersions.flags'), onPress: back } } : {})} />;
    const draft = lens === 'flags' && !version ? drafts.find((candidate) => candidate.key === changeKey && candidate.environmentId === environmentId) : undefined;
    if (draft) {
        return <TestMaking key={`${environmentId}:${changeKey}`} lifetime={lifetime} projectSourceId={projectSourceId} demand={demand} made={draft}>
            {(making) => <DraftPage lifetime={lifetime} projectSourceId={projectSourceId} draft={draft} making={making} actions={actions} onBack={back} onOpenApproval={openApproval} />}
        </TestMaking>;
    }
    if (!change || !version || (round !== undefined && !frozen)) {
        return <SurfaceStateCard kind="empty" title={t('visitorVersions.missing')} action={{ label: t(fromEvent ? 'visitorVersions.events' : lens === 'tests' ? 'visitorVersions.tests' : 'visitorVersions.flags'), onPress: back }} />;
    }
    if (detailLens === 'flags') {
        const start = () => void openTestStart({ change, version, actions, counted, numberSource, fromFlag: change.environments.filter((candidate) => candidate !== version), onOpenApproval: openApproval, onAddEvent,
            onTurnOnInsights: () => open(deploymentInsightsPath(address, 'enable')) });
        return <TestMaking key={changeKey} lifetime={lifetime} projectSourceId={projectSourceId} demand={demand} made={version} onStart={start}>
            {(making) => <DeploymentFlagPage lifetime={lifetime} projectSourceId={projectSourceId} demand={demand} counted={counted} collectorMachineId={environment.snapshot.value?.environment.telemetryMachineId ?? null} onTurnOnInsights={() => open(deploymentInsightsPath(address, 'enable'))} pageAddress={live?.url ?? null} change={change} making={making} closedEnvironments={read.closedEnvironments} complete={complete} environmentId={environmentId} actions={actions} nowMs={nowMs} onBack={back} onOpenApproval={openApproval}
                onSelectEnvironment={(id) => open(deploymentInsightsPath({ id, projectSourceId }, 'flags', changeKey))}
                onTryWithVisitors={making.nextStep.start}
                onRemoveFromCode={() => removeFlags([changeKey])}
                onOpenTest={() => open(deploymentInsightsPath(address, 'tests', changeKey))} />}
        </TestMaking>;
    }
    const active = version.test?.reading;
    const historical = frozen !== undefined && frozen !== active;
    const settled = frozen ?? (active?.state === 'settled' ? active : undefined);
    const selected = historical ? historicalVersion(version, frozen) : version;
    // Ended by hand before its date, it is saved as a record too, and its steps stay open.
    const readOnly = historical || choiceByResults(version.test) === 'nothingKept';
    return <DeploymentTestPage key={`${changeKey}:${round ?? ''}`} lifetime={lifetime} projectSourceId={projectSourceId} demand={demand} round={round} change={change} version={selected} actions={actions} counted={counted} nowMs={nowMs} fromEvent={fromEvent !== undefined} onBack={back} onOpenApproval={openApproval}
        onTakeOut={() => removeFlags([changeKey])}
        reading={settled ?? latest.reading} readOnly={readOnly}
        onStart={() => void openTestStart({ change, version, actions, counted, numberSource, onOpenApproval: openApproval, onAddEvent,
            onTurnOnInsights: () => open(deploymentInsightsPath(address, 'enable')) })}
        onTurnOnInsights={() => open(deploymentInsightsPath(address, 'enable'))} />;
}

/** A draft, with the way back to the page its versions are made on. */
function DraftPage({ lifetime, projectSourceId, ...view }: Omit<React.ComponentProps<typeof DeploymentDraftView>, 'onChangeOnPage' | 'onSeeOnline'> & Readonly<{ lifetime: ServerAccountScopeLifetime; projectSourceId: string }>) {
    const { draft, onOpenApproval } = view;
    const onChangeOnPage = useChangeOnPage(lifetime, { projectSourceId, environmentId: draft.environmentId, key: draft.key, address: draft.pageAddress ?? null, onOpenApproval });
    const openEditor = useOpenPageEditor(lifetime);
    const { environmentId, key, pageAddress: address } = draft;
    const onSeeOnline = (versionId: string) => {
        if (address) void openEditor({ projectSourceId, environmentId, address, key, look: { versionId, us: true, names: [], share: 0 } }).then((result) => presentPageEditorOpening(result, onOpenApproval));
    };
    return <DeploymentDraftView {...view} {...(onChangeOnPage ? { onChangeOnPage } : {})} {...(address ? { onSeeOnline } : {})} />;
}

function historicalVersion(version: DeploymentVersionView, result: NonNullable<DeploymentVersionView['countedRounds']>[number]): DeploymentVersionView {
    const { comparison, choice } = result;
    return { ...version, changedAtMs: comparison.readAt, test: {
        id: comparison.testId, state: choice.kind === 'keep' ? 'kept' : 'decide', reading: result,
        startedAtMs: null, newVisitorsUntilMs: null, resultOnMs: null, endedAtMs: comparison.readAt,
        shares: [], keptVersionId: choice.kind === 'keep' ? choice.versionId : null,
    } };
}

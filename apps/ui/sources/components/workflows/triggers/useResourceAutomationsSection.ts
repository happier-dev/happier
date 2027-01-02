import * as React from 'react';
import { demoUnavailableError } from '@/sync/runtime/demoUnavailable';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';
import type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { AutomationsSectionProps } from '@happier-dev/plugin-ui/components';
import { readWorkflowTriggerSubjectProjectV1, type WorkflowTriggerListRequestV1, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';

import { presentDocumentShareFailure, useDocumentShareController } from '@/components/sharing/documents/useDocumentShareController';
import type { DocumentAudienceShareResult } from '@/components/sharing/documents/useDocumentShareController';
import { projectSessionAccessAudience } from '@/components/sessions/access/projectSessionAccessEditorSnapshot';
import { presentSessionAccessFailure } from '@/components/sessions/access/presentSessionAccessFailure';
import { useScopedSharingRead } from '@/components/sharing/sharePrincipalNames';
import { createSessionAccessClient, SessionAccessApiError } from '@/sync/api/session/sessionAccessApi';
import { useMachineShareController } from '@/components/sharing/machines/useMachineShareController';
import { useDeploymentAccountController } from '@/components/projects/deployments/useDeploymentProject';
import { useDeploymentEnvironmentRecord } from '@/components/projects/deployments/useDeploymentReads';
import { useProjectSource } from '@/components/projects/sources/useProjectSources';
import { presentProjectSourceReadIssue } from '@/components/projects/sources/projectSourceIssue';
import { usePausedTriggerIds } from '@/components/settings/account/standingPermissions/pausedPermissions';
import { useActiveServerAccountScope, useMachineListForServer } from '@/sync/domains/state/storage';
import { listWorkflowTriggerSets, type addWorkflowTrigger, type WorkflowTriggerWriteResult } from '@/sync/domains/workflows/workflowTriggerActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { accountWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerQuery';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useSessionCollaborationAvailabilityState } from '@/hooks/session/useSessionCollaborationAvailability';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retryServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefProjectKeyById } from '@/sync/domains/workspaces/workspaceRefs';

import { useAccountWorkflowEditor } from './useAccountWorkflowEditor';
import { projectAccountTriggerRows, projectAlsoRunsHereRows, type AccountTriggerRow, type TriggerSubject } from './accountTriggerRows';
import { useWorkflowTriggerSets } from './useWorkflowTriggerSets';
import { readRepositoryTriggerFile } from './sessionTriggerGroups';
import { useSessionWorkflowContext, type SessionWorkflowContextRead } from './useSessionWorkflowContext';
import { useSessionPullRequestTriggerSelection } from './useSessionPullRequestTriggerSelection';
import { useTriggerThenOptions } from './useTriggerThenOptions';
import { createSessionWorkflowSentenceIntent, type SessionWorkflowSentenceOptions, type WorkflowSentenceEditorIntent } from '../authoring/workflowSentenceAuthoring';
import { useProjectedWorkflowActionCatalog, useWorkflowActionCatalog, useWorkflowActionCatalogScope } from '../presentation/useWorkflowActionCatalog';
import { useWorkflowCatalogProjection } from '../presentation/useWorkflowCatalogProjection';
import { describeWorkflowOperationProblem } from '../presentation/workflowProblemPresentation';
import { resolveContextualWorkflowProjectTarget } from '../screens/resolveContextualWorkflowTarget';
import { useWorkflowEditorAccountMemory } from '../screens/useWorkflowEditorAccountMemory';
import { useProjectedWorkflowTriggerEventOptions } from './useWorkflowTriggerEventOptions';
import { resolveWorkflowTriggerAddProject } from './workflowTriggerDraft';
import { WORKFLOW_LINK_CATALOG_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { buildActionWorkflowTriggerStartOptions, buildResourceWorkflowTriggerStartOptions, type ResourceWorkflowTriggerStartOption, type WorkflowLinkTriggerStartOption } from './workflowTriggerStarts';

const NO_SHARED_AUDIENCE: readonly PrincipalRefV1[] = [];
const EMPTY_ROWS: readonly AccountTriggerRow[] = [];
const EMPTY_SETS: readonly WorkflowTriggerSetV1[] = [];
const ACCOUNT_ALL = { scope: 'account_all' } as const;
const EMPTY_WHEN_OPTIONS: readonly ResourceWorkflowTriggerStartOption[] = Object.freeze([]);

type ResourceAutomationLinkInput = Exclude<Parameters<typeof addWorkflowTrigger>[0], Readonly<{ observationOnly: unknown }>>;
type ResourceEventLinkStart = Extract<ResourceWorkflowTriggerStartOption, { relation: 'event' }>;
export type ResourceAutomationLinkDraft = Readonly<Omit<ResourceAutomationLinkInput,
    'project' | 'target' | 'workflow' | 'trigger'> & { workflow: string;
        /** Link authors a new definition; saved revision-bound envelopes are not authoring starts. */
        trigger: Exclude<ResourceAutomationLinkInput['trigger'], Readonly<{ triggerDefinitionEnvelope: unknown }>> }>;
export type ResourceAutomationLinkResult =
    | Readonly<{ ok: true; shared: readonly PrincipalRefV1[]; write: WorkflowTriggerWriteResult }>
    | Readonly<{ ok: false; phase: 'declined'; shared: readonly [] }>
    | (Extract<DocumentAudienceShareResult, { ok: false }> & Readonly<{ phase: 'sharing' }>)
    | Readonly<{ ok: false; phase: 'link'; shared: readonly PrincipalRefV1[]; error: unknown }>;

export type ResourceAutomationsSectionInput = Readonly<{
    subject: AutomationSubjectV1;
    /** A mounted resource borrows its physical host's Account; explicit null never captures focus. */
    accountLifetime?: ServerAccountScopeLifetime | null;
    contextSubjects?: readonly AutomationSubjectV1[];
    /** The physical host's selected catalog Machine, independent of workflow execution placement. */
    machineId?: string;
    /** Execution placement is independent of the selected resource's identity; `null`: a remote workspace, which can't run one. */
    executionContext?: WorkflowProjectTargetV1 | null;
    serverId?: string;
    subjectName?: string;
    deploymentEnvironment?: DeploymentEnvironmentRefV1;
    /** Recipient intent admitted by the accepted Source's grant owner. */
    sourceAudience?: readonly PrincipalRefV1[];
    pullRequestScope?: AutomationsSectionProps['pullRequestScope'];
}>;
type ResourceSectionInput = Omit<ResourceAutomationsSectionInput, 'subject'> & Readonly<{ subject: AutomationSubjectV1 | TriggerSubject }>;
type LegacyResourceAutomationsSectionInput = ResourceSectionInput & Readonly<{ subject: TriggerSubject }>;

export type SelectedAutomationsSectionRead = Readonly<{
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    read: ReturnType<typeof useWorkflowTriggerSets>;
    editor: ReturnType<typeof useAccountWorkflowEditor>;
    /** Exact admitted trigger rows before the editor combines context rows by workflow and author. */
    selectedRows: readonly AccountTriggerRow[];
    rows: readonly AccountTriggerRow[];
    also: readonly AccountTriggerRow[];
    skippedNotSharedCount: number;
}>;

export type ResourceAutomationsSectionRead = SelectedAutomationsSectionRead & Readonly<{
    machineId: string | null;
    project: WorkflowProjectTargetV1 | undefined;
    audience: readonly PrincipalRefV1[] | undefined;
    /** Session lifetime and Channels context stay separate from the selected subject's attachments. */
    session: (SessionWorkflowContextRead & Readonly<{
        createSentenceIntent(options?: SessionWorkflowSentenceOptions): WorkflowSentenceEditorIntent | null;
    }>) | null;
    link: Readonly<{
        setOpen(open: boolean): void;
        whenOptions: readonly WorkflowLinkTriggerStartOption[];
        whenStatus: 'idle' | 'loading' | 'ready' | 'machineOffline' | 'unavailable';
        draft: ResourceAutomationLinkDraft | null;
        setDraft(draft: ResourceAutomationLinkDraft | null, eventStart?: ResourceEventLinkStart): void;
        missingAudience: ReturnType<typeof useDocumentShareController>['missingAudience'];
        audience?: readonly PrincipalRefV1[];
        audienceNames?: ReadonlyMap<string, string>;
        issue: ReturnType<typeof useDocumentShareController>['issue'];
        loading: boolean;
        retryReview(): void;
        retryWhen(): void;
        submit(decision: 'accept' | 'decline'): Promise<ResourceAutomationLinkResult>;
    }>;
}>;

/** The selected read owns membership; every section consumes the same admitted rows and editor. */
type SessionEditorContext = Readonly<{ sessionId: string; sets: readonly WorkflowTriggerSetV1[]; pending: boolean }>;

/**
 * A selected page carries list-safe attachments only; `sets` names what each row runs. A Session's rows read
 * the Session's loaded sets (the same ones its editor and Scheduled use), so an inline target keeps its name.
 */
function useSelectedAutomationRows(sets: readonly WorkflowTriggerSetV1[], attachedPage: ReturnType<typeof useWorkflowTriggerSets>['attachedPage'],
    accountLifetime: ServerAccountScopeLifetime | null | undefined,
    { resolveWorkflowTitle, isWorkflowTitlePending }: Pick<ReturnType<typeof useTriggerThenOptions>,
        'resolveWorkflowTitle' | 'isWorkflowTitlePending'>, setsPending = false,
    repositorySets: readonly WorkflowTriggerSetV1[] = EMPTY_SETS) {
    const accountId = accountLifetime?.scope.accountId;
    const pausedTriggers = usePausedTriggerIds(accountLifetime);
    return React.useMemo(() => {
        const options = { accountId, resolveWorkflowTitle, isWorkflowTitlePending, setsPending, pausedTriggers };
        const attached = attachedPage ? projectAccountTriggerRows({ ...options, sets, attachedPage }) : EMPTY_ROWS;
        if (repositorySets.length === 0) return attached;
        const attachedKey = (row: AccountTriggerRow) => JSON.stringify([row.automationId, row.triggerId]);
        const attachedKeys = new Set(attached.map(attachedKey));
        const repositoryRows = projectAccountTriggerRows({ ...options, sets: repositorySets });
        return [...attached, ...repositoryRows.filter(row => !attachedKeys.has(attachedKey(row)))];
    }, [sets, attachedPage, accountId, resolveWorkflowTitle, isWorkflowTitlePending, setsPending, pausedTriggers, repositorySets]);
}

function useSelectedAutomationsProjection(read: ReturnType<typeof useWorkflowTriggerSets>,
    accountLifetime: ServerAccountScopeLifetime | null | undefined, session?: SessionEditorContext,
    repositorySets: readonly WorkflowTriggerSetV1[] = EMPTY_SETS): SelectedAutomationsSectionRead {
    const sets = session?.sets ?? read.sets;
    const editor = useAccountWorkflowEditor({ read: { ...read, sets }, accountLifetime,
        ...(session ? { lifetimeSessionId: session.sessionId } : {}) });
    const projected = useSelectedAutomationRows(sets, read.attachedPage, accountLifetime, editor, session?.pending, repositorySets);
    const rows = React.useMemo(() => projected.filter(row => row.attachment?.relation !== 'context'), [projected]);
    const also = React.useMemo(() => projectAlsoRunsHereRows(projected.filter(row => row.attachment?.relation === 'context')), [projected]);
    const skippedNotSharedCount = read.attachedPage?.skippedNotSharedCount ?? 0;
    return React.useMemo(
        () => ({ accountLifetime, read, editor, selectedRows: projected, rows, also, skippedNotSharedCount }),
        [accountLifetime, read, editor, projected, rows, also, skippedNotSharedCount],
    );
}

type ActionTriggerPhase = NonNullable<Extract<WorkflowTriggerListRequestV1, { actionId: string }>['phase']>;
const BOTH_PHASES: readonly ActionTriggerPhase[] = ['before', 'after'];

/** Action detail uses one selected page and cursor for its supported phases. */
export function useActionAutomationsSection(props: Readonly<{ actionId: Extract<WorkflowTriggerListRequestV1, { actionId: string }>['actionId'];
    phases?: readonly ActionTriggerPhase[]; accountLifetime: ServerAccountScopeLifetime | null }>): SelectedAutomationsSectionRead & Pick<ResourceAutomationsSectionRead, 'link'> {
    const { accountLifetime, actionId } = props;
    const phases = props.phases ?? BOTH_PHASES;
    const demanded = useLayoutPresentationActive();
    const before = phases.includes('before');
    const after = phases.includes('after');
    const request = React.useMemo(() => before && after ? { actionId }
        : before ? { actionId, phase: 'before' as const } : after ? { actionId, phase: 'after' as const } : null,
    [actionId, before, after]);
    const read = useWorkflowTriggerSets(request, accountLifetime, { demanded });
    const selected = useSelectedAutomationsProjection(read, accountLifetime);
    const [linkOpen, setLinkOpen] = React.useState(false);
    const catalogDemanded = demanded && linkOpen && accountLifetime !== null;
    const actionScope = React.useMemo(() => ({ kind: 'machine' as const, machineId: null,
        serverId: accountLifetime?.scope.serverId }), [accountLifetime]);
    const catalog = useWorkflowActionCatalog(actionScope, 'automation', { enabled: catalogDemanded, accountLifetime });
    const whenStatus = !catalogDemanded ? 'idle' as const
        : catalog.phase === 'error' || catalog.phase === 'unsupported' ? 'unavailable' as const
            : catalog.phase === 'ready' ? 'ready' as const : 'loading' as const;
    const whenOptions = React.useMemo(() => whenStatus === 'ready'
        ? buildActionWorkflowTriggerStartOptions({ actionId, actions: catalog.specs }).filter(option => phases.includes(option.relation))
        : EMPTY_WHEN_OPTIONS, [whenStatus, actionId, catalog.specs, phases]);
    const { link } = useWorkflowLinkController({ subject: null, binding: accountLifetime, demanded, editor: selected.editor,
        setOpen: setLinkOpen, whenOptions, whenStatus, retryWhen: catalog.retry });
    return { ...selected, link };
}

function useResourceAutomationSelection(props: Pick<ResourceSectionInput,
    'serverId' | 'accountLifetime' | 'deploymentEnvironment' | 'contextSubjects'> & Readonly<{ subject: ResourceSectionInput['subject'] | null }>) {
    const activeScope = useActiveServerAccountScope();
    const legacySubject = props.subject && !('serverId' in props.subject) ? props.subject : null;
    const serverId = !props.subject ? undefined
        : 'serverId' in props.subject ? props.subject.serverId
        : props.serverId ?? props.deploymentEnvironment?.serverId ?? activeScope?.serverId;
    const { binding: capturedBinding, resolution } = useServerCredentialAccountScopeBinding(props.accountLifetime === undefined ? serverId : '');
    const binding = props.accountLifetime === undefined ? capturedBinding : props.accountLifetime;
    const accountLifetime = props.accountLifetime !== undefined ? props.accountLifetime : serverId ? binding : undefined;
    const retryAccount = React.useCallback(() => {
        if (serverId) retryServerCredentialAccountScope(serverId);
    }, [serverId]);
    // A Home that can never bind an Account scope (the Demo) carries its typed reason instead of offering a retry.
    const refusedReason = resolution.kind === 'unavailable' ? resolution.reason : undefined;
    const unavailableAccount = accountLifetime === null && resolution.kind !== 'resolving'
        ? refusedReason ? { failure: demoUnavailableError('account') }
            : { retry: resolution.kind === 'unavailable' ? retryAccount : undefined } : undefined;
    const demanded = useLayoutPresentationActive();
    // The retained service page is explicitly its Machine's view; service is not a canonical subject.
    const subject: AutomationSubjectV1 | null = !props.subject ? null
        : 'serverId' in props.subject ? props.subject : !serverId ? null
        : props.subject.kind === 'environment' ? { kind: 'environment', serverId, environmentId: props.subject.environmentId }
            : { kind: 'machine', serverId, machineId: props.subject.machineId };
    const read = useWorkflowTriggerSets(
        subject ? { subject, ...(props.contextSubjects ? { contextSubjects: [...props.contextSubjects] } : {}) } : null,
        accountLifetime, { demanded, unavailableAccount });
    return { subject, serverId, legacySubject, binding, accountLifetime, demanded, read };
}

/**
 * A preview reads the selected attachment page. Only previews that name what runs need Workflow titles and, for an
 * automation holding its own steps, the Session's sets that its Automations page reads too.
 * An exact total needs all attachment pages while the preview is presented.
 */
export function useResourceAutomationPreview(subject: AutomationSubjectV1, options: Readonly<{
    readTitles?: boolean;
    readAllPages?: boolean;
}> = {}) {
    const { readTitles = true, readAllPages = false } = options;
    const { read, accountLifetime, demanded } = useResourceAutomationSelection({ subject });
    const titles = useTriggerThenOptions({ libraryEnabled: false, accountLifetime,
        ...(demanded && readTitles ? { sets: read.sets, attachedPage: read.attachedPage } : {}) });
    const namesOwnSteps = readTitles && subject.kind === 'session'
        && read.attachedPage?.attached.some(row => row.workflowDefinitionId === null) === true;
    const sessionRead = useWorkflowTriggerSets(namesOwnSteps ? { lifetimeSession: { sessionId: subject.sessionId } } : null,
        accountLifetime, { demanded });
    const selectedRows = useSelectedAutomationRows(namesOwnSteps ? sessionRead.sets : read.sets, read.attachedPage,
        accountLifetime, titles, namesOwnSteps && sessionRead.status === 'loading');
    const loadMore = demanded && read.status === 'ready' && read.attachedPage?.nextCursor ? read.loadMore : undefined;
    const loadNextRequiredPage = readAllPages ? loadMore : undefined;
    React.useEffect(() => {
        loadNextRequiredPage?.();
    }, [loadNextRequiredPage]);
    return {
        selectedRows, status: read.status, hasReadPage: read.attachedPage !== undefined, isComplete: read.attachedPage?.nextCursor === null,
        ...(demanded && read.status === 'failed' && read.retryable !== false ? { retry: read.retry } : {}),
        ...(loadMore ? { loadMore } : {}),
    };
}

const EMPTY_MACHINE_IDS: readonly string[] = [];
const IDLE_DEPLOYMENT_DEMAND = Object.freeze({ mounted: false, visible: false, focused: false });
const ACTIVE_DEPLOYMENT_DEMAND = Object.freeze({ mounted: true, visible: true, focused: true });

export type ResourceDeferredLinkControllerInput = Readonly<{
    subject: AutomationSubjectV1 | null;
    subjectName?: string;
    sourceAudience?: readonly PrincipalRefV1[];
    serverId: string | undefined;
    contextSubjects?: readonly AutomationSubjectV1[];
    binding: ServerAccountScopeLifetime | null | undefined;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    demanded: boolean;
    catalogDemanded: boolean;
    actionCatalog: ReturnType<typeof useProjectedWorkflowActionCatalog>;
    eventCatalog: ReturnType<typeof useProjectedWorkflowTriggerEventOptions>;
    editor: SelectedAutomationsSectionRead['editor'];
    project?: WorkflowProjectTargetV1;
    setOpen: ResourceAutomationsSectionRead['link']['setOpen'];
}>;

/** The 9 FIN-owned Link/Sharing/Deployment hooks; mounted on demand when ResourceLinkWorkflowSheet is open. */
export function useResourceWorkflowLinkState(input: ResourceDeferredLinkControllerInput) {
    const { subject, subjectName, sourceAudience, serverId, contextSubjects, binding, accountLifetime,
        demanded, catalogDemanded, actionCatalog, eventCatalog, editor, project, setOpen } = input;
    const eventsReady = eventCatalog.status === 'ready'
        || (eventCatalog.status === 'idle' && actionCatalog.machineId === null);
    const catalogMachineIds = React.useMemo(
        () => (catalogDemanded && actionCatalog.machineId ? [actionCatalog.machineId] : EMPTY_MACHINE_IDS),
        [catalogDemanded, actionCatalog.machineId],
    );
    const [catalogMachine] = useMachinePresenceSummaries(serverId, catalogMachineIds, accountLifetime);
    const whenStatus = !catalogDemanded ? 'idle'
        : actionCatalog.phase === 'ready' && eventsReady ? 'ready'
            : catalogMachine?.reachability === 'unreachable' ? 'machineOffline'
                : actionCatalog.phase === 'error' || actionCatalog.phase === 'unsupported' || eventCatalog.status === 'unavailable' ? 'unavailable'
                    : eventCatalog.status === 'idle' && !eventsReady ? 'idle' : 'loading';
    const whenOptions = React.useMemo(() => whenStatus === 'ready' && subject
        ? buildResourceWorkflowTriggerStartOptions({ subject, contextSubjects, actions: actionCatalog.specs,
            events: eventCatalog.events, machineId: actionCatalog.machineId }) : EMPTY_WHEN_OPTIONS,
    [whenStatus, subject, contextSubjects, actionCatalog.specs, eventCatalog.events, actionCatalog.machineId]);
    const retryWhen = useEventCallback(() => {
        if (whenStatus !== 'unavailable') return;
        if (actionCatalog.phase === 'error' || actionCatalog.phase === 'unsupported') actionCatalog.retry();
        else if (eventCatalog.status === 'unavailable') eventCatalog.retry();
    });
    // A native Source host remains the reader even while its roster is unavailable.
    return useWorkflowLinkController({ subject, subjectName,
        ...(sourceAudience !== undefined ? { sourceAudience } : {}),
        binding, demanded, catalogDemanded, editor, project, catalogMachineId: actionCatalog.machineId, setOpen, whenOptions, whenStatus, retryWhen });
}

export type ResourceAutomationsSectionDeferredRead = SelectedAutomationsSectionRead & Readonly<{
    machineId: string | null;
    project?: WorkflowProjectTargetV1;
    session: ResourceAutomationsSectionRead['session'];
    setLinkOpen: ResourceAutomationsSectionRead['link']['setOpen'];
    deferredLink: ResourceDeferredLinkControllerInput;
}>;

/** Resource section data without eagerly mounting the 9 Link/Sharing/Deployment hooks while Link sheet is closed. */
export function useResourceAutomationsSectionDeferred(
    props: Omit<ResourceSectionInput, 'subject'> & Readonly<{ subject: ResourceSectionInput['subject'] | null; accountDestinationsDemanded?: boolean }>,
): ResourceAutomationsSectionDeferredRead {
    const { subject, serverId, legacySubject, binding, accountLifetime, demanded, read } = useResourceAutomationSelection(props);
    const pullRequestScope = subject?.kind === 'session' ? props.pullRequestScope : undefined;
    const sessionContext = useSessionWorkflowContext(subject?.kind === 'session' ? subject.sessionId : null,
        { demanded, accountDemanded: pullRequestScope ? false : props.accountDestinationsDemanded, accountLifetime });
    const scoped = useSessionPullRequestTriggerSelection({ scope: pullRequestScope, attachments: read.attachedPage,
        sessionRead: sessionContext.read, lifetime: accountLifetime, demanded });
    const scopedRetry = useEventCallback(() => { read.retry(); scoped.retry(); });
    const projectKey = subject?.kind === 'project' ? subject.projectKey : undefined;
    // The Workflows library's Account read opens file recipes and their saved checkout.
    const repositoryRead = useWorkflowTriggerSets(projectKey === undefined ? null : ACCOUNT_ALL, accountLifetime, { demanded });
    const accountScope = accountLifetime?.scope;
    const workspaceRefs = useProjectAccountRows(rows => rows && areServerAccountScopesEqual(rows.scope, accountScope)
        ? rows.workspaceRefs : undefined, demanded && projectKey !== undefined);
    const repositorySets = React.useMemo(() => {
        if (projectKey === undefined || !workspaceRefs) return EMPTY_SETS;
        return accountWorkflowTriggerSets(repositoryRead.sets).filter(set => {
            const workspaceRefId = set.project?.workspaceRefId;
            return workspaceRefId !== undefined && readRepositoryTriggerFile(set) !== null
                && set.triggers.length > 0
                && resolveWorkspaceRefProjectKeyById(workspaceRefs, workspaceRefId, accountScope?.serverId) === projectKey;
        });
    }, [projectKey, workspaceRefs, repositoryRead.sets, accountScope?.serverId]);
    const projectSets = React.useMemo(() => {
        if (projectKey === undefined || repositoryRead.sets.length === 0) return read.sets;
        // The subject page supplies attachment summaries. The Account read also has their full sets.
        const attachedIds = new Set(read.attachedPage?.attached.map(row => row.automationId));
        const sets = new Map(repositorySets.map(set => [set.automationId, set]));
        for (const set of repositoryRead.sets) {
            if (attachedIds.has(set.automationId)) sets.set(set.automationId, set);
        }
        for (const set of read.sets) sets.set(set.automationId, set);
        return [...sets.values()];
    }, [projectKey, read.attachedPage, read.sets, repositoryRead.sets, repositorySets]);
    const retryProject = useEventCallback(() => { read.retry(); repositoryRead.retry(); });
    const selectedRead = pullRequestScope ? { ...read, attachedPage: scoped.page,
        status: read.status === 'ready' ? scoped.status : read.status, failure: read.failure ?? scoped.failure, retry: scopedRetry }
        : projectKey !== undefined ? { ...read, sets: projectSets, status: read.status === 'ready' ? repositoryRead.status : read.status,
            failure: read.failure ?? repositoryRead.failure, retry: retryProject }
        : read;
    const selected = useSelectedAutomationsProjection(selectedRead, accountLifetime,
        subject?.kind === 'session' ? { sessionId: subject.sessionId, sets: sessionContext.sets, pending: sessionContext.read.status === 'loading' } : undefined,
        repositorySets);
    const { editor } = selected;
    const legacyMachineId = legacySubject?.machineId;
    const project = React.useMemo(() => props.executionContext ?? (legacyMachineId ? { machineId: legacyMachineId, directory: '~' } : undefined),
        [props.executionContext, legacyMachineId]);
    const createSentenceIntent = React.useCallback((options?: SessionWorkflowSentenceOptions) => subject?.kind === 'session'
        ? createSessionWorkflowSentenceIntent({ name: props.subjectName ?? '', project,
            session: { subject, ...(Array.isArray(sessionContext.pullRequestLinks)
                ? { pullRequestLinks: sessionContext.pullRequestLinks } : {}) } }, options) : null,
    [subject, props.subjectName, project, sessionContext.pullRequestLinks]);
    const session = subject?.kind === 'session' ? { ...sessionContext, createSentenceIntent } : null;
    const actionScope = React.useMemo(() => subject?.kind === 'session'
        ? { kind: 'session' as const, sessionId: subject.sessionId, serverId }
        : { kind: 'machine' as const, machineId: props.machineId ?? project?.machineId ?? (subject?.kind === 'machine' ? subject.machineId : null), serverId },
    [subject?.kind, subject?.kind === 'session' ? subject.sessionId : null,
        subject?.kind === 'machine' ? subject.machineId : null, props.machineId, project?.machineId, serverId]);
    const [linkOpen, setLinkOpen] = React.useState(false);
    const catalogDemanded = demanded && linkOpen && subject !== null && accountLifetime !== null;
    const catalogScope = useWorkflowActionCatalogScope(actionScope, { enabled: catalogDemanded, accountLifetime });
    const catalog = useWorkflowCatalogProjection(catalogScope, WORKFLOW_LINK_CATALOG_SECTIONS);
    const actionCatalog = useProjectedWorkflowActionCatalog(catalogScope, 'automation', catalog);
    const eventCatalog = useProjectedWorkflowTriggerEventOptions(catalogScope, catalog);
    const deferredLink = React.useMemo<ResourceDeferredLinkControllerInput>(() => ({
        subject,
        subjectName: props.subjectName,
        ...('sourceAudience' in props ? { sourceAudience: props.sourceAudience } : {}),
        serverId,
        contextSubjects: props.contextSubjects,
        binding,
        accountLifetime,
        demanded,
        catalogDemanded,
        actionCatalog,
        eventCatalog,
        editor,
        project,
        setOpen: setLinkOpen,
    }), [subject, props.subjectName, props.sourceAudience, serverId, props.contextSubjects, binding, accountLifetime,
        demanded, catalogDemanded, actionCatalog, eventCatalog, editor, project]);
    return React.useMemo(
        () => ({ ...selected, machineId: actionCatalog.machineId, project, session, setLinkOpen, deferredLink }),
        [selected, actionCatalog.machineId, project, session, deferredLink],
    );
}

/** Resource section data and mutations, consuming the incumbent read and presentation lifetimes. */
export function useResourceAutomationsSection(props: LegacyResourceAutomationsSectionInput): ResourceAutomationsSectionRead & { project: WorkflowProjectTargetV1 };
export function useResourceAutomationsSection(props: ResourceAutomationsSectionInput): ResourceAutomationsSectionRead;
export function useResourceAutomationsSection(props: ResourceSectionInput): ResourceAutomationsSectionRead;
export function useResourceAutomationsSection(props: ResourceSectionInput): ResourceAutomationsSectionRead {
    const { setLinkOpen: _setLinkOpen, deferredLink, ...base } = useResourceAutomationsSectionDeferred(props);
    const { link, audience } = useResourceWorkflowLinkState(deferredLink);
    return { ...base, project: base.project, audience, link };
}

/** Resource and Action hosts link through the same trigger writer and optional grant review. */
function useWorkflowLinkController(input: Readonly<{
    subject: AutomationSubjectV1 | null; subjectName?: string; sourceAudience?: readonly PrincipalRefV1[];
    binding: ServerAccountScopeLifetime | null | undefined; demanded: boolean; catalogDemanded?: boolean;
    editor: SelectedAutomationsSectionRead['editor']; project?: WorkflowProjectTargetV1;
    catalogMachineId?: string | null;
    setOpen: ResourceAutomationsSectionRead['link']['setOpen'];
    whenOptions: readonly WorkflowLinkTriggerStartOption[]; whenStatus: ResourceAutomationsSectionRead['link']['whenStatus'];
    retryWhen(): void;
}>) {
    const { subject, subjectName, sourceAudience, binding, demanded, editor, project, catalogMachineId, whenOptions, whenStatus, retryWhen } = input;
    const [linkDraft, setLinkDraft] = React.useState<ResourceAutomationLinkDraft | null>(null);
    const current = React.useRef({ draft: linkDraft, binding, demanded });
    current.current = { draft: linkDraft, binding, demanded };
    const setDraft = React.useCallback((draft: ResourceAutomationLinkDraft | null, eventStart?: ResourceEventLinkStart) => {
        // Setup configures the source. The selected start supplies the resource the Event actually observes.
        setLinkDraft(draft && subject && (draft.trigger.kind === 'pluginEvent'
            || (draft.trigger.kind === 'action' && !('consentFor' in draft.trigger)))
            ? { ...draft, trigger: { ...draft.trigger,
                subject: draft.trigger.kind === 'pluginEvent' ? eventStart?.subject ?? subject : subject } } : draft);
    }, [subject]);

    const workflow = linkDraft ? parseWorkflowDefinitionRefV1(linkDraft.workflow) : null;
    // The catalog Machine configures the watcher. Executable Events may need a separate Workflow project.
    const needsEventProject = project === undefined && linkDraft?.trigger.kind === 'pluginEvent'
        && linkDraft.lifetimeSession === undefined && readWorkflowTriggerSubjectProjectV1(linkDraft.trigger) === undefined;
    const pluginEventPlaceLifetime = demanded && project === undefined
        && (needsEventProject || (input.catalogDemanded && whenOptions.some(option => option.relation === 'event')))
        ? binding ?? null : null;
    const placementMachines = useMachineListForServer(pluginEventPlaceLifetime?.scope.serverId ?? '');
    const { recentMachinePaths, workflowProjectTargetsByDefinitionId } = useWorkflowEditorAccountMemory(pluginEventPlaceLifetime, { workspaceRefs: false });
    const needsAudience = workflow?.kind === 'artifact' && subject !== null;
    const warmAudience = needsAudience || (input.catalogDemanded === true && subject !== null);
    const machineId = subject?.kind === 'machine' ? subject.machineId : '';
    const machineSubject = subject?.kind === 'machine';
    const machineSharing = useMachineShareController({ machineId,
        machineName: subjectName ?? machineId,
        scope: demanded && warmAudience && machineSubject && binding ? binding.scope : null });
    const profileSubject = subject?.kind === 'approvalProfile';
    const profileSharing = useDocumentShareController(demanded && warmAudience && profileSubject && binding
        ? { scope: binding.scope, artifactId: subject.profileId, kind: 'approval-profile.v1' } : null);
    const sessionId = demanded && binding && (workflow?.kind === 'artifact' || input.catalogDemanded === true) && sourceAudience === undefined
        && subject?.kind === 'session' ? subject.sessionId : null;
    const sessionAvailability = useSessionCollaborationAvailabilityState(sessionId ? binding?.scope.serverId ?? '' : '');
    const sessionAudience = useScopedSharingRead(sessionAvailability === 'available' ? sessionId : null,
        binding?.scope.serverId ?? null, async (scope, signal, isCurrent) => {
        if (!sessionId || !binding?.isCurrent() || !areServerAccountScopesEqual(binding.scope, scope)) return undefined;
        const snapshot = await createSessionAccessClient({ sessionId, scope, signal, availability: 'available',
            isCurrent: () => isCurrent() && binding.isCurrent() }).list();
        return projectSessionAccessAudience(snapshot, scope.accountId);
    });
    // A Workbench subject supplies the Environment identity. The admitted Environment supplies its Source.
    const environmentId = demanded && warmAudience && !('sourceAudience' in input) && subject?.kind === 'database'
        && (subject.target.kind === 'environment' || subject.target.kind === 'managed_deployment') && binding?.isCurrent()
        && areServerProfileIdentifiersEquivalent(subject.serverId, binding.scope.serverId) ? subject.target.environmentId : null;
    const readsEnvironment = environmentId !== null;
    const environmentDemand = readsEnvironment ? ACTIVE_DEPLOYMENT_DEMAND : IDLE_DEPLOYMENT_DEMAND;
    const deployment = useDeploymentAccountController(binding ?? null, readsEnvironment, environmentDemand);
    const environment = useDeploymentEnvironmentRecord(deployment, environmentId, environmentDemand);
    const projectSourceId = environment.snapshot.status === 'ready' ? environment.snapshot.value?.environment.projectSourceId ?? null : null;
    const databaseSource = useProjectSource(projectSourceId ? binding ?? null : null, projectSourceId);
    // These subject identities have no shared grant roster. Environment-bound
    // databases still use their containing Source's audience.
    const privateSubject = subject?.kind === 'project' || subject?.kind === 'healthCheck' || subject?.kind === 'plugin'
        || (subject?.kind === 'database' && (subject.target.kind === 'worktree' || subject.target.kind === 'connection' || subject.target.kind === 'manual'));
    const audience = machineSubject ? machineSharing.audience : profileSubject ? profileSharing.audience
        : sourceAudience ?? (privateSubject ? NO_SHARED_AUDIENCE : databaseSource.audience ?? sessionAudience.value ?? undefined);
    const review = useDocumentShareController(demanded && binding && workflow?.kind === 'artifact'
        && audience && audience.length > 0 ? { scope: binding.scope, artifactId: workflow.artifactId,
            requestedAudience: audience } : null);
    const sourceSharing = machineSubject ? machineSharing : profileSubject ? profileSharing : null;
    const sessionIssue = React.useMemo(() => {
        if (sessionAudience.failure) return presentSessionAccessFailure(sessionAudience.failure.error);
        if (sessionId !== null && sessionAvailability === 'unavailable') {
            return presentSessionAccessFailure(new SessionAccessApiError('session_access_sharing_unavailable'));
        }
        return undefined;
    }, [sessionAudience.failure, sessionId, sessionAvailability]);
    const databaseIssue = React.useMemo(() => {
        const environmentFailure = environment.snapshot.failure;
        if (environmentFailure) return { ...presentDocumentShareFailure(environmentFailure.code), retryable: environmentFailure.retryable };
        if (!databaseSource.issue || databaseSource.audience !== undefined || !binding) return undefined;
        const homeName = getServerProfileById(binding.scope.serverId)?.name ?? binding.scope.serverId;
        const issue = presentProjectSourceReadIssue(databaseSource.issue, homeName);
        return { code: databaseSource.issue, message: issue?.description ?? issue?.title
            ?? describeWorkflowOperationProblem('source_unavailable').message, retryable: databaseSource.status === 'offline' };
    }, [environment.snapshot.failure, databaseSource.issue, databaseSource.audience, databaseSource.status, binding]);
    const databaseLoading = readsEnvironment && (environment.snapshot.status === 'idle' || environment.snapshot.status === 'loading'
        || (projectSourceId !== null && (databaseSource.status === 'initial' || databaseSource.status === 'loading')));
    const sourceLoading = needsAudience && (
        (linkDraft !== null && sourceSharing?.loading === true)
        || (sessionId !== null && (sessionAvailability === 'loading' || sessionAudience.resolving))
        || databaseLoading
    );
    const sourceIssue = !needsAudience ? undefined : (sourceSharing?.issue ?? sessionIssue ?? databaseIssue
        ?? (audience === undefined && !sourceLoading
            ? { code: 'source_unavailable', message: describeWorkflowOperationProblem('source_unavailable').message, retryable: false }
            : undefined));
    const reviewIssue = needsAudience ? (sourceIssue ?? review.issue) : undefined;
    const reviewLoading = needsAudience && (sourceLoading || review.loading);
    const retryDatabaseSource = environment.snapshot.failure?.retryable ? environment.refresh
        : databaseSource.status === 'offline' ? databaseSource.resolveSource : undefined;
    const retryReview = sourceSharing?.issue ? sourceSharing.retryContent : sessionIssue ? sessionAudience.retry
        : retryDatabaseSource ?? review.retryContent;
    const submitLink = React.useCallback(async (decision: 'accept' | 'decline'): Promise<ResourceAutomationLinkResult> => {
        if (decision === 'decline') return { ok: false, phase: 'declined', shared: [] };
        // Catalog Workflows have no Artifact grant roster; their ordinary trigger admission
        // owns availability. Only a saved Artifact can require audience sharing here.
        const isCurrent = () => current.current.draft === linkDraft
            && current.current.binding === binding && current.current.demanded && binding?.isCurrent() !== false;
        const scopeChanged = () => ({ ok: false as const, phase: 'sharing' as const, shared: NO_SHARED_AUDIENCE,
            error: presentDocumentShareFailure('action_account_scope_changed') });
        if (!isCurrent()) return scopeChanged();
        if (reviewIssue) return { ok: false, phase: 'sharing', shared: NO_SHARED_AUDIENCE, error: reviewIssue };
        const sharing: DocumentAudienceShareResult = needsAudience && audience?.length !== 0
            ? await review.shareMissingAudience() : { ok: true, shared: NO_SHARED_AUDIENCE };
        if (!sharing.ok) return { ...sharing, phase: 'sharing' };
        if (!isCurrent()) return { ...scopeChanged(), shared: sharing.shared };
        try {
            if (!linkDraft) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
            let executionProject: ReturnType<typeof resolveWorkflowTriggerAddProject> = project;
            if (needsEventProject) {
                const sets = await listWorkflowTriggerSets({ workflow: linkDraft.workflow }, { accountLifetime: binding });
                if (!isCurrent()) return { ...scopeChanged(), shared: sharing.shared };
                const set = accountWorkflowTriggerSets(sets)[0] ?? null;
                const authoredProject = workflowProjectTargetsByDefinitionId[linkDraft.workflow] ?? resolveContextualWorkflowProjectTarget({
                    machines: placementMachines ?? [], scope: pluginEventPlaceLifetime?.scope, recentMachinePaths,
                });
                executionProject = resolveWorkflowTriggerAddProject(set, authoredProject, false);
            }
            const targetMachineId = project?.machineId ?? catalogMachineId ?? null;
            const write = await editor.add(
                { ...linkDraft, ...(executionProject ? { project: executionProject } : {}) },
                binding,
                targetMachineId ? { externalActionTarget: { kind: 'machine', machineId: targetMachineId } } : undefined,
                // Keep the draft identity independent of the resolved execution placement.
                linkDraft,
            );
            return { ok: true, shared: sharing.shared, write };
        } catch (error) {
            return { ok: false, phase: 'link', shared: sharing.shared, error };
        }
    }, [linkDraft, needsAudience, audience, reviewIssue, review.shareMissingAudience, editor.add, project, catalogMachineId, binding,
        needsEventProject, placementMachines, pluginEventPlaceLifetime, recentMachinePaths, workflowProjectTargetsByDefinitionId]);
    const missingAudience = workflow && (!needsAudience || audience?.length === 0) ? NO_SHARED_AUDIENCE : review.missingAudience;
    const audienceNames = machineSubject ? machineSharing.audienceNames : undefined;
    const link = React.useMemo<ResourceAutomationsSectionRead['link']>(() => ({ setOpen: input.setOpen, whenOptions, whenStatus, draft: linkDraft, setDraft,
        missingAudience, audience, audienceNames, issue: reviewIssue, loading: reviewLoading,
        retryReview, retryWhen, submit: submitLink }),
    [input.setOpen, whenOptions, whenStatus, linkDraft, setDraft, missingAudience, audience, audienceNames, reviewIssue, reviewLoading, retryReview, retryWhen, submitLink]);
    return React.useMemo(() => ({ link, audience }), [link, audience]);
}

import * as React from 'react';
import { ApprovalPostThreads } from './ApprovalPostThreads';
import { MessageActionApprovalFields } from './MessageActionApprovalFields';
import type { MessageActionReferenceV1 } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { View, type LayoutChangeEvent, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    HappierApprovalFieldEntries,
    HappierApprovalFields,
    HappierApprovalFirstFactContext,
    HappierDisclosureToggle,
    joinHappierFacts,
    type HappierApprovalFieldResolve,
    type HappierApprovalFieldRow,
    type HappierApprovalFieldsLook,
    type HappierApprovalFieldsTextRender,
} from '@happier-dev/plugin-ui/presentation';
import { resolvePartialMachineReferenceReviewReaderV1 } from '@happier-dev/protocol/machines/machineReferenceCensusV1';

import { isApprovalPageAccessRow, TARGET_ACTION_ANSWERING_APP_FIELD_PATH } from '@happier-dev/protocol/actions/actionApprovalPresentation';

import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { FieldLayout, FieldValue } from '@/components/ui/lists/FieldRow';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { TechnicalDetailsDisclosure, type TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { useEnvironmentName } from '@/components/projects/deployments/useEnvironmentName';
import { readPluginUiHostTypography } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { localizeBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';
import { useWorkflowReferenceDefinition } from '@/components/workflows/presentation/useWorkflowReferenceDefinition';
import { useHeldWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSetsById';
import {
    describeApprovalRequestFields,
    readSavedTriggerApproval,
    readTriggerStandingApproval,
    readPluginEventTriggerApprovalEnvironmentId,
    readPluginEventTriggerApprovalSummary,
    readDatabaseChangeApprovalTarget,
    readTriggerUpdateApprovalAutomationId,
    presentTriggerUpdateAutomationName,
    isPermissionFieldPath,
} from './approvalFieldValues';
import { presentPluginInstallApprovalRows } from './pluginInstallApprovalFacts';
import { useApprovalReferenceReading, type ApprovalReferenceReading } from './approvalReferenceReading';
import { readActionApprovalSubject } from './actionApprovalPresentation';
import {
    isUnnamedApprovalReference,
    isValueNamedBySummary,
    nameApprovalReferenceLabel,
    presentRequestFields,
    readSharedDocumentId,
    readSharedItemCollection,
    readApprovalFieldLabel,
    readRequestHomeAlias,
    readableApprovalReferenceText,
    toSharedFieldRow,
    UNNAMED_REFERENCE_VALUE,
    type ApprovalFieldExtras,
    type ApprovalFieldRow,
    type ApprovalFieldsPresentation,
    type ApprovalFieldsRequest,
    type ApprovalReference,
    type ApprovalValueSource,
    isUnansweredRow,
} from './approvalFieldRows';
import type { ApprovalHomeAccountSubject } from './approvalRequestTitle';
import { DATABASE_CONNECTION_COLLECTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readBundledPluginName, resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import { useArtifact, useAutomation } from '@/sync/store/hooks';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { navigateToSession } from '@/hooks/session/useNavigateToSession';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useOptionalAuth } from '@/auth/context/AuthContext';
import type { DatabaseTargetV1 } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import { MachineGuardCeilingApprovalFields } from './MachineGuardCeilingApprovalFields';
import { CrewApprovalFields, isCrewWrite } from './CrewApprovalFields';
import { DeploymentEnvironmentApprovalFields, DeploymentNewEnvironmentApprovalFields, readDeploymentRequestEnvironmentId,
    readDeploymentRequestNewEnvironment } from './DeploymentEnvironmentApprovalFields';
import { DiscussionReplyApprovalFields } from './DiscussionReplyApprovalFields';
import { SessionStartApprovalFields } from './SessionStartApprovalFields';
import { SecondOpinionApprovalFields } from './SecondOpinionApprovalFields';
import { DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/idsV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewApplyApprovalFields } from './ReviewApplyApprovalFields';
import { isDiscussionReplyActionIdV1 } from '@happier-dev/protocol/discussions';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getHomeSettingsSnapshot, subscribeHomeSettingsSnapshots } from '@/sync/store/home/governance/homeSettingsSnapshots';
import type { HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';

/** A row is the request's permission when its argument is, or when it sets an approval profile inside a group (a Project's Session defaults, VC p73). */
/** What a folded card never folds away: the people every new Review will wait for, the permission it asks for, the App it will run in, the Agent it starts, a machine it makes,
 * what a page it places may reach and do, and the administrator access a machine gets (approving its creation also answers the step that sets it), beside the access it has now. */
function isStandingRow(row: ApprovalFieldRow): boolean {
    return row.lead === true || row.path === 'requiredReviewerAccountIds'
        || row.kind === 'value' && row.entries?.some(entry => entry.label === 'reviewWalkthrough.requiredPeople.title') === true
        || row.kind === 'value' && row.reference?.kind === 'machinePreset' && row.reference.makesMachine === true
        || row.path === TARGET_ACTION_ANSWERING_APP_FIELD_PATH || row.path === 'agentTarget'
        || row.path === 'backendTarget' || row.path === 'backendTargetKeys'
        || row.path === 'enrollmentIdentity.adminAccessAtCreation' || row.path === 'presetAdminAccess'
        || row.path === 'adminAccess.mode' || row.path === 'expectedAdminAccess.mode' || isPermissionRow(row) || isApprovalPageAccessRow(row);
}
/** How many matches of one lifted operand a folded card names before "and N more". */
const LEAD_LIST_LIMIT = 3;
/** An answer means nothing without its question: that comes first, and a decision that answers nothing stands beneath it. */
function leadWithQuestion(rows: readonly ApprovalFieldRow[]): readonly ApprovalFieldRow[] {
    const asked = rows.find(row => row.kind === 'structuredAnswers');
    if (!asked) return rows;
    const unanswered = isUnansweredRow(asked);
    return [asked, ...rows.filter(row => row !== asked).map(row => unanswered && row.kind === 'value' && row.path === 'decision' ? { ...row, lead: true as const } : row)];
}
function isPermissionRow(row: ApprovalFieldRow): boolean {
    return row.kind === 'value' && (isPermissionFieldPath(row.path)
        || row.entries?.some(entry => entry.reference?.kind === 'approvalProfile') === true);
}

function readMachineReferenceTechnicalLines(request?: ApprovalFieldsRequest): readonly TechnicalDetailsLine[] {
    if (!request) return [];
    const cause = resolvePartialMachineReferenceReviewReaderV1(request.actionId)?.(request.preview)?.failureCause;
    if (!cause) return [];
    const lines: TechnicalDetailsLine[] = [];
    if (cause.errorCode) lines.push({
        key: 'machine-references-cause-code', label: t('approvals.failureTechnicalLabels.causeCode'), value: cause.errorCode,
    });
    if ('nativeErrorReason' in cause && cause.nativeErrorReason) lines.push({
        key: 'machine-references-reason', label: t('approvals.failureTechnicalLabels.reason'), value: cause.nativeErrorReason,
    });
    return lines;
}

export { demoteAskingSessionTarget, demoteOpaqueValues, demoteSelfReferences, isValueNamedBySummary, readableApprovalReferenceText } from './approvalFieldRows';
export type { ApprovalFieldExtras, ApprovalFieldsPresentation, ApprovalFieldsRequest } from './approvalFieldRows';

const EXACT_READ = { exactRead: true } as const;

/**
 * Core's binding of the shared approval fields (`HappierApprovalFields`, plugin-ui): the arguments an approval
 * would run with. `card` (default) is the self-contained table a transcript prompt shows; `page` is the approval
 * page's "Details" section, in the page's own section and row anatomy (one row per argument: its name, then its
 * value). Core reads its references by name here; the anatomy is the shared owner's.
 */
export const ActionApprovalFieldsCard = React.memo(function ActionApprovalFieldsCard(props: Readonly<{
    presentation: ApprovalFieldsPresentation;
    /** The incumbent name already opened by this native confirmation's Save admission. */
    presetSubject?: Readonly<{ reference: Extract<ApprovalReference, { kind: 'machinePreset' }>; name: string }>;
    /** The retained page already reads this exact account for its title. */
    homeAccountSubject?: ApprovalHomeAccountSubject;
    /** The original request supplies identity for domain-owned live review facts. */
    request?: ApprovalFieldsRequest;
    /** The database a retained plugin request changes; a reviewed invocation supplies its own through `request`. */
    databaseTarget?: DatabaseTargetV1 | null;
    messageActionReference?: MessageActionReferenceV1;
    homeUnavailable?: boolean;
    anatomy?: 'card' | 'page';
    /** The approval's Home: a value that is one of its sessions (or a Home) reads by its name. */
    serverId?: string | null;
    /** The exact identity of a Home this device cannot name; its own line never says it, so it waits here. */
    homeIdentity?: string;
    /** A failure's code the page keeps behind this same disclosure, after the arguments' own lines. */
    failureCode?: string;
    /** The executor's own words for that failure, kept in the same disclosure ahead of its code. */
    failureMessage?: string;
    /** Typed failure facts from the shared presenter, alongside the arguments' technical lines. */
    failureTechnicalDetails?: readonly ApprovalTechnicalLine[];
    /** The call's raw output, kept in the same disclosure when its row defers to this card (a declined request). */
    outputText?: string;
    /** Card only: the arguments start behind their "Details" line (a phone's inline prompt keeps its decision in view). */
    collapsed?: boolean;
    /** Folded card only: what was asked is settled, so no fact leads and every one waits behind "Details". */
    settled?: boolean;
    /** Folded card only: the summary sentence the card already reads; a fact whose value it names is not said again. */
    summary?: string | null;
    /**
     * A page opened on its own (a tool call's details) mounts no Session list, so a Session argument
     * settles by one exact read instead of waiting on a list that never loads.
     */
    exactSessionReads?: boolean;
    /** Page only: the section's title when these fields are not the request's arguments (a call's Result). */
    title?: string;
    /** Page only: the sentence above the rows when the title alone does not say what they mean. */
    description?: string;
    /**
     * `diagnostics`: the person's own confirmation keeps Technical details only for what they can act on (a refusal's
     * cause, a failure, an output), as the quiet inline toggle under the facts. The identifiers behind names and the
     * request's declared technical operands stay out. `all` (default): a retained approval keeps every exact value.
     */
    technical?: 'all' | 'diagnostics';
    testID?: string;
}>) {
    const [detailsOpen, setDetailsOpen] = React.useState(props.collapsed !== true);
    const viewer = useAccountSettingsScope();
    const onOwnHome = Boolean(viewer && props.serverId && areServerProfileIdentifiersEquivalent(viewer.serverId, props.serverId));
    const sharedDocument = useArtifact(onOwnHome ? readSharedDocumentId(props.presentation) : null);
    const language = usePreferredLanguage();
    const itemPluginId = readSharedItemCollection(props.presentation)?.pluginId ?? null;
    const itemPluginName = useAppShellPluginUiProjection(value => itemPluginId === null ? null
        : resolveInstalledPluginText(itemPluginId, 'displayName', value.pluginUiProjection?.installedPackagesById[itemPluginId]?.displayName)
            ?? readBundledPluginName(itemPluginId));
    const presentation = React.useMemo(() => presentRequestFields(props.presentation, props.request, props.serverId, viewer, sharedDocument, itemPluginName),
        [itemPluginName, language, props.presentation, props.request, props.serverId, sharedDocument, viewer]);
    const reading = { ...props, presentation, detailsOpen, setDetailsOpen };
    // Which database changes is what the person decides, so it also leads a folded card.
    const databaseTarget = React.useMemo(() => props.databaseTarget ?? (props.request ? readDatabaseChangeApprovalTarget(props.request) : null),
        [props.databaseTarget, props.request]);
    if (props.messageActionReference) return (
        <MessageActionApprovalFields presentation={presentation} reference={props.messageActionReference} serverId={props.serverId ?? null}
            homeUnavailable={props.homeUnavailable}>
            {presentation => databaseTarget
                ? <DatabaseChangeApprovalFields {...reading} presentation={presentation} target={databaseTarget} />
                : <ApprovalFieldsReading {...reading} presentation={presentation} />}
        </MessageActionApprovalFields>
    );
    if (databaseTarget) return <DatabaseChangeApprovalFields {...reading} target={databaseTarget} />;
    const deploymentEnvironmentId = props.request ? readDeploymentRequestEnvironmentId(props.request) : null;
    if (deploymentEnvironmentId && props.serverId) return (
        <DeploymentEnvironmentApprovalFields environmentId={deploymentEnvironmentId} serverId={props.serverId} presentation={presentation}>
            {presentation => <ApprovalFieldsReading {...reading} presentation={presentation} />}
        </DeploymentEnvironmentApprovalFields>
    );
    const newEnvironment = props.request ? readDeploymentRequestNewEnvironment(props.request) : null;
    if (newEnvironment && props.serverId) return (
        <DeploymentNewEnvironmentApprovalFields {...newEnvironment} serverId={props.serverId} presentation={presentation}>
            {presentation => <ApprovalFieldsReading {...reading} presentation={presentation} />}
        </DeploymentNewEnvironmentApprovalFields>
    );
    // Which Workflow starts now or goes away is what the person decides, so it also leads a folded card.
    const savedTrigger = props.request ? readSavedTriggerApproval(props.request) : null;
    if (savedTrigger && props.request && props.serverId) return <TriggerWorkflowApprovalFields {...reading} request={props.request}
        automationId={savedTrigger.automationId} environmentId={null} showsSteps={savedTrigger.runs} />;
    // What will run without asking again is what the person decides, so it also leads a folded card.
    const standingTrigger = props.request ? readTriggerStandingApproval(props.request) : null;
    if ((props.anatomy === 'page' || detailsOpen || standingTrigger) && props.request && props.serverId) {
        const automationId = readTriggerUpdateApprovalAutomationId(props.request);
        const triggerEnvironmentId = readPluginEventTriggerApprovalEnvironmentId(props.request);
        if (standingTrigger) return <TriggerWorkflowApprovalFields {...reading} request={props.request} standing={standingTrigger}
            automationId={automationId} environmentId={triggerEnvironmentId} showsSteps />;
        if (automationId || triggerEnvironmentId) {
            return <WorkflowTriggerApprovalFields {...reading} request={props.request}
                automationId={automationId} environmentId={triggerEnvironmentId} />;
        }
    }
    if (props.request && isDiscussionReplyActionIdV1(props.request.actionId) && (props.anatomy === 'page' || detailsOpen)) return (
        <DiscussionReplyApprovalFields request={props.request} serverId={props.serverId ?? null}>
            {presentation => <ApprovalFieldsReading {...reading} presentation={presentation} />}
        </DiscussionReplyApprovalFields>
    );
    // Which findings go to the Agent is what the person decides, so it also leads a folded card.
    if (props.request?.actionId === 'review.apply' && props.request.status === 'open') return (
        <ReviewApplyApprovalFields request={props.request} presentation={presentation} serverId={props.serverId ?? null}
            onPage={props.anatomy === 'page'}>
            {presentation => <ApprovalFieldsReading {...reading} presentation={presentation} />}
        </ReviewApplyApprovalFields>
    );
    // What the Session may use is part of what the person decides, so it also leads a folded card.
    if (props.request?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) return (
        <SessionStartApprovalFields request={props.request} presentation={presentation} serverId={props.serverId ?? null}>
            {presentation => <ApprovalFieldsReading {...reading} presentation={presentation} />}
        </SessionStartApprovalFields>
    );
    if (props.request?.actionId === DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1) return (
        <SecondOpinionApprovalFields request={props.request} presentation={presentation}
            serverId={props.anatomy === 'page' || detailsOpen ? props.serverId ?? null : null}>
            {presentation => <ApprovalFieldsReading {...reading} presentation={presentation} />}
        </SecondOpinionApprovalFields>
    );
    if (props.request?.actionId === 'machines.guard.sessionCeiling.set' && (props.anatomy === 'page' || detailsOpen)) return (
        <MachineGuardCeilingApprovalFields request={props.request} serverId={props.serverId ?? null}>
            {presentation => <ApprovalFieldsReading {...reading} presentation={presentation} />}
        </MachineGuardCeilingApprovalFields>
    );
    if (props.request && isCrewWrite(props.request.actionId) && (props.anatomy === 'page' || detailsOpen)) return (
        <CrewApprovalFields request={props.request} presentation={presentation} serverId={props.serverId ?? null}>
            {presentation => <ApprovalFieldsReading {...reading} presentation={presentation} />}
        </CrewApprovalFields>
    );
    if ((props.request?.status === undefined || props.request.status === 'open')
        && (props.anatomy === 'page' || detailsOpen) && props.serverId
        && presentation.rows.some(row => row.kind === 'value' && row.entries?.some(entry => entry.homeSetting))) {
        return <HomeSettingsApprovalFields {...reading} />;
    }
    return <ApprovalFieldsReading {...reading} />;
});

type ApprovalFieldsReadingProps = React.ComponentProps<typeof ActionApprovalFieldsCard> & Readonly<{
    detailsOpen: boolean;
    setDetailsOpen: React.Dispatch<React.SetStateAction<boolean>>;
    homeSettingsRegistry?: ReadonlyMap<string, HomeSettingEntryV1>;
}>;

/** What a database change does, beside where it goes: the table and the kind of change, the SQL itself, or the level Agents get. */
const DATABASE_CHANGE_LEAD_PATHS: ReadonlySet<string> = new Set([
    'input.relation.name', 'input.changes.[].kind', 'input.statements.[].sql', 'input.statement.sql', 'input.agentAccess',
]);

function readDatabaseTargetName(target: DatabaseTargetV1): string | null {
    if (target.kind === 'deployment_service' || target.kind === 'managed_deployment') return target.database;
    if (target.kind !== 'worktree') return null;
    const { source } = target;
    return source.kind === 'sqlite_file' ? source.path
        : joinHappierFacts(source.variable, source.kind === 'env_file' ? source.path : source.serviceId);
}

function DatabaseChangeApprovalFields(props: ApprovalFieldsReadingProps & Readonly<{ target: DatabaseTargetV1 }>) {
    const { target, presentation } = props;
    const environment = target.kind === 'deployment_service' || target.kind === 'managed_deployment' ? target.environment : null;
    const { name, settled } = useEnvironmentName(environment?.serverId ?? null, environment?.environmentId ?? null);
    const rows = React.useMemo((): readonly ApprovalFieldRow[] => {
        const database = readDatabaseTargetName(target);
        return [
            ...(target.kind === 'connection' ? [{ kind: 'value' as const, path: 'input.target.database',
                title: t('projects.deployments.services.columnDatabase'), value: target.connectionId, lead: true as const,
                reference: { kind: 'collectionItem' as const, id: target.connectionId, ownerAccountId: target.ownerAccountId,
                    pluginId: DATABASE_PLUGIN_ID_V1, collectionId: DATABASE_CONNECTION_COLLECTION_ID_V1 } }] : []),
            ...(database ? [{ kind: 'value' as const, path: 'input.target.database', title: t('projects.deployments.services.columnDatabase'),
                value: database, lead: true as const }] : []),
            ...(environment ? [{ kind: 'value' as const, path: 'input.target.environment', title: t('projects.deployments.services.columnEnvironment'),
                value: name ?? t(settled ? 'common.unknown' : 'common.loading'), lead: true as const }] : []),
            ...presentation.rows.map(row => DATABASE_CHANGE_LEAD_PATHS.has(row.path) ? { ...row, lead: true as const } : row),
        ];
    }, [environment, name, presentation.rows, settled, target]);
    return <ApprovalFieldsReading {...props} presentation={{ ...presentation, rows }} />;
}

type WorkflowTriggerApprovalFieldsProps = ApprovalFieldsReadingProps & Readonly<{
    request: ApprovalFieldsRequest;
    environmentId: string | null;
    automationId: string | null;
}>;

/** The Workflow a trigger runs: its name, and when it is to run, its steps as a request to run them lists them. */
function TriggerWorkflowApprovalFields(props: WorkflowTriggerApprovalFieldsProps & Readonly<{
    /** What the request itself changes; absent when it names only the saved triggers. */
    standing?: NonNullable<ReturnType<typeof readTriggerStandingApproval>>;
    showsSteps: boolean;
}>) {
    const { automationId, presentation, showsSteps } = props;
    const { added, updated } = props.standing ?? {};
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const automationIds = React.useMemo(() => automationId ? [automationId] : [], [automationId]);
    const savedTarget = useHeldWorkflowTriggerSets(automationIds, binding).get(automationId ?? '')?.target;
    const asked = updated?.patch.target ?? added?.target;
    const target = asked ?? savedTarget;
    const workflow = added?.workflow ?? (target?.kind === 'workflow' ? target.ref : null);
    const referenced = useWorkflowReferenceDefinition(workflow, true, binding);
    // A Workflow written in the request itself is among its fields already.
    const definition = referenced.definition ?? (!asked && savedTarget?.kind === 'inline' ? savedTarget.definition : null);
    const rows = React.useMemo((): readonly ApprovalFieldRow[] => [
        ...(workflow && !presentation.rows.some(row => row.path === 'workflow') ? [{ kind: 'value' as const, path: 'workflow',
            title: localizeBuiltinInputFieldTitle('Workflow'), value: workflow, lead: true as const, reference: { kind: 'workflow' as const, id: workflow } }] : []),
        ...presentation.rows.map(row => row.path === 'workflow' ? { ...row, lead: true as const } : row),
        ...(definition && showsSteps ? describeApprovalRequestFields({ actionId: 'workflow.run.start', actionArgs: { source: { kind: 'inline', definition } } })
            .rows.filter(row => row.path === 'source.definition') : []),
    ], [definition, presentation.rows, showsSteps, workflow]);
    // A saved Workflow is named above; a trigger's own steps go by the name of the trigger.
    return <WorkflowTriggerApprovalFields {...props} automationId={workflow ? null : automationId} presentation={{ ...presentation, rows }} />;
}

function WorkflowTriggerApprovalFields(props: WorkflowTriggerApprovalFieldsProps) {
    const { name: environmentName } = useEnvironmentName(props.serverId ?? null, props.environmentId);
    const automationName = useAutomation(props.automationId ?? '', { serverId: props.serverId })?.name;
    const presentation = React.useMemo(() => {
        const value = environmentName ? readPluginEventTriggerApprovalSummary(props.request, environmentName) : null;
        const withEnvironment = value ? { ...props.presentation, rows: props.presentation.rows.map(row =>
            row.kind === 'value' && row.path === 'trigger.summary' ? { ...row, value } : row) } : props.presentation;
        return presentTriggerUpdateAutomationName(withEnvironment, automationName);
    }, [automationName, environmentName, props.presentation, props.request]);
    return <ApprovalFieldsReading {...props} presentation={presentation} />;
}

function HomeSettingsApprovalFields(props: ApprovalFieldsReadingProps) {
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    // A fresh settings read can require approval. This card only consumes the
    // registry the viewing Account already loaded through Home Settings.
    const subscribe = React.useCallback((listener: () => void) =>
        binding ? subscribeHomeSettingsSnapshots(binding, listener) : () => {}, [binding]);
    const read = React.useCallback(() => binding ? getHomeSettingsSnapshot(binding)?.settings?.entries ?? null : null, [binding]);
    const entries = React.useSyncExternalStore(subscribe, read, read);
    const registry = React.useMemo(() => entries ? new Map(entries.map(entry => [entry.key, entry])) : undefined, [entries]);
    return <ApprovalFieldsReading {...props} homeSettingsRegistry={registry} />;
}

const ApprovalFieldsReading = React.memo(function ApprovalFieldsReading(props: ApprovalFieldsReadingProps) {
    const { detailsOpen, setDetailsOpen } = props;
    const look = useApprovalFieldsLook();
    const disclosure = useCoreDisclosureToggleBinding();
    // A kind with its own human presentation reads through it; its raw structure stays in Technical details.
    const postThreads = props.presentation.postThreads;
    const allRows = React.useMemo((): readonly ApprovalFieldRow[] => {
        const rows = leadWithQuestion(presentPluginInstallApprovalRows(props.presentation.rows));
        // The thread reads the operand; a second reading of the same parts as a fact would say it twice.
        if (!postThreads?.length) return rows;
        const threadPaths = new Set(postThreads.map(thread => thread.path));
        const isNamedByThread = (reference: ApprovalReference | undefined) => reference?.kind === 'connectedAccount'
            && postThreads.some(({ account }) => account?.accountId === reference.id
                && buildQualifiedPluginContributionKey(account.service) === reference.service);
        return rows.map((row): ApprovalFieldRow => {
            if (row.kind !== 'value') return row;
            if (threadPaths.has(row.path) || isNamedByThread(row.reference)
                || row.entries?.length && row.entries.every(entry => isNamedByThread(entry.reference))) return { ...row, technical: true };
            // When a post goes out is as much of the question as its words.
            return row.valueFormat === 'timestamp' ? { ...row, lead: true as const } : row;
        });
    }, [postThreads, props.presentation.rows]);
    const threads = postThreads?.length ? <ApprovalPostThreads threads={postThreads} serverId={props.serverId ?? null} /> : null;
    // People read names, choices and values; opaque ids stay present, one disclosure away.
    const rows = React.useMemo(() => allRows.filter((row) => !(row.kind === 'value' && row.technical)), [allRows]);
    const diagnosticsOnly = props.technical === 'diagnostics';
    const technical = React.useMemo(
        () => [...(diagnosticsOnly ? [] : collectApprovalTechnicalLines(allRows)),
            ...readMachineReferenceTechnicalLines(props.request),
            ...(props.failureTechnicalDetails ?? [
                ...(props.failureMessage ? [{ key: 'failure-message', label: t('detailPages.approval.failureTitle'), value: props.failureMessage }] : []),
                ...(props.failureCode ? [{ key: 'failure-code', label: t('common.error'), value: props.failureCode }] : []),
            ]),
            ...(props.outputText ? [{ key: 'tool-output', label: t('toolView.output'), value: props.outputText }] : []),
            ...(props.homeIdentity && !diagnosticsOnly ? [{ key: 'home-identity', label: t('common.homeProductName'), value: props.homeIdentity }] : [])],
        [allRows, diagnosticsOnly, props.failureCode, props.failureTechnicalDetails, props.failureMessage, props.homeIdentity, props.outputText, props.request],
    );
    const serverId = props.serverId ?? null;
    const exactRead = props.exactSessionReads === true;
    const actionId = props.request?.actionId;
    const language = usePreferredLanguage();
    const { homeSettingsRegistry } = props;
    // The original operands still supply Technical details.
    const homeAlias = readRequestHomeAlias(props.request, serverId);
    const fieldRows = React.useMemo(() => rows.map(row => toSharedFieldRow(row, serverId, exactRead, actionId, homeSettingsRegistry, homeAlias)),
        [actionId, exactRead, homeAlias, homeSettingsRegistry, language, rows, serverId]);
    const cardRows = React.useMemo(() => fieldRows.map((row, index) => foldApprovalFieldExtras(row, rows[index]!)), [fieldRows, rows]);
    // A phone reads each label over its value; anything wider sets the labels in one column beside the values.
    const columns = useViewportClass() !== 'compact';
    // The thing the sentence is about reads by the same name it has there; only the folded card compares the two.
    // A plugin's sentence is fixed text about its Action, never about this request, so it names none of its values.
    const summary = props.collapsed && actionId !== 'action.invoke' ? props.summary?.trim() || null : null;
    const subject = summary && props.request ? readActionApprovalSubject(props.request) : undefined;
    const subjectReading = useApprovalReferenceReading(subject, '', serverId, exactRead ? EXACT_READ : undefined);
    // The permission always stands on its own line: a sentence that happens to hold its word does not say its limit.
    const standingKeys = React.useMemo(() => new Set(props.collapsed
        ? cardRows.filter((_, index) => isStandingRow(rows[index]!)).map(row => row.key) : []), [cardRows, props.collapsed, rows]);
    // A value the card cannot show turns Approve off; its notice says why, so it never folds away either.
    const noticeKeys = React.useMemo(() => new Set(props.collapsed
        ? cardRows.filter((_, index) => rows[index]!.kind === 'unrepresentable').map(row => row.key) : []), [cardRows, props.collapsed, rows]);
    const foldedRows = React.useMemo(() => summary ? cardRows.filter((row, index) => isStandingRow(rows[index]!)
        || rows[index]!.kind === 'unrepresentable' || !isNamedBySummary(summary, row, rows[index]!,
        subject && subjectReading.named && !subjectReading.resolving ? { reference: subject, name: subjectReading.text } : null)) : cardRows,
    [cardRows, rows, subject, subjectReading.named, subjectReading.resolving, subjectReading.text, summary]);
    if (rows.length === 0 && technical.length === 0 && !threads) return null;
    const technicalDetails = technical.length > 0 ? <ApprovalTechnicalDetails lines={technical} /> : null;

    if (props.anatomy === 'page') {
        // A confirmation (`diagnostics`) keeps its one quiet toggle under the facts, never a full-width row among them;
        // with no readable facts it draws no section at all.
        const quietTechnicalDetails = diagnosticsOnly && technicalDetails
            ? <ItemGroupRowPositionBoundary>{technicalDetails}</ItemGroupRowPositionBoundary> : null;
        const section = fieldRows.length > 0 || threads || (!diagnosticsOnly && technicalDetails) ? (
            // With no readable facts, the Technical details disclosure stands alone: no "Details" heading over nothing.
            <ItemGroup title={fieldRows.length > 0 ? props.title ?? t('approvals.details') : undefined}
                description={fieldRows.length > 0 ? props.description : undefined} testID={props.testID}>
                {threads ? <SectionContentRow>{threads}</SectionContentRow> : null}
                {fieldRows.map((row, index) => row.kind === 'value' ? (
                    <ApprovalValueItem key={row.key} row={row} columns={columns} extras={rows[index]!}
                        presetSubject={props.presetSubject} homeAccountSubject={props.homeAccountSubject}
                        testID={props.testID ? `${props.testID}.rows.row:${row.key}` : undefined} />
                ) : row.kind === 'entries' ? (
                    // A structured value is still one argument: the same row as its siblings, the
                    // argument's name as the label and its entries in the value's place.
                    <Item
                        key={row.key}
                        title={<FieldLayout label={row.label} columns={columns}>
                            {/* Its values read in the same role and ink as every other fact here and on the card. */}
                            <HappierApprovalFieldEntries {...look} entries={row.entries} rowLabel={row.label} stacked={!columns} />
                        </FieldLayout>}
                        mode="info"
                        showChevron={false}
                    />
                ) : (
                    // Questions and answers, or the notice that a value cannot be shown, are content
                    // rather than one value: they sit in the section under the argument's name.
                    <SectionContentRow key={row.key}>
                        <HappierApprovalFields {...look} anatomy="stack" rows={[row]} />
                    </SectionContentRow>
                ))}
                {diagnosticsOnly ? null : technicalDetails}
            </ItemGroup>
        ) : null;
        return quietTechnicalDetails ? <>{section}{quietTechnicalDetails}</> : section;
    }

    if (props.collapsed) {
        // Inside the prompt card the first fact (the deciding value) always reads, at every width, so a person sees
        // what they approve before Approve is in reach, with the permission it asks for and that permission's limit;
        // the remaining facts wait behind one quiet "Details" line.
        // A card that cannot be approved leads with only the reason why, so Deny stays in a phone tray's reach (VC p347).
        // Once it has failed nothing is left to approve: what happened leads, and every fact of the request folds.
        const isLead = (row: typeof foldedRows[number], index: number) => !props.settled && (noticeKeys.size > 0
            ? noticeKeys.has(row.key) : index === 0 || standingKeys.has(row.key));
        // Forty cells would push the answer off a phone: the lead names the first few, and Details keeps the whole list.
        const longLists = new Map(cardRows.flatMap((row, index) => {
            const source = rows[index]!;
            return source.kind === 'value' && source.lead && source.values && source.values.length > LEAD_LIST_LIMIT ? [[row.key, source.values] as const] : [];
        }));
        const leadRows = foldedRows.filter(isLead).map(row => {
            const values = row.kind === 'value' ? longLists.get(row.key) : undefined;
            return values ? { ...row, value: joinList([...values.slice(0, LEAD_LIST_LIMIT), t('taskDeletion.andMore', { count: values.length - LEAD_LIST_LIMIT })]) } : row;
        });
        const remainingRows = foldedRows.filter((row, index) => !isLead(row, index) || longLists.has(row.key));
        const foldedThreads = props.settled ? threads : null;
        const hasDetails = remainingRows.length > 0 || foldedThreads !== null;
        return (
            <FoldedApprovalFacts keepInView={!props.settled && standingKeys.size > 0} before={foldedThreads ? null : threads}
                lead={leadRows.length > 0 ? <HappierApprovalFields {...look} testID="approvals.first-fact" anatomy="stack" rows={leadRows} /> : null}
                // "Details" names facts: with none left after the lead, the codes fold behind Technical details itself.
                after={hasDetails ? null : technicalDetails}
                details={!hasDetails ? null : onDetailsLineLayout => <ExpandableItem
                    testID="approvals.details-disclosure"
                    expanded={detailsOpen}
                    onExpandedChange={setDetailsOpen}
                    showDivider={false}
                    header={({ headerProps, expanded }) => (
                        // The card's one toggle look: the shared in-place disclosure, labelled "Details" (these are facts).
                        <View testID="approvals.folded-details-line" onLayout={onDetailsLineLayout}>
                            <HappierDisclosureToggle
                                label={t('approvals.details')}
                                open={expanded}
                                onPress={headerProps.onPress}
                                caret={disclosure.renderCaret(expanded)}
                                renderLabel={disclosure.renderLabel}
                                focusColor={disclosure.focusColor}
                            />
                        </View>
                    )}
                >
                    <View style={styles.disclosureBody}>
                        {foldedThreads}
                        <HappierApprovalFields {...look} anatomy="stack" rows={remainingRows} footer={technicalDetails} />
                    </View>
                </ExpandableItem>} />
        );
    }
    // An open card reads its arguments as one inset table, label beside value (lab `b-ask C`): the card
    // already says what is asked, so the table carries no heading or border of its own.
    const table = <HappierApprovalFields {...look} testID="approvals.fields-table" rows={cardRows} footer={technicalDetails} />;
    return threads ? <View style={styles.foldedFacts}>{threads}{table}</View> : table;
});

/**
 * The folded card's facts. `keepInView` (a request that asks for a permission) reports, through the prompt's own
 * first-fact line, how much of them a keyboard-open tray must keep: the lead and the "Details" line beneath it, clear
 * of the fade drawn over the bottom edge. Any other folded card reports nothing and keeps the prompt's own minimum.
 */
function FoldedApprovalFacts(props: Readonly<{
    keepInView: boolean;
    before: React.ReactNode;
    lead: React.ReactNode;
    details: ((onLineLayout: ((event: LayoutChangeEvent) => void) | undefined) => React.ReactNode) | null;
    after: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const promptReport = React.useContext(HappierApprovalFirstFactContext);
    const report = props.keepInView ? promptReport : null;
    const [top, setTop] = React.useState<number | null>(null);
    const [leadBottom, setLeadBottom] = React.useState<number | null>(null);
    const [detailsTop, setDetailsTop] = React.useState<number | null>(null);
    const [detailsLine, setDetailsLine] = React.useState<number | null>(null);
    const bottom = !props.details ? leadBottom : detailsTop !== null && detailsLine !== null ? detailsTop + detailsLine : null;
    const fade = theme.space.s12;
    React.useEffect(() => {
        if (report && top !== null && bottom !== null) report(top + bottom + fade);
    }, [bottom, fade, report, top]);
    return (
        <View testID="approvals.folded-facts" style={styles.foldedFacts}
            onLayout={report ? event => setTop(event.nativeEvent.layout.y) : undefined}>
            {props.before}
            {props.lead ? <View testID="approvals.lead-facts"
                onLayout={report ? event => setLeadBottom(event.nativeEvent.layout.y + event.nativeEvent.layout.height) : undefined}>{props.lead}</View> : null}
            {props.details ? <View testID="approvals.folded-details"
                onLayout={report ? event => setDetailsTop(event.nativeEvent.layout.y) : undefined}>
                {props.details(report ? event => setDetailsLine(event.nativeEvent.layout.height) : undefined)}
            </View> : null}
            {props.after}
        </View>
    );
}

function isNamedBySummary(summary: string, row: HappierApprovalFieldRow<ApprovalValueSource>, source: ApprovalFieldRow,
    subject: Readonly<{ reference: ApprovalReference; name: string }> | null): boolean {
    if (row.kind !== 'value' || source.kind !== 'value') return false;
    const named = row.source
        ? subject !== null && row.source.reference.kind === subject.reference.kind && 'id' in row.source.reference
            && 'id' in subject.reference && row.source.reference.id === subject.reference.id ? subject.name : null
        : row.value;
    if (!named) return false;
    return isValueNamedBySummary(summary, named);
}

/** Core's inks, steps, faces and `Text` (font scaling) on the shared fields, and its reference reading. */
export function useApprovalFieldsLook(): HappierApprovalFieldsLook<ApprovalValueSource> & Readonly<{ radius: number }> {
    const { theme } = useUnistyles();
    return React.useMemo(() => ({
        Resolve: ApprovalReferenceResolve,
        colors: {
            text: theme.colors.text.primary,
            secondaryText: theme.colors.text.secondary,
            mutedText: theme.colors.text.tertiary,
            danger: theme.colors.state.danger.textForeground,
            inset: theme.colors.surface.inset,
        },
        space: theme.space,
        typography: readPluginUiHostTypography(theme),
        renderText: renderApprovalFieldText,
        radius: theme.borderRadius.md,
    }), [theme]);
}

const renderApprovalFieldText: HappierApprovalFieldsTextRender = (input) => <Text style={input.style as TextStyle}>{input.text}</Text>;

/**
 * An id the person knows by name (a session, a Home) reads by that name; a session this device cannot name
 * reads by where it lives. Its key names the thing, not its handle.
 */
const ApprovalReferenceResolve: HappierApprovalFieldResolve<ApprovalValueSource> = (props) => {
    const reading = useApprovalReferenceReading(props.source.reference, props.value, props.source.serverId,
        props.source.exactRead ? EXACT_READ : undefined);
    return <>{props.children({ label: reading.label ?? nameApprovalReferenceLabel(props.label, props.source.reference),
        value: !props.source.plainUnavailable && isUnnamedApprovalReference(props.source.reference, reading) ? props.source.accountIdentity ?? UNNAMED_REFERENCE_VALUE
            : readableApprovalReferenceText(props.source.reference, reading, props.source.referenceText), named: reading.named, ...(reading.note ? { note: reading.note } : {}) })}</>;
};

/** A card has no chips: its value reads as the names, with the note on its own quieter line beneath. */
function foldApprovalFieldExtras(row: HappierApprovalFieldRow<ApprovalValueSource>, extras: ApprovalFieldExtras): HappierApprovalFieldRow<ApprovalValueSource> {
    if (row.kind !== 'value' || (!extras.names?.length && !extras.note)) return row;
    return { ...row, ...(extras.names?.length ? { value: extras.names.join(', ') } : {}), ...(extras.note ? { note: extras.note } : {}) };
}

/** One argument on the approval page: a Session the page could read is a way to it. */
function ApprovalValueItem(props: Readonly<{
    row: Extract<HappierApprovalFieldRow<ApprovalValueSource>, { kind: 'value' }>;
    columns: boolean;
    extras: ApprovalFieldRow;
    presetSubject?: React.ComponentProps<typeof ActionApprovalFieldsCard>['presetSubject'];
    homeAccountSubject?: ApprovalHomeAccountSubject;
    testID?: string;
}>) {
    const { row, columns, extras } = props;
    const source = row.source;
    const reference = source?.reference;
    const presetSubject = props.presetSubject;
    const admittedName = reference?.kind === 'machinePreset' && presetSubject
        && reference.id === presetSubject.reference.id && reference.homeId === presetSubject.reference.homeId
        ? presetSubject.name : undefined;
    const subject = props.homeAccountSubject;
    const sharedReading = reference?.kind === 'homeAccount' && subject
        && subject.serverId === source?.serverId && subject.accountId === reference.id ? subject.reading : undefined;
    const resolved = useApprovalReferenceReading(admittedName === undefined && !sharedReading ? reference : undefined,
        row.value, source?.serverId ?? null, source?.exactRead ? EXACT_READ : undefined);
    const reading = admittedName === undefined ? sharedReading ?? resolved : { text: admittedName, named: true, session: undefined };
    const label = ('label' in reading ? reading.label : undefined) ?? nameApprovalReferenceLabel(row.label, source?.reference);
    const unnamed = !source?.plainUnavailable && isUnnamedApprovalReference(source?.reference, reading);
    const note = unnamed ? [t('approvals.referenceNameUnavailable'), extras.note].filter(Boolean).join('\n')
        : [('note' in reading ? reading.note : undefined), extras.note].filter(Boolean).join('\n') || undefined;
    const title = (
        <FieldLayout label={label} columns={columns}>
            <FieldValue value={unnamed ? source?.accountIdentity ?? UNNAMED_REFERENCE_VALUE : readableApprovalReferenceText(source?.reference, reading, source?.referenceText)}
                names={extras.names} namesDisclosure={extras.namesDisclosure} note={note} singleLine={extras.singleLine}
                code={!reading.named && extras.kind === 'value' && extras.valueFormat === 'code'} />
        </FieldLayout>
    );
    if (reading.session) return <ApprovalSessionLinkItem title={title} session={reading.session} />;
    if (reading.document) return <ApprovalDocumentLinkItem title={title} artifactId={reading.document.artifactId} serverId={source?.serverId ?? null} />;
    return <Item title={title} mode="info" showChevron={false} testID={props.testID} />;
}

/** A Session the page could read is a way to it: its row opens that Session. */
function ApprovalSessionLinkItem(props: Readonly<{ title: React.ReactNode;
    session: NonNullable<ApprovalReferenceReading['session']> }>) {
    // The shared open-a-Session owner (Home switch, telemetry, destination); a page outside a signed-in
    // shell (an isolated render) has no Account to refresh, so the switch only skips that refresh.
    const router = useDestinationRouter();
    const refreshFromActiveServer = useOptionalAuth()?.refreshFromActiveServer;
    const { id, serverId } = props.session;
    return (
        <Item
            testID="approvals.session-link"
            title={props.title}
            onPress={() => void navigateToSession(id, serverId ? { serverId } : undefined,
                { router, refreshFromActiveServer: refreshFromActiveServer ?? (async () => {}) })}
        />
    );
}

/**
 * A document the page could read is a way to it: its row opens the document. The document route opens on the Home
 * that is open, so a request from another Home names its document without opening one there.
 */
function ApprovalDocumentLinkItem(props: Readonly<{ title: React.ReactNode; artifactId: string; serverId: string | null }>) {
    const router = useDestinationRouter();
    const viewer = useAccountSettingsScope();
    if (!props.serverId || !areServerProfileIdentifiersEquivalent(viewer?.serverId, props.serverId)) {
        return <Item title={props.title} mode="info" showChevron={false} />;
    }
    return <Item testID="approvals.document-link" title={props.title} onPress={() => router.push(artifactViewRoute(props.artifactId))} />;
}

export type ApprovalTechnicalLine = TechnicalDetailsLine;

/**
 * What the readable part leaves out, in the request's order, labelled by where it sits ("Widget surface ›
 * Server id"): the exact id behind each name shown above, schema versions and empty values.
 */
function collectApprovalTechnicalLines(rows: readonly ApprovalFieldRow[]): readonly ApprovalTechnicalLine[] {
    const lines: ApprovalTechnicalLine[] = [];
    for (const row of rows) {
        if (row.kind !== 'value') continue;
        // A field title may be a translation key (`approvals.publicLinkFields.*`): it reads in words here too.
        const title = readApprovalFieldLabel(localizeBuiltinInputFieldTitle(row.title));
        if (row.reference) lines.push({ key: row.path, label: title, value: row.value });
        // The input's own schema version (`v`, or `input.v` under a contributed Action) does not identify the effect.
        else if (row.technical && !row.entries && !/^(input\.)?v$/.test(row.path)
            && !['', '{}', '[]', 'null'].includes(row.value)) lines.push({ key: row.path, label: title, value: row.value });
        if (!row.entries) continue;
        const trail: string[] = [];
        row.entries.forEach((entry, index) => {
            trail.length = entry.depth;
            // A group and an item that leads with its name both hold the entries beneath them.
            trail.push(readApprovalFieldLabel(localizeBuiltinInputFieldTitle(entry.label)));
            if (entry.value === null) return;
            // Versions and empty values do not identify the effect. Exact ids behind resolved
            // names do, so the disclosure retains only those references.
            // A member the request leaves out has no value to show. A row kept aside whole keeps its members here too.
            if (entry.reference && entry.value !== '' || (entry.technical || row.technical) && entry.label !== 'V'
                && !['', '{}', '[]', 'null'].includes(entry.value)) {
                lines.push({ key: `${row.path}:${index}`, label: [title, ...trail].join(' › '), value: entry.value });
            }
        });
    }
    return lines;
}

/** The approval page's Technical details: the shared disclosure, titled for approvals. */
export function ApprovalTechnicalDetails(props: Readonly<{ lines: readonly ApprovalTechnicalLine[] }>) {
    return (
        <TechnicalDetailsDisclosure
            testID="approvals.technical-details"
            title={t('approvals.technicalDetails')}
            lines={props.lines}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    foldedFacts: {
        gap: theme.space.s8,
    },
    disclosureBody: {
        gap: theme.space.s8,
        paddingTop: theme.space.s8,
    },
}));


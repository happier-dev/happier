import { readAutomationEventSubjectKindsV1, type PluginEventAutomationDeclarationV1 } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { isPluginAutomationActionSubjectV1, isPluginAutomationEventSubjectV1 } from '@happier-dev/protocol/automations/automationPluginSubjectV1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDraftDeploymentEventSeedV1 } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { findWorkflowActionSpec, isActionOperandSubject, type WorkflowActionSpec } from '../presentation/workflowActionCatalog';
import type { AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { type AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1, canRetainCurrentTurnForSessionLifecycleGroupV1 } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import type { PluginUiOpenAutomationEventRequestV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { arePluginContributionIdentitiesEqual } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import type { PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import type { WorkflowActivityLiveFact } from '@/sync/domains/workflows/workflowActivityTypes';

import type { IconName } from '@/components/ui/icons/Icon';
import type { PluginEventAutomationSetupSeed } from '@/components/automations/editor/pluginEventAutomationSetup';
import { t } from '@/text';

import { buildTriggerDefinition, createDefaultWhen, isSessionLifecycleWhen, SESSION_LIFECYCLE_AUTHORING_KINDS, SESSION_TRIGGER_WHEN_KINDS, type TriggerWhenValue } from './sessionTriggerForm';
import { ACTION_PHASE_GLYPHS, resolvePluginTriggerGlyph, resolveTriggerEventGroup, TRIGGER_LIFECYCLE_GLYPHS } from './triggerEventGroups';
import { isDeployFinishedTrigger } from './formatTriggerSummary';
export { isDeployFinishedTrigger } from './formatTriggerSummary';
import { buildSavedHealthTransitionSetupInput } from './subjectTriggerStarters';
import { editWorkflowTriggerDraft, type WorkflowTriggerDraft } from './workflowTriggerDraft';

type SessionEventKind = keyof typeof AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1;
/** The Session starts in menu order: "A session starts" leads its group (lab round 1116c), the rest as declared. */
export const WORKFLOW_SESSION_EVENT_KINDS: readonly SessionEventKind[] = Object.freeze([
    'sessionStarts' satisfies SessionEventKind,
    ...SESSION_LIFECYCLE_AUTHORING_KINDS.filter((kind) => kind !== 'sessionStarts'),
]);

/** A plugin-declared Event on the trigger set's Machine, as the trigger-event catalog presents it. */
export type WorkflowTriggerEventOption = Readonly<{
    eventRef: Readonly<{ pluginId: string; localId: string }>;
    title: string;
    /** The title as it reads after "When" (`formatDeclaredEventSentenceTitle`). */
    sentenceTitle?: string;
    description?: string;
    /** The plugin's name, when the catalog supplies one. */
    pluginName: string | null;
    /** The public Event declaration owns which resource kinds it can observe. */
    automation?: PluginEventAutomationDeclarationV1;
    /** Retain the declaration for Event setup and Insert value authoring. */
    payloadSchema?: PluginJsonSchemaV2;
}>;

/** A resource Link chooses an ordinary trigger start; Event setup stays with the Event editor. */
export type ResourceWorkflowTriggerStartOption = Readonly<{
    id: string;
    label: string;
    subject: AutomationSubjectV1;
}> & (Readonly<{ relation: 'before' | 'after'; setupRequired: false;
        when: Extract<TriggerWhenValue, { kind: 'action' }>;
        trigger: Extract<TriggerWhenValue, { kind: 'action' }> & Readonly<{ enabled: boolean }> }>
    | Readonly<{ relation: 'event'; setupRequired: true;
        when: Extract<TriggerWhenValue, { kind: 'pluginEvent' }>;
        trigger: null; eventSeed: PluginUiOpenAutomationEventRequestV1 }>);

export type ActionWorkflowTriggerStartOption = Omit<Extract<ResourceWorkflowTriggerStartOption,
    { relation: 'before' | 'after' }>, 'subject'>;
export type WorkflowLinkTriggerStartOption = ResourceWorkflowTriggerStartOption | ActionWorkflowTriggerStartOption;

export function buildActionWorkflowTriggerStartOptions(params: Readonly<{
    actionId: string; actions: readonly WorkflowActionSpec[];
}>): readonly ActionWorkflowTriggerStartOption[] {
    return params.actions.filter(action => action.id === params.actionId).flatMap(action => ACTION_PHASES.flatMap(phase => {
        if (action.automation?.[phase] !== true) return [];
        const start = createWorkflowTriggerStartWhen(actionStartId(phase));
        if (start?.kind !== 'action') return [];
        const when = { ...start, actionIds: [action.id] };
        return [{ id: `${actionStartId(phase)}:${action.id}`, label: action.title,
            relation: phase, when, setupRequired: false as const, trigger: { ...when, enabled: true } }];
    }));
}

export function formatWorkflowLinkStartLabel(option: WorkflowLinkTriggerStartOption): string {
    if (option.relation === 'event') return option.label;
    const before = option.relation === 'before';
    if ('subject' in option && option.subject.kind === 'database' && option.when.actionIds.includes(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1)) {
        return t(before ? 'workflows.triggers.link.beforeDatabaseRestore' : 'workflows.triggers.link.afterDatabaseRestore');
    }
    return t(before ? 'workflows.triggers.link.beforeAction' : 'workflows.triggers.link.afterAction', { action: option.label });
}

export function buildResourceWorkflowTriggerStartOptions(params: Readonly<{
    subject: AutomationSubjectV1;
    contextSubjects?: readonly AutomationSubjectV1[];
    actions: readonly WorkflowActionSpec[];
    events: readonly WorkflowTriggerEventOption[];
    machineId: string | null;
}>): readonly ResourceWorkflowTriggerStartOption[] {
    const { subject } = params;
    // The resource's own Events lead (what happens to it); the Actions run on it follow.
    const events: ResourceWorkflowTriggerStartOption[] = [];
    const actions: ResourceWorkflowTriggerStartOption[] = [];
    for (const action of params.actions) {
        if (!action.automation?.subjectKinds?.includes(subject.kind)) continue;
        // Session-targeted Actions can match their containing Project at runtime.
        // Link offers the Project's own Actions alongside its declared Events.
        if (subject.kind === 'project' && action.operand?.kind.kind === 'session') continue;
        if (subject.kind === 'plugin' && (!action.plugin || !isPluginAutomationActionSubjectV1(subject, {
            pluginId: action.plugin.id, approvalScope: action.approvalScope,
        }))) continue;
        for (const option of buildActionWorkflowTriggerStartOptions({ actionId: action.id, actions: [action] })) {
            const when = { ...option.when, subject };
            actions.push({ ...option, subject, when, trigger: { ...when, enabled: true } });
        }
    }
    for (const event of params.events) {
        const subjectKinds = readAutomationEventSubjectKindsV1(event.automation);
        if (!subjectKinds.includes(subject.kind)) continue;
        if (subject.kind === 'plugin' && !isPluginAutomationEventSubjectV1(subject, {
            pluginId: event.eventRef.pluginId, subjectProjections: event.automation?.subjects,
        })) continue;
        const id = eventId(event.eventRef);
        const when = createWorkflowTriggerStartWhen(id);
        if (when?.kind !== 'pluginEvent') continue;
        const backupCompletion = subject.kind === 'environment' && subjectKinds.includes('backup')
            && event.automation?.completesActionIds?.includes(DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1);
        const eventSubject = backupCompletion ? params.contextSubjects?.find(candidate => candidate.kind === 'backup'
            && candidate.serverId === subject.serverId && candidate.environmentId === subject.environmentId) : subject;
        if (!eventSubject) continue;
        const setupInput: NonNullable<PluginEventAutomationSetupSeed['setupInput']> = eventSubject.kind === 'backup' && event.automation?.completesActionIds?.includes(DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1)
            ? { v: 1, serverId: eventSubject.serverId }
            : eventSubject.kind === 'healthCheck' && (
                arePluginContributionIdentitiesEqual(event.eventRef, HEALTH_CHECK_EVENT_REFS_V1.failed)
                || arePluginContributionIdentitiesEqual(event.eventRef, HEALTH_CHECK_EVENT_REFS_V1.recovered)
            ) ? buildSavedHealthTransitionSetupInput(eventSubject.serverId, eventSubject.sourceInstanceId) : {};
        events.push({ id, label: event.title, relation: 'event', subject: eventSubject, when, trigger: null, setupRequired: true,
            eventSeed: { eventRef: event.eventRef, setupInput,
                ...(params.machineId === null ? {} : { monitoringMachineId: params.machineId }) } });
    }
    return [...events, ...actions];
}

/**
 * One way a trigger starts, as every start menu lists it (the When card's **When** select and **Add a
 * trigger**, the sentence's trigger chips and "or…", "Automate this…"; lab round 1116c "grouped once").
 */
export type WorkflowTriggerStartOption = Readonly<{
    id: string;
    /** The menu group's title ("Time", "Sessions", the plugin's name, the resource's name). */
    group: string;
    /**
     * `resource`: a resource host's own triggers, first ("Production · happier-web"); `builtin`: Happier's
     * triggers by resource kind; `plugins`: each plugin's declared Events, after a "From plugins" rule.
     */
    section: 'resource' | 'builtin' | 'plugins';
    title: string;
    /** A declared Event's title as it reads after "When"; every other start is Happier's own sentence. */
    sentenceTitle?: string;
    description?: string;
    /** Further words the start is found by: an Event that arrives at a webhook answers its words. */
    searchText?: string;
    /** A recognizable mark in the menu. Named plugin groups already identify ordinary plugin Events. */
    glyph?: IconName;
}>;

/** A standalone card still uses an Event glyph when the named menu group is absent. */
export function readWorkflowTriggerStartDetailGlyph(option: WorkflowTriggerStartOption | undefined): IconName | undefined {
    return option && (option.glyph ?? 'puzzle-piece');
}

/** A resource host ("Automate this…" on an environment): its own starts lead the menu under its name (Q5). */
export type WorkflowTriggerStartContext = Readonly<{
    /**
     * The Workflow is a file in a repository: only a schedule and a GitHub pull request start it, always in the
     * checkout that holds it. `githubRepository` ("owner/name") is where that checkout's pull requests are.
     */
    repositoryFile?: Readonly<{ githubRepository: string | null }>;
    resource?: Readonly<{ title: string; startIds: readonly string[] }>;
    /** The host Session seeds new starts; an existing row's deliberate Any selection wins. */
    session?: Readonly<{
        subject: Extract<AutomationSubjectV1, { kind: 'session' }>;
        pullRequestLinks?: readonly Readonly<{ repository: string; number: number }>[];
    }>;
}>;

const SCHEDULE_ID = 'schedule';
/** The one Event that starts a repository file (`readRepositoryWorkflowTriggerKindRefusalV1`). */
export const REPOSITORY_PULL_REQUEST_EVENT_REF = Object.freeze({
    pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1,
});
const ACTION_PHASES = ['before', 'after'] as const;
type ActionPhase = (typeof ACTION_PHASES)[number];
const actionStartId = (phase: ActionPhase) => `action:${phase}`;
const DEPLOY_FINISHED_START_ID = `${actionStartId('after')}:${DEPLOYMENT_DEPLOY_ACTION_ID_V1}`;

function isDeployTerminalEvent(event: WorkflowTriggerEventOption): boolean {
    return event.automation?.completionOutcome !== undefined
        && event.automation.completesActionIds?.includes(DEPLOYMENT_DEPLOY_ACTION_ID_V1) === true;
}
const NATIVE_EVENT_GROUPS = [
    'groupDeployments', 'groupHealthChecks', 'groupMachines', 'groupDatabasesAndBackups',
] as const;

const NATIVE_EVENT_GLYPHS = {
    groupDeployments: 'rocket-launch',
    groupHealthChecks: 'pulse',
    groupMachines: 'laptop',
    groupDatabasesAndBackups: 'database',
} as const satisfies Record<(typeof NATIVE_EVENT_GROUPS)[number], IconName>;

function readNativeEventGroup(event: WorkflowTriggerEventOption): (typeof NATIVE_EVENT_GROUPS)[number] | undefined {
    const kinds = readAutomationEventSubjectKindsV1(event.automation);
    if (kinds.includes('healthCheck')) return 'groupHealthChecks';
    if (kinds.includes('database') || kinds.includes('backup')) return 'groupDatabasesAndBackups';
    if (isDeployTerminalEvent(event) || kinds.includes('environment') || kinds.includes('app')) return 'groupDeployments';
    if (event.automation?.source.nativeActivity?.kind === 'machinePresence' || kinds.includes('machine')) return 'groupMachines';
    return undefined;
}

const sessionId = (kind: SessionEventKind) => `session:${kind}`;
const eventId = (eventRef: Readonly<{ pluginId: string; localId: string }>) => `event:${eventRef.pluginId}/${eventRef.localId}`;

/** The start a When reads as in the When select; `null` for the kinds the card lists but does not author. */
export function readWorkflowTriggerStartId(when: TriggerWhenValue): string | null {
    if (isSessionLifecycleWhen(when)) return sessionId(when.kind);
    switch (when.kind) {
        case 'schedule':
            return SCHEDULE_ID;
        case 'pluginEvent': {
            const eventRef = when.value?.eventRef ?? when.eventRef;
            return eventRef ? eventId(eventRef) : null;
        }
        case 'action':
            return isDeployFinishedTrigger(when) ? DEPLOY_FINISHED_START_ID : actionStartId(when.phase);
        case 'prComment':
        case 'ciFailed':
            return `session:${when.kind}`;
        default:
            return null;
    }
}

/**
 * Every start in menu order, decided here. Time, Actions and Sessions come first, followed by the
 * declared resource categories in the Plan 05 order. Other Events are grouped by plugin and
 * sorted by plugin name, in declaration order within a plugin. A resource
 * context moves its own starts to the front under its name. `current` keeps a saved start that the
 * catalog no longer offers (an Event whose plugin is gone, "A session starts") choosable as it is.
 */
export function buildWorkflowTriggerStartOptions(
    events: readonly WorkflowTriggerEventOption[],
    current?: Readonly<{ when: TriggerWhenValue; title: string }>,
    context?: WorkflowTriggerStartContext,
): readonly WorkflowTriggerStartOption[] {
    const options: WorkflowTriggerStartOption[] = [
        { id: SCHEDULE_ID, group: t('workflows.triggers.card.groupTime'), section: 'builtin', title: t('workflows.triggers.card.schedule'), description: t('workflows.triggers.card.scheduleDescription'), glyph: 'clock' },
        { id: actionStartId('before'), group: t('workflows.triggers.card.groupActions'), section: 'builtin',
            title: t('workflows.triggers.card.actionBefore'), description: t('workflows.triggers.card.actionBeforeDescription'), glyph: ACTION_PHASE_GLYPHS.before },
        { id: actionStartId('after'), group: t('workflows.triggers.card.groupActions'), section: 'builtin',
            title: t('workflows.triggers.card.actionAfter'), description: t('workflows.triggers.card.actionAfterDescription'), glyph: ACTION_PHASE_GLYPHS.after },
        ...WORKFLOW_SESSION_EVENT_KINDS.map((kind): WorkflowTriggerStartOption => ({
            id: sessionId(kind), group: t('workflows.triggers.card.groupSessions'), section: 'builtin',
            title: t(`workflows.triggers.card.sessionStart.${kind}`),
            description: t(`workflows.triggers.kindDescription.${kind}`), glyph: TRIGGER_LIFECYCLE_GLYPHS[kind],
        })),
        ...(context?.session === undefined ? [] : SESSION_TRIGGER_WHEN_KINDS.flatMap((kind): WorkflowTriggerStartOption[] =>
            kind === 'prComment' || kind === 'ciFailed' ? [{
                group: t('workflows.triggers.card.groupSessions'), section: 'builtin',
                ...resolveTriggerEventGroup({ kind }), id: `session:${kind}` }] : [])),
    ];
    // Both are offered whatever the computer's plugins say: choosing one says what it still needs.
    if (context?.repositoryFile) return [
        ...options.filter(option => option.id === SCHEDULE_ID).map(option => ({ ...option, group: '' })),
        { id: eventId(REPOSITORY_PULL_REQUEST_EVENT_REF), group: '', section: 'builtin', glyph: 'git-pull-request',
            title: t('workflows.destination.repository.pullRequestStart'),
            sentenceTitle: t('workflows.destination.repository.pullRequestSentence'),
            description: t('workflows.destination.repository.pullRequestStartDescription', { repository: context.repositoryFile.githubRepository }) },
    ];
    let offeredDeploy = false;
    const append = (event: WorkflowTriggerEventOption, group: string, section: WorkflowTriggerStartOption['section'], glyph?: IconName) => {
        if (eventId(event.eventRef) === eventId(DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1)) return;
        if (isDeployTerminalEvent(event)) {
            if (!offeredDeploy) {
                options.push({ id: DEPLOY_FINISHED_START_ID, group, section,
                    title: t('workflows.triggers.card.deployFinished'), glyph: NATIVE_EVENT_GLYPHS.groupDeployments });
                offeredDeploy = true;
            }
            return;
        }
        options.push({ id: eventId(event.eventRef), group, section, title: event.title, sentenceTitle: event.sentenceTitle, description: event.description, glyph,
            ...(event.automation?.source.webhookContributionRef === undefined ? {}
                : { searchText: t('workflows.triggers.card.webhookSearchWords') }) });
    };
    const grouped = events.map(event => ({ event, group: readNativeEventGroup(event) }));
    for (const group of NATIVE_EVENT_GROUPS) {
        for (const row of grouped) if (row.group === group) append(row.event, t(`workflows.triggers.card.${group}`), 'builtin',
            resolvePluginTriggerGlyph(row.event.eventRef) ?? NATIVE_EVENT_GLYPHS[group]);
    }
    const pluginEvents = grouped.flatMap(row => row.group === undefined ? [row.event] : []);
    // Remaining plugins keep their declaration order within each named plugin group.
    const plugins = [...new Map(pluginEvents.map((event) => [event.eventRef.pluginId, event.pluginName])).entries()]
        .sort(([, left], [, right]) => {
            if (left === null) return right === null ? 0 : 1;
            return right === null ? -1 : left.localeCompare(right);
        });
    for (const [pluginId, pluginName] of plugins) {
        for (const event of pluginEvents) {
            if (event.eventRef.pluginId !== pluginId) continue;
            const glyph = resolvePluginTriggerGlyph(event.eventRef) ?? (pluginName ? undefined : 'puzzle-piece');
            append(event, pluginName ?? '', 'plugins', glyph);
        }
    }
    const currentId = current ? readWorkflowTriggerStartId(current.when) : null;
    if (current && !isSessionLifecycleWhen(current.when) && currentId !== null
        && !options.some((option) => option.id === currentId)) {
        const eventRef = current.when.kind === 'pluginEvent' ? current.when.value?.eventRef ?? current.when.eventRef : undefined;
        options.push({ id: currentId, group: '', section: 'plugins',
            title: currentId === DEPLOY_FINISHED_START_ID ? t('workflows.triggers.card.deployFinished') : current.title,
            glyph: currentId === DEPLOY_FINISHED_START_ID ? NATIVE_EVENT_GLYPHS.groupDeployments
                : eventRef ? resolvePluginTriggerGlyph(eventRef) ?? 'puzzle-piece' : 'lightning' });
    }
    const resource = context?.resource;
    if (resource === undefined) return options;
    const led = resource.startIds.flatMap((id) => {
        const option = options.find((candidate) => candidate.id === id);
        return option === undefined ? [] : [{ ...option, group: resource.title, section: 'resource' as const }];
    });
    return [...led, ...options.filter((option) => !resource.startIds.includes(option.id))];
}


/**
 * The When a newly chosen start begins with; a session event keeps a Session already chosen. An Action
 * trigger keeps the Action and subject already chosen; before starts waiting for its result (the
 * consequential default, said on its row), and after carries no wait policy.
 */
export function createWorkflowTriggerStartWhen(id: string, previous?: TriggerWhenValue | null,
    context?: WorkflowTriggerStartContext): TriggerWhenValue | null {
    if (id === SCHEDULE_ID) return createDefaultWhen('schedule');
    if (id === DEPLOY_FINISHED_START_ID) {
        if (previous?.kind === 'action' && isDeployFinishedTrigger(previous)) return previous;
        const subject = previous?.kind === 'action' ? previous.subject : undefined;
        const operand = subject === undefined ? undefined
            : findWorkflowActionSpec(DEPLOYMENT_DEPLOY_ACTION_ID_V1, undefined, { authored: true, purpose: 'after' })?.operand;
        return { kind: 'action', phase: 'after', actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1],
            ...(subject !== undefined && isActionOperandSubject(operand, subject) ? { subject } : {}) };
    }
    const phase = ACTION_PHASES.find((candidate) => id === actionStartId(candidate));
    if (phase !== undefined) {
        // Leaving the specialized start for generic After returns to its Action picker.
        const kept = previous?.kind === 'action' && !(phase === 'after' && isDeployFinishedTrigger(previous))
            ? previous : null;
        return {
            kind: 'action',
            phase,
            actionIds: kept?.actionIds ?? [],
            ...(kept?.subject === undefined ? {} : { subject: kept.subject }),
            ...(phase === 'before' ? { mode: 'wait' as const } : {}),
        };
    }
    const kind = WORKFLOW_SESSION_EVENT_KINDS.find(candidate => id === sessionId(candidate));
    if (kind !== undefined) {
        const kept = previous && isSessionLifecycleWhen(previous) ? previous : null;
        if (kept?.kind === kind) return kept;
        const initial = createDefaultWhen(kind);
        if (!isSessionLifecycleWhen(initial)) return initial;
        const sourceTurnId = kept?.sourceTurnId;
        const frequency = sourceTurnId === undefined
            ? {
                ...(kept?.nextTimeOnly === undefined ? {} : { nextTimeOnly: kept.nextTimeOnly }),
                ...(kept?.policy === undefined ? {} : { policy: kept.policy }),
                ...(kept?.policyCountDraft === undefined ? {} : { policyCountDraft: kept.policyCountDraft }),
            }
            : canRetainCurrentTurnForSessionLifecycleGroupV1(kind)
                ? { sourceTurnId }
                : { nextTimeOnly: true as const };
        return {
            ...initial,
            ...(kept === null ? context?.session === undefined ? {} : { subject: context.session.subject }
                : kept.subject === undefined ? {} : { subject: kept.subject }),
            ...frequency,
        };
    }
    if (context?.session !== undefined) {
        const kind = SESSION_TRIGGER_WHEN_KINDS.find(kind => (kind === 'prComment' || kind === 'ciFailed') && id === `session:${kind}`);
        if (kind === 'prComment' || kind === 'ciFailed') return previous?.kind === kind ? previous
            : createDefaultWhen(kind, context.session.pullRequestLinks);
    }
    if (id.startsWith('event:')) {
        const ref = id.slice('event:'.length);
        const slash = ref.indexOf('/');
        if (slash <= 0) return null;
        return { kind: 'pluginEvent', value: null, eventRef: { pluginId: ref.slice(0, slash), localId: ref.slice(slash + 1) } };
    }
    return null;
}

/**
 * Triggers on screen that are not complete yet (no Session or Event chosen): new ones (`pending`) and
 * edits of listed ones (`edits`, by row key). Held beside the trigger draft, never in it, so the When
 * card and the Sentence view show the same ones.
 */
export type WorkflowTriggerDraftSeedIntent = Readonly<{
    eventSeed?: PluginUiOpenAutomationEventRequestV1;
    eventEditSeed?: PluginEventAutomationEditSeed;
    /** The watched resource is independent of the controller the author selects later. */
    nativeEvent?: Extract<WorkflowActivityLiveFact, { kind: 'machine' }>;
    deploymentEvent?: WorkflowDraftDeploymentEventSeedV1;
    deploymentEnvironmentName?: string;
}>;
export type WorkflowTriggerIncomplete = Readonly<{
    pending: readonly Readonly<{ clientId: string; when: TriggerWhenValue; enabled?: boolean } & WorkflowTriggerDraftSeedIntent>[];
    edits: Readonly<Record<string, TriggerWhenValue>>;
}>;
export const EMPTY_WORKFLOW_TRIGGER_INCOMPLETE: WorkflowTriggerIncomplete = Object.freeze({ pending: Object.freeze([]), edits: Object.freeze({}) });

/** Both mounted editors expose the same unfinished rows through Draft Get. */
export function projectWorkflowDraftIncompleteTriggers(incomplete: WorkflowTriggerIncomplete) {
    if (incomplete.pending.length === 0 && Object.keys(incomplete.edits).length === 0) return undefined;
    return {
        pending: incomplete.pending.map(({ clientId, when, enabled, nativeEvent, eventSeed, eventEditSeed, deploymentEvent }) => ({
            clientId, when: projectNativeJsonValueForTransport(when), enabled: enabled ?? true, nativeEvent,
            eventRef: eventEditSeed?.eventRef ?? eventSeed?.eventRef, initialFilter: eventEditSeed?.filter ?? eventSeed?.initialFilter, deploymentEvent,
        })),
        edits: projectNativeJsonValueForTransport(incomplete.edits),
    };
}

export function createWorkflowTriggerIncompleteSeed(intent?: WorkflowTriggerDraftSeedIntent): WorkflowTriggerIncomplete | undefined {
    const { eventSeed, eventEditSeed, nativeEvent, deploymentEvent, deploymentEnvironmentName } = intent ?? {};
    if (eventSeed === undefined && eventEditSeed === undefined && nativeEvent === undefined && deploymentEvent === undefined) return undefined;
    const eventRef = eventEditSeed?.eventRef ?? eventSeed?.eventRef;
    return { pending: [{ clientId: createWorkflowTriggerClientId(), when: { kind: 'pluginEvent', value: null,
        ...(eventRef === undefined ? {} : { eventRef }) },
        ...(eventSeed === undefined ? {} : { eventSeed }),
        ...(eventEditSeed === undefined ? {} : { eventEditSeed, enabled: eventEditSeed.enabled }),
        ...(nativeEvent === undefined ? {} : { nativeEvent }),
        ...(deploymentEvent === undefined ? {} : { deploymentEvent }),
        ...(deploymentEnvironmentName === undefined ? {} : { deploymentEnvironmentName }) }], edits: {} };
}

export type WorkflowTriggerRowRef =
    | Readonly<{ kind: 'saved'; triggerId: AutomationTriggerId }>
    | Readonly<{ kind: 'new'; clientId: string }>;

/**
 * Applies a card edit to the Account set's draft once the When is complete; `null` while it is not
 * (no Session or Event chosen yet). The card keeps an incomplete When on screen; Save writes only
 * complete ones. A Run Event seed already carries its source and condition.
 */
export function commitWorkflowTriggerWhen(params: Readonly<{
    draft: WorkflowTriggerDraft;
    row: WorkflowTriggerRowRef;
    when: TriggerWhenValue;
    enabled: boolean;
    sessionId?: string | null;
}>): WorkflowTriggerDraft | null {
    const { when, enabled } = params;
    const trigger = buildTriggerDefinition({ when, enabled, sessionId: params.sessionId ?? null });
    if (trigger === null) return null;
    const declaration = when.kind === 'pluginEvent' && when.payloadSchema !== undefined ? { payloadSchema: when.payloadSchema } : {};
    if (params.row.kind === 'new') {
        return editWorkflowTriggerDraft(params.draft, { kind: 'add', clientId: params.row.clientId, trigger, ...declaration });
    }
    const { enabled: _enabled, ...definition } = trigger;
    return editWorkflowTriggerDraft(params.draft, { kind: 'update', triggerId: params.row.triggerId, trigger: definition, ...declaration });
}

let triggerClientSequence = 0;
/** A new trigger's identity on screen until Save gives it one. */
export function createWorkflowTriggerClientId(): string {
    triggerClientSequence += 1;
    return `trigger-draft-${Date.now().toString(36)}-${triggerClientSequence}`;
}

/**
 * Adds one new trigger that starts with this When (Add a trigger, Live events' "Add to this workflow"): into
 * the draft when it is complete, else held beside it as incomplete until its Session or Event is chosen. Returns the
 * new row's on-screen identity.
 */
export function prepareWorkflowTriggerWhenAddition(params: Readonly<{
    draft: WorkflowTriggerDraft;
    when: TriggerWhenValue;
    seed?: WorkflowTriggerDraftSeedIntent;
    sessionId?: string | null;
    /** False where the trigger can't start, so it is added off. */
    enabled?: boolean;
}>) {
    const clientId = createWorkflowTriggerClientId();
    const enabled = params.enabled ?? true;
    const next = commitWorkflowTriggerWhen({ draft: params.draft, row: { kind: 'new', clientId }, when: params.when, enabled,
        sessionId: params.sessionId });
    return next === null ? { clientId, kind: 'incomplete' as const, row: { clientId, when: params.when, enabled, ...params.seed } }
        : { clientId, kind: 'complete' as const, draft: next };
}

export function addWorkflowTriggerWhen(params: Parameters<typeof prepareWorkflowTriggerWhenAddition>[0] & Readonly<{
    onChangeDraft: (next: WorkflowTriggerDraft) => void;
    updateIncomplete: (update: (current: WorkflowTriggerIncomplete) => WorkflowTriggerIncomplete) => void;
}>): string {
    const addition = prepareWorkflowTriggerWhenAddition(params);
    if (addition.kind === 'complete') params.onChangeDraft(addition.draft);
    else params.updateIncomplete((current) => ({ ...current, pending: [...current.pending, addition.row] }));
    return addition.clientId;
}

export function removeWorkflowTriggerRow(draft: WorkflowTriggerDraft, row: WorkflowTriggerRowRef): WorkflowTriggerDraft {
    return row.kind === 'new'
        ? editWorkflowTriggerDraft(draft, { kind: 'discardAdd', clientId: row.clientId })
        : editWorkflowTriggerDraft(draft, { kind: 'remove', triggerId: row.triggerId });
}

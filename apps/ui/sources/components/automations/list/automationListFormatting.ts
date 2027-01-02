import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
const LOCALE_DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
});
import type {
    AutomationRunCause} from '@happier-dev/protocol/automations/run-cause';
import type {
    AutomationRunStateV3} from '@happier-dev/protocol/automations/automationRunStateV3';
import type {
    AutomationSessionLifecycleTriggerStatus,
    AutomationTriggerListItem,
    AutomationWebhookTerminationReasonV1,
} from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import {
    isAutomationEventSourceHistoryGapCodeV1,
    MCP_EVENT_PAYLOAD_TOO_LARGE_HISTORY_GAP,
} from '@happier-dev/protocol/automations/automationEventSourceStatusV1';
import type { AutomationScheduleTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { hasTranslation, t, tLoose, type TranslationKey } from '@/text';
import { formatActionTriggerClause, formatTriggerSummary, type TriggerSummaryContext } from '@/components/workflows/triggers/formatTriggerSummary';
import { formatOnceScheduleStateLabel, readOnceScheduleState } from '@/components/workflows/triggers/triggerSchedule';
import type { AutomationV3RunListItem } from '@happier-dev/protocol/automations/automationApiV3';
import type { AutomationConversationOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { describeWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readDeploymentRefusalRecoveryText } from '@/components/projects/deployments/deploymentRecoveryText';

export function formatAutomationScheduleLabel(automation: Pick<AutomationScheduleTrigger, 'schedule'>): string {
    const summary = formatTriggerSummary({ kind: 'schedule', schedule: automation.schedule });
    const timezone = automation.schedule.kind === 'once' ? undefined : automation.schedule.timezone?.trim();
    return timezone ? `${summary} · ${timezone}` : summary;
}

/** Public definition summaries expose trigger identity, never source configuration. */
export function formatAutomationTriggerLabel(trigger: AutomationTriggerListItem, sourceSessionName?: string | null): string {
    switch (trigger.kind) {
        case 'prComment':
        case 'ciFailed':
        case 'runLifecycle':
        case 'action':
            return formatTriggerSummary(trigger);
        case 'schedule':
            return formatAutomationScheduleLabel({ schedule: trigger.schedule });
        case 'pluginEvent':
            return formatTriggerSummary(trigger);
        case 'sessionLifecycle':
            return formatTriggerSummary(trigger, { sessionLifecycle: { sourceName: sourceSessionName ?? null } });
    }
}

/**
 * Status is projected by each canonical trigger owner. Keeping this formatter
 * beside the shared trigger label prevents list/detail surfaces from inventing
 * their own lifecycle or Event state machines.
 */
export function formatAutomationTriggerStatusLabel(
    trigger: AutomationTriggerListItem,
    automationEnabled = true,
): string {
    const onceLabel = formatOnceScheduleStateLabel(readOnceScheduleState(trigger));
    if (onceLabel !== null) return onceLabel;
    if (trigger.kind === 'sessionLifecycle' || trigger.kind === 'runLifecycle') {
        return t(AUTOMATION_SESSION_LIFECYCLE_STATUS_KEYS[trigger.status.state]);
    }
    if (!automationEnabled) return t('automations.detail.status.paused');
    if (!trigger.enabled) return t('automations.detail.status.paused');
    if (trigger.kind === 'pluginEvent') {
        if (trigger.sourceSetupRequired) return t('settingsPlugins.eventAutomationComposer.sourceStatusState.attention');
        return trigger.sourceStatus === null
            ? t('automations.detail.event.sourceStatusUnreported')
            : t(`settingsPlugins.eventAutomationComposer.sourceStatusState.${trigger.sourceStatus.state}`);
    }
    return t('automations.detail.status.active');
}

/** Source attention uses the pushed status; history gaps have their own recovery presentation. */
export function formatAutomationTriggerObservationWarning(
    trigger: AutomationTriggerListItem | undefined,
    automationEnabled = true,
    renewalMachineName?: string,
): string | null {
    if (trigger?.kind !== 'pluginEvent') return null;
    const setupWarning = formatAutomationSourceSetupWarning(trigger.sourceSetupRequired);
    if (setupWarning) return setupWarning;
    if (!automationEnabled || !trigger.enabled) return null;
    const deliveryWarning = trigger.webhookDeliveryAttention === 'terminated'
        ? formatAutomationWebhookTerminationReason(trigger.webhookTerminationReason) ?? t('automations.detail.event.webhookTerminated')
        : trigger.webhookDeliveryAttention === 'historyGap'
            ? t('settingsPlugins.eventAutomationComposer.historyGapRecoveryTitle')
            : null;
    if (!trigger.webhookRenewalWarning) return deliveryWarning ?? formatAutomationSourceStatusWarning(trigger.sourceStatus);
    const expiry = trigger.webhookSubscriptionExpiresAt;
    return [
        deliveryWarning,
        trigger.webhookDeliveryAttention === 'terminated' ? null : t('automations.detail.event.webhookRenewalMachineNeeded'),
        expiry === undefined ? null
            : `${t('connect.expiresAtLabel')} ${formatWithCachedDateTimeFormatter(expiry, undefined, LOCALE_DATE_TIME_OPTIONS)}`,
        renewalMachineName,
    ].filter(Boolean).join(' · ');
}

/** Removal is reported by the configured source's observer. */
export function formatAutomationSourceRemoval(
    status: Extract<AutomationTriggerListItem, { kind: 'pluginEvent' }>['sourceStatus'] | undefined,
) {
    return status?.code === 'triage_issue_source_removed' ? {
        label: t('workflows.triggers.activity.history.sourceUnavailable'),
        hint: t('projects.open.sourceUnavailableHint'),
    } : null;
}

/** What a source's status or failure code means to the person, or null when it has no words of its own. */
const SOURCE_STATUS_CODE_PREFIX = 'settingsPlugins.eventAutomationComposer.sourceStatusCode.';

export function formatAutomationSourceStatusCode(code: string): string | null {
    if (code === MCP_EVENT_PAYLOAD_TOO_LARGE_HISTORY_GAP || code === 'mcp_event_payload_too_large') {
        return t('settingsPlugins.eventAutomationComposer.sourceStatusCode.mcp_event_payload_too_large');
    }
    const key = `${SOURCE_STATUS_CODE_PREFIX}${code}`;
    return hasTranslation(key) ? tLoose(key) : null;
}

export function formatAutomationSourceSetupWarning(
    reason: Extract<AutomationTriggerListItem, { kind: 'pluginEvent' }>['sourceSetupRequired'],
): string | null {
    return reason === undefined ? null : t(`${SOURCE_STATUS_CODE_PREFIX}${reason}`);
}

export function formatAutomationWebhookTerminationReason(reason: AutomationWebhookTerminationReasonV1 | undefined): string | null {
    return reason === undefined ? null : t(`${SOURCE_STATUS_CODE_PREFIX}${reason}`);
}

/**
 * An enabled Event trigger's pushed source status, said when it needs the person: backing off or in attention.
 * The one presentation every trigger surface uses (a trigger's History, a resource's Automations rows).
 */
export function formatAutomationSourceStatusWarning(
    status: Extract<AutomationTriggerListItem, { kind: 'pluginEvent' }>['sourceStatus'] | undefined,
): string | null {
    if (!status || (status.state !== 'backingOff' && status.state !== 'attention') || isAutomationEventSourceHistoryGapCodeV1(status.code)) return null;
    const removal = formatAutomationSourceRemoval(status);
    if (removal) return removal.label;
    const codeLabel = status.code === null
        ? null
        : formatAutomationSourceStatusCode(status.code) ?? readDeploymentRefusalRecoveryText(status.code)?.remedy ?? null;
    return [
        t(`settingsPlugins.eventAutomationComposer.sourceStatusState.${status.state}`),
        codeLabel,
        status.nextRetryAt !== null ? t('settingsPlugins.eventAutomationComposer.sourceStatusNextRetry', {
            time: formatWithCachedDateTimeFormatter(status.nextRetryAt, undefined, LOCALE_DATE_TIME_OPTIONS),
        }) : null,
    ].filter(Boolean).join(' · ');
}

const AUTOMATION_SESSION_LIFECYCLE_STATUS_KEYS = {
    waiting: 'automations.detail.trigger.status.waiting',
    paused: 'automations.detail.trigger.status.paused',
    triggered: 'automations.detail.trigger.status.triggered',
    running: 'automations.detail.trigger.status.running',
    finished: 'automations.detail.trigger.status.finished',
    sourceFailed: 'automations.detail.trigger.status.sourceFailed',
    sourceCancelled: 'automations.detail.trigger.status.sourceCancelled',
    sourceUnavailable: 'automations.detail.trigger.status.sourceUnavailable',
} as const satisfies Record<AutomationSessionLifecycleTriggerStatus['state'], TranslationKey>;

export type AutomationRunCauseLabelContext = TriggerSummaryContext & Readonly<{
    /** The pull request start the Run's own opened Conversation evidence names; absent until it is opened. */
    conversationTrigger?: Pick<NonNullable<AutomationConversationOccurrenceEvidenceV1['hostEvidence']>, 'triggerKind' | 'pullRequest'> | null;
}>;

export function formatAutomationRunCauseLabel(cause: AutomationRunCause, context?: AutomationRunCauseLabelContext): string {
    switch (cause.kind) {
        case 'manual':
            return t('automations.detail.runMeta.cause.manual');
        case 'conversation': {
            const start = context?.conversationTrigger;
            return start
                ? formatTriggerSummary({ kind: start.triggerKind, pullRequest: start.pullRequest })
                : t('automations.detail.runMeta.cause.conversation');
        }
        case 'trigger':
            switch (cause.triggerKind) {
                case 'schedule':
                    return t('automations.detail.runMeta.cause.schedule');
                case 'pluginEvent':
                    return formatTriggerSummary({ kind: 'pluginEvent', eventRef: cause.evidence.eventRef }, context);
                case 'sessionLifecycle':
                    return formatTriggerSummary({ kind: 'sessionLifecycle', events: [cause.evidence.event], policy: cause.evidence.policy },
                        { ...context, sessionLifecycle: {} });
                case 'runLifecycle':
                    return formatTriggerSummary({ kind: 'runLifecycle', condition: cause.evidence.condition });
                case 'action':
                    return formatActionTriggerClause({ phase: cause.evidence.phase, actionIds: [cause.evidence.actionId] });
            }
    }
}

/**
 * Shared presentation key for the canonical Run state union on list and detail surfaces.
 * The union is closed by the Protocol, so every state has exactly one product label and no
 * surface paints the raw state token.
 */
const AUTOMATION_RUN_STATE_TRANSLATION_KEYS = {
    queued: 'automations.detail.runMeta.state.queued',
    claimed: 'automations.detail.runMeta.state.claimed',
    running: 'automations.detail.runMeta.state.running',
    succeeded: 'automations.detail.runMeta.state.succeeded',
    failed: 'automations.detail.runMeta.state.failed',
    cancelled: 'automations.detail.runMeta.state.cancelled',
    expired: 'automations.detail.runMeta.state.expired',
    dispatch_failed: 'automations.detail.runMeta.state.dispatch_failed',
    skipped: 'automations.detail.runMeta.state.skipped',
    missed: 'automations.detail.runMeta.state.missed',
    outcome_uncertain: 'automations.detail.runMeta.state.outcome_uncertain',
} as const satisfies Record<AutomationRunStateV3, TranslationKey>;

export function formatAutomationRunStateLabel(run: Pick<AutomationV3RunListItem, 'state' | 'workflowRunState'> & Partial<Pick<AutomationV3RunListItem, 'errorCode'>>): string {
    if (run.workflowRunState !== undefined) return describeWorkflowRunState({ state: run.workflowRunState, errorCode: run.errorCode }).label;
    const state = t(AUTOMATION_RUN_STATE_TRANSLATION_KEYS[run.state]);
    if (run.errorCode !== WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1) return state;
    const cause = t('workflows.run.stoppedByMachineOwner');
    return run.state === 'cancelled' ? cause : `${state} · ${cause}`;
}

export function formatAutomationNextRun(nextRunAt: number | null): string {
    if (nextRunAt === null) return t('automations.list.noNextRun');
    if (!Number.isFinite(nextRunAt)) return t('automations.list.nextRunPending');
    try {
        return t('automations.list.nextRun', { time: formatWithCachedDateTimeFormatter(nextRunAt, undefined, LOCALE_DATE_TIME_OPTIONS) });
    } catch {
        return t('automations.list.nextRunPending');
    }
}

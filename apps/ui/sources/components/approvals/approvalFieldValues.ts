import { localizeContributedApproval } from './contributedApprovalCopy';
import {
    describeActionResultFields as describeProtocolActionResultFields,
    describeApprovalActionFields as describeProtocolApprovalActionFields,
    describeApprovalRequestFields as describeProtocolApprovalRequestFields,
    formatWorkflowTriggerApprovalSummary,
    readReviewedFieldTitle,
    readWorkflowTriggerApproval,
    type WorkflowTriggerApprovalInput,
    type WorkflowTriggerApprovalLabels,
    resolveApprovalRequestApproveAdmission as resolveProtocolApprovalRequestApproveAdmission,
    type ApprovalRequestApproveAdmission,
    type ApprovalActionFieldsPresentation,
} from '@happier-dev/protocol/actions';
import {
    TARGET_ACTION_ANSWERING_APP_FIELD_PATH,
    TARGET_ACTION_MESSAGE_FIELD_PATH,
    TARGET_ACTION_MESSAGE_SESSION_FIELD_PATH,
} from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { findActionSpec, type ApprovalPresentationContext } from '@happier-dev/protocol/actions/actionSpecs';
import { isActionPolicyActionId } from '@happier-dev/protocol/actions/actionPolicyActionIds';
import {
    WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_REMOVE_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID,
} from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { readAgentStartActionV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { SKILL_ACTION_IDS_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionIdsV1';
import { isProviderActionIdV1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { isDatabaseActionIdV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { DatabaseTargetV1Schema, type DatabaseTargetV1 } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import { WidgetInstanceActionIdV1Schema, WidgetSizeV1Schema } from '@happier-dev/protocol/widgets';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { EnvironmentBackupDestinationBindingInputV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { HealthCheckSourceConfigV1Schema } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { ConnectedServiceAuthGroupPolicyV2Schema, ConnectedServiceAuthGroupStrategyV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { endpointProtocolLabel } from '@/providers/connection/endpointProtocolLabel';
import { describeRoleRunsAs, describeRoleWorkspaceWrites } from '@/components/roles/catalog/rolePresentation';
import { getPoolStrategyPresentation, resolveRecoveryModeLabel } from '@/sync/domains/connectedServices/connectedServicePoolPolicy';
import { readActionPolicyAudienceTarget } from '@/components/settings/actions/actionSettingsTargetDefinitions';
import { getActionTargetApprovalPolicy } from '@/components/settings/actions/actionSettingsTargetApproval';
import { readContributedActionTitle } from '@/components/tools/renderers/system/contributedActionCallTitle';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { deploymentBackupCredentialLabel } from '@/components/projects/deployments/deploymentPresentation';
import { presentDesignBuildReview } from './designBuildReview';
import { presentSessionInputHandoffFields } from './sessionInputHandoffApprovalFields';
import { getTranslationValue, t, tLoose } from '@/text';
import { resolveActionTitleKey } from '@/text/translations/actionTitleKeys';
import { resolveActionTitle, resolveApprovalPhrase } from '@/text/actionTitles';
import { formatHappierDataBytes, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { readVoiceSettingsDeclaration } from '@/voice/settings/voiceContributedSettingsDeclarations';
import { describePermissionChoice, getPermissionModeOptionsForAgentType, type PermissionChoiceDescription } from '@/sync/domains/permissions/permissionModeOptions';
import { localizeBuiltinInputFieldTitle, readBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';
import { APPROVAL_INVOLVEMENT_SETTING_ID, ApprovalInvolvementV1Schema } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { approvalInvolvementWords } from '@/components/settings/levels/approvalInvolvementWords';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { localServiceShareDurationLabel } from '@/sync/domains/local/services/publicPreview/presentation';

/** The argument a request keeps its permission mode in, whichever Action carries it. */
export function isPermissionModeFieldPath(path: string): boolean {
    const key = path.split('.').at(-1);
    return key === 'permissionMode' || key === 'permissionIntent' || key === 'permissionModeOverride';
}

/** What a request lets the agent do: its permission mode, or the approval profile it runs under (read by its name). */
export function isPermissionFieldPath(path: string): boolean {
    return isPermissionModeFieldPath(path) || path.split('.').at(-1) === 'approvalProfileId';
}

/** Review choices read exactly as the controls that author them, across every Action. */
export function formatFieldChoice(key: string, value: unknown, actionId?: string, agentId?: string): PermissionChoiceDescription | null {
    if (key === 'size' && WidgetInstanceActionIdV1Schema.safeParse(actionId).success) {
        const size = WidgetSizeV1Schema.safeParse(value);
        return size.success ? { label: t(`widgetAdd.sizes.${size.data}`) } : null;
    }
    if (key === 'actionApproval' && (actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID || actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID)
        && (value === 'automatic' || value === 'ask')) {
        return { label: t(`settingsApiTokens.grant.deployApproval.${value}`) };
    }
    if (key === 'requestedActionId') {
        const action = typeof value === 'string' ? findActionSpec(value) : null;
        return action ? { label: resolveActionTitle(action.id, action) } : null;
    }
    if (key === 'intent' && actionId === 'execution.run.start' && typeof value === 'string') {
        const label = resolveExecutionRunTitle({ intent: value }, 'summary', value);
        return label === value ? null : { label };
    }
    if (key === 'manualModelPolicy') {
        if (value === 'allowed') return { label: t('settingsActions.modes.allowed') };
        if (value === 'catalog-only') return { label: t('actionPresentation.fieldLabels.Catalog only') };
    }
    if (key === 'source' && actionId && isProviderActionIdV1(actionId) && (value === 'manual' || value === 'probe')) {
        return { label: t(value === 'manual' ? 'settingsProviders.authoring.fetchModelsNo' : 'settingsProviders.authoring.fetchModelsYes') };
    }
    if (key === 'runsAs' && readRecord(value)?.kind === 'session') {
        return { label: describeRoleRunsAs('session') };
    }
    if (key === 'workspaceWrites' && (value === 'allow' || value === 'deny')) {
        return { label: t(`notifications.actions.${value}`) };
    }
    if (key === 'workspaceWrites' && value === 'ask') return { label: describeRoleWorkspaceWrites(value) };
    if (key === 'secondOpinion') {
        if (value === 'off') return { label: t('roles.settings.secondOpinionOff') };
        if (value === 'encouraged') return { label: t('roles.settings.secondOpinionEncouraged') };
    }
    if (key === 'expectedRevision' && value === 'absent' && actionId?.startsWith('launch_profiles.')) {
        return { label: t('homeSettings.row.notSet') };
    }
    if (actionId?.startsWith('connectedServices.pools.')) {
        const label = formatPoolPolicyChoice(key, value);
        if (label !== null) return { label };
    }
    if (typeof value === 'boolean') return { label: t(value ? 'common.yes' : 'common.no') };
    if (key === APPROVAL_INVOLVEMENT_SETTING_ID) {
        const level = ApprovalInvolvementV1Schema.safeParse(value);
        return level.success ? { label: approvalInvolvementWords.field(level.data) } : null;
    }
    if (isPermissionModeFieldPath(key)) {
        const option = agentId ? getPermissionModeOptionsForAgentType(agentId, 'settings').find(({ value: mode }) => mode === value) : undefined;
        return option ?? describePermissionChoice(value);
    }
    if (key === 'transcriptStorage' || key === 'sessionStorageMode' || key === 'targetSessionStorageMode') {
        if (value === 'persisted') return { label: t('sessionsList.storagePersistedTab') };
        if (value === 'direct') return { label: t('sessionsList.storageDirectTab') };
    }
    if (key === 'ttlMs' && typeof value === 'number') return { label: localServiceShareDurationLabel(value) };
    // A Project's own worktree counts only while another Session works in the folder, so the answer says so.
    if (key === 'preferredLocalCheckout') {
        if (value === 'own_worktree') return { label: t('newSession.checkout.ownWorktreeWhileShared') };
        if (value === 'same_folder') return { label: t('newSession.checkout.noWorktree') };
    }
    return null;
}

function formatPoolPolicyChoice(key: string, value: unknown): string | null {
    if (key === 'strategy') {
        const strategy = ConnectedServiceAuthGroupStrategyV1Schema.safeParse(value);
        return strategy.success ? getPoolStrategyPresentation(strategy.data).label : null;
    }
    if (key === 'recoveryMode' && typeof value === 'string') {
        const mode = ConnectedServiceAuthGroupPolicyV2Schema.shape.recoveryMode.safeParse(value);
        return mode.success ? resolveRecoveryModeLabel(mode.data) : null;
    }
    if (key === 'resumePromptMode') {
        if (value === 'standard') return t('settingsSession.usageLimitRecovery.resumePromptStandardTitle');
        if (value === 'custom') return t('settingsSessionPages.providerLimits.resumePromptCustom');
        if (value === 'off') return t('settingsSession.usageLimitRecovery.resumePromptOffTitle');
    }
    if (key === 'preTurnProbeMode') {
        if (value === 'when_stale') return t('actionPresentation.fieldLabels.Check when stale');
        if (value === 'always_for_group') return t('actionPresentation.fieldLabels.Always check the pool');
        if (value === 'never') return t('actionPresentation.fieldLabels.Never check');
    }
    if (key === 'preTurnProbeOrder') {
        if (value === 'current_first_then_candidates') return t('actionPresentation.fieldLabels.Current account first, then candidates');
        if (value === 'candidates_first_then_current') return t('actionPresentation.fieldLabels.Candidates first, then current account');
    }
    return null;
}

function workflowTriggerLabels(environmentName?: string | null): WorkflowTriggerApprovalLabels {
    return {
        when: t('workflows.sentence.when'),
        folder: t('workflows.sentence.rows.folder'),
        runsOn: t('workflows.triggers.editor.runsOn'),
        disabled: t('common.disabled'),
        summarize: trigger => formatTriggerSummary(trigger, { eventEnvironmentName: environmentName }),
        actionTitle: actionId => {
            const spec = findActionSpec(actionId);
            return spec ? resolveActionTitle(actionId, spec) : readContributedActionTitle(actionId);
        },
    };
}

export function resolvePluginConfirmationText(text: NonNullable<TargetActionApprovalRequestV1['inputFields']>[number]['title']): string {
    const translated = typeof text === 'string' ? undefined : getTranslationValue(text.key);
    return resolvePluginLocalizedStringV2Text(text, typeof translated === 'string' ? translated : undefined);
}

export function readPluginEventTriggerApprovalSummary(input: WorkflowTriggerApprovalInput, environmentName?: string | null): string | null {
    const change = readWorkflowTriggerApproval(input);
    return change?.trigger?.kind === 'pluginEvent' ? formatWorkflowTriggerApprovalSummary(change, workflowTriggerLabels(environmentName)) : null;
}

/** Where a retained Event request supplies only a resource identity. */
export function readPluginEventTriggerApprovalEnvironmentId(input: WorkflowTriggerApprovalInput): string | null {
    const change = readWorkflowTriggerApproval(input);
    if (change?.trigger?.kind !== 'pluginEvent') return null;
    const observation = change.added?.observationOnly?.deploymentEnvironment;
    if (observation) return observation.environmentId;
    // A sealed trigger names neither its subject nor its source; only the opened one does.
    if (!('sourceConfig' in change.trigger)) return null;
    if (change.trigger.subject?.kind === 'environment') return change.trigger.subject.environmentId;
    const event = change.trigger.eventRef;
    if (event.pluginId !== HEALTH_CHECK_EVENT_REFS_V1.status.pluginId || event.localId !== HEALTH_CHECK_EVENT_REFS_V1.status.localId) return null;
    const source = HealthCheckSourceConfigV1Schema.safeParse(change.trigger.sourceConfig);
    return source.success && source.data.subject.kind === 'environment' ? source.data.subject.environmentId : null;
}

export function readTriggerUpdateApprovalAutomationId(input: WorkflowTriggerApprovalInput): string | null {
    return readWorkflowTriggerApproval(input)?.updated?.automationId ?? null;
}

/** The saved triggers that a request starts now or removes: it holds only their id, so the card adds what they run. */
export function readSavedTriggerApproval(input: WorkflowTriggerApprovalInput): Readonly<{ automationId: string; runs: boolean }> | null {
    const runs = input.actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID;
    if (!runs && input.actionId !== WORKFLOW_TRIGGER_REMOVE_ACTION_ID) return null;
    const automationId = readRecord(input.actionArgs)?.automationId;
    return typeof automationId === 'string' ? { automationId, runs } : null;
}

/** The review of a trigger whose Workflow will run without asking again, or null when each step still asks. */
export function readTriggerStandingApproval(input: WorkflowTriggerApprovalInput) {
    const change = readWorkflowTriggerApproval(input);
    const reviewed = change?.updated?.patch ?? change?.added;
    return reviewed && 'actionApproval' in reviewed && reviewed.actionApproval === 'automatic' ? change : null;
}

/** The database a reviewed read or change goes to, from a retained target request or a reviewed invocation. Its values may already be redacted. */
export function readDatabaseChangeApprovalTarget(
    request: Pick<ApprovalRequest, 'actionId' | 'actionArgs'> | TargetActionApprovalRequestV1,
): DatabaseTargetV1 | null {
    let actionId: string;
    let operands: unknown;
    if ('qualifiedActionId' in request) {
        const action = parseQualifiedPluginActionId(request.qualifiedActionId);
        if (!action) return null;
        actionId = formatQualifiedPluginActionId(action);
        operands = request.input;
    } else {
        if (request.actionId !== ACTION_INVOKE_ACTION_ID_V1) return null;
        const invocation = ActionInvokeInputSchema.safeParse(request.actionArgs);
        if (!invocation.success) return null;
        actionId = formatQualifiedPluginActionId(invocation.data.action);
        operands = invocation.data.input;
    }
    if (!isDatabaseActionIdV1(actionId)) return null;
    const target = DatabaseTargetV1Schema.safeParse(readRecord(operands)?.target);
    return target.success ? target.data : null;
}

export function presentTriggerUpdateAutomationName(
    presentation: ReturnType<typeof describeProtocolApprovalRequestFields>, name?: string | null,
): ReturnType<typeof describeProtocolApprovalRequestFields> {
    if (!name || !presentation.rows.some(row => row.path === 'automationId')) return presentation;
    return { ...presentation, rows: [
        { kind: 'value', path: 'automation.name', title: t('navigation.automations'), value: name },
        ...presentation.rows,
    ] };
}

const ACTION_POLICY_MODE_KEYS = {
    allowed: 'settingsActions.modes.allowed',
    ask_first: 'settingsActions.modes.askFirst',
    off: 'settingsActions.modes.off',
    default: 'settingsActions.modes.useDefault',
} as const;

/** An Action rule reads as Settings shows it: the Action, who uses it and the answer. A value Settings has no name for stays as written. */
function readActionPolicyFieldValue(path: string, value: string): string {
    if (path === 'actionId') {
        const key = resolveActionTitleKey(value);
        return key ? t(key) : value;
    }
    if (path === 'audience') {
        // Settings names this target by where it shows. Here it covers a person's press and a plugin's own screen alike.
        if (value === 'ui') return t('approvals.ruleAudienceApp');
        const target = readActionPolicyAudienceTarget(value);
        return target ? t(target.titleKey) : value;
    }
    return path === 'mode' && Object.hasOwn(ACTION_POLICY_MODE_KEYS, value)
        ? t(ACTION_POLICY_MODE_KEYS[value as keyof typeof ACTION_POLICY_MODE_KEYS]) : value;
}

/**
 * What "Use default" comes to, where the request alone can tell: an Account-wide rule of a built-in Action whose
 * default is one fixed answer. A scope, a Session, a plugin's Action or a default that depends on the input or on
 * the Source Control preference stays unsaid.
 */
function readActionPolicyDefaultAnswer(presentation: ApprovalActionFieldsPresentation): string | null {
    const valueOf = (path: string) => {
        const row = presentation.rows.find(entry => entry.path === path);
        return row?.kind === 'value' ? row.value : null;
    };
    if (valueOf('mode') !== 'default' || presentation.rows.some(row => !['actionId', 'audience', 'mode'].includes(row.path))) return null;
    const actionId = ActionIdSchema.safeParse(valueOf('actionId'));
    const target = readActionPolicyAudienceTarget(valueOf('audience') ?? '');
    if (!actionId.success || !target) return null;
    const policy = getActionTargetApprovalPolicy({ settings: normalizeActionsSettingsV1({}), actionId: actionId.data, targetId: target.id, target });
    // For Voice the default depends on who asks and on whether Voice may answer requests.
    if (target.id === 'voice' || policy.approvalAskedForInput || policy.approvalAskedBySourceControl) return null;
    return t(policy.approvalRequiredByPolicy ? 'settingsActions.modes.askFirst' : 'settingsActions.modes.allowed');
}

/** A backup setup's credentials read as "Repository password: <saved secret>"; how the binding is stored is not a fact to review. */
function readBackupCredentialRows(row: ApprovalActionFieldsPresentation['rows'][number]): ApprovalActionFieldsPresentation['rows'] | null {
    if (row.kind !== 'value' || row.path !== 'backupBindings' || row.valueFormat) return null;
    const secrets = (row.entries ?? []).flatMap(entry => entry.reference?.kind === 'savedSecret' ? [entry.reference] : []);
    const literal: unknown = JSON.parse(row.value);
    const bindings = Array.isArray(literal) ? literal.map(value => EnvironmentBackupDestinationBindingInputV1Schema.safeParse(value)) : [];
    if (bindings.length !== secrets.length) return null;
    return bindings.flatMap(({ data }, index) => data ? [{ kind: 'value' as const, path: `backupBindings.${index}`,
        title: deploymentBackupCredentialLabel(data.role), value: secrets[index]!.id, reference: secrets[index]! }] : [row]);
}

export function readApprovalChoiceLabels(row: Pick<Extract<ApprovalActionFieldsPresentation['rows'][number], { kind: 'value' }>,
    'value' | 'selectedOptions'>): string {
    return row.selectedOptions?.map(option => option.labelKey && typeof getTranslationValue(option.labelKey) === 'string'
        ? tLoose(option.labelKey) : option.label).join(', ') ?? row.value;
}

/** A Run's title is what a person tells it by, so it reads on its own; its other labels stay under Technical details. */
function liftRunTitle(row: ApprovalActionFieldsPresentation['rows'][number], actionArgs: unknown): ApprovalActionFieldsPresentation['rows'] | null {
    const { title } = readRecord(readRecord(actionArgs).display);
    if (row.kind !== 'value' || typeof title !== 'string') return null;
    const entries = row.entries?.filter(entry => entry.label !== 'Title') ?? [];
    return [{ kind: 'value', path: 'display.title', title: localizeBuiltinInputFieldTitle('Title'), value: title },
        ...(entries.length > 0 ? [{ ...row, entries }] : [])];
}

/** Use the App vocabulary for host fields, including labels inferred from structured input. */
function localizeHostApprovalFieldTitles(actionId: string, actionArgs: unknown, described: ApprovalActionFieldsPresentation): ApprovalActionFieldsPresentation {
    const presentation = actionId === SESSION_INPUT_HANDOFF_ACTION_ID_V1 ? presentSessionInputHandoffFields(described, actionArgs) : described;
    if (actionId === ACTION_INVOKE_ACTION_ID_V1 || presentation.rows.length === 0) return presentation;
    const spec = findActionSpec(actionId);
    const fields = [...(spec?.inputHints?.fields ?? []), ...(spec?.approvalPresentation?.inputHints?.fields ?? [])];
    const byPath = new Map(fields.map(field => [field.path, readReviewedFieldTitle(field.title)]));
    const defaultAnswer = actionId === 'actions.policy.set' ? readActionPolicyDefaultAnswer(presentation) : null;
    const skillAction = SKILL_ACTION_IDS_V1.some(id => id === actionId);
    const previousAdminAccess = actionId === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1
        ? presentation.rows.find(row => row.kind === 'value' && row.path === 'expectedAdminAccess.mode') : undefined;
    const nextAdminAccess = previousAdminAccess?.kind === 'value'
        ? presentation.rows.find(row => row.kind === 'value' && row.path === 'adminAccess.mode') : undefined;
    const rows = presentation.rows.flatMap((row): ApprovalActionFieldsPresentation['rows'] => {
        const runTitle = row.path === 'display' && readAgentStartActionV1(actionId)?.kind === 'execution_run' ? liftRunTitle(row, actionArgs) : null;
        if (runTitle) return runTitle;
        if (row.kind === 'value' && row.technical) return [row];
        if (nextAdminAccess && row === previousAdminAccess) return [];
        if (row === nextAdminAccess && row.kind === 'value' && previousAdminAccess?.kind === 'value') {
            const { selectedOptions: _selectedOptions, ...access } = row;
            return [{ ...access, title: localizeBuiltinInputFieldTitle(row.title),
                value: t('managedMachines.identity.accessTransition', {
                    from: readApprovalChoiceLabels(previousAdminAccess), to: readApprovalChoiceLabels(row),
                }) }];
        }
        const declared = byPath.get(row.path) === row.title;
        const credentials = declared && actionId === DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1 ? readBackupCredentialRows(row) : null;
        if (credentials) return credentials;
        // Resolve reference names from the original field title before translating it.
        const title = row.kind === 'value' && row.reference ? row.title : localizeBuiltinInputFieldTitle(row.title);
        const named = declared && row.kind === 'value' && isActionPolicyActionId(actionId) ? readActionPolicyFieldValue(row.path, row.value) : null;
        const value = named !== null && row.path === 'mode' && defaultAnswer ? joinHappierFacts(named, defaultAnswer) : named;
        if (value !== null && row.kind === 'value' && value !== row.value) return [{ ...row, title, value },
            // Two Actions can share a name: the exact one stays readable.
            ...(row.path === 'actionId' ? [{ ...row, path: 'actionId.exact', title, technical: true as const }] : [])];
        if (declared && row.kind === 'value' && row.path === 'template.endpointTemplates.[].protocol' && isProviderActionIdV1(actionId)) {
            // Provider protocol ids cannot contain the separator used for repeated operands.
            const protocols = row.value.split(', ').map(endpointProtocolLabel);
            return [{ ...row, title, value: protocols.join(', ') }];
        }
        const entries = row.kind === 'value' ? row.entries?.flatMap(entry => {
            if (entry.technical || entry.reference) return [entry];
            const label = localizeBuiltinInputFieldTitle(entry.label);
            if (skillAction && entry.label === 'Content kind') {
                if (entry.value === 'utf8') return [];
                if (entry.value === 'binary') return [{ ...entry, label, value: t('files.binaryFile') }];
            }
            return [label === entry.label ? entry : { ...entry, label }];
        }) : undefined;
        if (row.kind === 'value' && entries && (entries.length !== row.entries?.length
            || entries.some((entry, index) => entry !== row.entries?.[index]))) return [{ ...row, title, entries }];
        return [title === row.title ? row : { ...row, title }];
    });
    return rows.some((row, index) => row !== presentation.rows[index]) ? { ...presentation, rows } : presentation;
}

function localizeTargetActionFields(presentation: ApprovalActionFieldsPresentation): ApprovalActionFieldsPresentation {
    const rows = presentation.rows.map(row => {
        if (row.kind !== 'value') return row;
        switch (row.path) {
            case TARGET_ACTION_ANSWERING_APP_FIELD_PATH:
                return { ...row, title: t('settingsKeyboard.groupApp'), value: row.value || t('common.unknown') };
            case TARGET_ACTION_MESSAGE_SESSION_FIELD_PATH:
                return { ...row, title: t('settings.session') };
            case TARGET_ACTION_MESSAGE_FIELD_PATH:
                return { ...row, title: t('common.message') };
            default:
                return row;
        }
    });
    return rows.some((row, index) => row !== presentation.rows[index]) ? { ...presentation, rows } : presentation;
}

/** All UI readings use the program's quantity formatter; Protocol still owns the fields. */
export function describeApprovalActionFields(input: Parameters<typeof describeProtocolApprovalActionFields>[0]) {
    const presentation = describeProtocolApprovalActionFields({ ...localizeContributedApproval(input), context: { ...input.context,
        formatFieldChoice: (key, value, agentId) => formatFieldChoice(key, value, input.actionId, agentId),
        phrase: resolveApprovalPhrase, localizeFieldChoice: readBuiltinInputFieldTitle,
        readSettingDeclaration: readVoiceSettingsDeclaration,
        formatDataBytes: formatHappierDataBytes, workflowTriggerLabels: workflowTriggerLabels() } });
    return localizeHostApprovalFieldTitles(input.actionId, input.actionArgs, presentation);
}

/** Immediate and retained reviews disclose the same evaluated facts with the UI's quantity formatter. */
export function describeApprovalRequestFields(input: Parameters<typeof describeProtocolApprovalRequestFields>[0]
    & Partial<Pick<TargetActionApprovalRequestV1, 'designBuildReview'>>,
    environmentName?: string | null, automationName?: string | null,
    targetActionFieldPresentation?: ApprovalPresentationContext['targetActionFieldPresentation']) {
    if (input.designBuildReview) return presentDesignBuildReview(input.designBuildReview).fields;
    const actionId = 'actionId' in input ? input.actionId : undefined;
    const presentation = describeProtocolApprovalRequestFields('actionId' in input ? localizeContributedApproval(input) : input, {
        formatFieldChoice: (key, value, agentId) => formatFieldChoice(key, value, actionId, agentId),
        phrase: resolveApprovalPhrase, localizeFieldChoice: readBuiltinInputFieldTitle,
        targetActionFieldPresentation, readSettingDeclaration: readVoiceSettingsDeclaration,
        formatDataBytes: formatHappierDataBytes, workflowTriggerLabels: workflowTriggerLabels(environmentName),
    });
    const localized = typeof actionId === 'string'
        ? localizeHostApprovalFieldTitles(actionId, 'actionArgs' in input ? input.actionArgs : undefined, presentation)
        : localizeTargetActionFields(presentation);
    return presentTriggerUpdateAutomationName(localized, automationName);
}

/** Keep Protocol's admission decision and adapt its disclosure through the same UI presenter. */
export function resolveApprovalRequestApproveAdmission(request: ApprovalRequest): ApprovalRequestApproveAdmission;
export function resolveApprovalRequestApproveAdmission(request: ApprovalRequest | TargetActionApprovalRequestV1,
    targetActionFieldPresentation?: ApprovalPresentationContext['targetActionFieldPresentation']):
    ReturnType<typeof resolveProtocolApprovalRequestApproveAdmission>;
export function resolveApprovalRequestApproveAdmission(request: ApprovalRequest | TargetActionApprovalRequestV1,
    targetActionFieldPresentation?: ApprovalPresentationContext['targetActionFieldPresentation']) {
    const admission = resolveProtocolApprovalRequestApproveAdmission('actionId' in request ? localizeContributedApproval(request) : request, {
        formatFieldChoice: (key, value, agentId) => formatFieldChoice(key, value, 'actionId' in request ? request.actionId : undefined, agentId),
        phrase: resolveApprovalPhrase, localizeFieldChoice: readBuiltinInputFieldTitle,
        targetActionFieldPresentation, readSettingDeclaration: readVoiceSettingsDeclaration, workflowTriggerLabels: workflowTriggerLabels() });
    if (!('actionId' in request)) return { ...admission, presentation: request.designBuildReview
        ? presentDesignBuildReview(request.designBuildReview).fields : localizeTargetActionFields(admission.presentation) };
    const presentation = localizeHostApprovalFieldTitles(request.actionId, request.actionArgs, admission.presentation);
    return presentation === admission.presentation ? admission : { ...admission, presentation };
}

export function describeActionResultFields(input: Parameters<typeof describeProtocolActionResultFields>[0]) {
    return describeProtocolActionResultFields({ ...input, context: {
        formatFieldChoice: (key, value, agentId) => formatFieldChoice(key, value, input.actionId, agentId),
    } });
}

export {
    formatApprovalFieldValues,
    getApprovalFieldValues,
    projectApprovalStructuredAnswers,
    resolveApprovalVisualPreview,
    shouldHideApprovalField,
    type ApprovalVisualPreview,
    type ApprovalActionFieldRow,
    type ApprovalActionFieldsPresentation,
    type ApprovalRequestApproveAdmission,
    type ApprovalStructuredAnswer,
    type ApprovalStructuredAnswersProjection,
    type ApprovalUnrepresentableReason,
} from '@happier-dev/protocol/actions';
export {
    readAcknowledgedActionResult,
    type AcknowledgedActionResult,
    type AcknowledgedActionInverse,
} from './actionResultFacts';

import { localizeContributedApproval, readContributedApprovalReview } from './contributedApprovalCopy';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { MachineReachabilityConfigureResultV1Schema } from '@happier-dev/protocol/machines/reachability/actionsV1';
import { MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/reachability/actionIdsV1';
import { describeMachineNetworkResultWarning } from '@/components/machines/security/network/networkSurface';
import { USAGE_COACH_APPLY_ACTION_ID, USAGE_COACH_UNDO_ACTION_ID } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { readUsageCoachReviewFacts } from '@happier-dev/protocol/usage/coach/coachRemedy';
import { ReachRulesChangeV1Schema } from '@happier-dev/protocol/reach/reachRulesChangeV1';
import { USAGE_PRIVATE_RECAP_ACTION_IDS, USAGE_PUBLIC_RECAP_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { USAGE_SOURCE_CONSENT_SET_ACTION_ID, USAGE_SOURCE_STOP_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { PROJECT_SETUP_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { PROJECT_SETUP_VARIABLE_INHERITANCE_NOTICE_V1 } from '@happier-dev/protocol/projects/projectSetupSetV1';
import { CurrentUiContextCommandInvokeOutputSchema, getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isVoiceDictationActionId } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { ACCOUNT_ENCRYPTION_OPT_OUT_UNAVAILABLE } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { TEAM_CREATE_ACTION_ID_V1, TEAM_POLICY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { HOME_HUB_LAYOUT_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/specs/homeHub';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { presentPluginActionApprovalDescription } from '@/sync/domains/plugins/ui/actionPresentation';
import { ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1, ACCOUNT_SIGN_OUT_ACTION_ID_V1, ActionIdSchema, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, FRIENDS_REMOVE_ACTION_ID_V1, isWorkspaceSyncConflictResolveActionIdV1, REGISTRY_SOURCE_DELETE_ACTION_ID_V1, SESSION_ACCESS_CONTEXT_SET_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1, HOME_ACCOUNTS_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { readShownProviderAddressChangeV1 } from '@happier-dev/protocol/providers/connections/v1';
import { readShownDetectedProviderV1 } from '@happier-dev/protocol/providers/detection/v1';
import { PROVIDER_CONNECTION_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { AccountErasureReviewV1Schema, AccountErasureSharedEnvironmentReviewV1Schema, deploymentTargetKindLabelV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import { describeTeamItemsLockedAfter } from '@/components/artifacts/teamArtifactCustodyCopy';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { fillApprovalPhrase } from '@happier-dev/protocol/actions/specs/approvalPhrase';
import type { ApprovalPresentationContext } from '@happier-dev/protocol/actions/specs/definition';
import { CREW_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { CrewUpdateApprovalFactsSchema } from '@happier-dev/protocol/actions/specs/crews';
import { DeploymentBackupRestoreConfirmInputV1Schema, DeploymentNativeSnapshotUnavailableV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';
import { readTeamCredentialApprovalSources } from '@happier-dev/protocol/actions/specs/teamCredentialApproval';
import { presentFileEditorApproval } from './fileEditorApproval';
import { formatGovernanceChange, formatGovernanceSummary, readGovernanceApprovalPhase, type GovernanceApprovalPhase } from './governanceApprovalSummary';
import { appendTeamCredentialSourceSummary } from '@happier-dev/protocol/actions/specs/teamCredentialApproval';
import { readNonEmptyString, readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { stripMarkdown } from '@happier-dev/protocol/messages/markdownPlainText';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { MACHINE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { describeManagedAcquireApprovalLine } from '@/components/settings/machines/managed/managedProvisionerKind';
import { describeApprovalActionFields, getApprovalFieldValues, readMaintenanceApprovalDomains, readPackageScriptApprovalName, readScmApprovalRepository, readPluginInstallApprovalPendingReview, readSettledSessionTeamApproval, readTeamMemberApprovalPresentation, readTeamMemberSeatApproval,
    type ApprovalActionReference, type SettledSessionTeamApproval } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { resolveActionConfirmVerb, resolveActionSummary, resolveActionTitle, resolveApprovalPhrase, resolveBotDraftActionTitle } from '@/text/actionTitles';
import { formatFieldChoice } from './approvalFieldValues';
import { describeMachineAccessApproval, readMachineAccessApprovalLevel, type MachineAccessApprovalNames } from './machineAccessApproval';
import { literalApprovalValue, readApprovalFieldLabel } from './approvalFieldRows';
import { describeApprovalActionFields as describeReviewedActionFields } from './approvalFieldValues';
import { isWorkflowActionLiteralFieldV1 } from '@happier-dev/protocol/workflows/stepActionsV1';
import { getTranslationValue, t } from '@/text';
import { describeRemovedAccountKey } from '@/components/account/removedAccountKey';
import { describeBrowserAction } from '@/components/sessions/transcript/references/browserActionPhrase';
import { resolveTranscriptBrowserActionReference } from '@/components/sessions/transcript/references/transcriptBrowserActionReference';
import { projectSessionAccessLevelLabel } from '@/components/sessions/access/projectSessionAccessLevelLabel';
import { getPreferredLanguage } from '@/text/i18n';
import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { showsHostedPrices } from '@/sync/domains/purchases/purchaseFlow';
import { roleDisplayName, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { RoleActionInputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { WidgetLayoutFragmentActionIdV1Schema, readWidgetApprovalPresentationV1 } from '@happier-dev/protocol/widgets';
import { presentLocalServiceControlApproval, presentLocalServiceShareApproval, readLocalServiceControlSubject } from './localServiceControlApprovalPresentation';
import { isRequesterAppWorkflowStartV1, type ApprovalRequest, type StoredApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { DiscussionPostInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { isDiscussionPostActionIdV1, type DiscussionExternalSourceV1 } from '@happier-dev/protocol/discussions';
import { readEncryptionOffSignInWarning } from '@/components/settings/account/accountSecurityProjectionStore';
import { isAccountEncryptionDowngradeSettingsInvocationV1, readAccountEncryptionConversionApprovalCopyV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { SettingsDeclarationActionInputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { readCurrentProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { describeWorkspaceSyncEndpoint, nameWorkspaceSyncFoldersApart } from '@/sync/domains/sessionHandoff/workspaceSyncRelationshipModel';
import { WorkspaceSyncConflictResolutionV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { formatRequesterDisclosureCopy, readRequesterSignIn } from '@/components/machines/managed/requesterDisclosureNotice';
import { readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';
import { resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { getNewSessionDraftActionIdentity } from '@/components/sessions/new/hooks/useNewSessionDraftPresentation';
import { readVoiceSettingsDeclaration } from '@/voice/settings/voiceContributedSettingsDeclarations';

/** Where the request came from, as far as its words need it. */
export type ApprovalPresentationOrigin = Readonly<{ accountId?: string; machineId?: string; serverId?: string | null }>
    & Partial<Pick<StoredApprovalRequestV2['executionOriginV1'], 'caller' | 'target' | 'externalActionExecutionAuthorization'>>;

export type ActionApprovalPresentationInput = Readonly<{
    actionId: string;
    /** Immediate product consent names the operation; retained requests keep their approval verb. */
    kind?: 'confirmation';
    accountScope?: Readonly<{ serverId: string; accountId: string }>;
    actionArgs?: unknown;
    status?: ApprovalRequest['status'];
    execution?: ApprovalRequest['execution'];
    preview?: unknown;
    /** What a settled request still says about itself. */
    settledReceiptV1?: StoredApprovalRequestV2['settledReceiptV1'];
    authoredTitle?: string | null;
    authoredSummary?: string | null;
    subject?: string | null;
    executionOriginV1?: ApprovalPresentationOrigin;
    serverId?: string | null;
    incomingDiscussionNames?: IncomingDiscussionApprovalNames;
    role?: RoleCatalogEntry | null;
    homeLayoutWidgets?: readonly string[];
    gatewayDestination?: string | null;
    /** A sharing request's Machine and recipient, once read. */
    machineAccessNames?: MachineAccessApprovalNames;
    sessionTeamName?: string | null;
    /** The target Machine's readable path form (home-relative), when the presenting app knows its home. */
    formatPath?: ((path: string) => string) | null;
    /**
     * The Account key this sign-out removes from this device: the recovery key itself, or a paired device's own key,
     * which this Home may also give back to a sign-in with the Account's password.
     */
    removedAccountKey?: 'recovery' | 'device' | 'device_or_password' | null;
    /** The shared credential being deleted may have been handed to a cloud provider, which keeps it until Happier removes it there. */
    heldByProvider?: boolean;
    /** What a Restricted Workflow start sends to the shared computer, by name (`readWorkflowRunSignInPurposes`). */
    signInPurposes?: readonly string[];
    /** Its Code steps whose tools that computer refuses, by name (`readStartCodeStepsWithTools`). */
    codeStepsWithTools?: readonly string[];
    /** The provider being removed uses a saved key, which removing it leaves under Secrets. */
    providerKeyStays?: boolean;
}>;

/** Public presentation facts for the integration named by this incoming message. */
export type IncomingDiscussionApprovalNames = Readonly<{
    providerPluginId: string;
    providerName: string | null;
    ownerName: string | null;
}>;

export function readMachineNetworkApprovalWarning(input: Pick<ActionApprovalPresentationInput, 'actionId' | 'execution'>): string | null {
    if (input.actionId !== MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1 || !input.execution?.ok) return null;
    const parsed = MachineReachabilityConfigureResultV1Schema.safeParse(input.execution.result);
    return parsed.success ? describeMachineNetworkResultWarning(parsed.data) : null;
}

/** Readable imported provenance exists before publication; private routing is never a label. */
export function readIncomingDiscussionApprovalSource(input: Readonly<{ actionId?: string | null; actionArgs?: unknown }>): DiscussionExternalSourceV1 | null {
    if (!isDiscussionPostActionIdV1(input.actionId ?? '')) return null;
    const parsed = DiscussionPostInputV1Schema.safeParse(input.actionArgs);
    return parsed.success && 'externalSource' in parsed.data.content ? parsed.data.content.externalSource ?? null : null;
}

function formatSettledSessionTeamApproval(approval: SettledSessionTeamApproval, teamName?: string | null): string {
    const summary = approval.kind === 'teamCleared' ? t('session.access.contextCleared')
        : t('session.access.contextSet', { team: approval.teamGrantName ?? teamName ?? t('common.unavailable') });
    const access = approval.grants.length === 0 ? t('session.access.noDirectTeamGrants')
        : approval.grants.map(grant => `${grant.name} — ${projectSessionAccessLevelLabel(grant.accessLevel)}`).join('\n');
    return `${summary}\n${access}`;
}

/** These Actions' ordinary operands supply the change even when there is no special consequence. */
function readGovernanceSummaryFromInput(spec: ReturnType<typeof getActionSpec>, input: ActionApprovalPresentationInput,
    phase: GovernanceApprovalPhase): string | null {
    if (spec.id === SESSION_ACCESS_CONTEXT_SET_ACTION_ID_V1 && phase === 'completed') {
        const settled = readSettledSessionTeamApproval(input);
        if (settled) return formatSettledSessionTeamApproval(settled, input.sessionTeamName);
    }
    const homeSettings = spec.approvalPresentation?.homeSettingMapInputPaths !== undefined;
    if (!(homeSettings || spec.id === TEAM_CREATE_ACTION_ID_V1 || spec.id === TEAM_POLICY_SET_ACTION_ID_V1
        || spec.id === SESSION_ACCESS_CONTEXT_SET_ACTION_ID_V1)) return null;
    const parsed = spec.inputSchema.safeParse(input.actionArgs);
    if (!parsed.success) return null;
    const args = readRecord(parsed.data);
    if (homeSettings) {
        return formatGovernanceChange(phase, t(args.discardPendingRestart === true
            ? 'actionConfirmations.governance.change.homeSettingsDiscard' : 'actionConfirmations.governance.change.homeSettings'));
    }
    if (spec.id === TEAM_CREATE_ACTION_ID_V1 && typeof args.name === 'string') {
        return formatGovernanceChange(phase, t('actionConfirmations.governance.change.teamCreate', { name: args.name }));
    }
    if (spec.id === TEAM_POLICY_SET_ACTION_ID_V1) {
        return formatGovernanceChange(phase, t('actionConfirmations.governance.change.teamPolicy'));
    }
    const clearing = args.primaryTeamId === null;
    const sentence = formatGovernanceChange(phase, t(clearing
        ? 'actionConfirmations.governance.change.sessionTeamClear' : 'actionConfirmations.governance.change.sessionTeamSet'));
    if (phase !== 'pending') return sentence;
    return [sentence, t('actionConfirmations.governance.sessionTeamGrantsStay'),
        clearing ? null : t('actionConfirmations.governance.sessionTeamPolicyGrant')].filter(Boolean).join(' ');
}

export type ApprovalSummaryInput = Readonly<{ actionId: string; actionArgs: unknown; status?: ApprovalRequest['status'];
    executionOriginV1?: StoredApprovalRequestV2['executionOriginV1']; execution?: ApprovalRequest['execution'];
    approval?: ApprovalRequest['approval']; heldByProvider?: boolean; signInPurposes?: readonly string[]; codeStepsWithTools?: readonly string[];
    machineAccessNames?: MachineAccessApprovalNames }>;

export function readCarriedApprovalSummary(preview: unknown): string | null {
    const { summary } = readRecord(preview);
    return typeof summary === 'string' ? summary.trim() || null : null;
}

/** The start of the shell command a request would run, or of a Workflow code step's code; null for every other request. */
function readApprovalCommandStart(request: Readonly<{ actionId: string; actionArgs?: unknown }>): string | null {
    if (!isWorkflowActionLiteralFieldV1(request.actionId, 'command')) return null;
    const { command, code } = readRecord(getActionSpec(ActionIdSchema.parse(request.actionId)).approvalPresentation?.projectInput?.(request.actionArgs) ?? request.actionArgs);
    return readNonEmptyString(readNonEmptyString(command ?? code)?.split('\n')[0]) ?? null;
}

/**
 * What tells a request from the next one of the same Action, on one line: the command it would run, or the start of the
 * first operand its Action declares to lead (a new Session's title, else its first message). It reads only operands the
 * review shows this person outside Technical details; null when there are none, and the row reads as it does without.
 */
export function readApprovalLead(request: Pick<ApprovalRequest, 'actionId' | 'actionArgs' | 'preview' | 'status'>): string | null {
    const command = readApprovalCommandStart(request);
    if (command) return command;
    const accessLevel = readMachineAccessApprovalLevel(request);
    if (accessLevel) return accessLevel;
    const actionId = ActionIdSchema.safeParse(request.actionId);
    const paths = actionId.success ? getActionSpec(actionId.data).approvalPresentation?.leadInputPaths : undefined;
    if (!paths) return null;
    const { rows } = describeReviewedActionFields(request);
    for (const path of paths) {
        const row = rows.find(candidate => candidate.path === path || path.startsWith(`${candidate.path}.`));
        if (row?.kind !== 'value' || row.technical || row.reference) continue;
        // A group (a Workflow's inputs) leads with its values; a member of a shown group is read from the request itself.
        const text = row.path !== path ? getApprovalFieldValues(request.actionArgs, path)[0]
            : row.entries ? joinHappierFacts(...row.entries.map(entry => entry.technical || entry.reference ? null : entry.value))
            : row.valueFormat === 'clear' ? literalApprovalValue(row, readApprovalFieldLabel(row.title))
            : row.value;
        const line = readFirstPlainLine(text);
        if (line) return line;
    }
    return null;
}

function readFirstPlainLine(text: unknown): string | null {
    if (typeof text !== 'string') return null;
    for (const line of text.split('\n')) {
        const plain = stripMarkdown(line);
        if (plain) return plain;
    }
    return null;
}

/** Typed governance can originate a summary. Other families still need the captured preview. */
export function readApprovalPreviewSummary(preview: unknown, request?: ApprovalSummaryInput, subject?: string | null,
    homeLayoutWidgets?: readonly string[], gatewayDestination?: string | null): string | null {
    const storedSummary = readCarriedApprovalSummary(preview);
    const actionId = request ? ActionIdSchema.safeParse(request.actionId) : null;
    if (!request || !actionId?.success) return storedSummary;
    const presentationInput = { ...request, preview, subject, homeLayoutWidgets, gatewayDestination };
    if (readContributedApprovalReview(presentationInput)) return presentActionApproval(presentationInput).summary;
    if (!storedSummary) {
        if (request.actionArgs == null && !request.execution?.ok) return null;
        const presentation = presentActionApproval(presentationInput);
        return presentation.governance ? presentation.summary : null;
    }
    const spec = getActionSpec(actionId.data);
    // Confirm input carries the copy removals agreed at preparation, including an explicit empty list.
    const restoreReview = actionId.data === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1
        ? DeploymentBackupRestoreConfirmInputV1Schema.safeParse(request.actionArgs).data : undefined;
    const captured = restoreReview?.earlierCopies !== undefined
        || readWidgetApprovalPresentationV1(preview) || readTeamCredentialApprovalSources(preview).length > 0;
    let usesPhrase = false;
    const canonical = !captured && spec.approvalPresentation
        && (spec.inputSchema.safeParse(request.actionArgs).success || spec.approvalPresentation.inputSchema?.safeParse(request.actionArgs).success)
        ? spec.approvalPresentation.summary?.(request.actionArgs, {
            readSettingDeclaration: readVoiceSettingsDeclaration,
            phrase: (template, values) => {
                usesPhrase = true;
                return fillApprovalPhrase(template, values);
            },
        }) : null;
    // A generic Action description cannot replace copy supplied by the receiving owner.
    // An Action that words its own consequence says it here from the reviewed input and captured facts, in the person's
    // language: the stored English sentence may come from an older computer and say less. Only a stored sentence that alone
    // carries a name (copies a restore removes, a saved widget group) stays.
    const storedNames = restoreReview !== undefined && restoreReview.earlierCopies === undefined
        || WidgetLayoutFragmentActionIdV1Schema.safeParse(spec.id).success && !readNonEmptyString(readRecord(preview).widgetLibraryName);
    const authoredSummary = canonical && canonical !== spec.description?.trim() && canonical !== spec.inputHints?.description?.trim()
        ? !usesPhrase ? canonical : storedNames ? storedSummary : null : storedSummary;
    return presentActionApproval({ ...presentationInput, authoredSummary: captured ? null : authoredSummary }).summary;
}

/** The review's declared Machine field names where a gateway will run. */
export function readGatewayApprovalMachine(input: ActionApprovalPresentationInput): ApprovalActionReference | undefined {
    if (input.actionId !== 'providers.connections.update') return undefined;
    const field = describeApprovalActionFields({ ...input, actionArgs: input.actionArgs }).rows.find(row => row.path === 'gatewayPlacement.machineId');
    return field?.kind === 'value' ? field.reference : undefined;
}

/** Only the Account override Actions name an Account catalog Role. */
export function readActionApprovalRoleId(input: ActionApprovalPresentationInput): string | null {
    if (input.actionId !== 'roles.override.set' && input.actionId !== 'roles.override.reset') return null;
    const parsed = RoleActionInputSchemasV1[input.actionId].safeParse(input.actionArgs);
    return parsed.success ? parsed.data.roleId : null;
}

/** The existing Protocol reference projection owns subject identity, never a caller's id guess. */
export function readActionApprovalSubject(input: ActionApprovalPresentationInput): ApprovalActionReference | undefined {
    // The captured admission already names both operands; do not issue a second principal lookup.
    if (input.actionId === 'teams.members.add' && readTeamMemberApprovalPresentation(input.preview, input.actionArgs)) return undefined;
    const serviceControl = readLocalServiceControlSubject(input);
    if (serviceControl) return serviceControl;
    // A layout change may act on several widgets. Its title describes the change.
    if (input.actionId === HOME_HUB_LAYOUT_UPDATE_ACTION_ID) return undefined;
    // A new Discussion doesn't exist yet, and those in it are not what it is about.
    if (input.actionId === 'discussion.create') return undefined;
    const { rows } = describeApprovalActionFields({ ...input, actionArgs: input.actionArgs });
    // A post that goes to several accounts is about none of them alone; Details names each.
    if (rows.some(row => row.kind === 'value' && row.path === 'inputs.accounts' && (row.entries?.length ?? 0) > 1)) return undefined;
    const references = rows.flatMap(row => row.kind === 'value'
        ? [...(row.reference ? [row.reference] : []), ...(row.entries?.flatMap(entry => entry.reference ? [entry.reference] : []) ?? [])]
        : []).filter(reference => reference.kind !== 'replacedDefaults' && !(reference.kind === 'approvalProfile' && reference.id === null)); // These name nothing.
    // The catalog row owns naming. The header only names the Action.
    if (references.some(reference => reference.kind === 'machinePreset' || reference.kind === 'machinePool'
        || reference.kind === 'teamCredentialResource')) return undefined;
    // Policy is set on the Team. Groups and profiles name the defaults inside that policy.
    if (input.actionId === TEAM_POLICY_SET_ACTION_ID_V1) return references.find(reference => reference.kind === 'team');
    // A workspace-sync request is titled by its Action; its controller machine and linked folders read in Details.
    if (input.actionId.startsWith('workspace.sync.')) return undefined;
    if (input.actionId === 'scm.diffSummary.result.clear' && input.executionOriginV1?.machineId) {
        return { kind: 'machine', id: input.executionOriginV1.machineId };
    }
    // The Home only routes the request: the thing acted on (a Machine, a Session, a person) is the subject when there
    // is one, before the Group and then the Team it happens in.
    const rank = (reference: ApprovalActionReference) => reference.kind === 'task' ? -1 : reference.kind === 'home' ? 3
        : reference.kind === 'team' ? 2 : reference.kind === 'group' ? 1 : 0;
    return references.reduce<ApprovalActionReference | undefined>(
        (best, reference) => best === undefined || rank(reference) < rank(best) ? reference : best, undefined);
}

/** A plugin Update travels as `plugins.install`; its evaluated review says whether it installs or updates. */
export function readPluginInstallApprovalChange(preview: unknown): 'install' | 'update' | null {
    const pendingReview = readPluginInstallApprovalPendingReview(preview);
    if (!pendingReview) return null;
    return pendingReview.reason === 'authorityExpansion' ? 'update' : 'install';
}

/** Shared by immediate confirmation and retained decisions without rebuilding the consequence body. */
export function readActionApprovalConfirmLabel(actionId: string, preview: unknown): string | null {
    const parsed = ActionIdSchema.safeParse(actionId);
    if (!parsed.success) return null;
    if (parsed.data === 'plugins.install' && readPluginInstallApprovalChange(preview) === 'update') return t('common.update');
    if (parsed.data === 'scm.diffSummary.result.clear') return t('walkthroughSettings.clear');
    if (parsed.data === REGISTRY_SOURCE_DELETE_ACTION_ID_V1) return t('capabilities.registries.detail.remove');
    if (parsed.data === PROVIDER_CONNECTION_DELETE_ACTION_ID_V1) return t('common.remove');
    // The same verb as the Devices row and the review's title ("Sign out of …").
    if (parsed.data === ACCOUNT_SIGN_OUT_ACTION_ID_V1) return t('settingsAccount.deviceSignIns.signOut');
    if (parsed.data === 'session.pending.markHandled') return t('session.pendingMessages.actions.markHandled');
    if (parsed.data === 'session.pending.dismiss') return t('common.discard');
    if (parsed.data === 'session.pending.sendAsNew') return t('session.pendingMessages.actions.sendAgain');
    const contributed = readContributedApprovalReview({ actionId, preview });
    if (contributed?.confirmVerb !== undefined) return resolvePluginLocalizedStringV2Text(contributed.confirmVerb);
    const fileEditor = presentFileEditorApproval({ actionId, preview });
    if (fileEditor) return fileEditor.confirmLabel;
    const verb = getActionSpec(parsed.data).confirmVerb;
    return verb === undefined ? null : resolveActionConfirmVerb(verb);
}

/** The draft a New Session draft Action targets (by `draftId`, or a `newSession` composer ref), read through its identity owner. */
function readNewSessionDraftActionIdentity(actionId: string, actionArgs: unknown) {
    if (resolveBotDraftActionTitle(actionId) === null || !actionArgs || typeof actionArgs !== 'object') return null;
    const args = actionArgs as { draftId?: unknown; ref?: { kind?: unknown; draftId?: unknown } };
    const draftId = typeof args.draftId === 'string' ? args.draftId
        : args.ref?.kind === 'newSession' && typeof args.ref.draftId === 'string' ? args.ref.draftId : null;
    return draftId ? getNewSessionDraftActionIdentity(getActiveServerAccountScope(), draftId, actionId === 'session.draft.delete') : null;
}

function readAgentInstallApproval(actionArgs: unknown): Readonly<{ agentId: string; update: boolean }> | null {
    if (!actionArgs || typeof actionArgs !== 'object') return null;
    const { agentId, intent } = actionArgs as { agentId?: unknown; intent?: unknown };
    return typeof agentId === 'string' && agentId.trim() ? { agentId: agentId.trim(), update: intent === 'update' } : null;
}

const USAGE_RECAP_TITLES = {
    'approvals.usageReview.recapCopies': ['approvals.usageReview.recapCopyTitle', 'approvals.usageReview.recapCopyCostsTitle'],
    'approvals.usageReview.recapSaves': ['approvals.usageReview.recapSaveTitle', 'approvals.usageReview.recapSaveCostsTitle'],
    'approvals.usageReview.recapShares': ['approvals.usageReview.recapShareTitle', 'approvals.usageReview.recapShareCostsTitle'],
} as const;

/** The Inbox answers a recap from its row, so the title says what happens to the image and that it shows costs, from the page's own facts. */
function readUsageRecapTitle(input: ActionApprovalPresentationInput): string | null {
    if (input.actionId !== USAGE_PRIVATE_RECAP_ACTION_IDS.deliver && input.actionId !== USAGE_PUBLIC_RECAP_ACTION_IDS.deliver) return null;
    const { rows } = describeApprovalActionFields({ actionId: input.actionId, actionArgs: input.actionArgs, status: input.status });
    const fact = (path: string) => rows.flatMap(row => row.kind === 'value' && row.path === path ? row.selectedOptions ?? [] : [])[0]?.labelKey;
    const titles = Object.entries(USAGE_RECAP_TITLES).find(([outcome]) => outcome === fact('outcome'))?.[1];
    return titles ? t(titles[fact('costs') === 'approvals.usageReview.recapCostsShown' ? 1 : 0]) : null;
}

/** A Coach fix, and its Undo, say what they change in the words of the Coach button; a change without such words keeps the Action's title. */
function readUsageCoachChangeTitle(input: ActionApprovalPresentationInput): string | null {
    if (input.actionId !== USAGE_COACH_APPLY_ACTION_ID && input.actionId !== USAGE_COACH_UNDO_ACTION_ID) return null;
    const spec = getActionSpec(input.actionId);
    // A settled request already holds its reviewed facts; an open one still holds the references they come from.
    const facts = readRecord(spec.inputSchema.safeParse(input.actionArgs).success
        ? spec.approvalPresentation?.projectInput?.(input.actionArgs, readUsageCoachReviewFacts(input.preview)) : input.actionArgs);
    const where = ReachRulesChangeV1Schema.safeParse(facts.where).data;
    const states = new Set(where?.kind === 'write' ? [where.write.state] : where?.rules.map(rule => rule.enabled ? 'on' : 'off'));
    if (states.size === 1 && !states.has('inherit')) return t(states.has('on') ? 'usage.board.coach.apply_mcp_on' : 'usage.board.coach.apply_mcp_off');
    if (facts.modelId !== undefined) return t('usage.board.coach.apply_model');
    return facts.agentTarget !== undefined ? t('usage.board.coach.apply_prepared_session') : null;
}

/** A page step names the field, button, link or page it is for ("Fill in Name") and what it enters, in the transcript's own words. */
function readBrowserStepTitle(input: ActionApprovalPresentationInput): Readonly<{ source: string; entered: string | null }> | null {
    if (!input.actionId.startsWith('browser.automation.')) return null;
    const reference = resolveTranscriptBrowserActionReference({ toolName: input.actionId, state: 'running', input: input.actionArgs, result: null });
    if (!reference) return null;
    const payload = readRecord(readRecord(input.actionArgs).payload);
    const value = reference.verb === 'type' ? payload.text : reference.verb === 'fill' || reference.verb === 'select' ? payload.value : null;
    const entered = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() || null : null;
    // Reading a page has many Actions of its own; the shared words say only that it is looked at.
    return reference.verb === 'look' || reference.verb === 'other' ? null : { source: describeBrowserAction(reference, 'pending'), entered };
}

/** Where the App may not show a seat's price, its yes is given on the web, as on the Seats page. */
export function readTeamSeatApprovalWithheld(input: Readonly<{ actionId: string; actionArgs?: unknown; preview?: unknown }>): string | null {
    return !showsHostedPrices() && readTeamMemberSeatApproval(input.preview, input.actionArgs)
        ? t('teams.billing.approveSeatOnWeb') : null;
}

/** What an approved seat charges today and each month, in the words the Seats page uses. */
function describeTeamSeatCost(seat: NonNullable<ReturnType<typeof readTeamMemberSeatApproval>>): string {
    if (seat.priceUnknown) return t('teams.billing.seatPriceUnknown');
    const amount = (minor: number) => formatMinorAmount(minor, seat.currency, getAppFormattingLocale());
    const today = seat.dueNowMinor === undefined ? null
        : `${t('planSurface.estimatedBeforeTax')}: ${seat.dueNowMinor === 0 ? amount(0) : t('teams.billing.aboutAmount', { amount: amount(seat.dueNowMinor) })}`;
    const cost = [today, t('teams.billing.pricePerSeat', { price: amount(seat.monthlyMinor) })].filter(Boolean).join(' · ');
    if (seat.onJoin) return `${cost}\n\n${t(seat.onJoin === 'charged' ? 'teams.billing.invitedSeat' : 'teams.billing.requestedChange')}`;
    return seat.renewsPlan ? `${cost}\n\n${t('planSurface.renewsAgain')}` : cost;
}

/** A Workflow that a Session on another person's computer asked for: why it still asks, and what goes along. */
function describeRequesterAppWorkflowStart(input: ActionApprovalPresentationInput): string | null {
    const { target, caller } = input.executionOriginV1 ?? {};
    if (!caller || target?.kind !== 'machine'
        || !isRequesterAppWorkflowStartV1({ ...input, executionOriginV1: { ...input.executionOriginV1, caller } })) return null;
    const { custodian, effectiveAccessClass } = readRecord(readRecord(input.preview).requesterCredentialDisclosure);
    const state = readRegisteredStorageState();
    const known = state && resolveServerScopedMachine(state, input.serverId ?? input.executionOriginV1?.serverId, target.machineId);
    const machine = readDisplayedMachineName(known) ?? target.machineId;
    const directory = target.project?.directory ?? null;
    return [t('machineRequester.startsFromApp', { machine, directory: directory && (input.formatPath?.(directory) ?? directory) }), formatRequesterDisclosureCopy({
        owner: known?.access?.custodian.displayName?.trim() || (readNonEmptyString(readRecord(custodian).displayName) ?? null), retention: 'run', machine, signInPurposes: input.signInPurposes,
        codeStepsWithTools: input.codeStepsWithTools,
        signIn: readRequesterSignIn(known?.accessClass ?? effectiveAccessClass, 'run'),
    }).description].join('\n\n');
}

/** What a yes to a Sync conflict does: whose version replaces which, by the machines this device can name. */
export function readWorkspaceSyncConflictReview(input: Pick<ActionApprovalPresentationInput, 'actionId' | 'actionArgs'>): Readonly<{
    path: string; consequence: string; summary: string }> | null {
    if (!isWorkspaceSyncConflictResolveActionIdV1(input.actionId)) return null;
    const parsed = WorkspaceSyncConflictResolutionV1Schema.safeParse(input.actionArgs);
    if (!parsed.success) return null;
    const { path, source, strategy, targets } = parsed.data;
    const state = readRegisteredStorageState();
    const refs = state ? readCurrentProjectAccountRows(state)?.workspaceRefs ?? [] : [];
    const folders = [source, ...targets].map(({ workspaceRefId }) => {
        const resolution = resolveWorkspaceRefById(refs, workspaceRefId);
        const ref = resolution.kind === 'resolved' ? resolution.ref : null;
        const machine = state && ref?.machineId ? resolveServerScopedMachine(state, ref.serverId, ref.machineId) : null;
        return describeWorkspaceSyncEndpoint(workspaceRefId, ref, readDisplayedMachineName(machine));
    });
    const oneMachine = new Set(folders.map(folder => folder.machineName)).size < folders.length;
    const names = oneMachine ? nameWorkspaceSyncFoldersApart(folders, 'short') : null;
    const [from = null, ...to] = folders.map(folder => folder.machineName && (names
        ? joinHappierFacts(names.get(folder.workspaceRefId) ?? folder.name, folder.machineName) : folder.machineName));
    const destinations = to.every(name => name !== null) ? to.join(', ') : null;
    const consequence = source.expected.kind === 'missing'
        ? t('workspaceSync.resolve.approvalRemoval', { targets: destinations })
        : t('workspaceSync.resolve.approvalConsequence', { source: from, targets: destinations });
    return { path, consequence, summary: strategy === 'keep_both' ? `${consequence} ${t('workspaceSync.resolve.approvalKeepsOther')}` : consequence };
}

/** One UI copy boundary for confirmation, Inbox, page and preview; authored plugin copy stays authored. */
export function presentActionApproval(input: ActionApprovalPresentationInput): Readonly<{
    title: string | null; summary: string | null; confirmLabel: string | null; destructive?: boolean; governance?: true;
}> {
    const fileEditor = presentFileEditorApproval(input);
    if (fileEditor) return { title: fileEditor.title, summary: fileEditor.summary, confirmLabel: fileEditor.confirmLabel,
        ...(fileEditor.destructive ? { destructive: true } : {}) };
    const serviceControl = presentLocalServiceControlApproval({ actionId: input.actionId, actionArgs: input.actionArgs, subject: input.subject });
    const parsed = ActionIdSchema.safeParse(input.actionId);
    if (!parsed.success) {
        const title = input.authoredTitle?.trim() || input.actionId.trim() || null;
        return { title, summary: input.authoredSummary?.trim() || readCarriedApprovalSummary(input.preview), confirmLabel: input.kind === 'confirmation' ? title : null };
    }
    const spec = getActionSpec(parsed.data);
    // A pressed contribution is named by its own declaration (title, verb), never the generic host Action.
    const contributed = readContributedApprovalReview(localizeContributedApproval(input, input.accountScope));
    if (contributed) {
        const verb = contributed.confirmVerb === undefined ? '' : resolvePluginLocalizedStringV2Text(contributed.confirmVerb).trim();
        return { title: contributed.confirmation?.title ?? contributed.title,
            summary: presentPluginActionApprovalDescription(contributed.confirmation?.body ?? contributed.description),
            confirmLabel: verb || (input.kind === 'confirmation' ? contributed.title : resolveActionConfirmVerb(undefined)),
            ...(contributed.destructive ? { destructive: true } : {}) };
    }
    if (spec.id === 'settings.invoke') {
        const operation = SettingsDeclarationActionInputSchemasV1['settings.invoke'].safeParse(input.actionArgs);
        const credential = operation.success ? operation.data.input : null;
        if (credential?.kind === 'voice_saved_secret'
            && (credential.operation === 'bind' || credential.operation === 'remove')) {
            const removing = credential.operation === 'remove';
            const title = t(removing ? 'settingsVoice.local.voiceCredential.deleteTitle'
                : 'settingsVoice.local.voiceCredential.useSavedSecretTitle');
            return { title, summary: removing ? t('settingsVoice.local.voiceCredential.deleteAccountBody') : null,
                confirmLabel: input.kind === 'confirmation'
                    ? removing ? t('common.remove') : title : t('approvals.approve') };
        }
    }
    // Create names a new machine, not its routing Home. The review owner projects the same name for pending and retained asks.
    const createdMachineName = spec.id === 'machines.managed.acquire'
        ? describeApprovalActionFields({ actionId: spec.id, actionArgs: input.actionArgs, status: input.status }).rows
            .find(row => row.kind === 'value' && row.path === 'name') : undefined;
    const teamMember = spec.id === 'teams.members.add'
        ? readTeamMemberApprovalPresentation(input.preview, input.actionArgs) : null;
    const teamMemberSeat = readTeamMemberSeatApproval(input.preview, input.actionArgs);
    const command = spec.id === CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID && input.execution?.ok
        ? CurrentUiContextCommandInvokeOutputSchema.safeParse(input.execution.result) : null;
    const commandTitle = command?.success ? command.data.commandTitle : undefined;
    const browserStep = readBrowserStepTitle(input);
    const syncConflict = readWorkspaceSyncConflictReview(input);
    const subject = spec.id === HOME_HUB_LAYOUT_UPDATE_ACTION_ID ? null
        : browserStep ? browserStep.entered
        : teamMember ? `${teamMember.accountName} · ${teamMember.teamName}`
        : createdMachineName?.kind === 'value' ? createdMachineName.value : commandTitle ?? syncConflict?.path ?? input.subject;
    const settingsReview = spec.id === 'settings.invoke' ? readAccountEncryptionConversionApprovalCopyV1(input.actionArgs) : null;
    if (settingsReview) {
        const title = t(settingsReview.titleKey);
        const consequence = t(settingsReview.summaryKey);
        const notice = readRecord(input.preview).accountEncryptionNotice;
        const limit = notice === ACCOUNT_ENCRYPTION_OPT_OUT_UNAVAILABLE ? t('settingsAccount.encryptionStaysOnHere') : null;
        const provider = input.kind === 'confirmation' && input.accountScope
            && isAccountEncryptionDowngradeSettingsInvocationV1(input.actionArgs)
            ? readEncryptionOffSignInWarning(input.accountScope) : undefined;
        const signInWarning = provider ? t('settingsAccount.encryptionOffSignInWarning', { provider }) : null;
        return {
            title,
            summary: [consequence, limit, signInWarning].filter(Boolean).join('\n\n'),
            confirmLabel: input.kind === 'confirmation' ? title : resolveActionConfirmVerb(undefined),
        };
    }
    const confirmLabel = readActionApprovalConfirmLabel(spec.id, input.preview)
        ?? (input.kind === 'confirmation' ? resolveActionTitle(spec.id, spec) : resolveActionConfirmVerb(undefined));
    const incoming = readIncomingDiscussionApprovalSource(input);
    if (incoming) {
        const names = input.incomingDiscussionNames?.providerPluginId === incoming.providerPluginId ? input.incomingDiscussionNames : null;
        return { title: [t('session.collaboration.discussion.controls.incomingMessage'), names?.providerName,
            incoming.conversationDisplayName, incoming.senderDisplayName === incoming.conversationDisplayName ? undefined : incoming.senderDisplayName, names?.ownerName].filter(Boolean).join(' · '),
            summary: null, confirmLabel };
    }
    if (spec.id === REGISTRY_SOURCE_DELETE_ACTION_ID_V1) {
        return {
            title: t('actionPresentation.title', { actionId: spec.id,
                source: t('capabilities.registries.detail.remove'), subject }),
            summary: t('capabilities.registries.detail.removeConfirm'),
            confirmLabel,
        };
    }
    // Removing a provider says one verb everywhere: its menu row ("Remove provider"), this title and its button.
    if (spec.id === PROVIDER_CONNECTION_DELETE_ACTION_ID_V1) {
        return {
            title: t('actionPresentation.title', { actionId: spec.id, source: t('settingsProviders.detail.deleteTitle'), subject }),
            summary: [t('settingsProviders.detail.deleteDescription'),
                input.providerKeyStays ? t('settingsProviders.detail.deleteKeyStays') : null].filter(Boolean).join(' '),
            confirmLabel,
            destructive: true,
        };
    }
    // Removing someone from a Group asks about that person and says what they lose; Details name the Group.
    if (spec.id === 'teams.groups.members.remove') {
        return {
            title: input.kind === 'confirmation'
                ? input.subject?.trim() ? t('teams.groups.removeMemberTitle', { name: input.subject.trim() }) : t('teams.groups.removeNative')
                : t('actionPresentation.title', { actionId: spec.id, source: t('teams.groups.removeNative'), subject }),
            summary: t('teams.groups.removeMemberBody'),
            confirmLabel,
            destructive: true,
        };
    }
    // Removing someone from a Team says what they lose and what stays; the Details name the person and the Team.
    if (spec.id === 'teams.members.remove') {
        return {
            title: t('actionPresentation.title', { actionId: spec.id, source: resolveActionTitle(spec.id, spec), subject }),
            summary: [
                `${t('teams.members.removal.ends')} ${t('teams.members.removal.kept')}`,
                ...describeTeamItemsLockedAfter(readRecord(input.preview).teamArtifactCustody),
            ].join('\n\n'),
            confirmLabel,
            destructive: true,
        };
    }
    if (spec.id === 'scm.diffSummary.result.clear' && spec.inputSchema.safeParse(input.actionArgs).success) {
        return {
            title: t('walkthroughSettings.clearTitle'),
            summary: t('walkthroughSettings.clearDescription', { machine: input.subject?.trim() || t('machine.thisMachineInSentence') }),
            confirmLabel,
            ...(spec.irreversible ? { destructive: true } : {}),
        };
    }
    // An Agent install names the Agent and its verb (round 18 d); the protocol summary can only say "this agent".
    const agentInstall = spec.id === 'machines.agents.install' ? readAgentInstallApproval(input.actionArgs) : null;
    if (agentInstall) {
        const agent = resolveAgentCatalogTitle(agentInstall.agentId);
        return {
            title: t('actionPresentation.title', { actionId: spec.id, subject,
                source: t(agentInstall.update ? 'agentInstallJob.approvalTitleUpdate' : 'agentInstallJob.approvalTitleInstall', { agent }) }),
            summary: t(agentInstall.update ? 'agentInstallJob.approvalSummaryUpdate' : 'agentInstallJob.approvalSummaryInstall', { agent }),
            confirmLabel,
            ...(spec.irreversible ? { destructive: true } : {}),
        };
    }
    if (serviceControl) return { ...serviceControl, confirmLabel, destructive: spec.irreversible === true };
    const role = input.role?.roleId === readActionApprovalRoleId(input) ? input.role : null;
    const roleKind = role ? role.source === 'built_in' ? t('roles.settings.sourceBuiltIn')
        : role.source === 'user' ? t('roles.settings.sourceYours')
        : role.source === 'shared' ? t('roles.settings.sourceShared') : t('roles.settings.groupPlugins') : null;
    const roleIdentity = role && roleKind ? { name: roleDisplayName(role.role), kind: roleKind } : undefined;
    const english = getPreferredLanguage() === 'en';
    // A draft Action names its draft by the draft's own identity: a Bot draft reads as one, a named draft by its
    // name (QA-RERUN-1113 F5; COPY-NOUN-HUNT-1113 open, folder and model).
    const draft = readNewSessionDraftActionIdentity(spec.id, input.actionArgs);
    const draftSubject = draft?.subject;
    // Deleting a draft is a plain question; the draft's own name (its row's) is the one line under it, or nothing.
    // Its id and the items attached to it never stand in for that name.
    if (input.kind === 'confirmation' && spec.id === 'session.draft.delete') {
        return { title: t('sessionDrafts.delete.confirmTitle'), summary: input.subject?.trim() || draftSubject || null,
            confirmLabel, destructive: true };
    }
    // What a person decides about a waiting message: whether it still goes to the agent, in the words of its row's menu.
    if (input.kind === 'confirmation' && spec.id === 'session.pending.markHandled') {
        return { title: t('session.pendingMessages.markHandledConfirm.title'), summary: t('session.pendingMessages.markHandledConfirm.body'), confirmLabel };
    }
    if (input.kind === 'confirmation' && spec.id === 'session.pending.sendAsNew') {
        return { title: t('session.pendingMessages.sendAsNewConfirm.title'), summary: t('session.pendingMessages.sendAsNewConfirm.body'), confirmLabel };
    }
    if (input.kind === 'confirmation' && spec.id === 'session.pending.dismiss') {
        return { title: t('session.pendingMessages.discardConfirm.title'), summary: t('session.pendingMessages.discardConfirm.body'), confirmLabel };
    }
    const botDraftTitle = draft?.isBot ? resolveBotDraftActionTitle(spec.id) : null;
    const pluginUpdateTitle = spec.id === 'plugins.install' && readPluginInstallApprovalChange(input.preview) === 'update'
        ? t('settingsPlugins.updatePluginTitle') : null;
    // One Action allows and stops collection. Its title and button say which, because allowing also reads what is already there.
    // A settled request keeps its reviewed facts in place of the switch it carried.
    const usageConsent = spec.id === USAGE_SOURCE_CONSENT_SET_ACTION_ID ? readRecord(input.actionArgs) : {};
    const usageConsentTitle = usageConsent.enabled === true || usageConsent.collection === 'starts' ? t('approvals.usageReview.allowTitle')
        : usageConsent.enabled === false || usageConsent.collection === 'stops_keeping_history' ? resolveActionTitle(USAGE_SOURCE_STOP_ACTION_ID, getActionSpec(USAGE_SOURCE_STOP_ACTION_ID)) : null;
    const providerSwitch = spec.id === 'providers.connections.enabled.set' ? readRecord(input.actionArgs).enabled : undefined;
    const providerSwitchTitle = typeof providerSwitch === 'boolean'
        ? t(providerSwitch ? 'settingsProvidersCollection.turnOnTitle' : 'settingsProvidersCollection.turnOffTitle') : null;
    const serviceShare = presentLocalServiceShareApproval(input);
    const titleSource = serviceShare?.title ?? botDraftTitle ?? pluginUpdateTitle ?? usageConsentTitle ?? providerSwitchTitle ?? readUsageRecapTitle(input) ?? readUsageCoachChangeTitle(input) ?? browserStep?.source ?? (roleIdentity || !english || spec.id === 'execution.run.start' ? resolveActionTitle(spec.id, spec) : spec.title);
    const widgetPresentation = readWidgetApprovalPresentationV1(input.preview);
    const scmRepository = readScmApprovalRepository(input.preview);
    const packageScript = readPackageScriptApprovalName(input.preview);
    const maintenanceDomains = readMaintenanceApprovalDomains(input.preview);
    const teamCredentialSources = readTeamCredentialApprovalSources(input.preview);
    const spawnCredentialSuffix = spec.id === SESSION_SPAWN_NEW_ACTION_ID_V1
        ? appendTeamCredentialSourceSummary('', teamCredentialSources) : '';
    let canonicalCopySummary: string | null = null;
    let governanceSummary: string | null = null;
    let homeLayoutTitle: string | null = null;
    const phase = readGovernanceApprovalPhase(input);
    const previewFacts = readRecord(input.preview);
    const widgetLibraryName = WidgetLayoutFragmentActionIdV1Schema.safeParse(spec.id).success
        ? readNonEmptyString(previewFacts.widgetLibraryName) : undefined;
    const crewUpdate = spec.id === CREW_UPDATE_ACTION_ID_V1 ? CrewUpdateApprovalFactsSchema.safeParse(previewFacts.crewUpdate).data : undefined;
    const deploymentRestoreSnapshotUnavailable = spec.id === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1
        ? DeploymentNativeSnapshotUnavailableV1Schema.safeParse(previewFacts.snapshotUnavailable).data : undefined;
    let usesPhrase = false;
    const summaryContext: ApprovalPresentationContext = {
        readSettingDeclaration: readVoiceSettingsDeclaration,
        ...(widgetLibraryName ? { widgetLibraryName } : {}),
        ...(crewUpdate ? { crewUpdate } : {}),
        ...(deploymentRestoreSnapshotUnavailable ? { deploymentRestoreSnapshotUnavailable } : {}),
        phrase: (template, values) => {
            usesPhrase = true;
            return fillApprovalPhrase(template, values);
        },
        ...(input.formatPath ? { formatPath: input.formatPath } : {}), ...(widgetPresentation ? { widgetPresentation } : {}),
        teamCredentialSources: spawnCredentialSuffix ? [] : teamCredentialSources,
        ...(teamMember ? { teamMemberPresentation: teamMember } : {}), ...(teamMemberSeat ? { teamMemberSeat } : {}),
        ...(scmRepository ? { scmRepository } : {}), ...(packageScript ? { packageScript } : {}),
        ...(maintenanceDomains ? { maintenanceDomains } : {}),
        formatGovernanceSummary: review => {
            if (review.kind === 'homeLayout' && (review.effect.kind === 'groupCreate' || review.effect.kind === 'addGroup')) {
                homeLayoutTitle = t('actionConfirmations.governance.homeLayout.groupCreateTitle');
            }
            governanceSummary = formatGovernanceSummary(review, phase, input.homeLayoutWidgets);
            return governanceSummary;
        },
        formatSessionVisualCopySummary: summary => {
            canonicalCopySummary = summary.source;
            return t('actionPresentation.sessionVisualCopySummary', summary);
        },
    };
    const summarySource = buildApprovalPreviewSummary(spec, input.actionArgs, summaryContext);
    governanceSummary ??= readGovernanceSummaryFromInput(spec, input, phase);
    const savedStartSummary = spawnCredentialSuffix ? readRecord(input.preview).summary : undefined;
    const carriedSummary = input.authoredSummary?.trim()
        || (typeof savedStartSummary === 'string' ? savedStartSummary.trim() : undefined);
    const projectVariableNotice = `\n\n${PROJECT_SETUP_VARIABLE_INHERITANCE_NOTICE_V1}`;
    const restoresProjectVariables = spec.id === PROJECT_SETUP_SET_ACTION_ID_V1
        && readCarriedApprovalSummary(input.preview)?.endsWith(projectVariableNotice);
    // Older signed Start previews carry the same credential facts in their sentence.
    const carriedSuffix = restoresProjectVariables ? projectVariableNotice : spawnCredentialSuffix;
    const authoredSummary = carriedSuffix && carriedSummary?.endsWith(carriedSuffix)
        ? carriedSummary.slice(0, -carriedSuffix.length) : carriedSummary;
    // An Action's declared description tells an agent how to call it; it is never the person's review copy,
    // even when a receiver carries it as its summary. The person reads `approvalPresentation.summary` and facts.
    const legacySettingsInstructions = usesPhrase && Object.hasOwn(SettingsDeclarationActionInputSchemasV1, spec.id)
        && authoredSummary === 'Discover declared settings, read or change bound preferences';
    const agentInstructions = legacySettingsInstructions
        || authoredSummary === spec.description?.trim() || authoredSummary === spec.inputHints?.description?.trim();
    // The generated sentence ends with a full stop its Action may leave out; that alone does not make it authored copy.
    const generatedSummary = authoredSummary && `${authoredSummary}.` === summarySource ? authoredSummary : summarySource;
    const distinctAuthoredSummary = authoredSummary && !agentInstructions && authoredSummary !== generatedSummary
        && authoredSummary !== canonicalCopySummary ? authoredSummary : null;
    const translatedSummary = !english && !distinctAuthoredSummary
        ? usesPhrase ? buildApprovalPreviewSummary(spec, input.actionArgs, {
            ...summaryContext,
            phrase: resolveApprovalPhrase,
            formatFieldChoice: (key, value) => formatFieldChoice(key, value, spec.id),
            readSettingDeclaration: anchor => {
                const declaration = readVoiceSettingsDeclaration(anchor);
                if (!declaration) return null;
                const title = getTranslationValue(declaration.titleKey);
                const description = declaration.descriptionKey ? getTranslationValue(declaration.descriptionKey) : undefined;
                return {
                    ...declaration,
                    title: typeof title === 'string' ? title : declaration.title,
                    description: typeof description === 'string' ? description : declaration.description,
                };
            },
        })
            : resolveActionSummary(spec.id, summarySource, input.actionArgs)
        : summarySource;
    const summary = distinctAuthoredSummary ? distinctAuthoredSummary
        : t('actionPresentation.summary', { actionId: spec.id,
            source: summarySource === `${spec.title}.` ? `${titleSource}.`
                : translatedSummary === summarySource ? generatedSummary : translatedSummary, subject, role: roleIdentity });
    const erasure = AccountErasureReviewV1Schema.safeParse(readRecord(input.preview).accountErasure);
    const sharedEnvironments = erasure.success ? erasure.data.sharedEnvironments : [];
    const erasureDetails = erasure.success
        ? AccountErasureSharedEnvironmentReviewV1Schema.safeParse(readRecord(input.preview).accountErasureSharedEnvironmentDetails) : null;
    const detailsByEnvironment = new Map(erasureDetails?.success
        ? erasureDetails.data.environments.map(row => [row.environmentId, row]) : []);
    const visibleEnvironments = sharedEnvironments.slice(0, 4);
    const shareLoss = visibleEnvironments.map(({ environmentId, name, memberCount }) => {
        const details = detailsByEnvironment.get(environmentId);
        const environmentName = details?.projectName ? `${details.projectName} · ${name}` : name;
        const line = t('homeGovernance.erasureSharedEnvironment', { name: environmentName, memberCount });
        const named = details?.memberNames?.slice(0, 4) ?? [];
        return named.length ? `${line} ${t('homeGovernance.erasureNamedMembersLosingAccess', {
            names: named.join(', '), remaining: memberCount - named.length,
        })}` : line;
    });
    if (sharedEnvironments.length > visibleEnvironments.length) {
        shareLoss.push(t('homeGovernance.erasureSharedEnvironmentsMore', { count: sharedEnvironments.length - visibleEnvironments.length }));
    }
    if (erasureDetails?.success && erasureDetails.data.unavailable) {
        shareLoss.push(t('homeGovernance.erasureSharedDetailsUnavailable'));
    }
    const teamComputerLoss = erasureDetails?.success
        ? erasureDetails.data.teamEnvironmentsLosingOwnComputer?.map(name => t('homeGovernance.erasureTeamEnvironmentComputerLoss', { name })) ?? [] : [];
    const teamContentLoss = erasureDetails?.success ? [
        ...(erasureDetails.data.teamEnvironmentsEnding ?? []).map(name => t('homeGovernance.erasureTeamEnvironmentContentLossRemoval', { name })),
        ...(erasureDetails.data.teamEnvironmentsLosingContent ?? []).map(name => t('homeGovernance.erasureTeamEnvironmentContentLoss', { name })),
    ] : [];
    if (teamContentLoss.length) teamContentLoss.push(t('homeGovernance.erasureTeamEnvironmentContentLossHelp'));
    const teamItemsEnding = erasure.success ? erasure.data.teamItemsEnding ?? [] : [];
    if (teamItemsEnding.length) {
        teamContentLoss.push(...teamItemsEnding.map(({ name }) => t('homeGovernance.erasureTeamItemRemoval', { name })),
            t('homeGovernance.erasureTeamItemRemovalHelp'), t('homeGovernance.erasureSuspendedTeamMembers'));
    }
    const remaining = erasure.success ? erasure.data.remainingDeployments ?? [] : [];
    const erasureHomeId = input.serverId ?? input.executionOriginV1?.serverId ?? readNonEmptyString(readRecord(input.actionArgs).serverId);
    const erasureMachines = remaining.length && erasureHomeId
        ? readRegisteredStorageState()?.machineListByServerId?.[erasureHomeId] : null;
    const staysOutside = remaining.length ? [...remaining.map(({ name, place, targetKind, machineIds }) => t('homeGovernance.erasureRemainingDeployment', {
        name, place, where: place === 'platform' ? deploymentTargetKindLabelV1(targetKind)
            : machineIds?.flatMap(id => readDisplayedMachineName(erasureMachines?.find(machine => machine.id === id)) ?? []).join(', ') || null,
    })), t('homeGovernance.erasureRemainingHelp')]
        // Only the person's own review lists apps; an administrator gets one general sentence.
        : spec.id === HOME_ACCOUNTS_DELETE_ACTION_ID_V1 && !erasure.success ? [t('homeGovernance.erasureOtherPersonDeployments')] : [];
    const lockedTeamItems = describeTeamItemsLockedAfter(readRecord(input.preview).teamArtifactCustody);
    const keyLoss = describeRemovedAccountKey(input.removedAccountKey ?? null);
    // Its question comes first, because an Inbox row shows one line; what else changes stays below it.
    const addressChange = spec.id === 'providers.connections.endpoint.set' ? readShownProviderAddressChangeV1(input.preview) : null;
    const addressQuestion = addressChange && addressChange.from !== addressChange.to
        ? [t('settingsProvidersCollection.changeAddressQuestion', addressChange),
            ...(readCarriedApprovalSummary(input.preview)?.split('\n\n').slice(1) ?? [])].join('\n\n') : null;
    const gatewayMove = spec.id === 'providers.connections.update' && input.gatewayDestination
        ? t('settingsProvidersCollection.gateway.moveQuestion', {
            gateway: input.subject || t('common.unavailable'), machine: input.gatewayDestination,
        }) : null;
    const detectedProvider = spec.id === 'providers.connections.enable_detected' ? readShownDetectedProviderV1(input.preview) : null;
    const detectedQuestion = detectedProvider ? t('settingsProvidersCollection.connectDetectedQuestion', detectedProvider) : null;
    const visibleSummary = syncConflict?.summary ?? serviceShare?.summary ?? describeMachineAccessApproval(input) ?? addressQuestion ?? gatewayMove ?? detectedQuestion ?? (spec.id === MACHINE_REMOVE_ACTION_ID_V1 ? t('machine.actions.removeMachineConfirmBody')
        : spec.id === ACCOUNT_SIGN_OUT_ACTION_ID_V1 ? [t('settingsAccount.deviceSignIns.logoutConsequence'), keyLoss].filter(Boolean).join('\n\n')
        : spec.id === 'account.credentials.forgetAll' ? [t('settingsAccount.forgetAllCredentialsSubtitle'), keyLoss].filter(Boolean).join('\n\n')
        : spec.id === 'home.accounts.disable' ? t('homeGovernance.disableBody')
        : spec.id === ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1 ? t('settingsAccount.deviceSignIns.consequence')
        : spec.id === ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1 ? t('settingsAccount.deviceSignIns.legacyConsequence')
        : spec.id === ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 ? t('settingsAccount.rotateRecoveryKeyConsequence')
        : spec.id === 'projects.workspace.forget' ? t('projects.actions.removeConsequence')
        : spec.id === 'teams.credentials.delete' ? t(input.heldByProvider ? 'teams.credentials.delete.bodyHeldByProvider' : 'teams.credentials.delete.body')
        : spec.id === 'account.delete' ? [
            t('settingsAccount.deleteAccountConsequence'),
            t('homeGovernance.erasureTeamOwnershipConsequence'),
        ].join('\n\n')
        : teamMemberSeat && !distinctAuthoredSummary && showsHostedPrices() ? describeTeamSeatCost(teamMemberSeat)
        : (teamMember || teamMemberSeat) && !distinctAuthoredSummary ? null
        : !distinctAuthoredSummary && summarySource === `${spec.title}.`
        && (summary === titleSource || summary === `${titleSource}.`) ? null : summary);
    // Backup authority follows the Action into both confirmation and Inbox, including authored previews.
    // A managed Create's fact line names its kind in words and leaves unknown facts out (one presenter for every surface).
    const acquireLine = spec.id === MANAGED_ACQUIRE_ACTION_ID_V1
        ? describeManagedAcquireApprovalLine(input.actionArgs, input.serverId ?? input.executionOriginV1?.serverId)
        : null;
    const disclosure = spec.id === 'relay.runtime.personal_home.backup' ? t('personalHome.settings.backupDisclosureBody')
        // A Create whose review records the sign-in says it beside what it creates (BL63); older previews omit it.
        : spec.id === MANAGED_ACQUIRE_ACTION_ID_V1 && readRecord(input.preview).accountSignIn === 'requester_confirms'
            ? t('machineSignIn.consequence')
            // The Inbox reads the whole saved summary; a confirmation states the requester disclosure it answers above its facts.
            : input.kind === 'confirmation' ? readNonEmptyString(readRecord(input.preview).requesterDisclosureSummary) ?? null
                : describeRequesterAppWorkflowStart(input);
    // The review read the Source; its request carries only an id nobody can recognise.
    const movedSource = spec.id === PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1
        ? readNonEmptyString(readRecord(readRecord(readRecord(input.preview).moveToTeam).source).name) : undefined;
    const dictationFieldLabel = isVoiceDictationActionId(spec.id)
        ? readNonEmptyString(readRecord(input.preview).dictationFieldLabel) : undefined;
    const subjectInReview = input.kind === 'confirmation' && input.preview !== undefined
        && readActionApprovalSubject(input) !== undefined;
    const logoutHomeId = spec.id === ACCOUNT_SIGN_OUT_ACTION_ID_V1 && input.kind === 'confirmation' ? readRecord(input.actionArgs).serverId : null;
    const title = typeof logoutHomeId === 'string'
        ? t('settingsAccount.logoutHome', { home: resolveHomeSentenceLabel(getServerProfileById(logoutHomeId), logoutHomeId) })
        : t('actionPresentation.title', { actionId: spec.id, source: homeLayoutTitle ?? titleSource,
            subject: dictationFieldLabel ?? movedSource ?? (subjectInReview ? null : roleIdentity ? `${roleIdentity.name} · ${roleIdentity.kind}`
                : subject ?? draftSubject ?? null) });
    return {
        confirmLabel: usageConsentTitle ?? confirmLabel,
        title,
        summary: [governanceSummary ?? acquireLine ?? visibleSummary,
            restoresProjectVariables ? t('actionConfirmations.restoreProjectVariableInheritance') : null,
            input.kind === 'confirmation' && spec.id === FRIENDS_REMOVE_ACTION_ID_V1 ? t('friends.directSharesStay') : null,
            disclosure,
            // Each subject reads as one paragraph: what is shared, what the Team loses, what keeps running.
            shareLoss.join('\n'), teamComputerLoss.join('\n'), teamContentLoss.join('\n'), staysOutside.join('\n'), ...lockedTeamItems].filter(Boolean).join('\n\n') || null,
        ...(governanceSummary !== null ? { governance: true } : {}),
        // Archiving a Team ends members' access, so its verb is destructive; a manager restores it, so it is not
        // irreversible and never says it can't be undone. Uninstalling a plugin keeps its data, so neither is that.
        // Deleting a preset is drawn like deleting a Role or a Crew, and like the menu entry that opens the question.
        ...(spec.irreversible || spec.id === 'teams.archive' || spec.id === 'plugins.uninstall' || spec.id === 'launch_profiles.delete' ? { destructive: true } : {}),
    };
}

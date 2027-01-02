import type { HappierApprovalFieldEntry, HappierApprovalFieldRow } from '@happier-dev/plugin-ui/presentation';
import { isSessionAccessActionId, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readAgentStartActionV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { readApprovalAskingSessionIdV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { DiscussionInviteInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { HomeAdmissionModeV1Schema, HomeAuthenticationPolicyV1Schema, HomeGovernancePolicyFieldV1Schema, HomeRoleV1Schema, TeamCreationPolicyV1Schema } from '@happier-dev/protocol/home/governance';
import type { HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';
import { readArtifactKindFromHintV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { presentArtifactSharedFolderGrantLevelV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { PluginCollectionContractRefV1Schema } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import { isSharedArtifactFolderActionIdV1 } from '@happier-dev/protocol/prompts/library/artifactFolderActionIdsV1';
import { ResourceContributedAccessLevelV1Schema } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { SessionHistoryAccessV1Schema, TeamPolicySetInputV1Schema, TeamRoleV1Schema } from '@happier-dev/protocol/teams';
import { TEAM_POLICY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';

import { HOME_IDENTITY_NETWORK_MODE_LABEL_KEYS, homeAdmissionModeLabel, homeGovernancePolicyFieldLabel, homeRoleLabel, homeStoragePolicyLabel, teamCreationPolicyLabel } from '@/components/settings/home/governance/homeGovernanceLabels';
import { DiscussionAnswerPolicyV1Schema } from '@happier-dev/protocol/discussions/participants';
import { answerPolicyLabel, crewAnswerPolicyLabel } from '@/components/discussions/discussionAnswerPolicyLabels';
import { homeServerSettingTitle } from '@/components/settings/home/governance/homeServerSettingLabels';
import { humanizeIdentifier } from '@/components/settings/home/governance/homeFeatureLabels';
import { homeSettingTitle } from '@/components/settings/home/governance/homeServerSettingsRows';
import { isArtifactProseDocument } from '@/components/artifacts/artifactBrowserModel';
import { projectSessionAccessLevelLabel } from '@/components/sessions/access/projectSessionAccessLevelLabel';
import { documentLevel } from '@/components/sharing/documents/documentShareLevels';
import { discussionGrantLevel, sharedFolderGrantLevel, taskGrantLevel } from '@/components/sharing/resourceGrantLevels';
import type { ShareLevelPresentation } from '@/components/sharing/shareSheetTypes';
import { teamRoleLabel } from '@/components/settings/teams/teamLabels';
import { externalSharingLabel, historyLabel, sessionCreationLabel, teamAdmissionModeLabel } from '@/components/settings/teams/teamPolicyPresentation';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getTranslationValue, t, tLoose } from '@/text';
import { localizeBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { ApprovalPresentationOrigin } from './actionApprovalPresentation';
import { isPermissionModeFieldPath, readApprovalChoiceLabels, type ApprovalActionFieldsPresentation } from './approvalFieldValues';
import type { ApprovalReferenceReading } from './approvalReferenceReading';
import { HANDOFF_SESSION_FIELD_PATH } from './sessionInputHandoffApprovalFields';

/** Presentation needs the carried review, not an Artifact or an approval decision record. */
export type ApprovalFieldsRequest = Pick<ApprovalRequest, 'actionId' | 'actionArgs' | 'preview'> & Partial<Pick<ApprovalRequest, 'status'>>
    & Readonly<{ createdBy?: Readonly<{ sessionId?: string | null }>;
        executionOriginV1?: ApprovalPresentationOrigin
            & Readonly<{ caller?: Readonly<{ kind?: string; sessionId?: string }>; sessionId?: string | null; serverIdentityId?: string | null }> }>;

/**
 * The Session that asked is already said where the fields are read (its own transcript, the page's Requested by), so
 * an ordinary same-Session target keeps only its exact id, in Technical details, and the changed value leads. A
 * destructive target stays readable before the person acts, and so do the Session a Discussion takes in or loses and
 * the Session handed an input: that is what the person decides.
 */
export function demoteAskingSessionTarget(presentation: ApprovalFieldsPresentation, askingSessionId: string | null | undefined): ApprovalFieldsPresentation {
    if (!askingSessionId) return presentation;
    const isAskingTarget = (row: ApprovalFieldRow) => row.kind === 'value' && !row.technical && row.path !== 'participant'
        && !row.path.startsWith(HANDOFF_SESSION_FIELD_PATH) && row.reference?.kind === 'session'
        && row.reference.id === askingSessionId && row.reference.presentation !== 'destructive_target';
    if (!presentation.rows.some(isAskingTarget)) return presentation;
    return { ...presentation, rows: presentation.rows.map(row => isAskingTarget(row) ? { ...row, technical: true as const } : row) };
}

/**
 * The invocation's own context, the Home it runs on (`serverId`) and the Account it runs as (`accountId`), is already
 * said by the page that asks ("Delete this account?" on this Home), so those rows read as filler ("Invoking Home · This
 * Home", "Your Account · Your account") and keep their exact ids in Technical details (R16-D9). A Home or Account the
 * Action acts on (its operand, e.g. `homeServerId`) always stays visible, even when it is this Home or this Account.
 * A new Session placed on the approval's own Home (`executionTarget.serverId`) says the same filler (p301).
 */
// Whose Task or item it is only says something when it is somebody else's.
const INVOCATION_CONTEXT_PATHS = new Set(['serverId', 'accountId', 'ownerAccountId', 'executionTarget.serverId']);
export function demoteSelfReferences(presentation: ApprovalFieldsPresentation, approvalServerId: string | null | undefined,
    viewer: Readonly<{ serverId: string; accountId: string }> | null): ApprovalFieldsPresentation {
    if (!approvalServerId) return presentation;
    const isSelf = (row: ApprovalFieldRow) => row.kind === 'value' && !row.technical && INVOCATION_CONTEXT_PATHS.has(row.path) && (
        (row.reference?.kind === 'home' && areServerProfileIdentifiersEquivalent(row.reference.id, approvalServerId))
        || (row.reference?.kind === 'account' && viewer !== null && viewer.accountId === row.reference.id
            && areServerProfileIdentifiersEquivalent(viewer.serverId, approvalServerId)));
    if (!presentation.rows.some(isSelf)) return presentation;
    return { ...presentation, rows: presentation.rows.map(row => isSelf(row) ? { ...row, technical: true as const } : row) };
}

/** A request whose own words already say everything there is to judge keeps its operands' ids in Technical details. */
export function demoteStatedValues(presentation: ApprovalFieldsPresentation): ApprovalFieldsPresentation {
    return { ...presentation, rows: presentation.rows.map(row => row.kind === 'value' ? { ...row, technical: true as const } : row) };
}

/**
 * Two values no person reads are mechanism, not facts to judge: a stored envelope (a contributed Action's declared
 * field pointing at a versioned object, `{"v":1,"repositoryId":…}`) and a server-minted record id with no reference
 * behind it (`Deployment cmx07muhg…`). Both keep their exact text in Technical details, so a review never leads with
 * them (R21-D2). Ordinary structured values and ids a person compares (a client id, a host id) stay in view.
 */
const SERVER_RECORD_ID = /^c[a-z0-9]{24}$/;
function isOpaqueValueRow(row: ApprovalFieldRow): boolean {
    if (row.kind !== 'value' || row.technical || row.reference || row.entries || typeof row.value !== 'string') return false;
    const value = row.value.trim();
    if (value.startsWith('{"v":')) {
        try { return typeof JSON.parse(value) === 'object'; } catch { return false; }
    }
    return /Id$/.test(row.path.split('.').at(-1) ?? '') && SERVER_RECORD_ID.test(value);
}
export function demoteOpaqueValues(presentation: ApprovalFieldsPresentation): ApprovalFieldsPresentation {
    if (!presentation.rows.some(isOpaqueValueRow)) return presentation;
    return { ...presentation, rows: presentation.rows.map(row => isOpaqueValueRow(row) ? { ...row, technical: true as const } : row) };
}

function isPermissionModeRow(row: ApprovalFieldRow): boolean {
    return row.kind === 'value' && isPermissionModeFieldPath(row.path);
}

/**
 * A Run request stored before every start recorded its permission: the person deciding it reads that the fact is
 * missing, never a choice nobody made. A settled request keeps what it was decided on.
 */
function sayMissingRunPermission(presentation: ApprovalFieldsPresentation, request: ApprovalFieldsRequest | undefined): ApprovalFieldsPresentation {
    const start = request?.status === 'open' ? readAgentStartActionV1(request.actionId) : undefined;
    // A Review starts Runs too; a new Session's request may leave its permission to the saved default.
    if (!request || !start || start.kind === 'spawn_new' || presentation.rows.some(isPermissionModeRow)
        || !findActionSpec(request.actionId)?.inputHints?.fields?.some(field => field.path === 'permissionMode')) return presentation;
    return { ...presentation, rows: [...presentation.rows, { kind: 'value', path: 'permissionMode',
        title: t('agentInput.permissionMode.title'), value: t('approvals.permissionNotSpecified') }] };
}

function readAskingSessionId(request: ApprovalFieldsRequest | undefined): string | null {
    return readApprovalAskingSessionIdV1(request) ?? request?.executionOriginV1?.sessionId ?? request?.createdBy?.sessionId ?? null;
}

/**
 * What a domain review adds to one of its facts on the approval page (lab d3 review): the names it lists, each
 * drawn as a chip, and a quieter line under the value that finishes the thought. A card folds both into its value.
 */
export type ApprovalFieldExtras = Readonly<{ names?: readonly string[]; namesDisclosure?: boolean; note?: string;
    /** A carried consequence sentence around the name resolved by the shared reader; UI only. */
    referenceText?: (name: string) => string;
    /** A name that may still be a raw handle keeps one line; the review keeps its exact value under Technical details. */
    singleLine?: boolean;
    /** Part of what the person decides: it stands above a folded card's Details line. */
    lead?: boolean }>;
export type ApprovalFieldRow = ApprovalActionFieldsPresentation['rows'][number] & ApprovalFieldExtras;
/** A request's arguments as the protocol reads them, or a domain review's facts with their extras. */
export type ApprovalFieldsPresentation = Readonly<{
    rows: readonly ApprovalFieldRow[];
    /** A post or thread operand read as it goes out; its exact value moves to Technical details. */
    postThreads?: ApprovalActionFieldsPresentation['postThreads'];
    unrepresentable: ApprovalActionFieldsPresentation['unrepresentable'];
}>;
type ApprovalValueRow = Extract<ApprovalFieldRow, { kind: 'value' }>;
export type ApprovalReference = NonNullable<ApprovalValueRow['reference']>;
type ApprovalStructuredEntries = NonNullable<ApprovalValueRow['entries']>;
/** What core reads to name a value: the reference, the approval's Home, and whether the page settles it by one exact read. */
export type ApprovalValueSource = Readonly<{ reference: ApprovalReference; serverId: string | null; exactRead: boolean;
    plainUnavailable?: boolean;
    /** The whole ID of a person an irreversible Action acts on, shown when that person can't be read here. */
    accountIdentity?: string;
    referenceText?: (name: string) => string }>;

/**
 * Whether the folded card's sentence already says this fact's value: its literal value, or the name of the subject
 * the sentence is about, standing as its own words in the sentence. Values the sentence does not name stay.
 */
const SUMMARY_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function isWordBoundaryBefore(text: string, index: number): boolean {
    if (index <= 0) return true;
    const prevCode = text.charCodeAt(index - 1);
    if (prevCode >= 0xDC00 && prevCode <= 0xDFFF && index >= 2) {
        const highCode = text.charCodeAt(index - 2);
        if (highCode >= 0xD800 && highCode <= 0xDBFF) {
            return !SUMMARY_WORD_CHAR_RE.test(text.slice(index - 2, index));
        }
    }
    return !SUMMARY_WORD_CHAR_RE.test(text[index - 1]!);
}

function isWordBoundaryAfter(text: string, index: number): boolean {
    if (index >= text.length) return true;
    const nextCode = text.charCodeAt(index);
    if (nextCode >= 0xD800 && nextCode <= 0xDBFF && index + 1 < text.length) {
        const lowCode = text.charCodeAt(index + 1);
        if (lowCode >= 0xDC00 && lowCode <= 0xDFFF) {
            return !SUMMARY_WORD_CHAR_RE.test(text.slice(index, index + 2));
        }
    }
    return !SUMMARY_WORD_CHAR_RE.test(text[index]!);
}

export function isValueNamedBySummary(summary: string, value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return false;
    let searchFrom = 0;
    while (searchFrom <= summary.length - trimmed.length) {
        const index = summary.indexOf(trimmed, searchFrom);
        if (index < 0) return false;
        if (isWordBoundaryBefore(summary, index) && isWordBoundaryAfter(summary, index + trimmed.length)) {
            return true;
        }
        searchFrom = index + 1;
    }
    return false;
}

/** A value slot keeps its place for a reference this device cannot name: an em dash, never a word ("Unavailable"). */
export const UNNAMED_REFERENCE_VALUE = '—';

/** The reference was read and has no name here; its exact id stays in Technical details. */
export function isUnnamedApprovalReference(reference: ApprovalReference | undefined, reading: ApprovalReferenceReading): boolean {
    return reference !== undefined && reference.kind !== 'setting' && !reading.named && !reading.resolving && !reading.explained;
}

/** The existing reader owns naming; an unresolved identity stays in Technical details. */
export function readableApprovalReferenceText(reference: ApprovalReference | undefined, reading: ApprovalReferenceReading,
    format?: (name: string) => string): string {
    const name = reference && reference.kind !== 'setting' && !reading.named && !reading.explained
        ? t(reading.resolving ? 'common.loading' : 'common.unavailable')
        : reading.unnamedHome ? t('settingsAccount.thisHomeTitle') : reading.text;
    return format ? format(name) : name;
}

function scopeApprovalReferenceToHome(reference: ApprovalReference, serverId: string | null,
    homeAlias: string | null | undefined): ApprovalReference {
    // A Session address may carry its Home's other identifier; on the approval's own Home the row is read by this one.
    if (serverId && reference.kind === 'session' && reference.serverId && (reference.serverId === homeAlias
        || areServerProfileIdentifiersEquivalent(reference.serverId, serverId))) return { ...reference, serverId };
    if (!serverId || !homeAlias || homeAlias === serverId) return reference;
    if (reference.kind === 'home' && reference.id === homeAlias) return { ...reference, id: serverId };
    if (reference.kind === 'machine' && reference.serverId === homeAlias) return { ...reference, serverId };
    if (reference.kind === 'agentModel' && reference.target?.serverId === homeAlias) {
        return { ...reference, target: { ...reference.target, serverId } };
    }
    return reference;
}

/** The questions of a request that only declines them. */
export function isUnansweredRow(row: Extract<ApprovalFieldRow, { kind: 'structuredAnswers' }>): boolean {
    return row.answers.every(answer => answer.values.length === 0 && !answer.hidden);
}

/** The protocol's row in the shared fields' words: literal values formatted and localized here, references left to `Resolve`. */
export function toSharedFieldRow(row: ApprovalFieldRow, serverId: string | null, exactRead: boolean, actionId?: string,
    homeSettingsRegistry?: ReadonlyMap<string, HomeSettingEntryV1>, homeAlias?: string | null): HappierApprovalFieldRow<ApprovalValueSource> {
    if (row.kind === 'unrepresentable') {
        return { kind: 'notice', key: row.path, label: row.title, title: t('approvals.unsafeDetailsTitle'),
            body: t('approvals.unsafeDetailsBody'), testID: 'approvals.unrepresentable-details' };
    }
    if (row.kind === 'structuredAnswers') {
        return { kind: 'answers', key: row.path, label: isUnansweredRow(row) ? t('workflowPreview.question') : row.title, answers: row.answers.map(answer => ({ question: answer.question,
            values: answer.hidden ? [t('tools.askUserQuestion.answerHidden')] : answer.values })) };
    }
    const governance = actionId !== undefined && (actionId.startsWith('teams.') || actionId.startsWith('home.')
        || actionId.startsWith('machines.presets.') || actionId.startsWith('machines.pools.')
        || isSessionAccessActionId(actionId) || actionId === SESSION_SPAWN_NEW_ACTION_ID_V1);
    if (row.entries) {
        // Structured entries read their references without the page's exact read, as Protocol lays them out.
        return { kind: 'entries', key: row.path, label: readApprovalFieldLabel(row.title), entries: readableApprovalEntries(row.entries).map((entry): HappierApprovalFieldEntry<ApprovalValueSource> => {
            const declaration = entry.homeSetting && homeSettingsRegistry?.get(entry.homeSetting.key);
            // A heading that names a thing reads by its name; unnamed, it says what it is and its id (a Group).
            const headingId = entry.value === null && entry.reference && 'id' in entry.reference ? entry.reference.id : null;
            return {
                label: declaration ? homeSettingTitle(declaration) : entry.homeSetting ? homeServerSettingTitle(entry.homeSetting.key)
                    : headingId ? `${readApprovalFieldLabel(entry.label)} ${headingId}` : readApprovalFieldLabel(entry.label),
                depth: entry.depth,
                value: entry.homeSetting?.cleared ? t('homeSettings.row.notSet')
                    : entry.value === null ? null
                    : governance && isGovernancePrincipal(entry.reference) ? t('common.unavailable')
                    // Its group label already names what it clears.
                    : entry.valueFormat === 'clear' ? t('approvals.cleared')
                    : literalApprovalValue({ ...entry, value: entry.value }, readApprovalFieldLabel(entry.label)),
                ...(entry.reference ? { source: { reference: scopeApprovalReferenceToHome(entry.reference, serverId, homeAlias), serverId, exactRead: false } } : {}),
            };
        }) };
    }
    const title = readApprovalFieldLabel(row.title);
    const label = row.path === 'primaryTeamId' ? t('session.access.context') : readHomePolicyLabel(row, actionId) ?? title;
    const value = row.valueFormat === 'clear' ? literalApprovalValue(row, label)
        : governance && isGovernancePrincipal(row.reference)
        ? t('common.unavailable') : readGovernanceChoice(row, actionId) ?? literalApprovalValue(row);
    const plainUnavailable = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && row.reference?.kind === 'home';
    return { kind: 'value', key: row.path, label, value,
        // An exact literal with no name reads in the code face, as the page's value does.
        ...(row.valueFormat === 'code' ? { format: 'code' as const } : {}),
        ...(row.reference ? { source: { reference: scopeApprovalReferenceToHome(row.reference, serverId, homeAlias), serverId,
            exactRead, referenceText: row.referenceText, ...(plainUnavailable ? { plainUnavailable } : {}),
            ...(row.reference.kind === 'homeAccount' && actionId && findActionSpec(actionId)?.irreversible
                ? { accountIdentity: row.reference.id } : {}) } } : {}) };
}

function isGovernancePrincipal(reference: ApprovalReference | undefined): boolean {
    return reference?.kind === 'account' || reference?.kind === 'homeAccount'
        || reference?.kind === 'team' || reference?.kind === 'group' || reference?.kind === 'teamMembership';
}

function readHomePolicyLabel(row: ApprovalValueRow, actionId: string | undefined): string | undefined {
    if (!actionId?.startsWith('home.')) return;
    if (row.path === 'identityNetworkPolicy.mode') return homeGovernancePolicyFieldLabel('identityNetworkPolicy');
    if (row.value !== 'null' || row.selectedOptions?.[0]?.labelKey !== 'homeSettings.row.notSet') return;
    const field = HomeGovernancePolicyFieldV1Schema.safeParse(row.path);
    if (field.success) return homeGovernancePolicyFieldLabel(field.data);
}

function readGovernanceChoice(row: ApprovalValueRow, actionId: string | undefined): string | undefined {
    if (actionId === TEAM_POLICY_SET_ACTION_ID_V1) return readTeamPolicyChoice(row);
    if (actionId?.startsWith('teams.')) {
        if (row.path === 'role') {
            const choice = TeamRoleV1Schema.safeParse(row.value);
            if (choice.success) return teamRoleLabel(choice.data);
        }
        if (row.path === 'historyAccess') {
            const choice = SessionHistoryAccessV1Schema.safeParse(row.value);
            if (choice.success) return historyLabel(choice.data);
        }
    }
    if (actionId?.startsWith('home.')) {
        if (row.path === 'identityNetworkPolicy.mode' && Object.hasOwn(HOME_IDENTITY_NETWORK_MODE_LABEL_KEYS, row.value)) {
            const mode = row.value as keyof typeof HOME_IDENTITY_NETWORK_MODE_LABEL_KEYS;
            return t(HOME_IDENTITY_NETWORK_MODE_LABEL_KEYS[mode]);
        }
        if (row.path === 'homeRole') {
            const choice = HomeRoleV1Schema.safeParse(row.value);
            if (choice.success) return homeRoleLabel(choice.data);
        }
        if (row.path === 'teamCreationPolicy') {
            const choice = TeamCreationPolicyV1Schema.safeParse(row.value);
            if (choice.success) return teamCreationPolicyLabel(choice.data);
        }
        if (row.path === 'authenticationPolicy.admission') {
            const choice = HomeAdmissionModeV1Schema.safeParse(row.value);
            if (choice.success) return homeAdmissionModeLabel(choice.data);
        }
        if (row.path === 'authenticationPolicy.storagePolicy') {
            const choice = HomeAuthenticationPolicyV1Schema.shape.storagePolicy.safeParse(row.value);
            if (choice.success && choice.data !== undefined) return homeStoragePolicyLabel(choice.data);
        }
    }
}

function readTeamPolicyChoice(row: ApprovalValueRow): string | undefined {
    switch (row.path) {
        case 'sessionCreationPolicy':
        case 'reviewCreationPolicy': {
            const choice = TeamPolicySetInputV1Schema.shape[row.path].safeParse(row.value);
            if (choice.success && choice.data !== undefined) return sessionCreationLabel(choice.data);
            break;
        }
        case 'externalSharingPolicy': {
            const choice = TeamPolicySetInputV1Schema.shape.externalSharingPolicy.safeParse(row.value);
            if (choice.success && choice.data !== undefined) return externalSharingLabel(choice.data);
            break;
        }
        case 'defaultSessionHistoryAccess': {
            const choice = TeamPolicySetInputV1Schema.shape.defaultSessionHistoryAccess.safeParse(row.value);
            if (choice.success && choice.data !== undefined) return historyLabel(choice.data);
            break;
        }
        case 'admissionMode': {
            const choice = TeamPolicySetInputV1Schema.shape.admissionMode.safeParse(row.value);
            if (choice.success && choice.data !== undefined) return teamAdmissionModeLabel(choice.data);
            break;
        }
    }
}

/**
 * A declared confidential input is held by the original request and never shown: it reads as supplied under
 * its declared title, not as a missing or unavailable value.
 */
export function literalApprovalValue(row: Pick<ApprovalValueRow, 'value' | 'valueFormat' | 'selectedOptions'>, label = ''): string {
    return row.valueFormat === 'clear' ? t('approvals.clearsField', { field: label })
        : row.valueFormat === 'unavailable' ? t('common.unavailable')
        : row.valueFormat === 'confidential' ? t('approvals.confidentialSupplied')
        : row.valueFormat === 'timestamp' ? formatApprovalTimestamp(row.value)
        : row.valueFormat === 'boolean' ? t(row.value === 'true' ? 'common.yes' : 'common.no')
        : readApprovalChoiceLabels(row);
}

/** A Protocol moment (epoch milliseconds) as the app says its other times; an unreadable value stays as sent. */
function formatApprovalTimestamp(value: string): string {
    const at = Number(value);
    return Number.isFinite(at) ? formatAsOfTime(at) : value;
}

/**
 * A key over a name names the thing, not its handle: "Session id" beside a Session's title reads
 * "Session", "Agent target" reads "Agent", "Model selection" reads "Model", a Home's server id reads
 * "Home". The exact value keeps its key in Technical details.
 */
export function nameApprovalReferenceLabel(label: string, reference: ApprovalReference | undefined): string {
    const handle = /(\s+(ids?|key|target|selection))+$/i;
    // Unread, a start from a Preset still says that it makes a machine.
    if (reference?.kind === 'machinePreset' && reference.makesMachine) return t('newSession.managedMachine.title');
    if (reference?.kind === 'launchProfile') return t('artifacts.browser.kindOne.launchProfile');
    if (reference?.kind === 'projectSource') return t('widgetAdd.inputLabels.project');
    // The slot shows a name, a loading word or an em dash, never the handle itself, so the key is the thing's.
    if (!reference) return label;
    if (reference.kind === 'setting') return localizeBuiltinInputFieldTitle(label);
    if (!handle.test(label)) return localizeBuiltinInputFieldTitle(label);
    const stem = label.replace(handle, '');
    if (!stem) return label;
    if (reference.kind === 'machine' && /^machine$/i.test(stem)) return t('contextBar.machine');
    // The Account a person's page is about reads in the App's own word for it, not the Action's English title.
    if ((reference.kind === 'homeAccount' || reference.kind === 'account') && /^account$/i.test(stem)) return t('homeGovernance.accountSection');
    // A Home is the product word, never the start-page word ("Start dieses Home", VC p384).
    return reference.kind === 'home' && /^server$/i.test(stem) ? t('common.homeProductName') : localizeBuiltinInputFieldTitle(stem);
}

export function readApprovalFieldLabel(label: string): string {
    return typeof getTranslationValue(label) === 'string' ? tLoose(label) : label;
}

/** The readable part of a structured value: technical leaves leave, and so do groups left empty. */
function readableApprovalEntries(entries: ApprovalStructuredEntries): ApprovalStructuredEntries {
    const kept: ApprovalStructuredEntries[number][] = [];
    entries.forEach((entry, index) => {
        if (entry.value !== null) {
            if (!entry.technical) kept.push(entry);
            return;
        }
        // A group stays when any leaf below it (before the next sibling or shallower line) is readable.
        for (let next = index + 1; next < entries.length && entries[next]!.depth > entry.depth; next += 1) {
            const candidate = entries[next]!;
            if (candidate.value !== null && !candidate.technical) { kept.push(entry); return; }
        }
    });
    return kept;
}

/** A Crew member invited into a Discussion reads by its name and how it takes part; the ids behind it stay in Technical details. */
function nameInvitedCrewMember(presentation: ApprovalFieldsPresentation, request: ApprovalFieldsRequest | undefined): ApprovalFieldsPresentation {
    if (request?.actionId !== 'discussion.invite') return presentation;
    const invite = DiscussionInviteInputV1Schema.safeParse(request.actionArgs).data;
    const launch = invite && 'launch' in invite.participant ? invite.participant.launch : undefined;
    if (!invite || !isDiscussionCrewParticipantLaunch(launch)) return presentation;
    return { ...presentation, rows: presentation.rows.flatMap((row): ApprovalFieldRow[] => {
        if (row.kind !== 'value') return [row];
        const technical = { ...row, technical: true as const, ...(row.entries ? { entries: row.entries.map(entry => ({ ...entry, technical: true as const })) } : {}) };
        if (row.path === 'participant') return [
            { kind: 'value', path: 'participant.member', title: row.title, value: launch.display.name }, technical];
        if (row.path === 'placementFallback') return [technical];
        return row.path === 'answerPolicy' && 'answerPolicy' in invite && invite.answerPolicy
            ? [{ ...row, value: crewAnswerPolicyLabel(invite.answerPolicy) }] : [row];
    }) };
}

/** Who takes part in a Discussion, and how, in the words its own Agents panel uses. */
function nameDiscussionParticipation(presentation: ApprovalFieldsPresentation, request: ApprovalFieldsRequest | undefined): ApprovalFieldsPresentation {
    if (!request?.actionId.startsWith('discussion.')) return presentation;
    return { ...presentation, rows: presentation.rows.map((row): ApprovalFieldRow => {
        if (row.kind !== 'value') return row;
        if (row.path === 'answerPolicy') {
            const policy = DiscussionAnswerPolicyV1Schema.safeParse(row.value).data;
            return { ...row, title: localizeBuiltinInputFieldTitle('How it takes part'), value: policy ? answerPolicyLabel(policy) : row.value };
        }
        if (row.path !== 'participant') return row;
        const kind = row.reference?.kind;
        return { ...row, title: kind === 'account' ? t('shareSheet.person')
            : kind === 'session' ? t('session.collaboration.discussion.participants.session') : t('newSession.startAs.agent') };
    }) };
}

/** The document a request shares: its kind decides what each access level allows. */
export function readSharedDocumentId(presentation: ApprovalFieldsPresentation): string | null {
    const document = presentation.rows.some(row => row.path === 'accessLevel')
        ? presentation.rows.find(row => row.kind === 'value' && row.reference?.kind === 'artifact') : undefined;
    return document?.kind === 'value' && document.reference?.kind === 'artifact' ? document.reference.id : null;
}

function readShareLevel(level: string, presentation: ApprovalFieldsPresentation, document: DecryptedArtifact | null): ShareLevelPresentation | null {
    const parsed = ResourceContributedAccessLevelV1Schema.safeParse(level);
    if (!parsed.success) return null;
    const access = presentArtifactSharedFolderGrantLevelV1(parsed.data);
    const shares = (kind: ApprovalReference['kind']) => presentation.rows.some(row => row.kind === 'value' && row.reference?.kind === kind);
    if (shares('discussion')) return discussionGrantLevel(access);
    if (shares('session')) return { label: projectSessionAccessLevelLabel(access) };
    if (shares('task')) return access === 'admin' ? null : taskGrantLevel(access);
    const documentId = readSharedDocumentId(presentation);
    if (documentId === null) {
        // One shared Collection item has the same levels, but nothing "in it".
        const level = sharedFolderGrantLevel(access);
        return presentation.rows.some(row => row.path === 'folderId') ? level : { label: level.label };
    }
    const lockedKind = document?.isDecrypted === false ? readArtifactKindFromHintV1(document.kindHint) : null;
    if (document && (document.isDecrypted || lockedKind)) {
        return documentLevel(documentId, lockedKind ?? document.header?.kind ?? null, access, isArtifactProseDocument(document));
    }
    // What a reader may do depends on the kind. Unread, the card names the most it can be, never less than is given.
    return access === 'view' ? { label: `${t('shareSheet.documents.levels.canUse')} · ${t('shareSheet.documents.levels.canComment')}` }
        : documentLevel(documentId, null, access);
}

/** A sharing request reads like the resource's own Share window: who, as a person, Team or Group, and what they may do. */
function nameShareAccess(presentation: ApprovalFieldsPresentation, document: DecryptedArtifact | null): ApprovalFieldsPresentation {
    const isRecipient = (row: ApprovalFieldRow) => row.kind === 'value' && (row.path === 'principal' || row.path === 'subject')
        && (row.reference?.kind === 'account' || row.reference?.kind === 'team' || row.reference?.kind === 'group');
    if (!presentation.rows.some(isRecipient)) return presentation;
    return { ...presentation, rows: presentation.rows.map((row): ApprovalFieldRow => {
        if (row.kind !== 'value') return row;
        if (isRecipient(row)) return { ...row, title: t(row.reference?.kind === 'team' ? 'shareSheet.team'
            : row.reference?.kind === 'group' ? 'shareSheet.group' : 'shareSheet.person') };
        const level = row.path === 'accessLevel' ? readShareLevel(row.value, presentation, document) : null;
        return level ? { ...row, selectedOptions: [{ label: level.help ? `${level.label} — ${level.help}` : level.label }] } : row;
    }) };
}

/** The plugin's collection whose item a request shares or edits. */
export function readSharedItemCollection(presentation: ApprovalFieldsPresentation): Readonly<{ pluginId: string; collectionId: string }> | null {
    const row = presentation.rows.find(row => row.kind === 'value' && row.path === 'collectionRef');
    if (row?.kind !== 'value') return null;
    try { return PluginCollectionContractRefV1Schema.safeParse(JSON.parse(row.value)).data ?? null; } catch { return null; }
}

/** A plugin's item reads by its name, what kind it is, its plugin and, when it is somebody else's, its owner; the address behind them is technical. */
function nameSharedItem(presentation: ApprovalFieldsPresentation, pluginName: string | null): ApprovalFieldsPresentation {
    if (!presentation.rows.some(row => row.path === 'collectionRef' || row.path === 'ownerAccountId')) return presentation;
    const address: ApprovalFieldRow[] = [];
    const rows = presentation.rows.flatMap((row): ApprovalFieldRow[] => {
        if (row.kind !== 'value') return [row];
        if (row.path === 'ownerAccountId') return [{ ...row, title: t('shareSheet.owner') }];
        if (row.path === 'rowId' && row.reference?.kind === 'collectionItem') return [{ ...row, title: 'Item' }];
        if (row.path !== 'collectionRef') return [row];
        address.push({ ...row, technical: true, ...(row.entries ? { entries: row.entries.map(entry => ({ ...entry, technical: true as const })) } : {}) });
        const collection = readSharedItemCollection(presentation);
        return [{ kind: 'value', path: 'collectionRef.pluginId', title: localizeBuiltinInputFieldTitle('Plugin'), value: pluginName ?? UNNAMED_REFERENCE_VALUE },
            // A plugin gives its collections no other name.
            ...(collection ? [{ kind: 'value' as const, path: 'collectionRef.collectionId', title: localizeBuiltinInputFieldTitle('Kind'),
                value: humanizeIdentifier(collection.collectionId) }] : [])];
    });
    return { ...presentation, rows: [...rows, ...address] };
}

/** Where a shared folder goes, in its Share window's words. */
function nameSharedFolderPlace(presentation: ApprovalFieldsPresentation, request: ApprovalFieldsRequest | undefined): ApprovalFieldsPresentation {
    if (!request || !isSharedArtifactFolderActionIdV1(request.actionId)) return presentation;
    return { ...presentation, rows: presentation.rows.map((row): ApprovalFieldRow => {
        if (row.kind !== 'value' || row.path !== 'parentId') return row;
        const { valueFormat, ...place } = { ...row, title: t('shareSheet.folders.inside') };
        return valueFormat === 'clear' ? { ...place, value: t('shareSheet.folders.topLevel') } : { ...row, title: place.title };
    }) };
}

/**
 * A Run's request names no computer, because it starts where the request was made. It is said beside the folder, as a
 * new Session says it, and the task stays last because it can run long.
 */
function placeRunStart(presentation: ApprovalFieldsPresentation, request: ApprovalFieldsRequest | undefined): ApprovalFieldsPresentation {
    if (!request || readAgentStartActionV1(request.actionId)?.kind !== 'execution_run') return presentation;
    const origin = request.executionOriginV1;
    const machineId = origin?.target?.kind === 'machine' ? origin.target.machineId : origin?.machineId;
    const computer: ApprovalFieldRow[] = machineId ? [{ kind: 'value', path: 'executionOriginV1.machineId',
        title: t('actionPresentation.fieldLabels.Computer'), value: machineId, reference: { kind: 'machine', id: machineId } }] : [];
    const { rows } = presentation;
    const isFolder = (row: ApprovalFieldRow) => row.path === 'cwd';
    const isTask = (row: ApprovalFieldRow) => row.path === 'instructions';
    const isTitle = (row: ApprovalFieldRow) => row.path === 'display.title';
    return { ...presentation, rows: [...rows.filter(isTitle), ...rows.filter(row => !isFolder(row) && !isTask(row) && !isTitle(row)), ...computer, ...rows.filter(isFolder), ...rows.filter(isTask)] };
}

/** The facts a person judges: what the reader already knows and what no person reads waits in Technical details. */
export function presentRequestFields(presentation: ApprovalFieldsPresentation, request: ApprovalFieldsRequest | undefined,
    serverId: string | null | undefined, viewer: Readonly<{ serverId: string; accountId: string }> | null, sharedDocument: DecryptedArtifact | null = null,
    itemPluginName: string | null = null): ApprovalFieldsPresentation {
    return demoteOpaqueValues(demoteSelfReferences(demoteAskingSessionTarget(
        nameSharedFolderPlace(nameSharedItem(nameShareAccess(nameDiscussionParticipation(nameInvitedCrewMember(placeRunStart(sayMissingRunPermission(presentation, request), request), request), request), sharedDocument), itemPluginName), request), readAskingSessionId(request)), serverId, viewer));
}

/** The stored Action carries the daemon alias and verified Home identity together; that pairing holds only on the matching Home. */
export function readRequestHomeAlias(request: ApprovalFieldsRequest | undefined, serverId: string | null): string | null | undefined {
    const origin = request?.executionOriginV1;
    return areServerProfileIdentifiersEquivalent(origin?.serverIdentityId, serverId) ? origin?.serverId : null;
}

import * as React from 'react';
import { isSessionWithoutRequesterSignInCauseV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { selectAgentConnectedAccountPurposesForSessionSource } from '@happier-dev/protocol/connect/connected-account-purposes';
import { ConnectedServiceBindingSelectionV2Schema, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedServicesServiceBinding } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { formatLegacyConfiguredAcpAgentId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { resolveAgentRoutingId } from '@happier-dev/agents';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import { buildAcpConfigOptionOverridesV1FromConfigOptions } from '@happier-dev/protocol/actions/sessionSpawnConfigOptions';
import { isNativeAutomaticModelSelectionInputV1 } from '@happier-dev/protocol/providers/model-selection';
import { SessionModelSelectionSchema, isSessionModelRefSourceBound, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import type { FeatureDecision } from '@happier-dev/protocol/features/decision';
import type { NewSessionDraftAgentIntent, NewSessionDraftModelIntent } from '@happier-dev/protocol/actions/appShellActionFamily';
import { backendTargetKeysMatch, resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { SessionAgentTransitionSelectionV1 } from '@happier-dev/protocol/sessions/agentTransition';
import {
    projectAgentConnectedAccountPurposeDefaultsToSessionBindings,
    resolveAgentConnectedAccountPurposeDefaults,
} from '@happier-dev/protocol/account/settings/connected-services';

import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import {
    ReportedModelStatusIcon,
    resolveReportedModelStatus,
    type ReportedModelStatus,
} from '@/components/sessions/modelPicker/reportedModelPresentation';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { randomUUID } from '@/platform/randomUUID';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type {
    SessionArmedAgentContinuation,
    SessionArmedAgentContinuationSubmission,
} from '@/sync/domains/input/draftValues/sessionDraftValueTypes';
import { SessionArmedAgentContinuationSchema } from '@/sync/domains/input/draftValues/sessionDraftValueTypes';
import {
    getSessionDraftSnapshot,
    writeExistingSessionDraft,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import {
    serverAccountScopeKeySuffix,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { useAgentUiSettings } from '@/agents/catalog/useAgentUiSettings';
import { useProviderDefaultModelSelections } from '@/providers/hooks/useProviderSettings';
import { readAgentDefaultModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { getConnectedAccountCatalogValue } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { refreshConnectedAccountCatalog } from '@/sync/engine/settings/connectedAccountCatalogEngine';
import { useSessionDraftActions } from '@/components/sessions/composer/useSessionDraftActions';

import {
    buildSessionAgentPickerDetailContent,
    type SessionAgentPickerSelection,
} from './buildSessionAgentPickerDetailContent';
import { buildSessionAgentPickerOptions } from './buildSessionAgentPickerOptions';
import { useSessionAgentPickerControls } from './useSessionAgentPickerControls';
import { useSessionContinuationInspections } from './useSessionContinuationInspections';
import {
    resolveSessionAgentContinuationEligibility,
    resolveSessionAgentContinuationSessionReason,
    type SessionAgentContinuationEligibility,
    type SessionAgentContinuationMachineTarget,
    type SessionAgentContinuationSourceState,
    type SessionAgentContinuationInspectionState,
} from './resolveSessionAgentContinuationEligibility';

/**
 * The armed intent plus the catalog row it came from, so the picker can keep showing
 * the exact chosen row even when several rows resolve to the same Agent id.
 *
 * Declared once, by the Session draft that persists it, so the live value and the
 * stored value can never drift into two shapes of the same choice.
 */
type ArmedAgentContinuation = SessionArmedAgentContinuation;

const STORED_ARMED_AGENT_CONTINUATION_SCHEMA = createStoredReadSchema(SessionArmedAgentContinuationSchema);

function readPersistedArmedContinuation(
    scope: ServerAccountScope | null,
    sessionId: string,
): ArmedAgentContinuation | undefined {
    if (!scope) return undefined;
    const snapshot = getSessionDraftSnapshot(scope, { kind: 'session', sessionId });
    if (!snapshot || snapshot.document.target.kind !== 'session') return undefined;
    const raw = snapshot.document.target.routing.agentContinuation.value;
    if (raw === null || raw === undefined) return undefined;
    const parsed = STORED_ARMED_AGENT_CONTINUATION_SCHEMA.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
}

function writePersistedArmedContinuation(
    scope: ServerAccountScope | null,
    sessionId: string,
    value: ArmedAgentContinuation | null,
): void {
    if (!scope) return;
    writeExistingSessionDraft({
        scope,
        sessionId,
        patch: { routing: { agentContinuation: JSON.parse(JSON.stringify(value)) } },
        materializationIntent: 'userEdit',
    });
}

/**
 * The lifetime of one armed choice, as a key. Formed in one place so the value
 * a restore adopts an identity under is the same value the render mints under —
 * two spellings of this would silently re-mint on the very mount the identity
 * has to survive.
 */
function buildArmedContinuationIdentityKey(armScopeKey: string, arm: ArmedAgentContinuation): string {
    return `${armScopeKey} ${arm.backendTargetKey} ${JSON.stringify(arm.intent)}`;
}

function isSameArmedContinuation(
    persisted: ArmedAgentContinuation | undefined,
    expected: ArmedAgentContinuation,
): boolean {
    return persisted?.backendTargetKey === expected.backendTargetKey
        && JSON.stringify(persisted.intent) === JSON.stringify(expected.intent)
        && JSON.stringify(persisted.submission) === JSON.stringify(expected.submission);
}

function isSameArmedContinuationSubmission(
    actual: SessionArmedAgentContinuationSubmission | undefined,
    expected: SessionArmedAgentContinuationSubmission,
): boolean {
    return actual !== undefined && JSON.stringify(actual) === JSON.stringify(expected);
}

type UseInSessionAgentPickerControlsParams = Readonly<{
    sessionId: string;
    /**
     * The Server/Account the Session's draft belongs to. The armed Agent is part
     * of that draft, so it is stored in the same scope as the draft text rather
     * than in a second place with its own lifetime.
     */
    accountScope: ServerAccountScope | null;
    accountScopeRevision?: number | null;
    accountScopeIsCurrent?: (() => boolean) | null;
    /** The Agent running this Session, as the catalog knows it. */
    currentAgentId: string | null;
    currentAgentLabel: string;
    /**
     * Whether this Session's runtime is alive, undefined when unknown.
     *
     * It decides how the running Agent's marker reads — running now, last used,
     * last reported — through the same owner the model list uses for the applied
     * model, so the two columns of one popover cannot claim different things.
     */
    currentAgentSessionActive?: boolean | null;
    entries: readonly ResolvedBackendCatalogEntry[];
    favoriteBackendTargetKeys?: ReadonlyArray<string>;
    /**
     * The `sessions.agentSwitching` decision for this Session's server, resolved
     * by the canonical feature-decision runtime, which reads the server bit as
     * `readServerEnabledBit(...) === true` and applies the catalog's dependency
     * closure. It is required rather than defaulted because the feature is
     * server-represented and `fail_closed`: a caller that forgets it must not
     * silently get the rail.
     *
     * The gate lands here, at the one place a target Agent can be armed, so
     * there is exactly one decision-maker. A closed gate means no inspection, no
     * rail, and no armed intent — and the submit path reads only the armed
     * intent, so it cannot be reached behind a closed gate.
     */
    featureDecision: SessionAgentContinuationFeatureDecision;
    source: SessionAgentContinuationSourceState;
    /** Where continuation support is inspected, and how long an answer holds. */
    machine: SessionAgentContinuationMachineTarget;
    projectionCurrent: boolean;
    /**
     * What a target Agent's own model, mode and configuration detail needs to
     * resolve. Engine and model are one decision, so a target row shows the same
     * detail New Session shows for that Agent rather than prose about switching.
     */
    detail: SessionAgentPickerTargetDetailContext;
}>;

const ACCOUNT_SCOPE_ALWAYS_CURRENT = () => true;

/** The canonical decision's state is enough for this owner to distinguish a real disable from uncertainty. */
export type SessionAgentContinuationFeatureDecision = Readonly<Pick<FeatureDecision, 'state'>> | null;

export type SessionAgentPickerTargetDetailContext = Readonly<{
    capabilityServerId: string;
    /** The Session's machine; null falls back to the Agent catalog's static models. */
    machineId: string | null;
    cwd: string | null;
}>;

function InSessionAgentPickerDetailContent(props: Omit<
    Parameters<typeof buildSessionAgentPickerDetailContent>[0],
    'settings'
> & Readonly<{ accountScope: ServerAccountScope | null }>) {
    const settings = useAgentUiSettings({ agentIds: [props.runtimeCarrierAgentId ?? props.agentCatalogEntry.agentId],
        machineId: props.selectedMachineId, accountScope: props.accountScope, domain: 'runtime' });
    const { accountScope, connectedServices: explicitBindings, ...detail } = props;
    const current = getConnectedAccountCatalogValue(accountScope, 'purposes');
    const identity = detail.agentCatalogEntry.identity;
    const defaults = identity && current.value
        ? projectAgentConnectedAccountPurposeDefaultsToSessionBindings(
            resolveAgentConnectedAccountPurposeDefaults({
                purposeBindings: current.value,
                consumer: identity,
                declarations: selectAgentConnectedAccountPurposesForSessionSource(detail.agentCatalogEntry.connectedAccounts, 'local'),
            }),
        )
        : null;
    const connectedServices = explicitBindings ? {
        v: 2 as const,
        bindingsByServiceId: { ...defaults?.bindingsByServiceId, ...explicitBindings.bindingsByServiceId },
    } : defaults;
    return buildSessionAgentPickerDetailContent({ ...detail, accountScope, settings, connectedServices });
}

/** A target Agent with no Account default model starts at its own defaults. */
const DEFAULT_TARGET_SELECTION: SessionAgentPickerSelection = {
    modelId: 'default',
    modelSelection: null,
    modelLabel: null,
    sessionModeId: null,
    configOverrides: {},
};

/**
 * A target Agent starts on the Account's default model for that Agent (Settings
 * › Agents), the same choice a child run takes when it names no model; with
 * none set, the Agent's own default.
 */
function resolveDefaultTargetSelection(
    entry: ResolvedBackendCatalogEntry,
    defaultsByAgentTargetKey: unknown,
): SessionAgentPickerSelection {
    const selection = readAgentDefaultModelSelectionV1(defaultsByAgentTargetKey, entry.backendTarget);
    return selection ? { ...DEFAULT_TARGET_SELECTION, modelId: selection.ref.modelId, modelSelection: selection } : DEFAULT_TARGET_SELECTION;
}

/**
 * `default` is the native Agent's "no model choice" sentinel, so it can only
 * mean Automatic when no model source is bound. A Provider is allowed to
 * serve a model literally named `default`, and the strict transition schema
 * requires a `modelId` whenever a connection is set.
 */
function isNativeAutomaticSelection(selection: SessionAgentPickerSelection): boolean {
    if (selection.modelSelection && isSessionModelRefSourceBound(selection.modelSelection.ref)) return false;
    return isNativeAutomaticModelSelectionInputV1({
        providerConnectionId: null,
        modelId: selection.modelId,
    });
}

function resolveContinuationAgentId(entry: ResolvedBackendCatalogEntry): string {
    return entry.backendTarget.kind === 'agent' && entry.backendTarget.definitionId
        ? formatLegacyConfiguredAcpAgentId(entry.backendTarget.definitionId)
        : resolveAgentRoutingId(entry.agentCatalogEntry.qualifiedId, [{
            id: entry.agentId,
            identity: entry.agentCatalogEntry.identity,
        }]) ?? entry.agentId;
}

function buildTargetSelection(
    entry: ResolvedBackendCatalogEntry,
    selection: SessionAgentPickerSelection,
    configUpdatedAt = 0,
): SessionAgentTransitionSelectionV1 {
    const overrides = buildAcpConfigOptionOverridesV1FromConfigOptions({
        configOptions: selection.configOverrides,
        updatedAt: configUpdatedAt,
    });
    return {
        v: 1,
        agentId: resolveContinuationAgentId(entry),
        ...(isNativeAutomaticSelection(selection) ? {} : selection.modelSelection
            ? { modelSelection: selection.modelSelection.ref }
            : { modelId: selection.modelId }),
        ...(selection.sessionModeId ? { acpSessionModeId: selection.sessionModeId } : {}),
        ...(overrides ? { sessionConfigOptionOverrides: overrides } : {}),
    };
}

function projectPersistedArmSelection(arm: ArmedAgentContinuation): SessionAgentPickerSelection {
    const selection = arm.intent.selection;
    const modelId = selection.modelSelection?.modelId ?? selection.modelId ?? 'default';
    const modelSelection: SessionModelSelection | null = selection.modelSelection
        ? SessionModelSelectionSchema.parse({ v: 'source' in selection.modelSelection ? 2 : 1,
            updatedAt: 0, ref: selection.modelSelection })
        : selection.modelId
        ? selection.providerConnectionId == null
            ? {
                v: 1,
                // The draft's transition selection is authoritative. This timestamp
                // only satisfies the detail component's local selection shape; it is
                // never written back as a new model decision.
                updatedAt: 0,
                ref: {
                    agentTargetKey: arm.backendTargetKey,
                    providerConnectionId: null,
                    modelId: selection.modelId,
                },
            }
            : {
                v: 1,
                // The draft's transition selection is authoritative. This timestamp
                // only satisfies the detail component's local selection shape; it is
                // never written back as a new model decision.
                updatedAt: 0,
                ref: {
                    agentTargetKey: arm.backendTargetKey,
                    providerConnectionId: ProviderConnectionIdSchema.parse(selection.providerConnectionId),
                    modelId: selection.modelId,
                },
            }
        : null;
    return {
        modelId,
        modelSelection,
        modelLabel: arm.modelLabel ?? null,
        sessionModeId: selection.acpSessionModeId ?? null,
        configOverrides: Object.fromEntries(
            Object.entries(selection.sessionConfigOptionOverrides?.overrides ?? {})
                .flatMap(([configId, override]) => (
                    typeof override?.value === 'string' && override.value.trim().length > 0
                        ? [[configId, override.value.trim()] as const]
                        : []
                )),
        ),
    };
}

function buildArmedContinuation(
    entry: ResolvedBackendCatalogEntry,
    sourceAgentId: string,
    selection: SessionAgentPickerSelection,
    connectedServices?: ConnectedServiceBindingsV2,
): ArmedAgentContinuation {
    return {
        backendTargetKey: entry.backendTargetKey,
        // Native `default` is the absence of a model choice, so there is no model
        // to name and the composer's chip names the Agent instead. A
        // Provider-bound model named `default` is a real choice and keeps its label.
        modelLabel: isNativeAutomaticSelection(selection)
            ? null
            : selection.modelLabel ?? null,
        intent: {
            v: 1,
            mode: 'same_session',
            sourceAgentId,
            // Inspection uses a stable timestamp-free projection. The persisted
            // selection is a real new choice, so its existing canonical builder
            // owns the timestamp on the wire envelope.
            selection: {
                ...buildTargetSelection(entry, selection, Date.now()),
                ...(connectedServices ? { connectedServices } : {}),
            },
        },
    };
}

/**
 * How the running Agent's row names itself, per reported-model status.
 *
 * The words carry what the glyph shows, because a glyph reaches no screen reader —
 * and `accessibilityState.selected` maps to `aria-selected`, which `role="button"`
 * silently drops. They are three states rather than one so the row cannot say
 * "Running this Session" beside a clock.
 */
const CURRENT_AGENT_ACCESSIBILITY_LABEL_KEY = {
    running: 'session.agentContinuation.currentAgentAccessibilityLabel',
    last_used: 'session.agentContinuation.currentAgentLastUsedAccessibilityLabel',
    last_reported: 'session.agentContinuation.currentAgentLastReportedAccessibilityLabel',
} as const satisfies Record<ReportedModelStatus, string>;

/** The rail marker stands in the checkmark's slot, so it is the checkmark's size. */
const CURRENT_AGENT_MARKER_SIZE = 14;

export type InSessionAgentPickerControls = Readonly<{
    /**
     * Extends the composer's own current-Agent rows with the rest of the catalog.
     * Returns the input unchanged when this Session has no other Agent to offer.
     */
    composeAgentPickerOptions: (
        currentAgentOptions: ReadonlyArray<AgentInputChipPickerOption>,
    ) => ReadonlyArray<AgentInputChipPickerOption>;
    /** The armed target, or null so the composer keeps selecting the current Agent. */
    agentPickerSelectedOptionId: string | null;
    armedContinuation: ArmedAgentContinuation['intent'] | null;
    setArmedBinding: (serviceId: string, binding: ConnectedServicesServiceBinding) => void;
    /**
     * The stable localId the submit path must carry for {@link armedContinuation}.
     * Non-null exactly when `armedContinuation` is.
     */
    armedContinuationLocalId: string | null;
    /**
     * What the picker called the armed target's model, or null while it is on that
     * Agent's own defaults. The composer's engine chip names it.
     */
    armedContinuationModelLabel: string | null;
    /** The pre-dispatch exact input snapshot, if this arm has one. */
    armedContinuationSubmission: ArmedAgentContinuation['submission'] | null;
    /**
     * The submitted snapshot's intent, retained for reconciliation even when the
     * original next-message arm is no longer an eligible promise.
     */
    armedContinuationSubmissionIntent: ArmedAgentContinuation['intent'] | null;
    clearArmedContinuation: () => void;
    /** Spends the matching live and persisted submission once canonical custody consumes it. */
    clearArmedContinuationSubmissionIfCurrent: (
        submission: SessionArmedAgentContinuationSubmission,
        armDisposition?: 'clear' | 'keep',
    ) => boolean;
    /**
     * Captures the exact canonical user-message request before the transition
     * RPC leaves this process. The existing arm remains the one persisted owner.
     */
    recordArmedContinuationSubmission: (submission: SessionArmedAgentContinuationSubmission) => boolean;
    applyDraftAgentIntent: (intent: NewSessionDraftAgentIntent) => Promise<boolean>;
    applyDraftModelIntent: (intent: NewSessionDraftModelIntent) => Promise<boolean>;
    /**
     * The composer's Agent picker became visible or hidden. It scopes the rail
     * decision: one open popover keeps the one shape it opened with.
     */
    onAgentPickerVisibilityChange: (visible: boolean) => void;
}>;

type UnavailableEligibility = Extract<SessionAgentContinuationEligibility, { status: 'unavailable' | 'indeterminate' }>;

type SessionAgentPickerTargetRow = Readonly<{
    entry: ResolvedBackendCatalogEntry;
    eligibility: SessionAgentContinuationEligibility;
}>;

/**
 * Why this one Agent is blocked, or null when the reason is a fact about the whole
 * Session rather than about this Agent.
 *
 * A Session-scoped reason applies to every target at once. Read-only and external
 * Sessions drop the Agent rail entirely. A Session that names no Machine keeps its
 * other Agents listed and says why once, as their shared group heading, the way an
 * offline machine does, so the picker never reads as a hole (REREVIEW-C-1207 #5).
 */
function resolveTargetRowUnavailableText(
    eligibility: UnavailableEligibility,
    agentLabel: string,
): string | null {
    if (eligibility.kind === 'refused') {
        if (isSessionWithoutRequesterSignInCauseV1(eligibility.failure.failureCause)) {
            return t('session.agentContinuation.unavailable.startNewSessionForAnotherAgent');
        }
        return resolveActionExecutionFailureMessage(eligibility.failure, t('session.agentContinuation.unavailable.updateOrReconnect'));
    }
    if (eligibility.kind === 'continuation') {
        switch (eligibility.presentation) {
            case 'update_cli':
                return t('session.agentContinuation.unavailable.updateCli');
            case 'update_or_reconnect':
                return t('session.agentContinuation.unavailable.updateOrReconnect');
            case 'unsupported_session':
                return t('session.agentContinuation.unavailable.unsupportedSession', { agent: agentLabel });
            case 'target_unavailable':
                return t('session.agentContinuation.unavailable.targetUnavailable', { agent: agentLabel });
            case 'machine_offline':
                return t('session.machineOfflineNoticeTitle');
        }
    }
    switch (eligibility.reason) {
        case 'target_no_sessions':
            return t('session.agentContinuation.unavailable.targetNoSessions', { agent: agentLabel });
        case 'no_machine':
            return t('session.agentContinuation.unavailable.noMachine');
        // Facts about this Session, decided before any target is considered.
        case 'read_only':
        case 'external_session':
            return null;
    }
}

/**
 * The in-session half of the shared Agent picker.
 *
 * It projects the same Agent catalog New Session shows, with in-session eligibility.
 * Choosing an Agent, or one of its models, *is* the choice — the same commit-on-select
 * contract every other model picker in the product follows. There is no confirm step.
 *
 * What that choice does is inspect and persist the next-message intent; the
 * running Agent stops or starts only when the reader actually sends. Hovering or
 * travelling over a row does nothing at all; only deliberate activation — tap, click,
 * Enter or Space — selects.
 */
export function useInSessionAgentPickerControls(
    params: UseInSessionAgentPickerControlsParams,
): InSessionAgentPickerControls {
    const { accountScope, currentAgentLabel, entries, sessionId, source } = params;
    const { currentBackendTargetKey } = source;
    const currentAgentId = React.useMemo(() => {
        if (!currentBackendTargetKey) return params.currentAgentId;
        // The running row's presentation id can be shared by several configured Agents.
        const target = parseBackendTargetKeyV2(currentBackendTargetKey);
        const definitionId = target.kind === 'agent' ? target.definitionId : target.configuredBackendId;
        return definitionId ? formatLegacyConfiguredAcpAgentId(definitionId) : params.currentAgentId;
    }, [currentBackendTargetKey, params.currentAgentId]);
    const accountScopeIsCurrent = params.accountScopeIsCurrent ?? ACCOUNT_SCOPE_ALWAYS_CURRENT;
    const featureEnabled = params.featureDecision?.state === 'enabled';
    const featureDefinitelyDisabled = params.featureDecision?.state === 'disabled';
    const accountScopeKey = accountScope ? serverAccountScopeKeySuffix(accountScope) : 'local';

    const currentAgentReportedStatus = resolveReportedModelStatus(params.currentAgentSessionActive);
    const [armed, setArmed] = React.useState<ArmedAgentContinuation | null>(null);
    // The existing latest pending choice owns completion when exact inspections
    // answer out of order, including a later choice of the running Agent.
    const pendingArmRef = React.useRef<Readonly<{
        backendTargetKey: string;
        sourceAgentId: string;
        selection: SessionAgentPickerSelection;
    }> | null>(null);
    const draftSessionId = sessionId.trim().length > 0 ? sessionId.trim() : null;
    const persistedArmedContinuation = draftSessionId === null || !accountScopeIsCurrent()
        ? undefined
        : readPersistedArmedContinuation(accountScope, draftSessionId);
    // A submitted input remains custody even after the arm that promised a
    // next-message transition loses eligibility. It remains in the one existing
    // draft record until SessionView has reconciled canonical custody.
    const retainedSubmissionArm = armed === null && persistedArmedContinuation?.submission !== undefined
        ? persistedArmedContinuation
        : null;
    const submissionArm = armed?.submission !== undefined
        ? armed
        : retainedSubmissionArm;

    // The armed Agent is written straight through to the Session draft that already
    // holds the message it belongs to, so both halves of one composer decision have
    // one lifetime. Arming is a deliberate, rare gesture rather than a keystroke, so
    // it is flushed immediately: the reader may leave the screen in the next frame.
    const persistArmedContinuation = React.useCallback((next: ArmedAgentContinuation | null) => {
        if (!accountScopeIsCurrent()) return;
        if (draftSessionId === null) {
            setArmed(next);
            return;
        }
        if (next === null) {
            const persisted = readPersistedArmedContinuation(accountScope, draftSessionId);
            if (persisted?.submission !== undefined) {
                setArmed(null);
                return;
            }
            setArmed(null);
            writePersistedArmedContinuation(accountScope, draftSessionId, null);
        } else {
            setArmed(next);
            writePersistedArmedContinuation(accountScope, draftSessionId, next);
        }
    }, [accountScope, accountScopeIsCurrent, draftSessionId]);
    // Whether the composer's Agent picker is on screen: the inspection demand
    // boundary and the scope of one popover's geometry.
    const [pickerVisible, setPickerVisible] = React.useState(false);
    const draftRef = React.useMemo(() => ({ kind: 'session' as const, sessionId }), [sessionId]);
    const draftActions = useSessionDraftActions(draftRef, accountScope);

    const targetEntries = React.useMemo(() => entries.filter((entry) => (
        entry.backendTargetKey !== source.currentBackendTargetKey
    )), [entries, source.currentBackendTargetKey]);
    const purposeCatalog = useConnectedAccountCatalog('purposes', pickerVisible
        && targetEntries.some(entry => entry.agentCatalogEntry.connectedAccounts.length > 0) ? accountScope : null);
    const purposeDefaultsReady = React.useCallback((entry: ResolvedBackendCatalogEntry) => {
        if (entry.agentCatalogEntry.connectedAccounts.length === 0) return true;
        const current = getConnectedAccountCatalogValue(accountScope, 'purposes');
        return Boolean(accountScopeIsCurrent() && entry.agentCatalogEntry.identity && accountScope
            && current.status === 'ready' && !current.stale && current.value);
    }, [accountScope, accountScopeIsCurrent]);

    // This is the existing picker/authoring selection owner. A restored arm
    // projects into it so the detail pane continues to show the exact model,
    // provider, mode and config choice the draft will send.
    const [selectionByTargetKey, setSelectionByTargetKey] = React.useState<
        ReadonlyMap<string, SessionAgentPickerSelection>
    >(() => new Map());
    const defaultModelsByAgentTargetKey = useProviderDefaultModelSelections(accountScope);
    const readTargetSelection = React.useCallback(
        (backendTargetKey: string): SessionAgentPickerSelection => {
            const authored = selectionByTargetKey.get(backendTargetKey);
            if (authored) return authored;
            const entry = entries.find(candidate => candidate.backendTargetKey === backendTargetKey);
            return entry ? resolveDefaultTargetSelection(entry, defaultModelsByAgentTargetKey) : DEFAULT_TARGET_SELECTION;
        },
        [defaultModelsByAgentTargetKey, entries, selectionByTargetKey],
    );
    const targetSelectionByTargetKey = React.useMemo(() => new Map(
        targetEntries.map((entry) => [
            entry.backendTargetKey,
            buildTargetSelection(entry, readTargetSelection(entry.backendTargetKey)),
        ] as const),
    ), [readTargetSelection, targetEntries]);

    // A Session that cannot continue with any Agent asks its machine nothing, and
    // everything else the local rules already reject — a target that cannot host a
    // Session — is decided here for free.
    const sessionReason = resolveSessionAgentContinuationSessionReason(source);
    const inspectableTargetSelections = React.useMemo(() => (
        sessionReason === null && featureEnabled
            ? targetEntries
                .filter((entry) => entry.capabilities?.session?.supported !== false)
                .map((entry) => targetSelectionByTargetKey.get(entry.backendTargetKey))
                .filter((selection): selection is SessionAgentTransitionSelectionV1 => selection !== undefined)
            : []
    ), [featureEnabled, sessionReason, targetEntries, targetSelectionByTargetKey]);

    // Opening demands the offered rows; an explicit draft Action requests only
    // its exact selection through the same inspection owner below.
    const inspections = useSessionContinuationInspections({
        sessionId,
        accountScope: params.accountScope,
        machine: params.machine,
        machinePresence: source.machinePresence,
        targetSelections: inspectableTargetSelections,
        demanded: pickerVisible && inspectableTargetSelections.length > 0,
    });
    const readInspection = inspections.read;

    const targetRows = React.useMemo<readonly SessionAgentPickerTargetRow[]>(() => (
        targetEntries.map((entry) => ({
            entry,
            eligibility: resolveSessionAgentContinuationEligibility({
                entry,
                source,
                inspection: readInspection(targetSelectionByTargetKey.get(entry.backendTargetKey)
                    ?? buildTargetSelection(entry, readTargetSelection(entry.backendTargetKey))),
            }),
        }))
    ), [readInspection, readTargetSelection, source, targetEntries, targetSelectionByTargetKey]);

    // Pending targets keep the shared picker reachable before its first open;
    // only answered eligible targets can be armed.
    const hasSwitchableTarget = targetRows.some((row) => row.eligibility.status === 'eligible');
    // Only an eligibility verdict settles the question; a failed read does not.
    const railDecisionSettled = targetRows.every((row) => (
        row.eligibility.status !== 'checking' && row.eligibility.status !== 'indeterminate'
    ));

    // What the rail decision would be from everything known right now; the latch
    // below keeps offered rows reachable throughout this popover.
    //
    // A closed gate produces no rail — not a rail of rows stuck on "checking"
    // because nothing was ever asked, and not a rail of disabled rows repeating
    // one fact about the deployment down a list of Agents. Nor does a Session
    // with no other Agent, or one whose every target has been refused.
    //
    // Both consumers share one value, because they must not
    // disagree: the rows the composer is given, and whether an armed choice is
    // still cancellable.
    const railOffersRowsNow = featureEnabled
        && currentAgentId !== null
        && targetRows.length > 0
        && (hasSwitchableTarget || (!railDecisionSettled && inspectableTargetSelections.length > 0));

    // Once offered, keep rows throughout an open popover. Pending rows may
    // settle disabled, but do not remove a column under the reader. Closing
    // uses the settled answer for the next open.
    const railLatchRef = React.useRef<Readonly<{ open: boolean; decided: boolean | null }>>(
        { open: false, decided: null },
    );
    // Feature/catalog readiness can arrive after opening. Reveal those targets
    // without requiring a close/reopen, while retaining any already offered rows.
    if (pickerVisible && railOffersRowsNow && railLatchRef.current.decided !== true) {
        railLatchRef.current = { open: true, decided: true };
    }
    const railOffersRows = pickerVisible
        ? railLatchRef.current.decided === true
        : railOffersRowsNow;
    const onAgentPickerVisibilityChange = React.useCallback((visible: boolean) => {
        // The visibility event, rather than a later render, defines a popover's
        // semantic start. A close and reopen batched by React must therefore
        // take a fresh snapshot instead of carrying the prior open's geometry.
        if (railLatchRef.current.open !== visible) {
            railLatchRef.current = {
                open: visible,
                decided: visible ? railOffersRowsNow : null,
            };
        }
        setPickerVisible(visible);
    }, [railOffersRowsNow]);

    // UI rail visibility and arm validity deliberately diverge during a fresh
    // inspection. A changed runtime pair turns every cached answer into
    // `checking`; that is not proof an existing choice is stale. Preserve an arm
    // until the replacement inspection settles, then keep it only when the rail
    // can still offer its cancellation gesture.
    // An unresolved feature decision fails closed for presentation, but it is
    // not evidence that an existing persisted choice is stale. Only the
    // canonical decision's definite disabled state clears it.
    const armMayRemain = !featureDefinitelyDisabled
        && (!featureEnabled || !railDecisionSettled || railOffersRows);

    // An armed choice belongs to one Session, one running Agent, one open feature
    // gate, and one settled rail decision. If any established fact changes
    // underneath the composer the intent is stale and must not silently survive —
    // the submit path reads this value and nothing else, so an arm that outlives a
    // closing gate is the gate bypassed.
    //
    // Once that decision settles, the rail belongs in this scope because selection
    // IS arming: there is no confirm step, so re-selecting the running Agent's row
    // is the only gesture that cancels. Pending reinspection is deliberately not a
    // lost gesture; it only hides the rows until the machine answers. An arm that
    // outlived a settled no-rail result would have no way out — the send control
    // still promises "Continue with {Agent}", every ordinary send is re-routed
    // into a transition the machine now refuses, and a refusal deliberately KEEPS
    // the arm, so not even sending clears it. Leaving the Session was the only
    // escape.
    const armScopeKey = `${accountScopeKey}\u0000${params.accountScopeRevision ?? 'legacy'}\u0000${featureDefinitelyDisabled ? 'disabled' : 'not-disabled'}:${armMayRemain ? 'rail' : 'norail'}:${sessionId}\u0000${source.currentBackendTargetKey ?? ''}`;
    const armScopeRef = React.useRef({ key: armScopeKey, accountScope, accountScopeIsCurrent });
    // A render may not write to storage, so the invalidation records the fact and
    // the reconciler below compare-clears the old scope's persisted half with
    // the live one. It must never write into the newly active Account scope.
    const invalidatedArmRef = React.useRef<Readonly<{
        accountScope: ServerAccountScope | null;
        accountScopeIsCurrent: () => boolean;
        arm: ArmedAgentContinuation;
    }> | null>(null);
    if (armScopeRef.current.key !== armScopeKey) {
        const previousScope = armScopeRef.current;
        armScopeRef.current = { key: armScopeKey, accountScope, accountScopeIsCurrent };
        if (armed !== null) {
            setArmed(null);
            invalidatedArmRef.current = {
                accountScope: previousScope.accountScope,
                accountScopeIsCurrent: previousScope.accountScopeIsCurrent,
                arm: armed,
            };
        }
    }

    const clearArmedContinuation = React.useCallback(() => {
        pendingArmRef.current = null;
        persistArmedContinuation(null);
    }, [persistArmedContinuation]);

    const clearArmedContinuationSubmissionIfCurrent = React.useCallback((
        expected: SessionArmedAgentContinuationSubmission,
        armDisposition: 'clear' | 'keep' = 'clear',
    ): boolean => {
        if (!accountScopeIsCurrent()) return false;
        // Settle the exact issued submission in both projections. A definitive
        // refusal releases the input snapshot so the choice can still be edited.
        const persisted = draftSessionId === null
            ? undefined
            : readPersistedArmedContinuation(accountScope, draftSessionId);
        const persistedMatches = isSameArmedContinuationSubmission(persisted?.submission, expected);
        const liveMatches = isSameArmedContinuationSubmission(armed?.submission, expected);
        if (!persistedMatches && !liveMatches) return false;
        const settle = (current: ArmedAgentContinuation): ArmedAgentContinuation | null => {
            if (armDisposition === 'clear') return null;
            const { submission: _submission, ...choice } = current;
            return choice;
        };
        if (persistedMatches && persisted && draftSessionId !== null) {
            writePersistedArmedContinuation(accountScope, draftSessionId, settle(persisted));
        }
        setArmed((current) => current && isSameArmedContinuationSubmission(current.submission, expected)
            ? settle(current)
            : current);
        return true;
    }, [accountScope, accountScopeIsCurrent, armed?.submission, draftSessionId]);

    // The submission identity for the armed choice, derived from the choice
    // itself rather than minted at whichever affordance established it.
    //
    // It is the transition's dedupe key, divider correlation key and draft
    // compare-clear key, so its lifetime has to be exactly the lifetime of one
    // armed choice: stable across re-renders, so retrying the same armed switch
    // after an unknown outcome re-admits ONE message instead of sending a second
    // copy, and replaced the moment the reader picks a different Agent, model,
    // mode or configuration, because that is a different switch.
    //
    // It identifies the transition. An edited composer keeps this localId, but
    // its first exact wire input is retained inside the arm and reused on retry;
    // localId alone is not a differing-content guard at the server boundary.
    const armedIdentityKey = armed === null ? null : buildArmedContinuationIdentityKey(armScopeKey, armed);
    const armedLocalIdRef = React.useRef<Readonly<{ key: string; localId: string }> | null>(null);
    if (armedIdentityKey === null) {
        armedLocalIdRef.current = null;
    } else if (armedLocalIdRef.current?.key !== armedIdentityKey) {
        armedLocalIdRef.current = { key: armedIdentityKey, localId: randomUUID() };
    }
    const armedContinuationLocalId = armedLocalIdRef.current?.localId ?? null;

    const recordArmedContinuationSubmission = React.useCallback((submission: SessionArmedAgentContinuationSubmission): boolean => {
        if (!featureEnabled || !accountScopeIsCurrent()) return false;
        if (armed === null) {
            const retained = draftSessionId === null ? undefined : readPersistedArmedContinuation(accountScope, draftSessionId);
            return isSameArmedContinuationSubmission(retained?.submission, submission);
        }
        if (armedLocalIdRef.current?.localId !== submission.localId) return false;
        // A localId identifies one logical transition. If an indeterminate call
        // is retried after the composer changes, preserve the FIRST exact
        // snapshot: a later retry dispatches that first input, and replacing its
        // currentness fence would clear the newer draft for the wrong message.
        if (armed.submission !== undefined) return true;
        persistArmedContinuation({
            ...armed,
            submission,
        });
        return true;
    }, [accountScope, accountScopeIsCurrent, armed, draftSessionId, featureEnabled, persistArmedContinuation]);

    // Restoring an arm is not rehydrating it. An armed choice is only meaningful
    // in the context it was made in, and persistence must not defeat the scope
    // that protects it: the gate has to still be open, the Session has to still
    // run the Agent the arm was formed against, and the exact row it was chosen
    // from must not have been refused. A closed picker restores the choice
    // without refreshing its label: opening owns inspection, and Send owns
    // admission. An unanswered target is not evidence the saved choice is stale.
    const reconciledArmScopeKeyRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (draftSessionId === null) return;

        const invalidation = invalidatedArmRef.current;
        if (invalidation !== null) {
            invalidatedArmRef.current = null;
            reconciledArmScopeKeyRef.current = armScopeKey;
            if (!invalidation.accountScopeIsCurrent()) return;
            const persisted = readPersistedArmedContinuation(invalidation.accountScope, draftSessionId);
            if (isSameArmedContinuation(persisted, invalidation.arm) && persisted?.submission === undefined) {
                writePersistedArmedContinuation(invalidation.accountScope, draftSessionId, null);
            }
            return;
        }

        if (featureDefinitelyDisabled) {
            if (!accountScopeIsCurrent()) return;
            reconciledArmScopeKeyRef.current = armScopeKey;
            const persisted = readPersistedArmedContinuation(accountScope, draftSessionId);
            if (persisted?.submission === undefined && typeof persisted !== 'undefined') {
                writePersistedArmedContinuation(accountScope, draftSessionId, null);
            }
            return;
        }

        if (reconciledArmScopeKeyRef.current === armScopeKey) return;
        if (!accountScopeIsCurrent() || !featureEnabled || currentAgentId === null) return;
        if (armed !== null) return;

        const persisted = readPersistedArmedContinuation(accountScope, draftSessionId);
        if (typeof persisted === 'undefined') return;

        const persistedTargetSelection = projectPersistedArmSelection(persisted);
        const inspectedSelection = targetSelectionByTargetKey.get(persisted.backendTargetKey);
        const entryForPersistedArm = targetEntries.find((entry) => entry.backendTargetKey === persisted.backendTargetKey);
        if (
            entryForPersistedArm !== undefined
            && JSON.stringify(inspectedSelection) !== JSON.stringify(buildTargetSelection(entryForPersistedArm, persistedTargetSelection))
        ) {
            setSelectionByTargetKey((current) => {
                const next = new Map(current);
                next.set(persisted.backendTargetKey, persistedTargetSelection);
                return next;
            });
            return;
        }

        const row = targetRows.find(({ entry }) => entry.backendTargetKey === persisted.backendTargetKey);
        const stillHonourable = row !== undefined
            && (row.eligibility.status === 'eligible'
                || row.eligibility.status === 'checking'
                || row.eligibility.status === 'indeterminate')
            && resolveContinuationAgentId(row.entry) === persisted.intent.selection.agentId
            && persisted.intent.sourceAgentId === currentAgentId;
        if (stillHonourable) {
            if (persisted.submission) {
                armedLocalIdRef.current = {
                    key: buildArmedContinuationIdentityKey(armScopeKey, persisted),
                    localId: persisted.submission.localId,
                };
            }
            reconciledArmScopeKeyRef.current = armScopeKey;
            setArmed(persisted);
            return;
        }
        reconciledArmScopeKeyRef.current = armScopeKey;
        if (persisted.submission === undefined) {
            writePersistedArmedContinuation(accountScope, draftSessionId, null);
        }
    }, [
        accountScope,
        accountScopeIsCurrent,
        armScopeKey,
        armed,
        currentAgentId,
        draftSessionId,
        featureEnabled,
        featureDefinitelyDisabled,
        railDecisionSettled,
        targetEntries,
        targetRows,
        targetSelectionByTargetKey,
    ]);

    const armedTargetKey = featureEnabled ? armed?.backendTargetKey ?? null : null;
    const armedBindings = armed?.intent.selection.connectedServices;

    const setArmedBinding = React.useCallback((serviceId: string, binding: ConnectedServicesServiceBinding) => {
        if (!featureEnabled || !armed || armed.submission || !accountScopeIsCurrent()) return;
        const admitted = ConnectedServiceBindingSelectionV2Schema.safeParse(binding);
        if (!admitted.success || admitted.data.source === 'team_resource') return;
        persistArmedContinuation({
            ...armed,
            intent: {
                ...armed.intent,
                selection: {
                    ...armed.intent.selection,
                    connectedServices: {
                        v: 2,
                        bindingsByServiceId: { ...armedBindings?.bindingsByServiceId, [serviceId]: admitted.data },
                    },
                },
            },
        });
    }, [accountScopeIsCurrent, armed, armedBindings, featureEnabled, persistArmedContinuation]);

    const armExactSelection = React.useCallback((
        entry: ResolvedBackendCatalogEntry,
        sourceAgentId: string,
        selection: SessionAgentPickerSelection,
        inspection: SessionAgentContinuationInspectionState,
        connectedServices?: ConnectedServiceBindingsV2,
    ) => {
        if (!featureEnabled || retainedSubmissionArm !== null || !accountScopeIsCurrent() || currentAgentId !== sourceAgentId) return false;
        if (!purposeDefaultsReady(entry)) {
            persistArmedContinuation(null);
            return false;
        }
        const eligibility = resolveSessionAgentContinuationEligibility({
            entry,
            source,
            inspection,
        });
        if (eligibility.status === 'eligible') {
            persistArmedContinuation(buildArmedContinuation(entry, sourceAgentId, selection, connectedServices));
            return true;
        }
        persistArmedContinuation(null);
        return false;
    }, [accountScopeIsCurrent, currentAgentId, featureEnabled, persistArmedContinuation, purposeDefaultsReady, retainedSubmissionArm, source]);

    const armOwnerRef = React.useRef(armExactSelection);
    armOwnerRef.current = armExactSelection;
    const applySelection = React.useCallback(async (entry: ResolvedBackendCatalogEntry, selection: SessionAgentPickerSelection) => {
        if (!accountScope || !accountScopeIsCurrent() || currentAgentId === null) return false;
        if (selection.modelSelection && (!backendTargetKeysMatch(selection.modelSelection.ref.agentTargetKey, entry.backendTarget)
            || selection.modelSelection.ref.modelId !== selection.modelId)) return false;
        if (!inspectableTargetSelections.some(selection => selection.agentId === resolveContinuationAgentId(entry))) return false;
        const admittedScopeKey = armScopeRef.current.key;
        const pending = { backendTargetKey: entry.backendTargetKey, sourceAgentId: currentAgentId, selection };
        pendingArmRef.current = pending;
        // A changed exact choice stops being armed while its demanded inspection
        // settles. Run purpose-catalog refresh and target inspection in parallel
        // because buildTargetSelection does not depend on purpose defaults.
        persistArmedContinuation(null);
        const [, inspection] = await Promise.all([
            purposeDefaultsReady(entry)
                ? Promise.resolve()
                : refreshConnectedAccountCatalog(accountScope, 'purposes'),
            inspections.request(buildTargetSelection(entry, selection)),
        ]);
        if (pendingArmRef.current !== pending || armScopeRef.current.key !== admittedScopeKey) return false;
        pendingArmRef.current = null;
        const applied = armOwnerRef.current(entry, currentAgentId, selection, inspection,
            armedTargetKey === entry.backendTargetKey ? armedBindings : undefined);
        if (applied) setSelectionByTargetKey(current => new Map(current).set(entry.backendTargetKey, selection));
        return applied;
    }, [accountScope, accountScopeIsCurrent, armedBindings, armedTargetKey, currentAgentId, inspectableTargetSelections, inspections.request, persistArmedContinuation, purposeDefaultsReady]);

    const applyDraftAgentIntent = React.useCallback(async (intent: NewSessionDraftAgentIntent) => {
        if (intent.kind === 'picker' || intent.kind === 'target') {
            const key = resolveBackendTargetKeyV2(intent.backendTarget);
            if (source.currentBackendTargetKey && backendTargetKeysMatch(key, source.currentBackendTargetKey)) {
                if (!accountScope || !accountScopeIsCurrent() || sessionReason !== null) return false;
                clearArmedContinuation();
                return true;
            }
            const entry = targetEntries.find(candidate => backendTargetKeysMatch(candidate.backendTarget, key));
            return entry ? await applySelection(entry, intent.kind === 'picker'
                ? intent.selection : readTargetSelection(entry.backendTargetKey)) : false;
        }
        const entry = targetEntries.find(candidate => candidate.backendTargetKey === armed?.backendTargetKey);
        if (!entry || !armed) return false;
        const selection = readTargetSelection(entry.backendTargetKey);
        return await applySelection(entry, intent.kind === 'mode'
            ? { ...selection, sessionModeId: intent.sessionModeId }
            : { ...selection, configOverrides: { ...selection.configOverrides, [intent.configId]: intent.value } });
    }, [accountScope, accountScopeIsCurrent, applySelection, armed, clearArmedContinuation, readTargetSelection, sessionReason, source.currentBackendTargetKey, targetEntries]);

    const applyDraftModelIntent = React.useCallback(async (intent: NewSessionDraftModelIntent) => {
        const entry = targetEntries.find(candidate => candidate.backendTargetKey === armed?.backendTargetKey);
        if (!entry || !armed) return false;
        let ref = intent.kind === 'selection' ? intent.ref : null;
        if (intent.kind === 'team' && intent.selection) {
            const { kind: _kind, ...modelRef } = intent.selection;
            ref = { source: 'team_resource', ...modelRef };
        }
        const selection = readTargetSelection(entry.backendTargetKey);
        return await applySelection(entry, { ...selection,
            modelId: intent.kind === 'mode' ? intent.modelId : ref?.modelId ?? 'default', modelLabel: null,
            modelSelection: ref ? SessionModelSelectionSchema.parse({
                v: 'source' in ref ? 2 : 1, updatedAt: Date.now(), ref,
            }) : null,
        });
    }, [applySelection, armed, readTargetSelection, targetEntries]);

    const targetOptions = React.useMemo(() => {
        // A retained submitted snapshot is already in custody reconciliation. It
        // is not a next-message arm, and offering another one before the existing
        // localId is spent could overwrite the only retry identity.
        // A Session that names no Machine offers no rail to arm (`railOffersRows`), yet lists its other Agents,
        // all unavailable under one heading that says why.
        if (!featureEnabled || retainedSubmissionArm !== null || !railOffersRows && sessionReason !== 'no_machine') return [];
        // A continuation intent has to name the Agent it leaves. The rail decision
        // already proves one exists, but it is latched through a ref now, so the
        // proof is re-established here as a value the nested callbacks can carry.
        const sourceAgentId = currentAgentId;
        if (sourceAgentId === null) return [];
        const eligibilityByTargetKey = new Map(
            targetRows.map(({ entry, eligibility }) => [entry.backendTargetKey, eligibility] as const),
        );
        // A reason several rows share ("Machine is offline") is said once, as their group's heading.
        const unavailableTextCounts = new Map<string, number>();
        for (const { entry, eligibility } of targetRows) {
            if (eligibility.status !== 'unavailable' && eligibility.status !== 'indeterminate') continue;
            const text = resolveTargetRowUnavailableText(eligibility, entry.title);
            if (text) unavailableTextCounts.set(text, (unavailableTextCounts.get(text) ?? 0) + 1);
        }
        return buildSessionAgentPickerOptions({
            entries: targetEntries,
            identityScope: {
                machineId: params.detail.machineId,
                serverId: params.detail.capabilityServerId,
                current: params.projectionCurrent,
            },
            favoriteBackendTargetKeys: params.favoriteBackendTargetKeys ?? [],
            resolvePresentation: (entry) => {
                if (!purposeDefaultsReady(entry)) return {
                    subtitle: t(purposeCatalog.status === 'loading' ? 'common.loading' : 'common.unavailable'),
                    disabled: true,
                    muted: true,
                };
                const eligibility = eligibilityByTargetKey.get(entry.backendTargetKey);
                // A row still being asked about is held in the same restrained
                // treatment as an unavailable one, so nothing can be armed before
                // its machine has answered — and it never claims a reason it lacks.
                if (eligibility === undefined || eligibility.status === 'checking') {
                    return {
                        subtitle: t('session.agentContinuation.checking'),
                        disabled: true,
                        muted: true,
                    };
                }
                // Disabled rows cannot open their detail pane. Keep the owner's
                // reason on the row itself, including an inconclusive read.
                if (eligibility.status === 'unavailable' || eligibility.status === 'indeterminate') {
                    const text = resolveTargetRowUnavailableText(eligibility, entry.title);
                    if (text && (text === t('session.agentContinuation.unavailable.startNewSessionForAnotherAgent')
                        || (unavailableTextCounts.get(text) ?? 0) > 1)) {
                        return {
                            accessibilityLabel: `${entry.title}, ${text}`,
                            section: { id: `unavailable:${text}`, label: text, rank: 1 },
                            disabled: true,
                            muted: true,
                        };
                    }
                    return {
                        subtitle: text ?? undefined,
                        disabled: true,
                        muted: true,
                    };
                }
                // No subtitle for the armed row either: a second line wraps in the
                // rail and breaks its rhythm, which is exactly why the running row
                // lost its own. The checkmark carries the choice visually and the
                // accessible name carries it in words — one pattern, both rows.
                return {
                    accessibilityLabel: entry.backendTargetKey === armedTargetKey
                        ? t('session.agentContinuation.armedAccessibilityLabel', { agent: entry.title })
                        : undefined,
                    disabled: false,
                    muted: false,
                };
            },
            resolveBehavior: ({ entry, presentation }) => {
                if (presentation.disabled) {
                    return {
                        detailTitle: entry.title,
                        detailDescription: presentation.subtitle ?? presentation.section?.label,
                    };
                }
                // Choosing this Agent, or one of its models, IS the choice. There is
                // no confirm step: every other model picker in the product commits on
                // selection, and a picker that alone demanded a second tap both broke
                // that consistency and hid its own primary action below the fold.
                // Nothing is sent either way — the choice arms the next message.
                return {
                    detailTitle: t('session.agentContinuation.detailTitle', { agent: entry.title }),
                    // This Agent's own models, thinking tiers and configuration, from
                    // the same owner New Session uses. The continuation meaning rides
                    // the model section's single subtitle line rather than a paragraph
                    // of prose above an empty pane.
                    deferRenderDetailContent: true,
                    deferredDetailContentCacheKey: `session-continuation-engine:${entry.backendTargetKey}:${purposeCatalog.status}:${purposeCatalog.revision}`,
                    renderDetailContent: () => {
                        if (!purposeDefaultsReady(entry)) return null;
                        return <InSessionAgentPickerDetailContent
                        accountScope={accountScope}
                        backendTarget={entry.backendTarget}
                        agentCatalogEntry={entry.agentCatalogEntry}
                        runtimeCarrierAgentId={entry.agentId}
                        selectedMachineId={params.detail.machineId}
                        capabilityServerId={params.detail.capabilityServerId}
                        cwd={params.detail.cwd}
                        includeProviderConnectedAccounts
                        // The same disclosure, told truthfully for this Session:
                        // an empty transcript has no conversation to carry, so the
                        // line keeps only the half that still holds.
                        modelSummary={params.source.hasConversationToCarry
                            ? t('session.agentContinuation.detailDescription')
                            : t('session.agentContinuation.detailDescriptionEmpty')}
                        selection={readTargetSelection(entry.backendTargetKey)}
                        connectedServices={armedTargetKey === entry.backendTargetKey ? armedBindings : undefined}
                        onSelectionChange={(next) => {
                            // Re-arm rather than announce: the model row's own selected
                            // state is the feedback here, exactly as in every sibling
                            // picker, and re-speaking on each model tap would nag. The
                            // submission identity is derived from the intent, so it
                            // re-mints itself for what is genuinely a different switch.
                            return draftActions.setAgent({ kind: 'picker', backendTarget: entry.backendTarget, selection: next });
                        }}
                    />;
                    },
                    // Fired on deliberate activation of the row — tap, click, Enter or
                    // Space — never on hover or pointer travel.
                    onSelectImmediate: async () => {
                        const applied = await draftActions.setAgent({ kind: 'picker', backendTarget: entry.backendTarget,
                            selection: readTargetSelection(entry.backendTargetKey) });
                        // The one thing a vanished confirm step would otherwise cost a
                        // screen-reader user: what just changed, and that nothing was sent.
                        if (applied) announceAccessibilityMessage(
                            t('session.agentContinuation.announcement', { agent: entry.title }),
                        );
                    },
                    // The row opens its own model list in place; closing here would
                    // make the Agent choice and the model choice two separate trips.
                    closeOnSelectImmediate: false,
                };
            },
        });
    }, [
        armedTargetKey,
        armedBindings,
        accountScope,
        currentAgentId,
        featureEnabled,
        params.detail,
        params.favoriteBackendTargetKeys,
        draftActions.setAgent,
        purposeCatalog,
        purposeDefaultsReady,
        railOffersRows,
        readTargetSelection,
        retainedSubmissionArm,
        sessionReason,
        targetEntries,
        targetRows,
    ]);

    // An armed row only stays selected while the catalog still offers it, so a target
    // that disappears cannot leave the composer pointing at an Agent that is gone.
    const { agentPickerSelectedOptionId } = useSessionAgentPickerControls({
        options: targetOptions,
        preferredOptionId: armedTargetKey,
    });

    const composeAgentPickerOptions = React.useCallback((
        currentAgentOptions: ReadonlyArray<AgentInputChipPickerOption>,
    ): ReadonlyArray<AgentInputChipPickerOption> => {
        if (targetOptions.length === 0) return currentAgentOptions;
        return [
            ...currentAgentOptions.map((option) => ({
                ...option,
                // One checkmark, on the selection — the same shape every sibling model
                // picker uses. Once the selection MOVES, though, the running Agent is
                // left with nothing at all, and "which Agent is running right now" is a
                // question the send button cannot answer. So this row takes the marker
                // the model list has always drawn beside the Session's applied model:
                // the same glyph, from the same owner, in the checkmark's own slot.
                //
                // No visible subtitle: a second line wrapped and broke the rail's
                // rhythm. A glyph is not an accessible state either, so the fact travels
                // in the accessible name — "Running this Session." against the armed
                // row's "Selected for your next message."
                ...(armedTargetKey !== null
                    ? {
                        statusMarker: (
                            <ReportedModelStatusIcon
                                status={currentAgentReportedStatus}
                                size={CURRENT_AGENT_MARKER_SIZE}
                                testID="agent-input-chip-picker.running-agent-marker"
                            />
                        ),
                    }
                    : {}),
                accessibilityLabel: t(
                    CURRENT_AGENT_ACCESSIBILITY_LABEL_KEY[currentAgentReportedStatus],
                    { agent: currentAgentLabel },
                ),
                // Going back to the running Agent is the same gesture as choosing any
                // other one: select its row. That replaces the separate "keep" button,
                // which was the same redundant confirm step as the removed apply — and
                // it composes with whatever the composer's own row already does, rather
                // than displacing it.
                onSelectImmediate: () => {
                    option.onSelectImmediate?.();
                    if (source.currentBackendTargetKey) return draftActions.setAgent({ kind: 'picker',
                        backendTarget: parseBackendTargetKeyV2(source.currentBackendTargetKey),
                        selection: readTargetSelection(source.currentBackendTargetKey) });
                },
            })),
            ...targetOptions,
        ];
    }, [
        armedTargetKey,
        draftActions.setAgent,
        readTargetSelection,
        source.currentBackendTargetKey,
        currentAgentLabel,
        currentAgentReportedStatus,
        targetOptions,
    ]);

    return {
        composeAgentPickerOptions,
        agentPickerSelectedOptionId,
        armedContinuation: featureEnabled ? armed?.intent ?? null : null,
        setArmedBinding,
        armedContinuationLocalId: featureEnabled ? armedContinuationLocalId : null,
        armedContinuationModelLabel: featureEnabled ? armed?.modelLabel ?? null : null,
        armedContinuationSubmission: submissionArm?.submission ?? null,
        armedContinuationSubmissionIntent: submissionArm?.intent ?? null,
        clearArmedContinuation,
        clearArmedContinuationSubmissionIfCurrent,
        recordArmedContinuationSubmission,
        applyDraftAgentIntent,
        applyDraftModelIntent,
        onAgentPickerVisibilityChange,
    };
}

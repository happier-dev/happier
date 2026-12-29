import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBodyEdgeContext, HappierMetadata, HappierRadioChoiceList, HappierValidationMessage, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import { ACCOUNT_SIGN_OUT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type {
    McpOAuthApprovalProfileEligibilityReplyV1,
    McpOAuthWebConsentRefusalV1,
} from '@happier-dev/protocol/mcp/mcpOAuthWebConsentV1';

import type { McpOAuthConsentProblem, McpOAuthConsentState } from '@/auth/routing/useMcpOAuthConsent';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readMcpOAuthAuthorizeReturnUrl } from '@/auth/routing/mcpOAuthAuthorizeReturnUrl';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { describeApprovalProfile } from '@/components/settings/actions/profile/describeApprovalProfile';
import { EncryptedContentRow } from '@/components/settings/apiTokens/encryptedContent/EncryptedContentRow';
import {
    ApiTokenGrantAccessRows,
    ApiTokenGrantApproveRow,
    ApiTokenGrantPickerBody,
    doesApiTokenGrantPickerFill,
    type ApiTokenGrantPicker,
} from '@/components/settings/apiTokens/grant/ApiTokenGrantEditor';
import { API_TOKEN_LIMITED_GRANT_START_V1 } from '@/components/settings/apiTokens/grant/apiTokenGrantDraft';
import { formatApiTokenAccessSummary, buildApiTokenAccessSummaryParts, resolveApiTokenOperationErrorMessageKey } from '@/components/settings/apiTokens/apiTokenSettingsPresentation';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { FlowSurfaceActions } from '@/components/ui/flowSurface';
import { Icon } from '@/components/ui/icons/Icon';
import { useRevealSelectedRow } from '@/components/ui/lists/collection/useRevealSelectedRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { formatAccountDisplayName, resolveViewerAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { toServerHostDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { useDeviceType } from '@/utils/platform/responsive';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';


import {
    resolveMcpOAuthConsentGrant,
    readMcpOAuthConsentProfileId,
    type McpOAuthConsentAccess,
} from './mcpOAuthConsentAccess';

const TEST_ID = 'mcp-oauth-consent';

const stylesheet = StyleSheet.create((theme) => ({
    body: {
        gap: theme.space.s16,
    },
    limited: {
        marginTop: theme.space.s8,
    },
    // The Action list scrolls itself under the step's heading.
    filling: {
        flex: 1,
        minHeight: 0,
    },
    // A standing note, read from its lock: start-aligned so a two-sentence note doesn't centre around the glyph.
    encrypted: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s6,
    },
    encryptedText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    // Side by side while both keep a readable width; in a narrow card the second stands under the first.
    factColumns: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: theme.space.s24,
        rowGap: theme.space.s8,
    },
    factColumn: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 200,
        minWidth: 0,
    },
    footer: {
        gap: theme.space.s12,
    },
    summary: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
}));

/**
 * Connect an assistant's consent sheet (lab mcp-connect-1212 r4 `a-read`, r2 `a-expired`): the connect family's sheet
 * with you, Home and the app on one line, the app's answer as three choice rows, and every way the request can end in
 * the same frame. The hook owns the request; this sheet only draws its state and sends the person's choice.
 */
export function McpOAuthConsentSheet(props: Readonly<{ state: McpOAuthConsentState; accountScope?: ServerAccountScope | null }>) {
    const { state } = props;
    if (state.kind === 'review') return <McpOAuthConsentReview state={state} accountScope={props.accountScope} />;
    if (state.kind === 'problem') return <McpOAuthConsentProblem cause={state.cause} retry={state.retry} />;
    if (state.kind === 'loading') return <McpOAuthConsentChecking />;
    // Signed out, Welcome asks first and keeps the request (`returnTo`); idle has nothing to show.
    return null;
}

/** What the sheet reads around the request: which Home and Account, its profiles, and the Account's storage mode. */
export type McpOAuthConsentContext = Readonly<{
    homeName: string;
    homeHost: string;
    accountName: string;
    /** What tells this Account apart from another with the same name: its username, else a short id. */
    accountHint: string;
    encrypted: boolean;
    profiles: Readonly<{
        rows: readonly ReadableApprovalProfileV1[];
        ready: boolean;
        unavailable: boolean;
        eligibility?: McpOAuthApprovalProfileEligibilityReplyV1;
    }>;
}>;

export type McpOAuthConsentDraft = Readonly<{
    access: McpOAuthConsentAccess;
    /** What Limited allows, edited with the API keys' own grant parts; `approve` is its own answer below. */
    limited: ApiTokenGrantV1;
    /** The Limited step that is open, if any. */
    picker: ApiTokenGrantPicker | null;
    /** The open steps, each with Limited as it stood when it opened: Back puts that back. */
    steps: readonly Readonly<{ picker: ApiTokenGrantPicker; start: ApiTokenGrantV1 }>[];
    /** The person's own answer about permission requests. Until they give one, Full access may answer them. */
    approve: boolean | null;
    /** Encrypted Accounts only: the person's "Allow encrypted content", off until they turn it on. */
    encryptedContent: boolean;
}>;

const ACCOUNT_NAME_KEYS = ['name', 'username'] as const;
const selectAccountName = (profile: Parameters<typeof formatAccountDisplayName>[0]) => formatAccountDisplayName(profile);
const ACCOUNT_HINT_KEYS = ['name', 'username', 'id'] as const;
const ACCOUNT_SHORT_ID_LENGTH = 5;
const selectAccountHint = (profile: Readonly<{ id: string; name?: string | null; username?: string | null }>) => {
    const username = profile.username?.trim();
    return username && username !== profile.name?.trim() ? username
        : t('accountDisplay.shortId', { id: profile.id.slice(-ACCOUNT_SHORT_ID_LENGTH) });
};

/** App-side OAuth codes: only these say the app sent something Home can't accept. Anything else is neutral. */
const APP_FAULT_ERRORS: ReadonlySet<string> = new Set([
    'invalid_client', 'invalid_redirect_uri', 'unauthorized_client', 'invalid_scope', 'invalid_target', 'unsupported_response_type',
]);

export const MCP_OAUTH_CONSENT_INITIAL_DRAFT: McpOAuthConsentDraft = Object.freeze({
    access: 'read_only', limited: API_TOKEN_LIMITED_GRANT_START_V1, picker: null, steps: [], approve: null, encryptedContent: false,
});

function useHomeLabels() {
    const active = useActiveServerSnapshot();
    useServerProfilesGeneration();
    const profile = getServerProfileById(active.serverId);
    const name = useHomeDisplayLabel(profile);
    return { name, host: toServerHostDisplay(active.serverUrl) };
}

export function McpOAuthConsentChecking() {
    return <ConnectFamilyFrame signedIn end="link" phase="checking" testID={TEST_ID} subtitle={t('mcpOAuthConsent.checking')} />;
}

function McpOAuthConsentReview(props: Readonly<{
    state: Extract<McpOAuthConsentState, { kind: 'review' }>;
    accountScope?: ServerAccountScope | null;
}>) {
    const home = useHomeLabels();
    const accountName = useProfile(selectAccountName, ACCOUNT_NAME_KEYS);
    const accountHint = useProfile(selectAccountHint, ACCOUNT_HINT_KEYS);
    const { accountScope } = props;
    const { executeForPresentation, ready } = useMountedActionExecution(accountScope);
    const encrypted = useAccountEncryptionMode() === 'e2ee';
    const [draft, setDraft] = React.useState(MCP_OAUTH_CONSENT_INITIAL_DRAFT);
    const editDraft = React.useCallback((patch: Partial<McpOAuthConsentDraft>) => setDraft((current) => ({ ...current, ...patch })), []);
    const limited = draft.access === 'limited';
    // The catalog and Home's eligibility check start together only once the person opens Limited.
    const profiles = useApprovalProfiles(undefined, undefined, { demand: limited });
    const { readProfileEligibility } = props.state;
    const [checked, setChecked] = React.useState<Readonly<{
        key: string;
        read: typeof readProfileEligibility;
        eligibility: McpOAuthApprovalProfileEligibilityReplyV1 | null;
    }>>();
    const rowsSignature = limited && profiles.ready
        ? `profiles:${profiles.profileRows.map((row) => `${row.id}:${row.revision.headerVersion}:${row.revision.bodyVersion}`).join('\n')}`
        : null;
    // Reuse the parallel check started on open once the first ready catalog arrives; re-check if the loaded rows change later.
    const initialSignatureRef = React.useRef<Readonly<{ read: typeof readProfileEligibility; signature: string }> | null>(null);
    if (!limited) {
        initialSignatureRef.current = null;
    } else if (rowsSignature !== null && initialSignatureRef.current?.read !== readProfileEligibility) {
        initialSignatureRef.current = { read: readProfileEligibility, signature: rowsSignature };
    }
    const eligibilityKey = !limited ? null
        : rowsSignature === null || initialSignatureRef.current?.signature === rowsSignature ? 'initial' : rowsSignature;
    React.useEffect(() => {
        if (!eligibilityKey) return;
        const controller = new AbortController();
        void readProfileEligibility(controller.signal).then(eligibility => {
            if (!controller.signal.aborted) setChecked({ key: eligibilityKey, read: readProfileEligibility, eligibility });
        });
        return () => controller.abort();
    }, [eligibilityKey, readProfileEligibility]);
    const eligibility = eligibilityKey && checked && checked.key === eligibilityKey && checked.read === readProfileEligibility
        ? checked.eligibility : undefined;
    const hasCandidateRows = limited && profiles.ready && profiles.profileRows.length > 0;
    const profilesReady = profiles.ready && (!hasCandidateRows || !!eligibility);
    const profilesUnavailable = profiles.unavailable || (hasCandidateRows && eligibility === null);
    const context = React.useMemo<McpOAuthConsentContext>(() => ({
        homeName: home.name,
        homeHost: home.host,
        accountName: resolveViewerAccountDisplayName(accountName),
        accountHint,
        encrypted,
        profiles: {
            rows: profiles.profileRows, ready: profilesReady, unavailable: profilesUnavailable, ...(eligibility ? { eligibility } : {}),
        },
    }), [home.name, home.host, accountName, accountHint, encrypted, profiles.profileRows, profilesReady, profilesUnavailable, eligibility]);
    const notYou = React.useCallback(async () => {
        if (!accountScope) return;
        // The current URL carries the request that Welcome will resume after sign-out.
        const result = await executeForPresentation(ACCOUNT_SIGN_OUT_ACTION_ID_V1, accountScope, { openRoute: () => {} });
        if (!result || result.ok || isActionApprovalDeclinedErrorCode(result.errorCode)) return;
        const failure = presentActionExecutionFailure(result, t('common.error'));
        alertActionFailure({
            title: t('common.error'), reason: failure.reason, code: result.errorCode,
            requestId: result.requestId, failureCause: result.failureCause,
        });
    }, [accountScope, executeForPresentation]);
    return <McpOAuthConsentReviewSheet state={props.state} context={context} draft={draft} onDraft={editDraft}
        onNotYou={ready ? notYou : undefined} />;
}

function McpOAuthConsentProblem(props: Readonly<{ cause: McpOAuthConsentProblem; retry: () => void }>) {
    const router = useRouter();
    const home = useHomeLabels();
    // The request names its Home in its own address; the reader that admitted it is the one place that parses it.
    const requestHost = readMcpOAuthAuthorizeReturnUrl()?.host ?? null;
    return <McpOAuthConsentProblemSheet cause={props.cause} retry={props.retry} homeName={home.name} requestHost={requestHost}
        onGoHome={() => router.replace('/')} />;
}

/** A host breaks after its dots, dashes and colon (r5b: a long host breaks on any character), never mid-label at random. */
function breakableHost(host: string): string {
    return host.replace(/([.\-:])/g, '$1\u200B');
}

function refusalMessage(refusal: McpOAuthWebConsentRefusalV1, app: string, home: string): string {
    switch (refusal.reason) {
        case 'access_selection_required': return t('mcpOAuthConsent.refusals.chooseAccess', { app });
        case 'encrypted_content_unavailable': return t('mcpOAuthConsent.refusals.encryptedContentUnavailable');
        // The Home refuses a profile for the same reasons here and in Manage.
        case 'approval_profile_changed':
        case 'approval_profile_unavailable':
        case 'approval_profile_not_owner_exclusive':
            return t(resolveApiTokenOperationErrorMessageKey(refusal.reason));
        default: return t('mcpOAuthConsent.refusals.other', { home });
    }
}

const NO_NAME = () => null;

/** Limited in one line: the profile or how many Actions were picked, then the Sessions, machines and models it keeps to. */
function describeLimited(limited: ApiTokenGrantV1, profile: ReadableApprovalProfileV1 | null): readonly string[] {
    const limits = buildApiTokenAccessSummaryParts({
        token: { grant: limited, expiresAt: null, hasEncryptionAccess: false }, nowMs: 0,
        names: { familyName: NO_NAME, actionName: NO_NAME, modelName: NO_NAME, automationName: NO_NAME },
    }).filter((part) => part.kind !== 'actions' && part.kind !== 'savedProfile' && part.kind !== 'expiry');
    return [
        ...(profile ? [profile.profile.name, describeApprovalProfile(profile.profile)] : [t('mcpOAuthConsent.limited.title')]),
        ...(!profile && limited.actions ? [t('apiTokenActions.customCount', { count: limited.actions.families.length + limited.actions.ids.length })] : []),
        ...(limits.length > 0 ? [formatApiTokenAccessSummary(limits)] : []),
    ];
}

/** The review state's presentation: the request's facts from `state`, its surroundings from `context`, the answer in `draft`. */
export function McpOAuthConsentReviewSheet(props: Readonly<{
    state: Extract<McpOAuthConsentState, { kind: 'review' }>;
    context: McpOAuthConsentContext;
    draft: McpOAuthConsentDraft;
    onDraft: (patch: Partial<McpOAuthConsentDraft>) => void;
    /** Sign out to switch Account; absent where nobody is signed in (a specimen). */
    onNotYou?: () => void;
}>) {
    const { info, submitting, refusal, submit } = props.state;
    const { draft, onDraft, context } = props;
    const { access, limited, picker } = draft;
    const approve = draft.approve ?? access === 'full';
    // A step opens over the last, Done keeps every step's changes, and Back takes back the open step's own.
    const openStep = (next: ApiTokenGrantPicker) => onDraft({ picker: next, steps: [...draft.steps, { picker: next, start: limited }] });
    const finishSteps = () => onDraft({ picker: null, steps: [] });
    // Back from one Action's details returns to the list; the step and its picks stay.
    const closeActionDetails = React.useRef<(() => void) | null>(null);
    const onActionDetailsOpen = React.useCallback((close: (() => void) | null) => { closeActionDetails.current = close; }, []);
    const backStep = () => {
        if (closeActionDetails.current) return closeActionDetails.current();
        const open = draft.steps.at(-1);
        const steps = draft.steps.slice(0, -1);
        onDraft({ picker: steps.at(-1)?.picker ?? null, steps, ...(open ? { limited: open.start } : {}) });
    };
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const phone = useDeviceType() === 'phone';
    const app = info.clientName;
    const profiles = context.profiles;
    const refusalOf = React.useCallback((row: ReadableApprovalProfileV1) => {
        const answer = profiles.eligibility?.profiles.find((candidate) => candidate.profileId === row.id);
        if (answer?.ownerExclusive) return undefined;
        return (answer?.reason ?? profiles.eligibility?.unlistedReason) === 'not_owner_exclusive'
            ? t('mcpOAuthConsent.profiles.notOwnerExclusive') : t('mcpOAuthConsent.profiles.profileUnavailable');
    }, [profiles.eligibility]);
    // Until the Home has said which profiles can decide here, none is listed and the step says they are loading or unread.
    const profileSource = React.useMemo(() => ({ rows: profiles.ready ? profiles.rows : [], ready: profiles.ready, unavailable: profiles.unavailable, refusalOf }),
        [profiles.ready, profiles.rows, profiles.unavailable, refusalOf]);
    const profileId = readMcpOAuthConsentProfileId(limited);
    const profileRow = profileId ? profileSource.rows.find((row) => row.id === profileId) ?? null : null;
    const answer = { access, limited, profile: profileRow && refusalOf(profileRow) === undefined ? profileRow : null };
    // On an encrypted Account, what reaches the computer reaches what is stored there (owner decision 14 December).
    const { grant, computerReach } = resolveMcpOAuthConsentGrant({ ...answer, approve });
    const connect = () => {
        if (!grant) return undefined;
        // The consent travels only from an encrypted Account whose person turned the row on; the hook writes its proof.
        return submit(context.encrypted && draft.encryptedContent ? { decision: 'approve', grant, encryptedContent: true } : { decision: 'approve', grant });
    };
    // Limited opens its choices under itself, often below the fold, and Connect waits for one of them.
    const limitedRows = useRevealSelectedRow<View>(access === 'limited' ? 'limited' : null, picker === null);
    const approveValue = React.useMemo(() => ({ ...API_TOKEN_LIMITED_GRANT_START_V1, approve }), [approve]);
    const glyph = (name: 'eye' | 'lightning' | 'sliders-horizontal') => (
        <Icon name={name} size={16} color={theme.colors.text.secondary} />
    );
    const options: readonly HappierRadioChoiceOption<McpOAuthConsentAccess>[] = [
        { id: 'read_only', testID: `${TEST_ID}-read-only`, title: t('mcpOAuthConsent.readOnly.title'), description: t('approvalProfilePage.readOnlyDescription'), leading: glyph('eye') },
        { id: 'full', testID: `${TEST_ID}-full`, title: t('mcpOAuthConsent.full.title'), description: t('mcpOAuthConsent.full.description'), leading: glyph('lightning') },
        {
            id: 'limited',
            testID: `${TEST_ID}-limited`,
            title: t('mcpOAuthConsent.limited.title'),
            description: t('mcpOAuthConsent.limited.description'),
            leading: glyph('sliders-horizontal'),
            detail: access === 'limited' ? (
                <View ref={limitedRows} style={stylesheet.limited} testID={`${TEST_ID}-limited-rows`}>
                    <ApiTokenGrantAccessRows value={limited} disabled={submitting} onOpenPicker={openStep} />
                </View>
            ) : undefined,
        },
    ];
    // The request's security facts stay visible as facts, not in the picture's captions (FO caption ruling 19:43).
    const facts = [
        { label: t('mcpOAuthConsent.factAccount'), value: context.accountHint },
        { label: t('mcpOAuthConsent.factHome'), value: context.homeHost },
        { label: t('mcpOAuthConsent.factName'), value: t('mcpOAuthConsent.nameFromApp') },
        {
            label: t('mcpOAuthConsent.factReturnsTo'),
            value: info.returnsTo.loopback ? `${info.returnsTo.host} · ${t('mcpOAuthConsent.onThisDevice')}` : info.returnsTo.host,
        },
        // How long the connection lasts describes the connection, not the press: a fact, not a line beside Connect.
        { label: t('mcpOAuthConsent.factLasts'), value: t('mcpOAuthConsent.lastsDays', { count: String(info.tokenLifetimeDays) }) },
    ];
    const expiresAtMs = Date.parse(info.expiresAt);
    // Without the consent, an encrypted Account's computer runs no plugin Action for this connection. On a phone it scrolls, last in the body
    // (Runtime 16 Dec 05:12), because the pinned summary already says in words whether encrypted content is included.
    const encryptedNote = context.encrypted && !draft.encryptedContent ? (
        <View style={stylesheet.encrypted} testID={`${TEST_ID}-encrypted`}>
            <Icon name="lock" size={14} color={theme.colors.text.secondary} />
            <Text style={stylesheet.encryptedText}>
                {t('mcpOAuthConsent.encryptedAccount')}
            </Text>
        </View>
    ) : null;
    // Two columns where the sheet is wide (who and where; the app and where it returns), one on a phone.
    const factsBlock = (
        <View style={phone ? undefined : stylesheet.factColumns} testID={`${TEST_ID}-facts`}>
            <View style={phone ? undefined : stylesheet.factColumn}>
                <HappierMetadata entries={phone ? facts : facts.slice(0, 2)} theme={pluginTheme} />
            </View>
            {phone ? null : (
                <View style={stylesheet.factColumn}>
                    <HappierMetadata entries={facts.slice(2)} theme={pluginTheme} />
                </View>
            )}
        </View>
    );
    const summary = [
        ...(access === 'read_only' ? [t('mcpOAuthConsent.readOnly.title')]
            : access === 'full' ? [t('mcpOAuthConsent.full.title')]
                : !grant ? [t('mcpOAuthConsent.limited.title'), t('mcpOAuthConsent.summaryChoose')]
                    : describeLimited(limited, answer.profile)),
        ...(approve ? [t('mcpOAuthConsent.summaryApprove')] : []),
        ...(context.encrypted ? [draft.encryptedContent ? t('mcpOAuthConsent.summaryEncryptedAllowed') : t('mcpOAuthConsent.summaryEncryptedRefused')] : []),
    ].join(' · ');

    if (access === 'limited' && picker !== null) {
        const fills = doesApiTokenGrantPickerFill(picker, limited);
        const actions = picker === 'actions' || picker === 'actionList';
        return (
            <ConnectFamilyFrame
                signedIn
                end="link"
                phase="ready"
                testID={TEST_ID}
                step={picker}
                body={fills ? 'fill' : undefined}
                title={actions ? t('mcpOAuthConsent.stepTitle', { app })
                    : t(picker === 'targets' ? 'settingsApiTokens.grant.targets.title' : picker === 'models' ? 'settingsApiTokens.grant.models.title' : 'settingsApiTokens.grant.automations.title')}
                subtitle={picker === 'actions' ? t('mcpOAuthConsent.stepLead') : undefined}
                primary={{ testID: `${TEST_ID}-step-done`, label: t('common.done'), onPress: finishSteps }}
                secondary={{ testID: `${TEST_ID}-step-back`, label: t('common.back'), onPress: backStep }}
            >
                <CorePluginUiPresentationScope>
                    <View style={fills ? stylesheet.filling : undefined}>
                        <ApiTokenGrantPickerBody picker={picker} onPickerChange={openStep} audience="mcp" onActionDetailsOpen={onActionDetailsOpen}
                            onReturnToChoice={() => onDraft({ picker: draft.steps.at(-2)?.picker ?? 'actions', steps: draft.steps.slice(0, -1) })}
                            value={limited} onChange={(next) => onDraft({ limited: next })} profiles={profileSource} />
                    </View>
                </CorePluginUiPresentationScope>
            </ConnectFamilyFrame>
        );
    }

    return (
        <ConnectFamilyFrame
            signedIn
            end="link"
            phase={submitting ? 'running' : 'ready'}
            testID={TEST_ID}
            captions={[
                {
                    name: context.accountName,
                    says: t('mcpOAuthConsent.captionYou'),
                    ...(props.onNotYou ? { action: { label: t('mcpOAuthConsent.notYou'), onPress: props.onNotYou, testID: `${TEST_ID}-not-you` } } : {}),
                },
                { name: context.homeName, says: t('mcpOAuthConsent.captionHome') },
                { name: app, says: t('mcpOAuthConsent.captionApp') },
            ]}
            title={t('mcpOAuthConsent.title', { app })}
            subtitle={Number.isFinite(expiresAtMs)
                ? `${t('mcpOAuthConsent.lead')} ${t('mcpOAuthConsent.openUntil', { time: formatAsOfTime(expiresAtMs) })}`
                : t('mcpOAuthConsent.lead')}
            footer={(
                <View style={stylesheet.footer}>
                    {/* Wide windows keep the standing limit beside the answer; a phone reads it after the choices. */}
                    {phone ? null : encryptedNote}
                    <Text style={stylesheet.summary} testID={`${TEST_ID}-summary`} accessibilityLiveRegion="polite">{summary}</Text>
                    {refusal ? (
                        <HappierValidationMessage
                            testID={`${TEST_ID}-refusal`}
                            message={refusalMessage(refusal, app, context.homeName)}
                            theme={pluginTheme}
                            accessibilityLiveRegion="polite"
                            align="center"
                        />
                    ) : null}
                    <FlowSurfaceActions
                        placement="column"
                        primary={{
                            testID: `${TEST_ID}-connect`,
                            label: t('mcpOAuthConsent.connect', { app }),
                            onPress: connect,
                            disabled: !grant || submitting,
                            loading: submitting,
                        }}
                        secondary={{
                            testID: `${TEST_ID}-deny`,
                            label: t('mcpOAuthConsent.deny'),
                            onPress: () => submit({ decision: 'deny' }),
                            disabled: submitting,
                        }}
                    />
                </View>
            )}
        >
            <View style={stylesheet.body}>
                {phone ? null : factsBlock}
                <CorePluginUiPresentationScope>
                    <HappierRadioChoiceList<McpOAuthConsentAccess>
                        presentation="rows"
                        accessibilityLabel={t('mcpOAuthConsent.accessLabel', { app })}
                        value={access}
                        onChange={(next) => onDraft({ access: next })}
                        disabled={submitting}
                        theme={pluginTheme}
                        options={options}
                    />
                </CorePluginUiPresentationScope>
                {/* A phone reads the request's facts right after the choices, so a short screen opens on a choice
                    (design acceptance round 3); a wide window keeps them under the question. */}
                {phone ? factsBlock : null}
                {/* The row stands on the sheet's body edge, the choice rows' edge, not on a section's inset. */}
                <HappierBodyEdgeContext.Provider value>
                    <ApiTokenGrantApproveRow
                        value={approveValue}
                        onChange={(next) => onDraft({ approve: next.approve })}
                        disabled={submitting}
                        onDescription={t(access === 'full' ? 'mcpOAuthConsent.approveOnWithBackgroundRuns' : 'mcpOAuthConsent.approveOn', { app })}
                        announceChange={false}
                    />
                </HappierBodyEdgeContext.Provider>
                {/* Encrypted Accounts only (the persisted Account mode): the person's separate consent, off by default and sent
                    with Connect; the hook writes its proof (r5b; owner decision 14 December). */}
                {context.encrypted ? (
                    <HappierBodyEdgeContext.Provider value>
                        <EncryptedContentRow
                            testID={`${TEST_ID}-encrypted-content`}
                            presentation="consent"
                            computerReach={computerReach}
                            value={draft.encryptedContent}
                            onValueChange={(next) => onDraft({ encryptedContent: next })}
                            resource={info.resource}
                            home={context.homeName}
                            disabled={submitting}
                            // The summary beside Connect announces the choice; the row stays quiet so it is heard once.
                            announceChange={false}
                        />
                    </HappierBodyEdgeContext.Provider>
                ) : null}
                {phone ? encryptedNote : null}
            </View>
        </ConnectFamilyFrame>
    );
}

export function McpOAuthConsentProblemSheet(props: Readonly<{
    cause: McpOAuthConsentProblem;
    retry: () => void;
    homeName: string;
    /** The Home the request names (`other_home`). */
    requestHost?: string | null;
    onGoHome: () => void;
}>) {
    const home = { name: props.homeName };
    const goHome = { testID: `${TEST_ID}-home`, label: t('mcpOAuthConsent.goHome'), onPress: props.onGoHome };
    const retry = { testID: `${TEST_ID}-retry`, label: t('mcpOAuthConsent.tryAgain'), onPress: props.retry };
    const { cause } = props;
    const frame = (title: string, subtitle: string, primary?: typeof goHome, secondary?: typeof goHome) => (
        <ConnectFamilyFrame
            signedIn
            end="link"
            phase="problem"
            problem
            testID={TEST_ID}
            titleTestID={`${TEST_ID}-problem`}
            title={title}
            subtitle={subtitle}
            primary={primary}
            secondary={secondary}
        />
    );
    if (cause.kind === 'framed') {
        // Inside another site's frame nothing here is pressable: the words only say where to open it.
        return frame(t('mcpOAuthConsent.problems.framedTitle'), t('mcpOAuthConsent.problems.framedBody'));
    }
    if (cause.kind === 'other_home') {
        return frame(
            t('mcpOAuthConsent.problems.otherHomeTitle'),
            props.requestHost ? t('mcpOAuthConsent.problems.otherHomeBody', { host: breakableHost(props.requestHost) })
                : t('mcpOAuthConsent.problems.otherHomeUnnamed'),
            goHome,
        );
    }
    if (cause.kind === 'home_unreachable') {
        return frame(t('mcpOAuthConsent.problems.unreachableTitle', { home: home.name }), t('mcpOAuthConsent.problems.unreachableBody'), retry, goHome);
    }
    if (cause.kind === 'oauth' && cause.reason === 'consent_expired') {
        // Try again resumes from the request the app still holds (the hook's retry), so an ended consent is one press away.
        return frame(t('mcpOAuthConsent.problems.expiredTitle'), t('mcpOAuthConsent.problems.expiredBody'), retry, goHome);
    }
    if (cause.kind === 'oauth' && cause.reason === 'client_metadata_timeout') {
        return frame(t('mcpOAuthConsent.problems.clientMetadataTimeoutTitle'), t('mcpOAuthConsent.problems.clientMetadataTimeoutBody'), retry, goHome);
    }
    if (cause.kind === 'oauth' && APP_FAULT_ERRORS.has(cause.error)) {
        return frame(
            t('mcpOAuthConsent.problems.refusedTitle', { home: home.name }),
            t('mcpOAuthConsent.problems.refusedBody'),
            goHome,
        );
    }
    return frame(t('mcpOAuthConsent.problems.brokenTitle'), t('mcpOAuthConsent.problems.brokenBody'), goHome);
}

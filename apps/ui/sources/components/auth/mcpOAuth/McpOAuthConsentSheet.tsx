import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBodyEdgeContext, HappierMetadata, HappierRadioChoiceList, HappierValidationMessage, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type {
    McpOAuthApprovalProfileEligibilityReasonV1,
    McpOAuthApprovalProfileEligibilityReplyV1,
    McpOAuthWebConsentRefusalV1,
} from '@happier-dev/protocol/mcp/mcpOAuthWebConsentV1';

import type { McpOAuthConsentProblem, McpOAuthConsentState } from '@/auth/routing/useMcpOAuthConsent';
import { useOptionalAuth } from '@/auth/context/AuthContext';
import { readMcpOAuthAuthorizeReturnUrl } from '@/auth/routing/mcpOAuthAuthorizeReturnUrl';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { createApprovalProfileFromStart } from '@/components/settings/actions/approvalProfileWrites';
import { useActionPolicyWriter } from '@/components/settings/actions/useActionPolicyWriter';
import { EncryptedContentRow } from '@/components/settings/apiTokens/encryptedContent/EncryptedContentRow';
import { ApiTokenGrantApproveRow } from '@/components/settings/apiTokens/grant/ApiTokenGrantEditor';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { FlowSurfaceActions } from '@/components/ui/flowSurface';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { formatAccountDisplayName, resolveViewerAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { toServerHostDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';
import { Modal } from '@/modal';
import { useDeviceType } from '@/utils/platform/responsive';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import {
    buildMcpOAuthConsentGrant,
    mcpOAuthConsentReachesComputer,
    type McpOAuthConsentAccess,
} from './mcpOAuthConsentAccess';

const TEST_ID = 'mcp-oauth-consent';

const stylesheet = StyleSheet.create((theme) => ({
    body: {
        gap: theme.space.s16,
    },
    profiles: {
        marginTop: theme.space.s8,
    },
    profileList: {
        gap: theme.space.s8,
        alignItems: 'flex-start',
    },
    note: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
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
    factColumns: {
        flexDirection: 'row',
        gap: theme.space.s24,
    },
    factColumn: {
        flex: 1,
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
export function McpOAuthConsentSheet(props: Readonly<{ state: McpOAuthConsentState }>) {
    const { state } = props;
    if (state.kind === 'review') return <McpOAuthConsentReview state={state} />;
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
    profileId: string | null;
    approve: boolean;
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

const INITIAL_DRAFT: McpOAuthConsentDraft = Object.freeze({ access: 'read_only', profileId: null, approve: false, encryptedContent: false });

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

function McpOAuthConsentReview(props: Readonly<{ state: Extract<McpOAuthConsentState, { kind: 'review' }> }>) {
    const home = useHomeLabels();
    const accountName = useProfile(selectAccountName, ACCOUNT_NAME_KEYS);
    const accountHint = useProfile(selectAccountHint, ACCOUNT_HINT_KEYS);
    const auth = useOptionalAuth();
    const write = useActionPolicyWriter();
    const encrypted = useAccountEncryptionMode() === 'e2ee';
    const [draft, setDraft] = React.useState(INITIAL_DRAFT);
    const limited = draft.access === 'limited';
    // The catalog and Home's eligibility check start together only once the person opens Limited.
    const profiles = useApprovalProfiles(undefined, undefined, { demand: limited });
    const { readProfileEligibility } = props.state;
    const [checked, setChecked] = React.useState<Readonly<{
        key: string;
        read: typeof readProfileEligibility;
        eligibility: McpOAuthApprovalProfileEligibilityReplyV1 | null;
    }>>();
    const rowsSignature = limited && profiles.ready && profiles.profileRows.length > 0
        ? profiles.profileRows.map((row) => `${row.id}:${row.revision.headerVersion}:${row.revision.bodyVersion}`).join('\n')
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
    // Not you: sign this device out of the Home through the auth owner; Welcome keeps the request and returns here.
    const notYou = React.useCallback(async () => {
        if (!auth) return;
        const confirmed = await Modal.confirm(t('mcpOAuthConsent.notYouTitle', { home: home.name }), t('mcpOAuthConsent.notYouBody'),
            { confirmText: t('mcpOAuthConsent.signOut') });
        if (confirmed) await auth.logout();
    }, [auth, home.name]);
    // Make a copy: the profile owner's own create path, then the copy is the chosen profile.
    const copyProfile = React.useCallback(async (row: ReadableApprovalProfileV1) => {
        const created = await createApprovalProfileFromStart(write, row.profile);
        if (created) setDraft((current) => ({ ...current, access: 'limited', profileId: created.id }));
    }, [write]);
    return <McpOAuthConsentReviewSheet state={props.state} context={context} draft={draft} onDraft={setDraft}
        onNotYou={auth ? notYou : undefined} onCopyProfile={copyProfile} />;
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
    if (refusal.reason === 'access_selection_required') return t('mcpOAuthConsent.refusals.chooseAccess', { app });
    if (refusal.reason === 'invalid_access_selection') return t('mcpOAuthConsent.refusals.profileUnusable');
    if (refusal.reason === 'encrypted_content_unavailable') return t('mcpOAuthConsent.refusals.encryptedContentUnavailable');
    return t('mcpOAuthConsent.refusals.other', { home });
}

function describeProfile(row: ReadableApprovalProfileV1, reason?: McpOAuthApprovalProfileEligibilityReasonV1): string {
    if (reason === 'not_owner_exclusive') return t('mcpOAuthConsent.profiles.notOwnerExclusive');
    if (reason === 'profile_unavailable') return t('mcpOAuthConsent.profiles.profileUnavailable');
    const count = String(Object.keys(row.profile.actions ?? {}).length);
    return row.profile.unlistedDefault === 'off'
        ? t('mcpOAuthConsent.profiles.selected', { count })
        : t('mcpOAuthConsent.profiles.inherit', { count });
}

/** The review state's presentation: the request's facts from `state`, its surroundings from `context`, the answer in `draft`. */
export function McpOAuthConsentReviewSheet(props: Readonly<{
    state: Extract<McpOAuthConsentState, { kind: 'review' }>;
    context: McpOAuthConsentContext;
    draft: McpOAuthConsentDraft;
    onDraft: (next: McpOAuthConsentDraft) => void;
    /** Sign out to switch Account; absent where nobody is signed in (a specimen). */
    onNotYou?: () => void;
    onCopyProfile?: (row: ReadableApprovalProfileV1) => void;
}>) {
    const { info, submitting, refusal, submit } = props.state;
    const { draft, onDraft, context } = props;
    const { access, profileId, approve } = draft;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const phone = useDeviceType() === 'phone';
    const app = info.clientName;
    const profiles = context.profiles;
    const eligibilityById = React.useMemo(() =>
        new Map(profiles.eligibility?.profiles.map(row => [row.profileId, row])), [profiles.eligibility]);
    const refusalFor = (id: string) => {
        const row = eligibilityById.get(id);
        return row?.ownerExclusive ? undefined : row?.reason ?? profiles.eligibility?.unlistedReason;
    };
    const profile = profileId && profiles.ready && eligibilityById.get(profileId)?.ownerExclusive
        ? profiles.rows.find(row => row.id === profileId) ?? null
        : null;
    // Limited needs a profile before Connect can send anything; the grant itself is built once, on Connect.
    const ready = access !== 'limited' || profile !== null;
    // On an encrypted Account, what reaches the computer reaches what is stored there (owner decision 14 December).
    const reachesComputer = context.encrypted && mcpOAuthConsentReachesComputer(access, profile);
    const connect = () => {
        const grant = buildMcpOAuthConsentGrant({ access, profile, approve });
        if (!grant) return undefined;
        // The consent travels only from an encrypted Account whose person turned the row on; the hook writes its proof.
        return submit(context.encrypted && draft.encryptedContent ? { decision: 'approve', grant, encryptedContent: true } : { decision: 'approve', grant });
    };
    const approveValue = React.useMemo(() => buildMcpOAuthConsentGrant({ access: 'full', profile: null, approve })!, [approve]);
    const setAccess = (next: McpOAuthConsentAccess) => onDraft({ ...draft, access: next });
    const setProfileId = (next: string) => onDraft({ ...draft, profileId: next });
    const setApprove = (next: boolean) => onDraft({ ...draft, approve: next });

    const glyph = (name: 'eye' | 'lightning' | 'sliders-horizontal') => (
        <Icon name={name} size={16} color={theme.colors.text.secondary} />
    );
    const profileChoices = access !== 'limited' ? null : !profiles.ready ? (
        <Text style={stylesheet.note}>{profiles.unavailable ? t('mcpOAuthConsent.profiles.unavailable') : t('mcpOAuthConsent.profiles.loading')}</Text>
    ) : profiles.rows.length === 0 ? (
        <Text style={stylesheet.note}>{t('mcpOAuthConsent.profiles.empty')}</Text>
    ) : (
        <View style={stylesheet.profileList}>
        <HappierRadioChoiceList<string>
            accessibilityLabel={t('mcpOAuthConsent.profiles.label')}
            testIDPrefix={`${TEST_ID}-profile`}
            value={profileId}
            onChange={setProfileId}
            disabled={submitting}
            theme={pluginTheme}
            options={profiles.rows.map((row) => ({
                id: row.id,
                title: row.profile.name,
                description: describeProfile(row, refusalFor(row.id)),
                disabled: eligibilityById.get(row.id)?.ownerExclusive !== true,
            }))}
        />
        {props.onCopyProfile ? profiles.rows.filter((row) => refusalFor(row.id) !== undefined).map((row) => (
            <TextLinkButton
                key={row.id}
                testID={`${TEST_ID}-profile-copy:${row.id}`}
                label={t('mcpOAuthConsent.profiles.makeCopy', { name: row.profile.name })}
                onPress={() => props.onCopyProfile?.(row)}
                size="meta"
            />
        )) : null}
        </View>
    );
    const options: readonly HappierRadioChoiceOption<McpOAuthConsentAccess>[] = [
        { id: 'read_only', testID: `${TEST_ID}-read-only`, title: t('mcpOAuthConsent.readOnly.title'), description: t('mcpOAuthConsent.readOnly.description'), leading: glyph('eye') },
        { id: 'full', testID: `${TEST_ID}-full`, title: t('mcpOAuthConsent.full.title'), description: t('mcpOAuthConsent.full.description'), leading: glyph('lightning') },
        {
            id: 'limited',
            testID: `${TEST_ID}-limited`,
            title: t('mcpOAuthConsent.limited.title'),
            description: t('mcpOAuthConsent.limited.description'),
            leading: glyph('sliders-horizontal'),
            detail: profileChoices ? <View style={stylesheet.profiles}>{profileChoices}</View> : undefined,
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
    // A standing limit of this connection on an encrypted Account (Runtime 13:13). On a phone it scrolls, last in the body
    // (Runtime 16 Dec 05:12), because the pinned summary already says in words whether encrypted content is included.
    const encryptedNote = context.encrypted ? (
        <View style={stylesheet.encrypted} testID={`${TEST_ID}-encrypted`}>
            <Icon name="lock" size={14} color={theme.colors.text.secondary} />
            <Text style={stylesheet.encryptedText}>
                {t('mcpOAuthConsent.encryptedAccount')}
                {reachesComputer ? ` ${t('mcpOAuthConsent.encryptedComputer')}` : ''}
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
                : profile ? [profile.profile.name, describeProfile(profile)]
                    : profiles.ready && profiles.rows.length === 0 ? [t('mcpOAuthConsent.limited.title')]
                        : [t('mcpOAuthConsent.limited.title'), t('mcpOAuthConsent.summaryChooseProfile')]),
        ...(approve ? [t('mcpOAuthConsent.summaryApprove')] : []),
        ...(context.encrypted ? [draft.encryptedContent ? t('mcpOAuthConsent.summaryEncryptedAllowed') : t('mcpOAuthConsent.summaryEncryptedRefused')] : []),
    ].join(' · ');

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
                            disabled: !ready || submitting,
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
                        onChange={setAccess}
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
                        onChange={(next) => setApprove(next.approve)}
                        disabled={submitting}
                        onDescription={t('mcpOAuthConsent.approveOn', { app })}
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
                            value={draft.encryptedContent}
                            onValueChange={(next) => onDraft({ ...draft, encryptedContent: next })}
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
    if (cause.kind === 'oauth' && APP_FAULT_ERRORS.has(cause.error)) {
        return frame(
            t('mcpOAuthConsent.problems.refusedTitle', { home: home.name }),
            t('mcpOAuthConsent.problems.refusedBody'),
            goHome,
        );
    }
    return frame(t('mcpOAuthConsent.problems.brokenTitle'), t('mcpOAuthConsent.problems.brokenBody'), goHome);
}

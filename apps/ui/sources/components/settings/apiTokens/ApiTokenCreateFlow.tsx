import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBodyEdgeContext, HappierDisclosureToggle, HappierRadioChoiceList, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { API_TOKEN_FULL_GRANT_V1, evaluateApiTokenGrantV1, isApiTokenGrantRestrictedV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { Item } from '@/components/ui/lists/Item';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { StepTransitionFrame } from '@/components/ui/motion';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { CustomModalInjectedProps } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { t } from '@/text';

import { ApiTokenCreateProblem } from './ApiTokenCreateRecovery';
import { ApiTokenExpiryField } from './ApiTokenExpiryChoiceItem';
import { ApiTokenRevealBody, ApiTokenRevealDone, type ApiTokenRevealCopy } from './ApiTokenReveal';
import { ApiTokenSavedCredentialField } from './ApiTokenSavedCredentialField';
import { isEncryptedAccountAvailability, resolveApiTokenExpiryInstant, type ApiTokenSettingsController } from './apiTokenSettingsController';
import { ApiTokenGrantApproveRow, ApiTokenGrantDeployApprovalRow, ApiTokenGrantLimitedRows, ApiTokenGrantPickerBody, ApiTokenGrantPickerDone,
    apiTokenGrantName, describeApiTokenGrantStep, doesApiTokenGrantPickerFill, type ApiTokenGrantPicker } from './grant/ApiTokenGrantEditor';
import { API_TOKEN_LIMITED_GRANT_START_V1, API_TOKEN_READ_ONLY_GRANT_V1, apiTokenGrantOffersDeployChoice, apiTokenGrantSendsMessages, areApiTokenGrantsEqual,
    isApiTokenGrantDraftSendable } from './grant/apiTokenGrantDraft';
import { useApiTokenGrantProfileLabel } from './grant/useApiTokenGrantCatalogs';
import { useApiTokenSettingsControllerState } from './useApiTokenSettingsControllerState';
import { usePrivateSavedCredentials, type PrivateSavedCredential } from './usePrivateSavedCredentials';

type AccessChoice = 'readOnly' | 'full' | 'limited';
type GrantStep = Readonly<{ picker: ApiTokenGrantPicker; start: ApiTokenGrantV1 }>;

/** What a draft already answers: Read only and Full access may each let the token answer permission requests too. */
function readAccessChoice(access: 'full' | 'limited' | undefined, grant: ApiTokenGrantV1 | undefined): AccessChoice {
    if (access !== 'limited') return 'full';
    if (!grant) return 'limited';
    if (areApiTokenGrantsEqual({ ...grant, approve: false }, API_TOKEN_READ_ONLY_GRANT_V1)) return 'readOnly';
    return isApiTokenGrantRestrictedV1(grant) || grant.origins.length > 0 ? 'limited' : 'full';
}

/**
 * Create an API token as one flow sheet (lab mcp-connect-1212 r4 `t-limited`): its name and end, what it can do as three
 * choices whose Limited opens its limits in place, and one press that makes it; then the one-time reveal. Each limit is
 * chosen in a step of the same sheet. The lifecycle lives in `apiTokenSettingsController`.
 */
export function ApiTokenCreateFlow(props: Readonly<{
    controller: ApiTokenSettingsController;
    revealAccessory?: React.ReactNode;
    revealSteps?: React.ReactNode;
    revealCopy?: ApiTokenRevealCopy;
}> & CustomModalInjectedProps) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const gutter = useFlowSheetGutterPx();
    const disclosure = useCoreDisclosureToggleBinding();
    const reducedMotion = useReducedMotionPreference();
    const { controller, onClose } = props;
    const state = useApiTokenSettingsControllerState(controller);
    const { reveal, createDraft: draft, createPending: pending } = state;
    const setDraft = controller.setCreateDraft;

    const [chosen, setChosen] = React.useState<AccessChoice | null>(null);
    const choice = chosen ?? readAccessChoice(draft.access, draft.grant);
    const grant: ApiTokenGrantV1 = draft.access === 'limited' ? draft.grant ?? API_TOKEN_LIMITED_GRANT_START_V1 : API_TOKEN_FULL_GRANT_V1;
    // What Limited holds stays while another choice is looked at.
    const limitedRef = React.useRef<ApiTokenGrantV1>(API_TOKEN_LIMITED_GRANT_START_V1);
    if (choice === 'limited') limitedRef.current = grant;
    else if (chosen === null && draft.grant && readAccessChoice('limited', draft.grant) === 'limited') limitedRef.current = draft.grant;

    const setGrant = (next: ApiTokenGrantV1) => {
        // Full access is the token without a grant; it carries one only to say that it may answer permission requests.
        const { grant: _grant, ...rest } = draft;
        setDraft(choice === 'full' && !next.approve ? { ...rest, access: 'full' } : { ...rest, access: 'limited', grant: next });
    };
    const chooseAccess = (next: AccessChoice) => {
        setChosen(next);
        const base = next === 'readOnly' ? API_TOKEN_READ_ONLY_GRANT_V1 : next === 'full' ? API_TOKEN_FULL_GRANT_V1 : limitedRef.current;
        const { grant: _grant, ...rest } = draft;
        setDraft(next === 'full' && !grant.approve ? { ...rest, access: 'full' } : { ...rest, access: 'limited', grant: { ...base, approve: grant.approve } });
    };

    // A step opens over the last, Done keeps every step's changes, and Back takes back the open step's own.
    const [steps, setSteps] = React.useState<readonly GrantStep[]>([]);
    const picker = reveal ? null : steps.at(-1)?.picker ?? null;
    const openStep = (next: ApiTokenGrantPicker) => setSteps([...steps, { picker: next, start: grant }]);
    const closeActionDetails = React.useRef<(() => void) | null>(null);
    const onActionDetailsOpen = React.useCallback((close: (() => void) | null) => { closeActionDetails.current = close; }, []);
    const finishSteps = React.useCallback(() => setSteps([]), []);
    const backStep = () => {
        // Back from one Action's details returns to the list; the step and its picks stay.
        if (closeActionDetails.current) return closeActionDetails.current();
        const open = steps.at(-1);
        if (open) setGrant(open.start);
        setSteps(steps.slice(0, -1));
    };
    const fills = doesApiTokenGrantPickerFill(picker, grant);
    const name = apiTokenGrantName(draft.label);

    // Only full access carries an Account key; a token that nothing limits any more works like it.
    const offersEncryption = state.encryptionAvailability === 'ready' && !isApiTokenGrantRestrictedV1(grant) && !draft.embedConfig;
    const teamAccess = draft.authorizeUnattendedTeamAccess === true;
    const moreOn = teamAccess || (offersEncryption && draft.encryptionAccess === true);
    const [moreOpened, setMoreOpened] = React.useState<boolean | null>(null);
    // A Home that asks for the Team answer has it in view.
    const moreOpen = moreOpened ?? (moreOn || state.operationError === 'team_authentication_required');

    // A saved credential is used by plugin Actions, so a token that can run none of them isn't offered one.
    const { credentials } = usePrivateSavedCredentials();
    const offersCredential = credentials.length > 0 && choice !== 'readOnly' && evaluateApiTokenGrantV1({
        grant, actionId: ACTION_INVOKE_ACTION_ID_V1, surface: 'api', contributedActionAdmission: 'pre_open',
    }).ok;
    const [pickedCredential, setPickedCredential] = React.useState<PrivateSavedCredential | null>(null);
    const credential = offersCredential ? credentials.find(row => row.key === pickedCredential?.key) ?? null : null;
    const [sentCredential, setSentCredential] = React.useState<PrivateSavedCredential | null>(null);
    const create = React.useCallback(() => {
        setSentCredential(credential);
        return controller.createToken(credential ? {
            draft, expiresAt: resolveApiTokenExpiryInstant(draft.expiryPreset, Date.now()), privateCredential: credential.ref,
        } : undefined);
    }, [controller, credential, draft]);

    const canSubmit = draft.label.trim().length > 0 && !pending && !state.recoveryTokenId
        && (draft.access !== 'limited' || isApiTokenGrantDraftSendable(grant));

    React.useEffect(() => {
        if (reveal) announceAccessibilityMessage(t('settingsApiTokens.reveal.accessibilityAnnouncement'));
    }, [reveal?.token]);

    // The choice so far, beside Done (lab r4 `t-chooser`): the profile, or how many Actions this key names itself.
    const profileName = useApiTokenGrantProfileLabel(grant);
    const named = grant.actions ? grant.actions.families.length + grant.actions.ids.length : 0;
    const actionsNote = [profileName, named > 0 ? t(profileName ? 'apiTokenActions.profileActions' : 'apiTokenActions.customCount', { count: named }) : null].filter(Boolean).join(' · ') || null;

    const footer = React.useMemo(() => reveal ? (
        <View style={styles.revealFooter}>
            <ApiTokenRevealDone revealKey={reveal.token} reducedMotion={reducedMotion} onClose={onClose} />
        </View>
    ) : picker !== null ? (
        <ModalCardFooterActions note={picker === 'actions' ? actionsNote : null}><ApiTokenGrantPickerDone onPress={finishSteps} /></ModalCardFooterActions>
    ) : (
        <ModalCardFooterActions
            cancel={{ onPress: onClose }}
            lead={(
                <View style={styles.note}>
                    <Icon name="key" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                    <Text variant="meta" style={styles.noteWords}>{t('apiTokenActions.shownOnce')}</Text>
                </View>
            )}
        >
            <RoundButton
                title={t('settingsApiTokens.create.submit')}
                testID="settings-api-tokens-create-submit"
                disabled={!canSubmit}
                loading={pending}
                action={create}
            />
        </ModalCardFooterActions>
    ), [actionsNote, canSubmit, create, finishSteps, onClose, pending, picker, reducedMotion, reveal, styles, theme]);

    const step = picker === null ? null : describeApiTokenGrantStep(picker, name);
    const backRef = React.useRef(backStep);
    backRef.current = backStep;
    const back = React.useMemo(() => ({ onPress: () => backRef.current(), testID: 'settings-api-tokens-create-back' }), []);
    const screen = reveal ? 'reveal' : picker ?? 'create';
    const title = reveal ? props.revealCopy?.title ?? t('settingsApiTokens.reveal.title') : step ? step.title : t('settingsApiTokens.create.title');
    // The reveal body already says the token is shown once. `null` clears the line (`undefined` keeps the last one).
    const subtitle = reveal ? null : step ? step.subtitle ?? null : t('apiTokenActions.createSubtitle');
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        header: 'question' as const,
        title,
        subtitle,
        screenKey: screen,
        ...(screen === 'reveal' || screen === 'create' ? {} : { back }),
        testID: 'settings-api-tokens-create-modal',
        closeButtonTestID: 'settings-api-tokens-create-close',
        phonePresentation: 'sheet' as const,
        // A list that scrolls itself (Actions, models) takes a fixed height; every other screen fits what it asks.
        scrollHost: fills ? 'body' as const : 'bounded' as const,
        bodyScroll: fills ? 'none' as const : 'auto' as const,
        dimensions: { size: 'md' as const },
        footer,
    }), [back, fills, footer, screen, subtitle, title]));

    const glyph = (icon: IconName) => <Icon name={icon} size={16} color={theme.colors.text.secondary} />;
    const options: HappierRadioChoiceOption<AccessChoice>[] = [
        { id: 'readOnly', title: t('mcpOAuthConsent.readOnly.title'), description: t('approvalProfilePage.readOnlyDescription'), leading: glyph('eye') },
        { id: 'full', title: t('settingsApiTokens.create.accessFull'), description: t('apiTokenActions.fullDescription'), leading: glyph('lightning') },
        {
            id: 'limited', title: t('settingsApiTokens.create.accessLimited'), description: t('mcpOAuthConsent.limited.description'), leading: glyph('sliders-horizontal'),
            detail: choice === 'limited' ? (
                <View style={styles.limited}>
                    <ApiTokenGrantLimitedRows label={t('settingsApiTokens.create.accessLimited')} value={grant} disabled={pending} onOpenPicker={openStep} websites />
                    {!draft.embedConfig && isApiTokenGrantRestrictedV1(grant) && isEncryptedAccountAvailability(state.encryptionAvailability)
                        ? <Text style={styles.moreNote}>{t('settingsApiTokens.detail.contentOwnSessions')}</Text> : null}
                </View>
            ) : undefined,
        },
    ];

    return (
        <View style={[{ paddingHorizontal: gutter }, fills ? styles.filled : null]}>
            <StepTransitionFrame
                transitionKey={screen}
                direction={reveal ? 'replace' : picker !== null ? 'forward' : 'backward'}
                reducedMotion={reducedMotion}
                testID="settings-api-tokens-create-step"
                style={fills ? styles.filled : undefined}
                contentStyle={fills ? styles.filled : undefined}
            >
                {reveal ? (
                    <View style={styles.reveal}>
                        <ApiTokenRevealBody
                            token={reveal.token}
                            reducedMotion={reducedMotion}
                            onCopied={controller.acknowledgeReveal}
                            copy={props.revealCopy}
                            accessory={props.revealAccessory}
                        />
                        {state.createError && sentCredential ? (
                            <HappierBodyEdgeContext.Provider value>
                                <SurfaceStateCard
                                    testID="settings-api-tokens-credential-not-connected"
                                    kind="warning"
                                    size="line"
                                    title={t('apiTokenActions.credentialNotConnected', { name: sentCredential.name })}
                                    accessibilitySemantics="alert"
                                />
                            </HappierBodyEdgeContext.Provider>
                        ) : null}
                        {props.revealSteps}
                    </View>
                ) : picker !== null ? (
                    <ListPresentationProvider value="page" pageInsets="contained">
                        <View style={fills ? styles.filled : null}>
                            <ApiTokenGrantPickerBody picker={picker} name={name} value={grant} onChange={setGrant} disabled={pending} onPickerChange={openStep} tokens={state.tokens}
                                onActionDetailsOpen={onActionDetailsOpen} onReturnToChoice={() => setSteps(steps.slice(0, -1))} />
                            {picker === 'actions' && apiTokenGrantSendsMessages(grant)
                                ? <Text style={styles.stepNote}>{t('settingsApiTokens.grant.messagesUseYourAccess')}</Text> : null}
                        </View>
                    </ListPresentationProvider>
                ) : (
                    <View style={styles.form}>
                        <View style={styles.pair}>
                            <FieldItem label={t('apiTokenActions.name')} style={styles.name}>
                                <FieldTextInput
                                    testID="settings-api-tokens-create-label"
                                    accessibilityLabel={t('apiTokenActions.name')}
                                    autoFocus
                                    maxLength={256}
                                    value={draft.label}
                                    placeholder={t('settingsApiTokens.create.labelPlaceholder')}
                                    editable={!pending}
                                    onChangeText={(label) => setDraft({ ...draft, label })}
                                    returnKeyType="done"
                                    onSubmitEditing={() => { if (canSubmit) void create(); }}
                                />
                            </FieldItem>
                            <FieldItem label={t('settingsApiTokens.create.expiry')} style={styles.expiry}>
                                <ApiTokenExpiryField value={draft.expiryPreset} disabled={pending}
                                    onChange={(expiryPreset) => setDraft({ ...draft, expiryPreset })} />
                            </FieldItem>
                        </View>
                        <FieldItem label={t('apiTokenActions.canDo')}>
                            <HappierRadioChoiceList<AccessChoice>
                                presentation="rows"
                                theme={pluginTheme}
                                testIDPrefix="settings-api-tokens-access"
                                accessibilityLabel={t('apiTokenActions.canDo')}
                                value={choice}
                                onChange={chooseAccess}
                                disabled={pending}
                                options={options}
                            />
                        </FieldItem>
                        {offersCredential ? (
                            <ApiTokenSavedCredentialField credentials={credentials} value={credential} onChange={setPickedCredential} disabled={pending} />
                        ) : null}
                        {/* Rows on the sheet's own edge, not on a section's inset. */}
                        <HappierBodyEdgeContext.Provider value>
                            <View>
                                <ApiTokenGrantApproveRow value={grant} onChange={setGrant} disabled={pending} offDescription={t('mcpOAuthConsent.approveOff')} />
                                {choice === 'limited' && apiTokenGrantOffersDeployChoice(grant)
                                    ? <ApiTokenGrantDeployApprovalRow value={grant} onChange={setGrant} disabled={pending} /> : null}
                            </View>
                            <View>
                                <HappierDisclosureToggle
                                    testID="settings-api-tokens-more-access"
                                    size="body"
                                    label={offersEncryption ? t('apiTokenActions.moreAccess') : t('settingsApiTokens.unattended.choice')}
                                    summary={t(moreOn ? 'apiTokenActions.moreOn' : 'apiTokenActions.moreOff')}
                                    open={moreOpen}
                                    onPress={() => setMoreOpened(!moreOpen)}
                                    caret={disclosure.renderCaret(moreOpen)}
                                    focusColor={disclosure.focusColor}
                                />
                                {moreOpen ? (
                                    <View style={styles.more}>
                                        {offersEncryption ? (
                                            <Item
                                                title={t('settingsApiTokens.encryption.choice')}
                                                // A switched Account issues its content root (v2); before that, the original content key (v1).
                                                subtitle={t(state.encryptionIssuesContentRoot
                                                    ? 'settingsApiTokens.encryption.consequence' : 'settingsApiTokens.encryption.originalKeyConsequence')}
                                                subtitleLines={0}
                                                rightElement={<Switch
                                                    testID="settings-api-tokens-encryption-access"
                                                    accessibilityLabel={t('settingsApiTokens.encryption.choice')}
                                                    value={draft.encryptionAccess === true}
                                                    disabled={pending}
                                                    onValueChange={(encryptionAccess) => setDraft({ ...draft, encryptionAccess })}
                                                />}
                                                showChevron={false}
                                            />
                                        ) : null}
                                        <ApiTokenTeamAccessRow controller={controller} />
                                        <Text style={styles.moreNote}>{t('apiTokenActions.homeReads')}</Text>
                                    </View>
                                ) : null}
                            </View>
                        </HappierBodyEdgeContext.Provider>
                        <ApiTokenCreateProblem controller={controller} onClose={onClose} />
                    </View>
                )}
            </StepTransitionFrame>
        </View>
    );
}

/** The person's own sign-in for a Team, lent to a token that works there without them. */
export function ApiTokenTeamAccessRow(props: Readonly<{ controller: ApiTokenSettingsController }>) {
    const { createDraft: draft, createPending } = useApiTokenSettingsControllerState(props.controller);
    return (
        <Item
            title={t('settingsApiTokens.unattended.choice')}
            subtitle={t('settingsApiTokens.unattended.consequence')}
            subtitleLines={0}
            rightElement={<Switch
                testID="settings-api-tokens-unattended-team-access"
                accessibilityLabel={t('settingsApiTokens.unattended.choice')}
                value={draft.authorizeUnattendedTeamAccess === true}
                disabled={createPending}
                onValueChange={(authorizeUnattendedTeamAccess) => props.controller.setCreateDraft({ ...draft, authorizeUnattendedTeamAccess })}
            />}
            showChevron={false}
        />
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    form: { gap: theme.space.s20 },
    pair: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s12, rowGap: theme.space.s16 },
    name: { flexGrow: 16, flexBasis: 200 },
    expiry: { flexGrow: 9, flexBasis: 140 },
    limited: { marginTop: theme.space.s4 },
    more: { paddingTop: theme.space.s8 },
    moreNote: { ...Typography.variant('meta'), color: theme.colors.text.secondary, marginTop: theme.space.s8 },
    stepNote: { ...Typography.variant('meta'), color: theme.colors.text.secondary, marginTop: theme.space.s12 },
    reveal: { gap: theme.space.s24 },
    revealFooter: { flexDirection: 'row', justifyContent: 'flex-end' },
    filled: { flex: 1, minHeight: 0 },
    note: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    noteWords: { flexShrink: 1, color: theme.colors.text.secondary },
}));

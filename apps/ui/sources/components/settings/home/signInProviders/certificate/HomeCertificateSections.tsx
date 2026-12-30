import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HomeGovernanceProjectionV1, HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';

import { useExactSavedHomeAuthenticationCatalog } from '@/components/account/auth/useExactSavedHomeAuthenticationCatalog';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { buildSettingHref } from '@/components/settings/catalog/settingDeclarations';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Switch } from '@/components/ui/forms/Switch';
import { StringListField } from '@/components/ui/forms/StringListField';
import { Item } from '@/components/ui/lists/Item';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { ITEM_SUBTITLE_TEXT_METRICS, ITEM_TITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { NoticeLine } from '@/components/ui/lists/NoticeLine';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SetupSteps } from '@/components/ui/setupBlocks/SetupSteps';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { readDocumentFocusReturnRef } from '@/keyboard/focusReturn';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

import type { HomeAdministrationContext } from '../../governance/homeAdministrationContext';
import { homeAdministrationPoliciesPath, homeAdministrationReachPath } from '../../governance/homeAdministrationRoutes';
import { HOME_AUTHENTICATION_SETTINGS } from '../../governance/homeAuthenticationSettings';
import { HomeIrohModeRow } from '../../governance/HomeIrohModeRow';
import { homeAdmissionModeLabel, homeGovernanceFailureNotice } from '../../governance/homeGovernanceLabels';
import { isHomeSettingWritable } from '../../governance/homeSettingDeclaration';
import type { HomeSettingDraftValue } from '../../governance/homeSettingDraft';
import {
    homeCertificateForwardedFormatDescription,
    homeCertificateForwardedFormatOptions,
    homeCertificateForwardedFormatTitle,
    homeCertificateHeaderTemplate,
    homeAccountTypeName,
    homeCertificateIdentityFormatWarning,
    homeCertificateIdentityOptions,
    readHomeCertificateForwardedFormat,
    homeSignInMethodName,
    readHomeCertificateIdentitySource,
    readHomeCertificateNewAccounts,
    type HomeCertificateIdentitySource,
} from './homeCertificatePresentation';
import {
    CERTIFICATE_METHOD_ID,
    draftedEmailDomains,
    draftedIssuers,
    draftedTrustedProxies,
    draftedValue,
    needsHomeCertificateConfirmation,
    readHomeAccountTypes,
    readHomeAdmission,
    readHomeCertificateAutomatic,
    readSavedHomeAutomatic,
    stageEmailDomains,
    stageHomeCertificateAutomatic,
    stageIssuers,
    stageTrustedProxies,
    stageUnrecordedCertificateChoices,
    type HomeCertificateEntries,
    type HomeCertificateSectionId,
} from './homeCertificateSettings';
import { useHomeCertificateReach } from './homeCertificateReach';
import type { HomeCertificateEditor } from './useHomeCertificateEditor';

/** The address spellings that reach this computer itself: any local program, not only a gateway. */
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', '127.0.0.0/8']);
type SectionProps = Readonly<{
    context: HomeAdministrationContext;
    serverId: string;
    editor: HomeCertificateEditor;
    entries: HomeCertificateEntries;
    projection: HomeGovernanceProjectionV1;
    testID: string;
}>;

/** A key this card may write: the owner edits, the Home accepts writes, the deployment does not fix it. */
function canWrite(editor: HomeCertificateEditor, entry: HomeSettingEntryV1 | undefined): entry is HomeSettingEntryV1 {
    return editor.editable && !editor.writing && isHomeSettingWritable(entry);
}

/** A boolean staged only when it differs from what is saved. */
function stagedBoolean(entry: HomeSettingEntryV1, next: boolean): HomeSettingDraftValue | null {
    return (entry.value === true) === next ? null : { kind: 'value', value: next };
}

/** One labelled group inside a setting's body ("Only these issuers"), on the body's text edge. */
function BodyGroup(props: Readonly<{ title?: string; hint?: string; children?: React.ReactNode }>) {
    return (
        <View style={styles.group}>
            {props.title ? <Text style={styles.groupTitle} accessibilityRole="header">{props.title}</Text> : null}
            {props.children}
            {props.hint ? <Text style={styles.hint}>{props.hint}</Text> : null}
        </View>
    );
}

/** A Home-wide page this setting belongs to, named as the phrase that leads there. */
export function HomeCertificateLink(props: Readonly<{ label: string; href: string; testID: string; guardDraft?: boolean }>) {
    const router = useRouter();
    return (
        <Text
            testID={props.testID}
            accessibilityRole="link"
            style={styles.link}
            onPress={() => {
                const navigate = () => router.push(props.href as never);
                if (props.guardDraft) void runGuardedNavigation(navigate);
                else navigate();
            }}
        >
            {props.label}
        </Text>
    );
}

/** Keep the raw rows while the editor still holds the draft and saved value they were based on. */
function DraftListField(props: Readonly<Omit<React.ComponentProps<typeof StringListField>, 'onChange'> & {
    entry: HomeSettingEntryV1;
    editor: HomeCertificateEditor;
    stageValues: (entry: HomeSettingEntryV1, rows: readonly string[]) => HomeSettingDraftValue | null;
    onEdit?: (rows: readonly string[]) => void;
}>) {
    const { entry, editor, values, stageValues, onEdit, ...rest } = props;
    const [edit, setEdit] = React.useState<{
        rows: string[];
        savedValue: unknown;
        draft: HomeSettingDraftValue | null;
    } | null>(null);
    const matches = edit !== null
        && sameStrictJsonValue(edit.savedValue, entry.value)
        && sameStrictJsonValue(edit.draft, editor.values[entry.key] ?? null);
    if (edit && !matches) setEdit(null);

    return (
        <StringListField {...rest} values={matches ? edit.rows : values} onChange={(rows) => {
            const draft = stageValues(entry, rows);
            setEdit({ rows, savedValue: entry.value, draft });
            editor.stage(entry.key, draft);
            onEdit?.(rows);
        }} />
    );
}

function FieldErrors(props: Readonly<{ editor: HomeCertificateEditor; keys: readonly (string | undefined)[]; testID: string }>) {
    const { theme } = useUnistyles();
    const messages = props.keys.flatMap((key) => (key && props.editor.errors[key] ? [props.editor.errors[key]] : []));
    return (
        <>
            {messages.map((message) => (
                <NoticeLine key={message} testID={`${props.testID}.error`} iconName="warning-circle" iconColor={theme.colors.state.danger.foreground} title={message} wrap />
            ))}
        </>
    );
}

/** What the gateway must do before Happier trusts it, and what it sends (setup step 1; the top of Your gateway). */
function GatewayReadyPart(props: SectionProps) {
    const { editor, entries, testID } = props;
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const formatEntry = entries.forwardedFormat;
    const formats = React.useMemo(() => homeCertificateForwardedFormatOptions(formatEntry), [formatEntry]);
    const format = readHomeCertificateForwardedFormat(entries, editor.values);
    const headerTemplate = React.useMemo(() => homeCertificateHeaderTemplate(entries, format), [entries, format]);
    const steps = React.useMemo(() => [
        { key: 'verify', title: t('homeGovernance.certificate.gatewayStepVerify') },
        { key: 'strip', title: t('homeGovernance.certificate.gatewayStepStrip') },
        { key: 'only-gateway', title: t('homeGovernance.certificate.gatewayStepOnlyGateway') },
        { key: 'other-way-in', title: t('homeGovernance.certificate.gatewayStepOtherWayIn') },
    ], []);
    return (
        <>
            <SetupSteps steps={steps} plain testID={`${testID}.steps`} />
            <BodyGroup title={t('homeGovernance.certificate.gatewaySends')}>
                {formatEntry && formats.length > 1 ? (
                    <>
                        {/* The Home's own choices and lock; the same field in the setup and on the card. */}
                        <HappierRadioChoiceList<(typeof formats)[number]['id']>
                            theme={fieldTheme}
                            presentation="compact"
                            accessibilityLabel={t('homeGovernance.certificate.gatewaySends')}
                            testIDPrefix={`${testID}.format`}
                            disabled={!canWrite(editor, formatEntry)}
                            value={format}
                            onChange={(id) => editor.stage(formatEntry.key, formatEntry.value === id ? null : { kind: 'value', value: id })}
                            options={formats.map((option) => ({ id: option.id, title: option.title, description: option.description }))}
                        />
                        <FieldErrors editor={editor} keys={[formatEntry.key]} testID={`${testID}.format`} />
                    </>
                ) : (
                    <>
                        <Text style={styles.choiceTitle}>{homeCertificateForwardedFormatTitle(format)}</Text>
                        <Text style={styles.hint}>{homeCertificateForwardedFormatDescription(format)}</Text>
                    </>
                )}
                {headerTemplate ? (
                    <>
                        <Text style={styles.caption}>{t('homeGovernance.certificate.headersTemplate')}</Text>
                        <CodeBlockView code={headerTemplate} showHeaderRow={false} wrap selectable showCopyButton />
                    </>
                ) : null}
            </BodyGroup>
        </>
    );
}

/** Which gateway this Home trusts: its own addresses, then the optional issuers (setup step 2; the rest of Your gateway). */
function GatewayTrustPart(props: SectionProps) {
    const { editor, entries, testID } = props;
    const { theme } = useUnistyles();
    const values = editor.values;
    const issuers = draftedIssuers(entries, values);
    const proxies = draftedTrustedProxies(entries, values);
    const proxyList = proxies.kind === 'list' ? proxies.addresses : [];
    const trust = entries.trustForwardedHeaders;
    const trustFixedOff = trust?.fixed === true && trust.value !== true;
    const issuersEntry = entries.allowedIssuers;
    const proxiesEntry = entries.trustedProxies;
    return (
        <>
            {proxiesEntry ? (
                <BodyGroup title={t('homeGovernance.certificate.trustedProxies')} hint={t('homeGovernance.certificate.proxiesHint')}>
                    <DraftListField
                        testID={`${testID}.proxies`}
                        monospace
                        values={proxyList}
                        disabled={!canWrite(editor, proxiesEntry)}
                        editor={editor}
                        entry={proxiesEntry}
                        stageValues={stageTrustedProxies}
                        onEdit={(next) => {
                            // An emptied draft of a saved peer list is still an edit of that list.
                            if (trust?.source === 'default' && canWrite(editor, trust) && values[trust.key] === undefined
                                && proxies.kind !== 'list' && draftedTrustedProxies(entries, {}).kind !== 'list'
                                && next.some((address) => address.trim())) {
                                editor.stage(trust.key, stagedBoolean(trust, true));
                            }
                        }}
                        itemLabel={() => t('homeGovernance.certificate.proxyAddress')}
                        removeLabel={() => t('homeGovernance.certificate.removeAddress')}
                        addLabel={t('homeGovernance.certificate.addAddress')}
                    />
                    <FieldErrors editor={editor} keys={[proxiesEntry.key]} testID={`${testID}.proxies`} />
                    {proxies.kind === 'all' ? (
                        <NoticeLine testID={`${testID}.trusts-all`} iconName="warning" iconColor={theme.colors.state.warning.foreground} title={t('homeGovernance.certificate.trustsEveryAddressWarning')} wrap />
                    ) : null}
                    {proxyList.some((address) => LOOPBACK.has(address)) ? (
                        <NoticeLine testID={`${testID}.loopback`} iconName="warning" iconColor={theme.colors.state.warning.foreground} title={t('homeGovernance.certificate.loopbackWarning')} wrap />
                    ) : null}
                </BodyGroup>
            ) : null}
            {trust ? (
                <ItemGroup header="none">
                    <Item
                        title={t('homeGovernance.certificate.forwardedTrustChoice')}
                        titleLines={0}
                        subtitle={trustFixedOff
                            ? t('homeGovernance.certificate.forwardedFixedOff')
                            : t('homeGovernance.certificate.forwardedTrustNote')}
                        subtitleAccessory={trust.fixed && !trustFixedOff ? (
                            <Text style={styles.hint}>{t('homeGovernance.fixedByDeploymentLead')}</Text>
                        ) : undefined}
                        subtitleLines={0}
                        showChevron={false}
                        rightElement={(
                            <Switch
                                testID={`${testID}.forwarded-trust`}
                                value={draftedValue(trust, values) === true}
                                disabled={!canWrite(editor, trust)}
                                accessibilityLabel={t('homeGovernance.certificate.forwardedTrustChoice')}
                                onValueChange={(next) => editor.stage(trust.key, trust.source === 'default' && !next
                                    ? { kind: 'value', value: false }
                                    : stagedBoolean(trust, next))}
                            />
                        )}
                    />
                    <FieldErrors editor={editor} keys={[trust.key]} testID={`${testID}.forwarded-trust`} />
                </ItemGroup>
            ) : null}
            {issuersEntry ? (
                <BodyGroup title={t('homeGovernance.certificate.onlyTheseIssuers')} hint={t('homeGovernance.certificate.issuersHint')}>
                    <DraftListField
                        testID={`${testID}.issuers`}
                        values={issuers}
                        disabled={!canWrite(editor, issuersEntry)}
                        editor={editor}
                        entry={issuersEntry}
                        stageValues={stageIssuers}
                        itemLabel={() => t('homeGovernance.certificate.issuer')}
                        removeLabel={() => t('homeGovernance.certificate.removeIssuer')}
                        addLabel={t('homeGovernance.certificate.addIssuer')}
                    />
                    <FieldErrors editor={editor} keys={[issuersEntry.key]} testID={`${testID}.issuers`} />
                </BodyGroup>
            ) : null}
        </>
    );
}

function GatewaySection(props: SectionProps) {
    const { editor, testID } = props;
    const reach = useHomeCertificateReach();
    return (
        <>
            <GatewayReadyPart {...props} />
            <GatewayTrustPart {...props} />
            {reach?.reach && !reach.failure ? (
                <View style={styles.group}>
                    <ItemGroup header="none">
                        <HomeIrohModeRow
                            testID={`${testID}.iroh`}
                            context={props.context}
                            reach={reach.reach}
                            adoptReach={reach.adoptReach}
                            reload={reach.reload}
                            title={t('homeGovernance.reach.directConnectionsRow')}
                            blockedReason={editor.dirty ? t('homeGovernance.certificate.irohSaveFirst') : null}
                        />
                    </ItemGroup>
                    <Text style={styles.hint}>{t('homeGovernance.certificate.irohApplies')}</Text>
                    <HomeCertificateLink testID={`${testID}.reach`} label={t('homeGovernance.reach.title')} href={homeAdministrationReachPath(props.serverId)} guardDraft />
                </View>
            ) : reach?.failure ? (
                <View style={styles.group}>
                    <ItemGroup header="none">
                        <ItemLoadStateRows
                            // Same test id as the row it stands in for: Retry is `<id>-retry`.
                            testID={`${testID}.iroh`}
                            state={{
                                kind: 'failed',
                                reason: homeGovernanceFailureNotice(reach.failure, { effect: 'read' }).body,
                                ...(reach.failure.retryable ? { onRetry: reach.reload } : {}),
                                homeServerIds: [props.context.scope.serverId],
                            }}
                        />
                    </ItemGroup>
                </View>
            ) : null}
        </>
    );
}

function RecogniseSection(props: SectionProps) {
    const { editor, entries, projection, testID } = props;
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const entry = entries.identitySource;
    const format = readHomeCertificateForwardedFormat(entries, editor.values);
    const options = React.useMemo(() => homeCertificateIdentityOptions(entry, format), [entry, format]);
    const chosen = readHomeCertificateIdentitySource(entries, editor.values);
    const formatWarning = homeCertificateIdentityFormatWarning(entries, editor.values);
    const domainsEntry = entries.allowedEmailDomains;
    const domains = draftedEmailDomains(entries, editor.values);
    if (!entry) return null;
    const writable = canWrite(editor, entry);
    // Only new people wait for the record, so it is asked for only while a certificate can bring them in.
    const asksToConfirm = editor.editable && !editor.dirty && !formatWarning && editor.method.on
        && needsHomeCertificateConfirmation(entries)
        && readHomeCertificateNewAccounts(entries, editor.values, projection) === 'create';
    const confirmChoice = () => {
        // The draft's Save bar replaces this button, so note where focus returns first.
        const focusReturnRef = typeof document === 'undefined' ? undefined : readDocumentFocusReturnRef(document);
        editor.replaceValues(stageUnrecordedCertificateChoices(entries, editor.values));
        void editor.save(focusReturnRef);
    };
    const domainDetail = (
        <View style={styles.optionDetail}>
            {chosen === 'san_email' ? (
                <NoticeLine testID={`${testID}.email-warning`} iconName="warning" iconColor={theme.colors.state.warning.foreground} title={t('homeGovernance.certificate.identityEmailWarning')} wrap />
            ) : null}
            {domainsEntry ? (
                <BodyGroup title={t('homeGovernance.certificate.allowedDomains')} hint={t('homeGovernance.certificate.allowedDomainsHint')}>
                    <DraftListField
                        testID={`${testID}.domains`}
                        values={domains}
                        disabled={!canWrite(editor, domainsEntry)}
                        editor={editor}
                        entry={domainsEntry}
                        stageValues={stageEmailDomains}
                        itemLabel={() => t('homeGovernance.certificate.domain')}
                        removeLabel={() => t('homeGovernance.certificate.removeDomain')}
                        addLabel={t('homeGovernance.certificate.addDomain')}
                    />
                    <FieldErrors editor={editor} keys={[domainsEntry.key]} testID={`${testID}.domains`} />
                </BodyGroup>
            ) : null}
        </View>
    );
    return (
        <>
            <HappierRadioChoiceList<HomeCertificateIdentitySource>
                theme={fieldTheme}
                presentation="compact"
                accessibilityLabel={t('homeGovernance.certificate.recogniseTitle')}
                testIDPrefix={`${testID}.source`}
                disabled={!writable}
                value={formatWarning ? null : chosen}
                onChange={(id) => editor.stage(entry.key, entry.value === id ? null : { kind: 'value', value: id })}
                options={options.map((option) => ({
                    id: option.id,
                    title: option.title,
                    description: option.description,
                    ...(option.id === chosen && (chosen === 'san_email' || chosen === 'san_upn') ? { detail: domainDetail } : {}),
                }))}
            />
            {formatWarning ? (
                <NoticeLine testID={`${testID}.source.incompatible-format`} iconName="warning" iconColor={theme.colors.state.warning.foreground} title={formatWarning} wrap />
            ) : null}
            <FieldErrors editor={editor} keys={[entry.key]} testID={`${testID}.source`} />
            {asksToConfirm ? (
                <SectionButtonRow
                    trailing={<RoundButton testID={`${testID}.confirm`} size="small" display="secondary" title={t('common.confirm')} disabled={editor.writing} onPress={confirmChoice} />}
                >
                    <Text style={[styles.hint, styles.confirmText]}>{t('homeGovernance.certificate.confirmRecognise')}</Text>
                </SectionButtonRow>
            ) : null}
        </>
    );
}

function OpeningSection(props: SectionProps) {
    const { editor, entries, projection, serverId, testID } = props;
    const automatic = readHomeCertificateAutomatic(entries, editor.values);
    const saved = readSavedHomeAutomatic(entries);
    const preferredMethodId = saved.certificate ? CERTIFICATE_METHOD_ID : saved.otherProviderId;
    const { automaticMethodId } = useExactSavedHomeAuthenticationCatalog(getServerProfileById(serverId), {
        settings: editor.settingsRevision,
        policy: projection.policy.revision,
    });
    const effectiveLine = automaticMethodId !== undefined && automaticMethodId !== preferredMethodId && !saved.automaticWhenOnlyChoice
        ? t('homeGovernance.certificate.openingEffective', {
            value: automaticMethodId === null
                ? t('homeGovernance.certificate.showAllWays')
                : homeSignInMethodName(projection, automaticMethodId),
        })
        : null;
    const writable = editor.editable && !editor.writing
        && stageHomeCertificateAutomatic(entries, editor.values, !automatic.certificate) !== editor.values;
    const other = automatic.otherProviderId ? homeSignInMethodName(projection, automatic.otherProviderId) : null;
    const body = automatic.certificate
        ? t('homeGovernance.certificate.openingOnBody')
        : other
            ? t('homeGovernance.certificate.openingOtherBody', { provider: other })
            : automatic.automaticWhenOnlyChoice
                ? t('homeGovernance.certificate.openingImplicitBody')
                : t('homeGovernance.certificate.openingOffBody');
    const subtitle = effectiveLine && !automatic.certificate
        ? `${body}\n${effectiveLine}`
        : effectiveLine ?? body;
    return (
        <Item
            testID={`${testID}.automatic`}
            title={t('homeGovernance.certificate.signInAutomatically')}
            subtitle={subtitle}
            subtitleLines={0}
            rightElement={(
                <Switch
                    testID={`${testID}.automatic-switch`}
                    value={automatic.certificate}
                    disabled={!writable}
                    accessibilityLabel={t('homeGovernance.certificate.signInAutomatically')}
                    onValueChange={(on) => editor.replaceValues(stageHomeCertificateAutomatic(entries, editor.store.getState().values, on))}
                />
            )}
            showDivider={false}
        />
    );
}

function NewAccountsSection(props: SectionProps) {
    const { editor, entries, projection, serverId, testID } = props;
    const entry = entries.autoProvision;
    const admission = readHomeAdmission(projection);
    const kind = readHomeCertificateNewAccounts(entries, editor.values, projection);
    const subtitle = kind === 'nobody'
        ? t('homeGovernance.certificate.createAccountNobody')
        : kind === 'only_connected'
            ? t('homeGovernance.certificate.createAccountOff')
            : admission === 'invitation_only'
                ? t('homeGovernance.certificate.createAccountInvited')
                : t('homeGovernance.certificate.createAccountForAnyone');
    return (
        <>
            {entry ? (
                <Item
                    testID={`${testID}.create`}
                    title={t('homeGovernance.certificate.createAccount')}
                    subtitle={subtitle}
                    subtitleLines={0}
                    rightElement={(
                        <Switch
                            testID={`${testID}.create-switch`}
                            value={kind === 'create'}
                            disabled={!canWrite(editor, entry) || kind === 'nobody'}
                            accessibilityLabel={t('homeGovernance.certificate.createAccount')}
                            onValueChange={(on) => editor.stage(entry.key, stagedBoolean(entry, on))}
                        />
                    )}
                    showDivider={false}
                />
            ) : null}
            {admission ? (
                <Text style={styles.hint}>
                    {`${t('homeGovernance.certificate.whoCanJoin', { who: homeAdmissionModeLabel(admission) })} `}
                    <HomeCertificateLink testID={`${testID}.policies`} label={t('homeGovernance.certificate.changeInPolicies')} href={buildSettingHref(homeAdministrationPoliciesPath(serverId), HOME_AUTHENTICATION_SETTINGS.settings.admission)} />
                </Text>
            ) : null}
        </>
    );
}

function AccountTypeSection(props: SectionProps) {
    const { projection, serverId, testID } = props;
    const { permitted, recommended } = readHomeAccountTypes(projection);
    const body = (type: 'e2ee' | 'plain') => (
        <Text style={styles.bodyText}>
            {type === 'e2ee' ? t('homeGovernance.certificate.accountE2eeBody') : t('homeGovernance.certificate.accountPlainBody')}
        </Text>
    );
    return (
        <>
            {permitted.length > 1 ? (
                <>
                    <Text style={styles.bodyText}>
                        {t('homeGovernance.certificate.accountBothBody')}
                        {recommended ? ` ${t('homeGovernance.certificate.accountRecommended', { type: homeAccountTypeName(recommended) })}` : null}
                    </Text>
                    <BodyGroup title={homeAccountTypeName('e2ee')}>{body('e2ee')}</BodyGroup>
                    <BodyGroup title={homeAccountTypeName('plain')}>{body('plain')}</BodyGroup>
                </>
            ) : body(permitted[0] ?? 'e2ee')}
            <Text style={styles.hint}>
                {`${t('homeGovernance.certificate.accountTypeApplies')} `}
                <HomeCertificateLink testID={`${testID}.policies`} label={t('homeGovernance.certificate.seePolicies')} href={buildSettingHref(homeAdministrationPoliciesPath(serverId), HOME_AUTHENTICATION_SETTINGS.settings.permittedAccountModes)} />
            </Text>
        </>
    );
}

/** The first setup's own steps: Your gateway in two (ready, then trust), then two settings as the card has them. */
export type HomeCertificateSetupStep = 'ready' | 'trust' | 'recognise' | 'opening';

/** One first-setup step's content, the same parts and draft as the saved card's settings. */
export const HomeCertificateSetupBody = React.memo(function HomeCertificateSetupBody(props: SectionProps & Readonly<{ step: HomeCertificateSetupStep }>) {
    const { step, ...rest } = props;
    return (
        <View style={styles.body} testID={rest.testID}>
            {step === 'ready' ? <GatewayReadyPart {...rest} />
                : step === 'trust' ? <GatewayTrustPart {...rest} />
                    : step === 'recognise' ? <RecogniseSection {...rest} />
                        : <OpeningSection {...rest} />}
        </View>
    );
});

/** What one Certificate setting holds open: the same content as a wide row's body and a phone's setting page. */
export const HomeCertificateSectionBody = React.memo(function HomeCertificateSectionBody(props: SectionProps & Readonly<{ section: HomeCertificateSectionId }>) {
    const { section, ...rest } = props;
    return (
        <View style={styles.body} testID={rest.testID}>
            {section === 'gateway' ? <GatewaySection {...rest} />
                : section === 'recognise' ? <RecogniseSection {...rest} />
                    : section === 'opening' ? <OpeningSection {...rest} />
                        : section === 'newAccounts' ? <NewAccountsSection {...rest} />
                            : <AccountTypeSection {...rest} />}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    body: {
        gap: theme.space.s16,
    },
    bodyText: {
        ...Typography.default('regular'),
        ...ITEM_SUBTITLE_TEXT_METRICS.comfortable,
        color: theme.colors.text.primary,
    },
    group: {
        gap: theme.space.s8,
    },
    groupTitle: {
        ...Typography.default('semiBold'),
        ...ITEM_TITLE_TEXT_METRICS.cozy,
        color: theme.colors.text.primary,
    },
    choiceTitle: {
        ...Typography.default('regular'),
        ...ITEM_TITLE_TEXT_METRICS.cozy,
        color: theme.colors.text.primary,
    },
    caption: {
        ...Typography.default('regular'),
        ...ITEM_SUBTITLE_TEXT_METRICS.comfortable,
        color: theme.colors.text.tertiary,
    },
    hint: {
        ...Typography.default('regular'),
        ...ITEM_SUBTITLE_TEXT_METRICS.comfortable,
        color: theme.colors.text.secondary,
    },
    confirmText: {
        flexShrink: 1,
    },
    optionDetail: {
        gap: theme.space.s12,
    },
    link: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
    },
}));

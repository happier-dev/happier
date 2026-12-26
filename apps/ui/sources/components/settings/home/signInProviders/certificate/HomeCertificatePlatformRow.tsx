import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HappierFocusable } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ITEM_SUBTITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { NoticeLine } from '@/components/ui/lists/NoticeLine';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { HomeSettingsRead } from '@/hooks/home/useHomeSettings';
import { buildSettingHref } from '@/components/settings/catalog/settingDeclarations';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useWorkflowCardModal } from '@/components/workflows/run/useWorkflowCardModal';

import type { HomeAdministrationContext } from '../../governance/homeAdministrationContext';
import { homeAdministrationCertificateSectionPath, homeAdministrationPoliciesPath } from '../../governance/homeAdministrationRoutes';
import { HOME_AUTHENTICATION_SETTINGS } from '../../governance/homeAuthenticationSettings';
import { useHomeSettingsDraft } from '../../governance/HomeSettingsDraftBoundary';
import { HOME_CERTIFICATE_SECTION_ANCHORS, homeSignInPlatformMark } from '../homeSignInPlatforms';
import { homeCertificateDraftActions, useHomeCertificateDraft } from './homeCertificateDraft';
import {
    homeCertificateSectionDescription,
    homeCertificateSectionTitle,
    homeCertificateSectionValue,
    homeCertificateStateLine,
} from './homeCertificatePresentation';
import { HOME_CERTIFICATE_SECTIONS, homeCertificateSetupKey, type HomeCertificateSectionId, type HomeCertificateState } from './homeCertificateSettings';
import { HomeCertificateLink, HomeCertificateSectionBody } from './HomeCertificateSections';
import { HomeCertificateTest } from './HomeCertificateTest';
import { HOME_CERTIFICATE_SETUP_CHROME, HomeCertificateSetupSheet, homeCertificateSetupDismissGuard } from './HomeCertificateSetupSheet';
import { useHomeCertificateEditor, type HomeCertificateEditor } from './useHomeCertificateEditor';

const SECTION_ICON: Readonly<Record<HomeCertificateSectionId, IconName>> = {
    gateway: 'shield-check',
    recognise: 'user-circle',
    opening: 'sign-in',
    newAccounts: 'user-plus',
    accountType: 'lock',
};

const TESTID = 'home-sign-in-platform:certificate';

function StateLeading(props: Readonly<{ state: HomeCertificateState }>) {
    const { theme } = useUnistyles();
    switch (props.state.kind) {
        case 'restart_needed':
            return <StatusPill variant="warning" label={t('homeSettings.row.pending')} />;
        case 'needs_address':
        case 'trusts_every_address':
            return <StatusDot color={theme.colors.state.warning.foreground} />;
        case 'locked':
            return <Icon name="lock" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
        case 'on':
            return <StatusDot color={theme.colors.state.success.foreground} />;
        default:
            return null;
    }
}

/** Cancel and Save under the card (or a phone's setting page): nothing applies until Save. */
export const HomeCertificateSaveBar = React.memo(function HomeCertificateSaveBar(props: Readonly<{ editor: HomeCertificateEditor; testID: string }>) {
    const { editor } = props;
    const { theme } = useUnistyles();
    const saveControl = React.useRef<HappierFocusable | null>(null);
    const attachSaveControl = React.useCallback((target: HappierFocusable | null) => { saveControl.current = target; }, []);
    return (
        <>
            {editor.failure ? (
                <NoticeLine testID={`${props.testID}.failure`} iconName="warning-circle" iconColor={theme.colors.state.danger.foreground} title={editor.failure} wrap />
            ) : null}
            {editor.dirty ? (
                <SectionButtonRow
                    trailing={(
                        <>
                            <RoundButton
                                testID={`${props.testID}.cancel`}
                                size="small"
                                display="inverted"
                                title={t('common.cancel')}
                                disabled={editor.writing}
                                onPress={editor.cancel}
                            />
                            <RoundButton
                                testID={`${props.testID}.save`}
                                size="small"
                                title={t('common.save')}
                                loading={editor.writing}
                                disabled={!editor.editable || editor.writing}
                                controlRef={attachSaveControl}
                                onPress={() => { void editor.save(saveControl); }}
                            />
                        </>
                    )}
                >
                    <Text style={styles.footnote}>{t('homeGovernance.certificate.notSavedFooter')}</Text>
                </SectionButtonRow>
            ) : null}
        </>
    );
});

/**
 * Certificate on Sign-in platforms (Plan 2 U1, lab `certificate-final-1220` hc1–hc5): closed, its mark, name and one
 * state line; open, what it is for and its five settings in one inner card. A wide window opens a setting in place, one
 * at a time; a phone opens it as its own page with Back keeping the draft. One Cancel and Save under the card.
 */
export const HomeCertificatePlatformRow = React.memo(function HomeCertificatePlatformRow(props: Readonly<{
    context: HomeAdministrationContext;
    home: HomeSettingsRead;
    showDivider?: boolean;
}>) {
    const { context, home } = props;
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    const editor = useHomeCertificateEditor(context, home);
    const open = useHomeCertificateDraft(editor.store, (state) => state.open);
    const [expanded, setExpanded] = React.useState(false);
    const [lastTestFailure, setLastTestFailure] = React.useState<Readonly<{ title: string; setup: string }> | null>(null);
    const recordTestFailure = React.useCallback((title: string | null, setup: string) => {
        setLastTestFailure(title === null ? null : { title, setup });
    }, []);
    useHomeSettingsDraft(editor.editable && editor.dirty, editor.cancel);
    // First setup opens as a flow sheet over this page; it binds the same draft and Save as the card.
    const [setupOpen, setSetupOpen] = React.useState(false);
    const editorRef = React.useRef(editor);
    editorRef.current = editor;
    const setupProps = React.useMemo(() => ({ context, home }), [context, home]);
    useWorkflowCardModal({
        open: setupOpen,
        component: HomeCertificateSetupSheet,
        props: setupProps,
        title: '',
        testID: HOME_CERTIFICATE_SETUP_CHROME.testID,
        chrome: HOME_CERTIFICATE_SETUP_CHROME,
        webPlacement: 'top',
        onRequestClose: () => setSetupOpen(false),
        onDismissRequest: () => homeCertificateSetupDismissGuard(editorRef.current),
    });
    // A Test answer's link opens the setting it points to: in place on a wide window, as its own page on a phone.
    const openSection = React.useCallback((section: HomeCertificateSectionId) => {
        if (phone) router.push(homeAdministrationCertificateSectionPath(context.scope.serverId, section) as never);
        else if (open !== section) homeCertificateDraftActions.toggleOpen(editor.store, section);
    }, [context.scope.serverId, editor.store, open, phone, router]);
    const { entries, state } = editor;
    const testSetup = React.useMemo(() => (entries ? homeCertificateSetupKey(entries) : null), [entries]);
    const currentTestFailure = lastTestFailure?.setup === testSetup ? lastTestFailure : null;
    if (lastTestFailure && !currentTestFailure) setLastTestFailure(null);
    if (!entries || !state) return null;
    const notSetUp = state.kind === 'not_set_up';
    const serverId = context.scope.serverId;
    const owner = context.projection.capabilities.manageHomeSettings;
    const policiesHref = buildSettingHref(homeAdministrationPoliciesPath(serverId), HOME_AUTHENTICATION_SETTINGS.settings.enabledMethodIds);
    const lead = state.kind === 'locked'
        ? t('homeGovernance.certificate.deploymentSetsIt')
        : null;
    const note = state.kind === 'locked'
        ? t('homeGovernance.certificate.deploymentNote')
        : owner ? null : t('homeGovernance.certificate.adminNote');

    return (
        <ExpandableItem
            testID={TESTID}
            expanded={expanded}
            onExpandedChange={(next) => {
                setExpanded(next);
                // A closed card shows no setting: its open row (and Your gateway's reachability read) closes with it.
                if (!next && open !== null) homeCertificateDraftActions.toggleOpen(editor.store, open);
            }}
            showDivider={props.showDivider}
            header={(headerState) => (
                <Item
                    testID={`${TESTID}.header`}
                    {...headerState.headerProps}
                    icon={homeSignInPlatformMark('certificate')}
                    title={t('homeGovernance.certificate.title')}
                    subtitle={currentTestFailure
                        ? `${homeCertificateStateLine(state)}\n${t('homeGovernance.certificate.stateLastTestFailed', { reason: currentTestFailure.title })}`
                        : homeCertificateStateLine(state)}
                    subtitleLeading={state.kind === 'not_set_up' || state.kind === 'off' ? undefined : <StateLeading state={state} />}
                    subtitleLines={0}
                />
            )}
        >
            {expanded ? (
                <>
                    {/* What it is for, the settings card, Test and Save all stand on the title's text edge. */}
                    <SectionContentRow inset="text">
                        <Text style={styles.purpose}>
                            {`${t('homeGovernance.certificate.purpose')} `}
                            {lead ?? (
                                <HomeCertificateLink
                                    testID={`${TESTID}.policies`}
                                    label={owner ? t('homeGovernance.certificate.turnOnOffInPolicies') : t('homeGovernance.certificate.ownerTurnsOnOffInPolicies')}
                                    href={policiesHref}
                                />
                            )}
                        </Text>
                        {note ? <Text style={[styles.purpose, styles.note]}>{note}</Text> : null}
                        {notSetUp && !editor.editable ? (
                            <Text style={[styles.purpose, styles.note]}>
                                {owner ? t('homeGovernance.certificate.notSetUpBody') : t('homeGovernance.certificate.notSetUpReadOnly')}
                            </Text>
                        ) : null}
                    </SectionContentRow>
                    {notSetUp && editor.editable ? (
                        <SectionContentRow showDivider={false} inset="text">
                            <SectionButtonRow
                                trailing={(
                                    <RoundButton
                                        testID={`${TESTID}.set-up`}
                                        size="small"
                                        title={t('homeGovernance.certificate.setUp')}
                                        onPress={() => setSetupOpen(true)}
                                    />
                                )}
                            >
                                <Text style={styles.footnote}>{t('homeGovernance.certificate.notSetUpBody')}</Text>
                            </SectionButtonRow>
                        </SectionContentRow>
                    ) : null}
                    {notSetUp ? null : (
                        <>
                            <View style={styles.inner}>
                                <ItemGroup header="none" accessibilityLabel={t('homeGovernance.certificate.title')}>
                                    {HOME_CERTIFICATE_SECTIONS.map((section, index) => {
                                        const sectionDirty = editor.dirtySections.has(section);
                                        const value = homeCertificateSectionValue(section, { entries, draft: editor.values, projection: context.projection, dirty: sectionDirty });
                                        const testID = `${TESTID}.section:${section}`;
                                        const last = index === HOME_CERTIFICATE_SECTIONS.length - 1;
                                        if (phone) {
                                            return (
                                                <SettingAnchor key={section} setting={HOME_CERTIFICATE_SECTION_ANCHORS[section]} showDivider={!last}>
                                                    <Item
                                                        testID={testID}
                                                        icon={<Icon name={SECTION_ICON[section]} />}
                                                        title={homeCertificateSectionTitle(section)}
                                                        subtitle={value}
                                                        onPress={() => router.push(homeAdministrationCertificateSectionPath(serverId, section) as never)}
                                                    />
                                                </SettingAnchor>
                                            );
                                        }
                                        const isOpen = open === section;
                                        return (
                                            // A search or link for this setting opens it here, inside the opened card.
                                            <SettingAnchor key={section} setting={HOME_CERTIFICATE_SECTION_ANCHORS[section]} showDivider={!last}>
                                                <ExpandableItem
                                                    testID={testID}
                                                    expanded={isOpen}
                                                    onExpandedChange={() => homeCertificateDraftActions.toggleOpen(editor.store, section)}
                                                    header={(headerState) => (
                                                        <Item
                                                            testID={`${testID}.header`}
                                                            {...headerState.headerProps}
                                                            icon={<Icon name={SECTION_ICON[section]} />}
                                                            title={homeCertificateSectionTitle(section)}
                                                            subtitle={isOpen ? homeCertificateSectionDescription(section) : value}
                                                        />
                                                    )}
                                                >
                                                    {isOpen ? (
                                                        <SectionContentRow showDivider={false}>
                                                            <HomeCertificateSectionBody
                                                                section={section}
                                                                context={context}
                                                                serverId={serverId}
                                                                editor={editor}
                                                                entries={entries}
                                                                projection={context.projection}
                                                                testID={`${testID}.body`}
                                                            />
                                                        </SectionContentRow>
                                                    ) : null}
                                                </ExpandableItem>
                                            </SettingAnchor>
                                        );
                                    })}
                                </ItemGroup>
                            </View>
                            {owner && !editor.dirty ? (
                                // Test my certificate (HC6): a read of the saved setup, unavailable while a change is unsaved.
                                <HomeCertificateTest
                                    context={context}
                                    entries={entries}
                                    restartPending={state.kind === 'restart_needed'}
                                    onOpenSection={openSection}
                                    onLastFailure={recordTestFailure}
                                    testID={TESTID}
                                />
                            ) : null}
                            <SectionContentRow showDivider={false} inset="text">
                                <HomeCertificateSaveBar editor={editor} testID={TESTID} />
                            </SectionContentRow>
                        </>
                    )}
                </>
            ) : null}
        </ExpandableItem>
    );
});

const styles = StyleSheet.create((theme) => ({
    purpose: {
        ...Typography.default('regular'),
        ...ITEM_SUBTITLE_TEXT_METRICS.comfortable,
        color: theme.colors.text.secondary,
    },
    note: {
        marginTop: theme.space.s8,
    },
    // The settings' glyphs start on the row's text edge and their chevrons end on its chevron's: the rows bring their own padding.
    inner: {
        marginLeft: PAGE_LIST_METRICS.rowLeadingColumnPx + PAGE_LIST_METRICS.rowLeadingGapPx,
    },
    footnote: {
        flexShrink: 1,
        ...Typography.default('regular'),
        ...ITEM_SUBTITLE_TEXT_METRICS.comfortable,
        color: theme.colors.text.secondary,
    },
}));

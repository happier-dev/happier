import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HappierFocusable } from '@happier-dev/plugin-ui/presentation';
import { isDedicatedCertificateGatewayList } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { NoticeLine } from '@/components/ui/lists/NoticeLine';
import { Text } from '@/components/ui/text/Text';
import type { HomeSettingsRead } from '@/hooks/home/useHomeSettings';
import { Modal } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { ModalCardFooterActions, type ModalCardFlowBack } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalChromeCardConfig, CustomModalInjectedProps } from '@/modal/types';
import { buildSettingHref } from '@/components/settings/catalog/settingDeclarations';
import { t } from '@/text';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';

import type { HomeAdministrationContext } from '../../governance/homeAdministrationContext';
import { homeAdministrationCertificateSectionPath, homeAdministrationPoliciesPath } from '../../governance/homeAdministrationRoutes';
import { HOME_AUTHENTICATION_SETTINGS } from '../../governance/homeAuthenticationSettings';
import { SignInProvidersRestartBanner } from '../SignInProvidersRestartBanner';
import { homeCertificateForwardedFormatTitle, homeCertificateIdentityFormatWarning, homeCertificateSectionValue, readHomeCertificateForwardedFormat } from './homeCertificatePresentation';
import { draftedIssuers, draftedTrustedProxies, draftedValue, stageUnrecordedCertificateChoices, type HomeCertificateEntries, type HomeCertificateSectionId } from './homeCertificateSettings';
import { HomeCertificateSetupBody, type HomeCertificateSetupStep } from './HomeCertificateSections';
import { HomeCertificateTest } from './HomeCertificateTest';
import { useHomeCertificateEditor, type HomeCertificateEditor } from './useHomeCertificateEditor';

type SheetStep = HomeCertificateSetupStep | 'saved';
const STEPS: readonly SheetStep[] = ['ready', 'trust', 'recognise', 'opening', 'saved'];
const TESTID = 'home-certificate-setup';

function FlowBody(props: Readonly<{ children?: React.ReactNode }>) {
    const gutter = useFlowSheetGutterPx();
    return <View style={[styles.body, { paddingHorizontal: gutter }]}>{props.children}</View>;
}

/** The step's question and what it settles (lab `certificate-final-1220` su s1–s5). */
function heading(step: SheetStep, restart: boolean): Readonly<{ title: string; subtitle: string }> {
    switch (step) {
        case 'ready': return { title: t('homeGovernance.certificate.setupReadyTitle'), subtitle: t('homeGovernance.certificate.setupReadySubtitle') };
        case 'trust': return { title: t('homeGovernance.certificate.setupTrustTitle'), subtitle: t('homeGovernance.certificate.setupTrustSubtitle') };
        case 'recognise': return { title: t('homeGovernance.certificate.setupRecogniseTitle'), subtitle: t('homeGovernance.certificate.recogniseDescription') };
        case 'opening': return { title: t('homeGovernance.certificate.setupOpeningTitle'), subtitle: t('homeGovernance.certificate.openingDescription') };
        case 'saved': return restart
            ? { title: t('homeGovernance.certificate.setupRestartTitle'), subtitle: t('homeGovernance.certificate.setupRestartSubtitle') }
            : { title: t('homeGovernance.certificate.setupSavedTitle'), subtitle: t('homeGovernance.certificate.setupSavedSubtitle') };
    }
}

/**
 * What still stops the gateway step: the gateway's own addresses (an empty list, a range or "every address" is not a gateway),
 * then forwarded certificates turned on, which a deployment that fixes them off never allows. Null when it can go on.
 */
function gatewayBlocker(entries: HomeCertificateEntries, values: HomeCertificateEditor['values']): string | null {
    const trust = entries.trustForwardedHeaders;
    if (trust?.fixed === true && trust.value !== true) return t('homeGovernance.certificate.setupTrustFixedOff');
    const proxies = draftedTrustedProxies(entries, values);
    if (proxies.kind !== 'list') return t('homeGovernance.certificate.setupTrustNeedsAddress');
    if (!isDedicatedCertificateGatewayList(proxies)) return t('homeGovernance.certificate.setupTrustNeedsSingleAddress');
    if (trust && draftedValue(trust, values) !== true) return t('homeGovernance.certificate.setupTrustNeedsForwarded', { choice: t('homeGovernance.certificate.forwardedTrustChoice') });
    return null;
}

/** What was saved, one fact per line, as step 5 reads it back. */
function SavedSummary(props: Readonly<{ editor: HomeCertificateEditor; entries: HomeCertificateEntries; context: HomeAdministrationContext }>) {
    const { editor, entries, context } = props;
    const proxies = draftedTrustedProxies(entries, editor.values);
    const issuers = draftedIssuers(entries, editor.values);
    const trust = entries.trustForwardedHeaders?.value;
    const facts = [
        { key: 'sends', label: t('homeGovernance.certificate.setupSummaryGatewaySends'), value: homeCertificateForwardedFormatTitle(readHomeCertificateForwardedFormat(entries, editor.values)) },
        { key: 'proxies', label: t('homeGovernance.certificate.trustedProxies'), value: proxies.kind === 'list' ? proxies.addresses.join(', ') : t('homeGovernance.certificate.needsSetup') },
        ...(typeof trust === 'boolean' ? [{
            key: 'forwarded-trust',
            label: t('homeGovernance.certificate.forwardedTrustChoice'),
            value: trust ? t('common.on') : t('common.off'),
        }] : []),
        { key: 'issuers', label: t('homeGovernance.certificate.onlyTheseIssuers'), value: issuers.length > 0 ? issuers.join(', ') : t('homeGovernance.certificate.anyIssuer') },
        { key: 'recognise', label: t('homeGovernance.certificate.recogniseTitle'), value: homeCertificateSectionValue('recognise', { entries, draft: editor.values, projection: context.projection, dirty: false }) },
        { key: 'opening', label: t('homeGovernance.certificate.openingTitle'), value: homeCertificateSectionValue('opening', { entries, draft: editor.values, projection: context.projection, dirty: false }) },
    ];
    return (
        <View style={styles.facts} testID={`${TESTID}.summary`}>
            {facts.map((fact) => (
                <View key={fact.key} style={styles.fact} accessible accessibilityLabel={`${fact.label}: ${fact.value}`}>
                    <Text variant="body" style={styles.factLabel}>{fact.label}</Text>
                    <Text variant="body" style={styles.factValue} testID={`${TESTID}.summary.${fact.key}`}>{fact.value}</Text>
                </View>
            ))}
        </View>
    );
}

/**
 * Certificate first setup (Plan 2 U1 "First setup", lab su): a flow sheet over Sign-in providers. Steps 1–4 stage into
 * the Home's one certificate draft and change nothing; "Save and continue" writes it once through the card's own Save;
 * step 5 reads back what was saved ("Saved. Restart to apply" while the proxy list waits for a restart). Whether closing
 * asks first is the opener's dismissal guard over the same draft (`homeCertificateSetupDismissGuard`).
 */
export function HomeCertificateSetupSheet(props: CustomModalInjectedProps & Readonly<{
    context: HomeAdministrationContext;
    home: HomeSettingsRead;
}>) {
    const { context, home, onClose } = props;
    const setChrome = props.setChrome;
    const { theme } = useUnistyles();
    const router = useRouter();
    const editor = useHomeCertificateEditor(context, home);
    const [step, setStep] = React.useState<SheetStep>('ready');
    const entries = editor.entries;
    const index = STEPS.indexOf(step);
    const restart = editor.restartPending;
    const { title, subtitle } = heading(step, restart);

    const { replaceValues, save, store, writing, editable } = editor;
    const saveControl = React.useRef<HappierFocusable | null>(null);
    const saveAndContinue = React.useCallback(async () => {
        // The setup asked how to recognise people, so its answer is recorded, the untouched default too.
        if (entries) replaceValues(stageUnrecordedCertificateChoices(entries, store.getState().values));
        if (await save(saveControl)) setStep('saved');
    }, [entries, replaceValues, save, store]);
    const openPolicies = React.useCallback(() => {
        onClose();
        router.push(buildSettingHref(homeAdministrationPoliciesPath(context.scope.serverId), HOME_AUTHENTICATION_SETTINGS.settings.enabledMethodIds) as never);
    }, [context.scope.serverId, onClose, router]);

    // A Test answer's link leaves the setup for the setting it points to.
    const openSection = React.useCallback((section: HomeCertificateSectionId) => {
        onClose();
        router.push(homeAdministrationCertificateSectionPath(context.scope.serverId, section) as never);
    }, [context.scope.serverId, onClose, router]);

    const back = React.useMemo((): ModalCardFlowBack | undefined => {
        if (index <= 0 || step === 'saved') return undefined;
        return { onPress: () => setStep(STEPS[index - 1]!), testID: `${TESTID}.back`, disabled: writing };
    }, [index, step, writing]);

    const blocker = !entries ? null
        : step === 'trust' ? gatewayBlocker(entries, editor.values)
        : step === 'recognise' ? homeCertificateIdentityFormatWarning(entries, editor.values)
        : null;
    const canContinue = entries !== null && blocker === null;
    const footer = React.useMemo(() => step === 'saved' ? (
        <ModalCardFooterActions
            lead={(
                <Text variant="meta" accessibilityRole="link" style={styles.link} onPress={openPolicies} testID={`${TESTID}.policies`}>
                    {t('homeGovernance.certificate.setupTurnOnInPolicies')}
                </Text>
            )}
        >
            <RoundButton testID={`${TESTID}.finish`} title={t('homeGovernance.certificate.setupFinish')} onPress={onClose} />
        </ModalCardFooterActions>
    ) : (
        <ModalCardFooterActions
            cancel={index === 0 ? { onPress: onClose, testID: `${TESTID}.cancel` } : undefined}
            note={step === 'opening'
                ? t('homeGovernance.certificate.setupNothingUntilSave')
                : blocker}
            noteTestID={`${TESTID}.note`}
        >
            {step === 'opening' ? (
                <RoundButton
                    testID={`${TESTID}.save`}
                    title={t('homeGovernance.certificate.setupSaveAndContinue')}
                    loading={writing}
                    disabled={!editable || writing}
                    controlRef={(target) => { saveControl.current = target; }}
                    onPress={() => { void saveAndContinue(); }}
                />
            ) : (
                <RoundButton
                    testID={`${TESTID}.continue`}
                    title={t('common.continue')}
                    disabled={!canContinue}
                    onPress={() => setStep(STEPS[index + 1]!)}
                />
            )}
        </ModalCardFooterActions>
    ), [blocker, canContinue, editable, index, onClose, openPolicies, saveAndContinue, step, writing]);

    React.useLayoutEffect(() => {
        setChrome?.({
            kind: 'card',
            header: 'question',
            screenKey: step,
            title,
            subtitle,
            headerTop: <WizardStepDots kind="flow" currentStepIndex={index} stepCount={STEPS.length} />,
            footer,
            ...(back ? { back } : {}),
        });
    }, [back, footer, index, setChrome, step, subtitle, title]);

    if (!entries) return null;
    return (
        <FlowBody>
            {step === 'saved' ? (
                <>
                    <SavedSummary editor={editor} entries={entries} context={context} />
                    {restart ? <SignInProvidersRestartBanner context={context} home={home} /> : null}
                    <HomeCertificateTest
                        context={context}
                        entries={entries}
                        restartPending={restart}
                        onOpenSection={openSection}
                        testID={`${TESTID}.test`}
                    />
                </>
            ) : (
                <>
                    <HomeCertificateSetupBody
                        step={step}
                        context={context}
                        serverId={context.scope.serverId}
                        editor={editor}
                        entries={entries}
                        projection={context.projection}
                        testID={`${TESTID}.${step}`}
                    />
                    {step === 'opening' && editor.failure ? (
                        <NoticeLine testID={`${TESTID}.failure`} iconName="warning-circle" iconColor={theme.colors.state.danger.foreground} title={editor.failure} wrap />
                    ) : null}
                </>
            )}
        </FlowBody>
    );
}

/**
 * Closing the setup with unsaved answers asks Keep editing or Discard (and Discard ends the draft); untouched, or after
 * saving, it closes at once. The opener reads its live editor, so the question sees the answers as they are now.
 */
export async function homeCertificateSetupDismissGuard(editor: Pick<HomeCertificateEditor, 'dirty' | 'cancel'>): Promise<boolean> {
    if (!editor.dirty) return true;
    const decision = await promptUnsavedChangesAlert(
        (title, message, buttons) => Modal.alert(title, message, buttons),
        {
            title: t('common.discardChanges'),
            message: t('homeGovernance.certificate.setupDiscardMessage'),
            discardText: t('common.discard'),
            keepEditingText: t('common.keepEditing'),
        },
    );
    if (decision !== 'discard') return false;
    editor.cancel();
    return true;
}

/** The sheet's frame before its first step sets the head. */
export const HOME_CERTIFICATE_SETUP_CHROME = {
    kind: 'card',
    header: 'question',
    material: 'overContent',
    phonePresentation: 'sheet',
    testID: TESTID,
    title: '',
    scrollHost: 'bounded',
    bodyScroll: 'auto',
    dimensions: { size: 'md' },
} as const satisfies CustomModalChromeCardConfig;

const styles = StyleSheet.create((theme) => ({
    body: {
        gap: theme.space.s16,
    },
    facts: {
        gap: theme.space.s8,
    },
    fact: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: theme.space.s16,
        rowGap: theme.space.s4,
    },
    // The labels hold one column so the values line up; a narrow sheet lets a long label take its own line.
    factLabel: {
        width: 176,
        flexShrink: 1,
        color: theme.colors.text.secondary,
    },
    factValue: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 160,
        color: theme.colors.text.primary,
    },
    link: {
        color: theme.colors.text.primary,
        textDecorationLine: 'underline',
    },
}));

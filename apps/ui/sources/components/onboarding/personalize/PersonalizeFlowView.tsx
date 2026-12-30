import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { PersonalizeConfigSlot, PersonalizePhoneRail, type PersonalizeConfigControllerSurface } from './PersonalizeConfigSlot';
import { PersonalizeSplitFrame } from './PersonalizeSplitFrame';
import { Icon } from '@/components/ui/icons/Icon';
import { MeterBar } from '@/components/ui/lists/MeterBar';
import { useSideChatLauncherReservePx } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SlideTransitionSwitch } from '@/components/ui/motion/SlideTransitionSwitch';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { PersonalizeStage, resolvePersonalizeStageFocus } from './PersonalizeStage';
import { PersonalizeStepBody, PersonalizeStyleChoices, countPersonalizeChanges } from './PersonalizeStepBody';
import { PERSONALIZE_STEPS, isPersonalizeStep, type PersonalizePageId } from './personalizeFlowModel';
import { personalizeStepName } from './personalizeLabels';
import { personalizeLayoutTokens } from './personalizeLayoutTokens';
import { usePersonalizeFlow, type PersonalizeFlow } from './usePersonalizeFlow';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { personalizeSheetChrome } from './personalizeSheetChrome';

/** Where the page stands in the six steps: the optional style sits between Look and Conversation. */
function resolveProgress(page: PersonalizePageId): number {
    if (page === 'summary') return PERSONALIZE_STEPS.length;
    if (page === 'style') return 1;
    return PERSONALIZE_STEPS.indexOf(page) + 1;
}

function pageHeading(flow: PersonalizeFlow): Readonly<{ eyebrow: string; title: string; description: string }> {
    const { page } = flow;
    if (page === 'style') return { eyebrow: t('personalize.styleEyebrow'), title: t('personalize.styleTitle'), description: t('personalize.styleDescription') };
    if (page === 'summary') return { eyebrow: t('personalize.summaryEyebrow'), title: t('personalize.summaryTitle'), description: t('personalize.summaryDescription', { changed: countPersonalizeChanges(flow) }) };
    const eyebrow = t('personalize.stepEyebrow', { n: PERSONALIZE_STEPS.indexOf(page) + 1, total: PERSONALIZE_STEPS.length, name: personalizeStepName(page) });
    switch (page) {
        case 'look': return { eyebrow, title: t('personalize.lookTitle'), description: t('personalize.lookDescription') };
        case 'conversation': return { eyebrow, title: t('personalize.conversationTitle'), description: t('personalize.conversationDescription') };
        case 'tools': return { eyebrow, title: t('personalize.toolsTitle'), description: t('personalize.toolsDescription') };
        case 'work': return { eyebrow, title: t('personalize.workTitle'), description: t('personalize.workDescription') };
        case 'attention': return { eyebrow, title: t('personalize.attentionTitle'), description: t('personalize.attentionDescription') };
        case 'notifications': return { eyebrow, title: t('personalize.notificationsTitle'), description: t('personalize.notificationsDescription') };
    }
}

/** Skip · Back · Next for a page, on the tour's config slot (its one action bar). */
function buildController(flow: Pick<PersonalizeFlow, 'page' | 'status' | 'next' | 'skip' | 'back'>, body: React.ReactNode, phone: boolean): PersonalizeConfigControllerSurface {
    const failed = flow.status === 'failed';
    const step = isPersonalizeStep(flow.page);
    return {
        body,
        primaryLabel: failed ? t('personalize.tryAgain')
            : flow.page === 'summary' ? t('personalize.useThisSetup')
                : flow.page === 'notifications' ? t('personalize.review') : t('personalize.next'),
        onPrimary: async () => { await flow.next(); },
        primaryDisabled: flow.status === 'saving',
        // On a phone, Back lives in the sheet's header.
        onBack: !phone && flow.page !== 'look' ? flow.back : null,
        showBack: !phone && flow.page !== 'look',
        onSkip: step || flow.page === 'style' ? flow.skip : null,
        showSkip: step || flow.page === 'style',
        skipDisabled: flow.status === 'saving',
        skipLabel: failed ? t('personalize.skipThisStep') : t('common.skip'),
        footerHint: failed ? t('personalize.saveFailed') : flow.page === 'summary' ? t('personalize.summaryFooter') : null,
    };
}

/** Six segments: one per step, filled up to the current one. Each is the canonical meter. */
function PersonalizeProgress(props: Readonly<{ done: number; testID: string }>) {
    return (
        <View testID={props.testID} style={styles.progress} accessibilityLabel={t('personalize.stepCounter', { n: props.done, total: PERSONALIZE_STEPS.length })}>
            {PERSONALIZE_STEPS.map((step, index) => (
                <MeterBar key={step} style={styles.progressSegment} tone="neutral" fillFraction={index < props.done ? 1 : 0} />
            ))}
        </View>
    );
}

function PageHeading(props: Readonly<{ flow: PersonalizeFlow; testID: string }>) {
    const heading = pageHeading(props.flow);
    return (
        <View testID={`${props.testID}-heading`} style={styles.heading}>
            <Text style={styles.eyebrow}>{heading.eyebrow}</Text>
            <Text accessibilityRole="header" style={styles.title}>{heading.title}</Text>
            <Text style={styles.description}>{heading.description}</Text>
        </View>
    );
}

/** The width the split frame needs: the narration column and the narrowest stage beside it. */
const SPLIT_MIN_WIDTH_PX = personalizeLayoutTokens.narration.width + personalizeLayoutTokens.stage.minWidth;

/**
 * Personalize Happier on a computer: the step column on the tour's split frame and config slot, the
 * live workspace on the stage. Each Next saves its step; "Finish later" keeps what was saved.
 * A page too narrow for both (a tablet held upright, a split pane) reads as the phone's one column.
 */
export function PersonalizeFlowView(props: Readonly<{
    initialPage?: PersonalizePageId;
    onExit: () => void;
    testID?: string;
    presentation?: 'desktop' | 'phone';
}>) {
    const flow = usePersonalizeFlow({ initialPage: props.initialPage, onExit: props.onExit });
    const page = React.useRef<View>(null);
    const [splits, setSplits] = React.useState(true);
    const measure = React.useCallback((layoutWidth: number) => {
        const width = readHappierVisibleLayoutWidth(layoutWidth);
        if (width !== null) setSplits(width >= SPLIT_MIN_WIDTH_PX);
    }, []);
    // The web reports a layout after its first paint: read the same width before it, as the list and detail panes do.
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web') return;
        const width = (page.current as (View & Partial<Pick<HTMLElement, 'offsetWidth'>>) | null)?.offsetWidth;
        if (width) measure(width);
    }, [measure]);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => measure(event.nativeEvent.layout.width), [measure]);
    return (
        <View ref={page} onLayout={onLayout} style={styles.page}>
            {props.presentation === 'phone' || !splits
                ? <PersonalizePhonePresentation flow={flow} testID={props.testID} rail="content" />
                : <PersonalizeDesktopPresentation flow={flow} testID={props.testID} />}
        </View>
    );
}

function PersonalizeDesktopPresentation(props: Readonly<{ flow: PersonalizeFlow; testID?: string }>) {
    const testID = props.testID ?? 'personalize-flow';
    const { flow } = props;
    const body = (
        <SlideTransitionSwitch contentKey={flow.page} direction={flow.direction} preset="routine">
            <View style={styles.body}>
                <PageHeading flow={flow} testID={testID} />
                <PersonalizeStepBody flow={flow} phone={false} testID={testID} />
            </View>
        </SlideTransitionSwitch>
    );
    const narration = (
        <>
            <View style={styles.header}>
                <Text style={styles.flowTitle}>{t('personalize.flowTitle')}</Text>
                {flow.page !== 'summary' ? (
                    <HappierPressable testID={`${testID}-later`} accessibilityRole="button" onPress={flow.later}>
                        <Text style={styles.headerAction}>{t('personalize.finishLater')}</Text>
                    </HappierPressable>
                ) : null}
            </View>
            <PersonalizeProgress done={resolveProgress(flow.page)} testID={`${testID}-progress`} />
            <PersonalizeConfigSlot controller={buildController(flow, body, false)} layout="flow" testID={`${testID}-config`} />
        </>
    );
    return (
        <PersonalizeSplitFrame
            testID={testID}
            orientation="narration-left"
            narration={narration}
            stage={flow.page === 'style' ? (
                <View style={styles.styleStage}>
                    <PersonalizeStyleChoices flow={flow} phone={false} testID={testID} />
                </View>
            ) : (
                <PersonalizeStage
                    testID={`${testID}-stage`}
                    draft={flow.draft}
                    focus={resolvePersonalizeStageFocus(flow.page)}
                    presentation="window"
                    note={flow.page === 'summary' ? t('personalize.previewNoteSummary') : t('personalize.previewNote')}
                />
            )}
        />
    );
}

/**
 * Personalize Happier on a phone: a full-height sheet with Back, "n of 6" and Later in its header,
 * one preview card, the controls beneath, and Skip · Next pinned at the bottom.
 */
export function PersonalizeFlowSheet(props: Readonly<{
    initialPage?: PersonalizePageId;
    onClose: () => void;
    setChrome?: CustomModalInjectedProps['setChrome'];
    testID?: string;
}>) {
    const flow = usePersonalizeFlow({ initialPage: props.initialPage, onExit: props.onClose });
    const testID = props.testID ?? 'personalize-sheet';
    // Skip · Back · Next stand in the sheet frame's footer slot, as on every phone sheet: the frame owns the edge.
    const { page, status, next, skip, back } = flow;
    const footer = React.useMemo(() => (
        <PersonalizePhoneRail controller={buildController({ page, status, next, skip, back }, null, true)}
            testID={`${testID}-config`} />
    ), [page, status, next, skip, back, testID]);
    useModalCardChrome(props.setChrome, React.useMemo(() => personalizeSheetChrome(footer), [footer]));
    return <PersonalizePhonePresentation flow={flow} testID={props.testID} rail="sheetFooter" />;
}

function PersonalizePhonePresentation(props: Readonly<{ flow: PersonalizeFlow; testID?: string; rail: 'content' | 'sheetFooter' }>) {
    const { theme } = useUnistyles();
    // The sheet's title row stands in the corner where a phone's Side Chat launcher floats: "Later" ends before it.
    const launcherReservePx = useSideChatLauncherReservePx();
    const testID = props.testID ?? 'personalize-sheet';
    const { flow } = props;
    const progress = resolveProgress(flow.page);
    const heading = pageHeading(flow);
    const body = (
        <SlideTransitionSwitch contentKey={flow.page} direction={flow.direction} preset="routine">
            <View style={styles.body}>
                {flow.page !== 'summary' && flow.page !== 'style' ? (
                    <PersonalizeStage
                        testID={`${testID}-stage`}
                        draft={flow.draft}
                        focus={resolvePersonalizeStageFocus(flow.page)}
                        presentation="card"
                    />
                ) : null}
                <View style={styles.heading}>
                    <Text accessibilityRole="header" style={styles.title}>{heading.title}</Text>
                    <Text style={styles.description}>{heading.description}</Text>
                </View>
                <PersonalizeStepBody flow={flow} phone testID={testID} />
            </View>
        </SlideTransitionSwitch>
    );
    return (
        <View testID={testID} style={[styles.sheet, props.rail === 'content' ? styles.sheetRailBelow : null]}>
            <View style={[styles.sheetHeader, launcherReservePx > 0 ? { paddingRight: launcherReservePx } : null]}>
                <HappierPressable
                    testID={`${testID}-back`}
                    accessibilityRole="button"
                    accessibilityLabel={t('common.back')}
                    disabled={flow.page === 'look' || flow.status === 'saving'}
                    onPress={flow.back}
                    style={flow.page === 'look' ? styles.hidden : null}
                >
                    <Icon name="caret-left" size={22} color={theme.colors.text.primary} />
                </HappierPressable>
                <View style={styles.sheetTitle}>
                    <Text style={styles.flowTitle}>{t('personalize.flowTitle')}</Text>
                    {/* A numbered step counts; the optional style and the review say what they are, as the desktop heading does. */}
                    <Text style={styles.eyebrow}>{isPersonalizeStep(flow.page) ? t('personalize.stepCounter', { n: progress, total: PERSONALIZE_STEPS.length }) : heading.eyebrow}</Text>
                </View>
                <HappierPressable testID={`${testID}-later`} accessibilityRole="button" onPress={flow.later}>
                    <Text style={styles.headerAction}>{t('personalize.later')}</Text>
                </HappierPressable>
            </View>
            <PersonalizeProgress done={progress} testID={`${testID}-progress`} />
            <PersonalizeConfigSlot controller={buildController(flow, body, true)} layout="scroll" primarySizing={props.rail === 'sheetFooter' ? 'sheetFooter' : 'fill'}
                testID={`${testID}-config`} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: {
        flex: 1,
        minHeight: 0,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s12,
    },
    flowTitle: {
        ...Typography.default('semiBold'),
        ...happierPageTextMetrics('rowTitle'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
    headerAction: {
        ...Typography.default('semiBold'),
        ...happierPageTextMetrics('rowTitle'),
        color: theme.colors.text.secondary,
    },
    progress: {
        flexDirection: 'row',
        gap: theme.space.s6,
    },
    progressSegment: {
        flex: 1,
    },
    body: {
        gap: theme.space.s20,
        width: '100%',
    },
    styleStage: {
        flex: 1,
        justifyContent: 'center',
        padding: theme.space.s32,
    },
    heading: {
        gap: theme.space.s8,
    },
    eyebrow: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.tertiary,
    },
    title: {
        ...Typography.default('bold'),
        ...happierPageTextMetrics('heroTitle'),
        color: theme.colors.text.primary,
    },
    description: {
        ...Typography.default(),
        ...happierPageTextMetrics('pageDescription'),
        color: theme.colors.text.secondary,
    },
    sheet: {
        flex: 1,
        minHeight: 0,
        paddingHorizontal: PAGE_LIST_METRICS.sheetInsetPx,
        paddingTop: theme.space.s8,
        gap: theme.space.s12,
    },
    sheetRailBelow: {
        paddingBottom: theme.space.s16,
    },
    sheetHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s12,
    },
    sheetTitle: {
        alignItems: 'center',
        flexShrink: 1,
        minWidth: 0,
    },
    hidden: {
        opacity: 0,
    },
}));

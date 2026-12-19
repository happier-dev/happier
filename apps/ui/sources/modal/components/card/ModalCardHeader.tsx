import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_BALANCED_TEXT_WRAP, HAPPIER_MODAL_HEADER_METRICS, HappierModalHeader, type HappierModalHeaderTextRender, type HappierStyleProp } from '@happier-dev/plugin-ui/presentation';

import { useGlassSurfaceColor } from '@/components/ui/glass/useGlassSurfaceColor';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useDeviceType } from '@/utils/platform/responsive';

import { ModalBackButton } from './ModalBackButton';
import { ModalCloseButton } from './ModalCloseButton';
import type { ModalCardFlowBack } from './ModalCardFooterActions';
import { SheetHeadBand } from './SheetHeadBand';
import { SHEET_GRABBER_ZONE_PX } from './sheetDragDismiss';

type ModalCardHeaderProps = Readonly<{
    /** `question`: a flow sheet's head (brand band, top slot, the step's question centred). Absent, the title band. */
    presentation?: 'band' | 'question';
    /** `question` only: the flow's step dots, or a result's done dots and fact line (`HappierFlowResultLine`). */
    top?: React.ReactNode;
    leading?: React.ReactNode;
    leadingPlacement?: 'above' | null;
    /** `question` only: a phone flow sheet's way back, the chevron opposite the close (the frame decides when). */
    back?: ModalCardFlowBack;
    title?: React.ReactNode;
    subtitle?: React.ReactNode;
    subtitleLines?: 1 | 2;
    actions?: React.ReactNode;
    actionsFit?: 'icons';
    /** A form's completion control (Done) in the close control's place: it keeps the title's row on a phone too. */
    completion?: React.ReactNode;
    onClose?: () => void;
    /** `wide`: the band stands on the content's 24 edge; a phone keeps the page gutter. `menu`: the menu text edge. */
    inset?: 'wide' | 'menu';
    testID?: string;
    titleTestID?: string;
    subtitleTestID?: string;
    closeButtonTestID?: string;
    style?: StyleProp<ViewStyle>;
    /**
     * `question` on a sheet whose head scrolls with its body: `words` is the scrolled head without its controls;
     * `controls` is its back (or leading) and close alone, pinned where the head draws them at rest (r5 a-phone-summary).
     */
    part?: 'words' | 'controls';
    /** `controls` only: the body has scrolled under them, so each stands on a round of the sheet's own paint. */
    scrolled?: boolean;
}>;

/** A menu's sheet: its title band, group titles and rows share one text edge (D8). */
const MENU_TEXT_EDGE = Object.freeze({ paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx });

const stylesheet = StyleSheet.create((theme) => ({
    title: {
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
    },
    subtitle: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    controls: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 1,
        flexDirection: 'row',
        justifyContent: 'space-between',
        pointerEvents: 'box-none',
    },
    controlGround: {
        ...StyleSheet.absoluteFill,
        borderRadius: 999,
        pointerEvents: 'none',
    },
    question: {
        ...Typography.variant('display'),
        color: theme.colors.text.primary,
        textAlign: 'center',
        ...HAPPIER_BALANCED_TEXT_WRAP,
    },
    lead: {
        ...Typography.variant('reading'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
        ...HAPPIER_BALANCED_TEXT_WRAP,
    },
}));

/**
 * Happier core's binding of the shared task-modal title band (`HappierModalHeader`): the app's text,
 * density-scaled spacing, close control and phone decision. Layout and the phone rule live in plugin-ui.
 * Search and the command palette pass `header: 'none'` to the card chrome and render none.
 */
const QUESTION_CLOSE_GLYPH_PX = 18;

export function ModalCardHeader(props: ModalCardHeaderProps) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const compact = useDeviceType() === 'phone';
    const subtitleLines = props.subtitleLines;
    const renderText = React.useCallback<HappierModalHeaderTextRender>((input) => (
        <Text
            testID={input.testID}
            // The card's title is the heading its section titles (level 2, ItemGroup) nest under.
            {...(input.role === 'title' ? { accessibilityRole: 'header' as const, 'aria-level': 1 } : {})}
            style={input.presentation === 'question'
                ? input.role === 'title' ? styles.question : styles.lead
                : input.role === 'title' ? styles.title : styles.subtitle}
            numberOfLines={input.role === 'subtitle' ? subtitleLines : undefined}
        >{input.children}</Text>
    ), [styles, subtitleLines]);

    const question = props.presentation === 'question';
    const leading = question && props.back
        ? <ModalBackButton onPress={props.back.onPress} size={QUESTION_CLOSE_GLYPH_PX} presentation="flow"
            {...(props.back.title === undefined ? {} : { accessibilityLabel: props.back.title })}
            {...(props.back.disabled === undefined ? {} : { disabled: props.back.disabled })}
            {...(props.back.testID === undefined ? {} : { testID: `${props.back.testID}-head` })} />
        : props.leading;
    const close = props.completion != null ? props.completion : typeof props.onClose === 'function'
        // A flow sheet's close is the lab's 18 px glyph in the tertiary ink (deploy-flow-final), set in by the question head.
        ? <ModalCloseButton testID={props.closeButtonTestID} onPress={props.onClose} {...(question ? { size: QUESTION_CLOSE_GLYPH_PX, tone: 'tertiary' as const } : {})} />
        : null;
    if (props.part === 'controls') {
        return <ModalCardHeaderControls leading={leading} close={close} compact={compact} scrolled={props.scrolled === true} />;
    }
    const words = props.part === 'words';
    return (
        <HappierModalHeader
            {...(question ? { presentation: 'question' as const, top: props.top, backdrop: <SheetHeadBand /> } : {})}
            leading={words ? undefined : leading}
            {...(props.leadingPlacement ? { leadingPlacement: props.leadingPlacement } : {})}
            title={props.title}
            subtitle={props.subtitle}
            actions={props.actions}
            actionsFit={props.actionsFit}
            close={words ? null : close}
            compact={compact}
            space={theme.space}
            renderText={renderText}
            testID={props.testID}
            titleTestID={props.titleTestID}
            subtitleTestID={props.subtitleTestID}
            // The app's own header style overrides (a card's `headerStyle`) are React Native view styles.
            style={[
                props.inset === 'wide' && !compact && !question ? { paddingHorizontal: theme.space.s24 } : null,
                props.inset === 'menu' ? MENU_TEXT_EDGE : null,
                props.style,
            ] as HappierStyleProp}
        />
    );
}

/**
 * A scrolled question head's way back and close, pinned to the sheet: the head stands under the grabber's zone and
 * these keep the places `HappierModalHeader` gives them there. Once the body has scrolled under them, each stands on a
 * round of the sheet's own paint, so the rows passing beneath never meet the glyph.
 */
function ModalCardHeaderControls(props: Readonly<{ leading: React.ReactNode; close: React.ReactNode; compact: boolean; scrolled: boolean }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const sheetPaint = useGlassSurfaceColor(theme.colors.edge.floatingFill, 'floating', false);
    const metrics = HAPPIER_MODAL_HEADER_METRICS.question;
    const ground = props.scrolled ? <View testID="modal-card-header-control-ground" style={[styles.controlGround, { backgroundColor: sheetPaint }]} /> : null;
    return (
        <View testID="modal-card-header-controls" style={[styles.controls, {
            paddingTop: SHEET_GRABBER_ZONE_PX + (props.compact ? metrics.compact.closeTopPx : metrics.closeInsetPx),
            paddingLeft: props.compact ? metrics.compact.backLeftPx : metrics.closeInsetPx,
            paddingRight: props.compact ? metrics.compact.closeRightPx : metrics.closeInsetPx,
        }]}>
            {props.leading ? <View>{ground}{props.leading}</View> : <View />}
            {props.close ? <View>{ground}{props.close}</View> : null}
        </View>
    );
}

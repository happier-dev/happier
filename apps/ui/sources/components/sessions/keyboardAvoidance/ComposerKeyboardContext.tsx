import * as React from 'react';
import { Dimensions, Platform, useWindowDimensions } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';
import { isPhoneHardware } from '@/utils/platform/isPhoneHardware';

export type ComposerKeyboardLayout = Readonly<{
    availablePanelHeight: SharedValue<number>;
    bottomInset: SharedValue<number>;
    composerHeight: SharedValue<number>;
    isKeyboardLiftSuppressed: SharedValue<boolean>;
    keyboardHeightForInset: SharedValue<number>;
    keyboardHeightLive: SharedValue<number>;
    keyboardProgress: SharedValue<number>;
    /** The bottom bar the scaffold already stands above; a keyboard or a bottom sheet covers it first. */
    layoutBottomInset?: number;
    listBottomInset: SharedValue<number>;
    getKeyboardHeight?: () => number;
    retainKeyboardLift?: () => () => void;
    setComposerInputFocused?: (focused: boolean) => void;
    setComposerMeasuredHeight: (height: number) => void;
    subscribeAvailablePanelHeight?: (listener: (height: number) => void) => () => void;
    subscribeKeyboardHeight?: (listener: (height: number) => void) => () => void;
    subscribeListBottomInset?: (listener: (height: number) => void) => () => void;
}>;

const ComposerKeyboardContext = React.createContext<ComposerKeyboardLayout | null>(null);
const FullScreenLandscapeKeyboardContext = React.createContext(false);
const ignoreKeyboardHeight = () => () => {};

/** When the host lifts a floating composer frame, the frame owns clearance above its bottom sheet. */
export const ReportComposerBottomSheetHeightContext = React.createContext<((height: number) => void) | null>(null);

/** A host whose frame must fit its composer (a floating Side Chat's minimum size) receives the composer's measured height. */
export const ReportComposerBandHeightContext = React.createContext<((height: number) => void) | null>(null);

/**
 * Whether one of the composer's own overlays (the prompt picker) spans the bottom of the transcript.
 * Transcript controls floating there step aside while it is open; only their small leaves read it.
 */
const ComposerOverlayOpenContext = React.createContext(false);
const ComposerOverlayReportContext = React.createContext<((open: boolean) => void) | null>(null);
const TranscriptCornerClearanceContext = React.createContext(0);
export const ReportTranscriptCornerClearanceContext = React.createContext<((reporter: symbol, height: number) => void) | null>(null);

export function ComposerKeyboardProvider(props: Readonly<{
    children: React.ReactNode;
    layout: ComposerKeyboardLayout;
}>): React.ReactElement {
    const [overlayOpen, setOverlayOpen] = React.useState(false);
    const [transcriptCornerClearance, setTranscriptCornerClearance] = React.useState(0);
    const [cornerReports] = React.useState(() => new Map<symbol, number>());
    const reportTranscriptCornerClearance = React.useCallback((reporter: symbol, height: number) => {
        if (height > 0) cornerReports.set(reporter, height);
        else cornerReports.delete(reporter);
        setTranscriptCornerClearance(Math.max(0, ...cornerReports.values()));
    }, [cornerReports]);
    const { width, height } = useWindowDimensions();
    const display = Platform.OS === 'android' && isPhoneHardware() && width > height
        ? Dimensions.get('screen') : null;
    const fullScreenLandscape = display !== null
        && width === Math.max(display.width, display.height)
        && height === Math.min(display.width, display.height);
    const { getKeyboardHeight, subscribeKeyboardHeight } = props.layout;
    const getFullScreenLandscapeKeyboard = React.useCallback(
        () => fullScreenLandscape && (getKeyboardHeight?.() ?? 0) > 0,
        [fullScreenLandscape, getKeyboardHeight],
    );
    const fullScreenLandscapeKeyboard = React.useSyncExternalStore(
        (fullScreenLandscape ? subscribeKeyboardHeight : undefined) ?? ignoreKeyboardHeight,
        getFullScreenLandscapeKeyboard,
        getFullScreenLandscapeKeyboard,
    );
    return (
        <ComposerKeyboardContext.Provider value={props.layout}>
            <ComposerOverlayReportContext.Provider value={setOverlayOpen}>
                <ComposerOverlayOpenContext.Provider value={overlayOpen}>
                    <ReportTranscriptCornerClearanceContext.Provider value={reportTranscriptCornerClearance}>
                        <TranscriptCornerClearanceContext.Provider value={transcriptCornerClearance}>
                            <FullScreenLandscapeKeyboardContext.Provider value={fullScreenLandscapeKeyboard}>
                                {props.children}
                            </FullScreenLandscapeKeyboardContext.Provider>
                        </TranscriptCornerClearanceContext.Provider>
                    </ReportTranscriptCornerClearanceContext.Provider>
                </ComposerOverlayOpenContext.Provider>
            </ComposerOverlayReportContext.Provider>
        </ComposerKeyboardContext.Provider>
    );
}

export function useComposerKeyboardLayout(): ComposerKeyboardLayout | null {
    return React.useContext(ComposerKeyboardContext);
}

export function useFullScreenLandscapeKeyboard(): boolean {
    return React.useContext(FullScreenLandscapeKeyboardContext);
}

export function useComposerOverlayOpen(): boolean {
    return React.useContext(ComposerOverlayOpenContext);
}

export function useTranscriptCornerClearance(): number {
    return React.useContext(TranscriptCornerClearanceContext);
}

/** What stands in the transcript's lower right corner says how far up it reaches; the tallest one counts. */
export function useReportTranscriptCornerClearance(height: number): void {
    const report = React.useContext(ReportTranscriptCornerClearanceContext);
    const [reporter] = React.useState(() => Symbol('transcript-corner'));
    React.useLayoutEffect(() => {
        if (!report || height <= 0) return undefined;
        report(reporter, height);
        return () => report(reporter, 0);
    }, [height, report, reporter]);
}

/** The composer reports its overlay while it is open; unmounting closes it. */
export function useReportComposerOverlayOpen(open: boolean): void {
    const report = React.useContext(ComposerOverlayReportContext);
    React.useEffect(() => {
        if (!report || !open) return undefined;
        report(true);
        return () => report(false);
    }, [open, report]);
}

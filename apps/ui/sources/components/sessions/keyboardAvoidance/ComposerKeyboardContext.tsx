import * as React from 'react';
import type { SharedValue } from 'react-native-reanimated';

export type ComposerKeyboardLayout = Readonly<{
    availablePanelHeight: SharedValue<number>;
    bottomInset: SharedValue<number>;
    composerHeight: SharedValue<number>;
    isKeyboardLiftSuppressed: SharedValue<boolean>;
    keyboardHeightForInset: SharedValue<number>;
    keyboardHeightLive: SharedValue<number>;
    keyboardProgress: SharedValue<number>;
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
export const ReportTranscriptCornerClearanceContext = React.createContext<((height: number) => void) | null>(null);

export function ComposerKeyboardProvider(props: Readonly<{
    children: React.ReactNode;
    layout: ComposerKeyboardLayout;
}>): React.ReactElement {
    const [overlayOpen, setOverlayOpen] = React.useState(false);
    const [transcriptCornerClearance, setTranscriptCornerClearance] = React.useState(0);
    return (
        <ComposerKeyboardContext.Provider value={props.layout}>
            <ComposerOverlayReportContext.Provider value={setOverlayOpen}>
                <ComposerOverlayOpenContext.Provider value={overlayOpen}>
                    <ReportTranscriptCornerClearanceContext.Provider value={setTranscriptCornerClearance}>
                        <TranscriptCornerClearanceContext.Provider value={transcriptCornerClearance}>
                            {props.children}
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

export function useComposerOverlayOpen(): boolean {
    return React.useContext(ComposerOverlayOpenContext);
}

export function useTranscriptCornerClearance(): number {
    return React.useContext(TranscriptCornerClearanceContext);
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

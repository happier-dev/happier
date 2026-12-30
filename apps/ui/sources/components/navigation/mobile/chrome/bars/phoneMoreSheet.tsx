import * as React from 'react';
import { useWindowDimensions, View, type ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

/**
 * The open More of every phone bar (lab first-open final-1212, third phone; owner 12-30): its menu stands over the
 * bar as a sheet, the page behind stays visible under a veil, and More is the bar's one marked control.
 */

/** The sheet's height as a share of the window: the main places show at once, the rest scroll inside it. */
const SHEET_WINDOW_SHARE = 0.46;
/** The lab draws the page behind at 35 %: its own ground lies over it at the rest. */
const VEIL_OPACITY = 0.65;
const VEIL_FRAME = { position: 'absolute', left: 0, right: 0, bottom: 0, pointerEvents: 'none', opacity: VEIL_OPACITY } as const satisfies ViewStyle;

export function usePhoneMoreSheetMaxHeightPx(): number {
    return Math.round(useWindowDimensions().height * SHEET_WINDOW_SHARE);
}

const PhoneMoreOpenContext = React.createContext<((open: boolean) => void) | null>(null);

/** The bar around its More: it learns when the menu is open from the control that opens it. */
export function PhoneMoreOpenProvider(props: Readonly<{ onOpenChange: (open: boolean) => void; children: React.ReactNode }>) {
    return <PhoneMoreOpenContext.Provider value={props.onOpenChange}>{props.children}</PhoneMoreOpenContext.Provider>;
}

export function useReportPhoneMoreOpen(open: boolean): void {
    const report = React.useContext(PhoneMoreOpenContext);
    React.useLayoutEffect(() => {
        if (!open || !report) return;
        report(true);
        return () => report(false);
    }, [open, report]);
}

/** Stands behind the bar's capsule and over the page, from the bar's foot to the top of the window. */
export function PhoneMoreVeil() {
    const { theme } = useUnistyles();
    const { height } = useWindowDimensions();
    return <View testID="phone-more-veil" style={[VEIL_FRAME, { height, backgroundColor: theme.colors.surface.base }]} />;
}

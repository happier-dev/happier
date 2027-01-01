import * as React from 'react';

/**
 * `both`: popovers opened inside stay within the view's box. `horizontal`: they stay within its width
 * while the window sets their vertical room, so a short panel never cramps a list opened inside it.
 */
export type PopoverBoundaryAxis = 'both' | 'horizontal';

type PopoverBoundary = Readonly<{ ref: React.RefObject<any>; axis: PopoverBoundaryAxis }>;

const PopoverBoundaryContext = React.createContext<PopoverBoundary | null>(null);

/** `boundaryRef={null}` lifts the boundary around it: popovers opened inside have the window's room again. */
export function PopoverBoundaryProvider(props: {
    boundaryRef: React.RefObject<any> | null;
    axis?: PopoverBoundaryAxis;
    children: React.ReactNode;
}) {
    const axis = props.axis ?? 'both';
    const value = React.useMemo(() => (props.boundaryRef ? { ref: props.boundaryRef, axis } : null), [props.boundaryRef, axis]);
    return (
        <PopoverBoundaryContext.Provider value={value}>
            {props.children}
        </PopoverBoundaryContext.Provider>
    );
}

/** The nearest declared boundary view, whichever axis it bounds. */
export function usePopoverBoundaryRef() {
    return React.useContext(PopoverBoundaryContext)?.ref ?? null;
}

export function usePopoverBoundary(): PopoverBoundary | null {
    return React.useContext(PopoverBoundaryContext);
}

const PopoverPaneContext = React.createContext<React.RefObject<any> | null>(null);

/**
 * Declared by the owner of a page or pane column. It bounds nothing (popovers inside keep the window's room):
 * it only tells an `auto`-aligned popover which side of its own pane its trigger stands on.
 */
export function PopoverPaneProvider(props: { paneRef: React.RefObject<any>; children: React.ReactNode }) {
    return <PopoverPaneContext.Provider value={props.paneRef}>{props.children}</PopoverPaneContext.Provider>;
}

export function usePopoverPaneRef(): React.RefObject<any> | null {
    return React.useContext(PopoverPaneContext);
}

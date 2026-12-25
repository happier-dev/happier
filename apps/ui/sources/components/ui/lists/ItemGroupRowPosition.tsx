import * as React from 'react';

export type ItemGroupRowPosition = Readonly<{
    isFirst: boolean;
    isLast: boolean;
    /** The section draws a hairline under this row: for a composite row that isn't an `Item` taking `showDivider` itself. */
    ruled?: boolean;
}>;

const ItemGroupRowPositionContext = React.createContext<ItemGroupRowPosition | null>(null);

export function ItemGroupRowPositionProvider(props: {
    value: ItemGroupRowPosition | null;
    children?: React.ReactNode;
}) {
    const isFirst = props.value?.isFirst;
    const isLast = props.value?.isLast;
    const ruled = props.value?.ruled;
    const value = React.useMemo(() => (
        isFirst === undefined || isLast === undefined ? null : { isFirst, isLast, ...(ruled === undefined ? {} : { ruled }) }
    ), [isFirst, isLast, ruled]);
    return (
        <ItemGroupRowPositionContext.Provider value={value}>
            {props.children}
        </ItemGroupRowPositionContext.Provider>
    );
}

/**
 * Resets any inherited ItemGroup row-position context for descendants.
 * Useful for portal/popover content (e.g. dropdown menus) where context would
 * otherwise “leak” from the trigger row.
 */
export function ItemGroupRowPositionBoundary(props: { children?: React.ReactNode }) {
    return (
        <ItemGroupRowPositionProvider value={null}>
            {props.children}
        </ItemGroupRowPositionProvider>
    );
}

export function useItemGroupRowPosition(): ItemGroupRowPosition | null {
    return React.useContext(ItemGroupRowPositionContext);
}

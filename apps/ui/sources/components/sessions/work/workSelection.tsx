import * as React from 'react';

/** Which rows of Work are chosen to be acted on together. It lives with the pane and is never saved. */
export type WorkSelection = Readonly<{
    selecting: boolean;
    keys: ReadonlySet<string>;
    toggle: (key: string) => void;
    select: (keys: readonly string[]) => void;
    end: () => void;
}>;

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_SELECTION: WorkSelection = { selecting: false, keys: NO_KEYS, toggle: () => {}, select: () => {}, end: () => {} };
const WorkSelectionContext = React.createContext<WorkSelection | null>(null);

export function WorkSelectionProvider(props: React.PropsWithChildren<Readonly<{ rowKeys: ReadonlySet<string> }>>) {
    const [keys, setKeys] = React.useState<ReadonlySet<string> | null>(null);
    const { rowKeys } = props;
    const currentKeys = React.useMemo(() => {
        if (!keys || [...keys].every(key => rowKeys.has(key))) return keys;
        const remaining = new Set([...keys].filter(key => rowKeys.has(key)));
        return remaining.size > 0 ? remaining : null;
    }, [keys, rowKeys]);
    React.useEffect(() => {
        if (keys !== currentKeys) setKeys(previous => previous === keys ? currentKeys : previous);
    }, [currentKeys, keys]);
    const toggle = React.useCallback((key: string) => setKeys(previous => {
        if (!rowKeys.has(key)) return previous;
        const next = new Set(previous ? [...previous].filter(selected => rowKeys.has(selected)) : []);
        if (!next.delete(key)) next.add(key);
        // Taking the last one out ends it: there is nothing left to act on.
        return next.size > 0 ? next : null;
    }), [rowKeys]);
    const select = React.useCallback((next: readonly string[]) => {
        const current = new Set(next.filter(key => rowKeys.has(key)));
        setKeys(current.size > 0 ? current : null);
    }, [rowKeys]);
    const end = React.useCallback(() => setKeys(null), []);
    const value = React.useMemo<WorkSelection>(() => ({ selecting: currentKeys !== null, keys: currentKeys ?? NO_KEYS, toggle, select, end }), [currentKeys, end, select, toggle]);
    return <WorkSelectionContext.Provider value={value}>{props.children}</WorkSelectionContext.Provider>;
}

/** Null where rows can't be chosen (a Work row outside the pane). */
export function useOptionalWorkSelection(): WorkSelection | null {
    return React.useContext(WorkSelectionContext);
}

export function useWorkSelection(): WorkSelection {
    return React.useContext(WorkSelectionContext) ?? NO_SELECTION;
}

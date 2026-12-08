import * as React from 'react';
import { prepareThemeCssAsync, readPreparedThemeCss } from './prepareThemeCss';
import type { PreparedThemeCss } from './types';
import type { ThemeCssKind } from './themeCssResourcePolicy';

/** Visible projection consumers share the preparation owner's first-use acquisition. */
export function usePreparedThemeCss(source: string, presented = true, kind: ThemeCssKind = 'shareable'): Readonly<{
    prepared: PreparedThemeCss | null;
    error: unknown | null;
    retry: () => void;
}> {
    const [attempt, retry] = React.useReducer((current: number) => current + 1, 0);
    const [settled, setSettled] = React.useState<Readonly<{
        source: string; kind: ThemeCssKind; prepared?: PreparedThemeCss; error?: unknown;
    }> | null>(null);
    // Retain the current weakly-interned preparation across renders, while still
    // noticing acquisition completed by an Action or another visible consumer.
    const retained = React.useRef<Readonly<{ kind: ThemeCssKind; prepared: PreparedThemeCss | null }> | null>(null);
    const prepared = retained.current?.kind === kind && retained.current.prepared?.source === source
        ? retained.current.prepared : readPreparedThemeCss(source, kind);
    if (retained.current?.prepared !== prepared || retained.current?.kind !== kind) retained.current = { kind, prepared };
    React.useEffect(() => {
        if (!presented || prepared) return;
        let active = true;
        void prepareThemeCssAsync(source, kind).then(value => {
            if (active) setSettled({ source, kind, prepared: value });
        }, error => { if (active) setSettled({ source, kind, error }); });
        return () => { active = false; };
    }, [source, kind, prepared, presented, attempt]);
    const current = settled?.source === source && settled.kind === kind ? settled : null;
    return { prepared: prepared ?? current?.prepared ?? null, error: prepared ? null : current?.error ?? null, retry };
}

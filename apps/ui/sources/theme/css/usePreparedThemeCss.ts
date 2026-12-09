import * as React from 'react';
import type { PreparedThemeCss, ThemeCssCoverage, ThemeCssDetailedCoverage, ThemeSurfaceStyleTable } from './types';
import type { ThemeCssKind } from './themeCssResourcePolicy';

type PrepareThemeCssModule = typeof import('./prepareThemeCss');
let loadedPrepareThemeCssModule: PrepareThemeCssModule | null = null;
let prepareThemeCssModulePromise: Promise<PrepareThemeCssModule> | null = null;

function loadPrepareThemeCssModule(): Promise<PrepareThemeCssModule> {
    if (loadedPrepareThemeCssModule) return Promise.resolve(loadedPrepareThemeCssModule);
    return (prepareThemeCssModulePromise ??= import('./prepareThemeCss')
        .then((module) => {
            loadedPrepareThemeCssModule = module;
            return module;
        })
        .catch((error) => {
            prepareThemeCssModulePromise = null;
            throw error;
        }));
}

const EMPTY_SURFACE_TABLE: ThemeSurfaceStyleTable = Object.freeze({});
const EMPTY_COVERAGE: ThemeCssCoverage = Object.freeze({ total: 0, native: 0, webOnly: 0, affectedSurfaces: Object.freeze([]), hides: Object.freeze([]) });
const EMPTY_DETAILED_COVERAGE: ThemeCssDetailedCoverage = Object.freeze({ ...EMPTY_COVERAGE, rules: Object.freeze([]), stripped: Object.freeze([]) });
const emptyPreparedBySource = new Map<string, WeakRef<PreparedThemeCss>>();

function readEmptyPreparedThemeCss(source: string): PreparedThemeCss {
    const existing = emptyPreparedBySource.get(source)?.deref();
    if (existing) return existing;
    const prepared: PreparedThemeCss = Object.freeze({
        source,
        light: EMPTY_SURFACE_TABLE,
        dark: EMPTY_SURFACE_TABLE,
        coverage: EMPTY_COVERAGE,
        detailedCoverage: EMPTY_DETAILED_COVERAGE,
    });
    for (const [key, ref] of emptyPreparedBySource) {
        if (!ref.deref()) emptyPreparedBySource.delete(key);
    }
    emptyPreparedBySource.set(source, new WeakRef(prepared));
    return prepared;
}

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
    const isBlank = source.trim() === '';
    const prepared = isBlank
        ? readEmptyPreparedThemeCss(source)
        : retained.current?.kind === kind && retained.current.prepared?.source === source
            ? retained.current.prepared
            : (loadedPrepareThemeCssModule?.readPreparedThemeCss(source, kind) ?? null);
    if (retained.current?.prepared !== prepared || retained.current?.kind !== kind) retained.current = { kind, prepared };
    React.useEffect(() => {
        if (!presented || prepared || isBlank) return;
        let active = true;
        void loadPrepareThemeCssModule()
            .then(module => module.prepareThemeCssAsync(source, kind))
            .then(value => {
                if (active) setSettled({ source, kind, prepared: value });
            }, error => {
                if (active) setSettled({ source, kind, error });
            });
        return () => { active = false; };
    }, [source, kind, prepared, presented, isBlank, attempt]);
    const current = settled?.source === source && settled.kind === kind ? settled : null;
    return { prepared: prepared ?? current?.prepared ?? null, error: prepared ? null : current?.error ?? null, retry };
}

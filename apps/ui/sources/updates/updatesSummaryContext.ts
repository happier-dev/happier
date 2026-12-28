import * as React from 'react';

import { isSameUpdatesSummary, type UpdatesSummary } from './items/buildUpdatesSummary';

export const NOTHING_TO_SHOW: UpdatesSummary = {
    actionableCount: 0,
    batchCount: 0,
    manualCount: 0,
    failedCount: 0,
    runningCount: 0,
    phase: 'none',
    status: 'upToDate',
    visible: false,
};

type UpdatesSummaryRuntimeComponent = React.ComponentType<Readonly<{ publish: (summary: UpdatesSummary) => void }>>;

let registeredRuntime: UpdatesSummaryRuntimeComponent | null = null;
let runtimeLoadPromise: Promise<UpdatesSummaryRuntimeComponent> | null = null;

/** Registered synchronously when `useUpdatesSummary` is already loaded; lazily imported otherwise. */
export function registerUpdatesSummaryRuntime(component: UpdatesSummaryRuntimeComponent): void {
    registeredRuntime = component;
}

function loadUpdatesSummaryRuntime(): Promise<UpdatesSummaryRuntimeComponent> {
    if (registeredRuntime) return Promise.resolve(registeredRuntime);
    return runtimeLoadPromise ??= import('./useUpdatesSummary')
        .then((module) => {
            registeredRuntime = module.UpdatesSummaryRuntime;
            return module.UpdatesSummaryRuntime;
        })
        .catch((error) => {
            runtimeLoadPromise = null;
            throw error;
        });
}

function DeferredUpdatesSummaryRuntime(props: Readonly<{ publish: (summary: UpdatesSummary) => void }>) {
    const [Runtime, setRuntime] = React.useState<UpdatesSummaryRuntimeComponent | null>(() => registeredRuntime);
    React.useEffect(() => {
        if (Runtime !== null) return;
        let mounted = true;
        void loadUpdatesSummaryRuntime().then((Loaded) => {
            if (mounted) setRuntime(() => Loaded);
        });
        return () => {
            mounted = false;
        };
    }, [Runtime]);
    return Runtime ? React.createElement(Runtime, { publish: props.publish }) : null;
}

/** Hosts without the provider (the pet overlay webview) show no Updates entry. */
const UpdatesSummaryContext = React.createContext<UpdatesSummary>(NOTHING_TO_SHOW);

/**
 * Computes the summary once for the whole app shell; every always-mounted entry (sidebar pill,
 * collapsed rail, phone header, Settings row, tray) reads it through `useSharedUpdatesSummary`
 * instead of rebuilding every machine's rows itself (the inbox summary pattern).
 */
export function UpdatesSummaryProvider(props: Readonly<{ children: React.ReactNode; enabled?: boolean }>) {
    const enabled = props.enabled !== false;
    const [summary, setSummary] = React.useState(NOTHING_TO_SHOW);
    const publish = React.useCallback((next: UpdatesSummary) => {
        setSummary(previous => isSameUpdatesSummary(previous, next) ? previous : next);
    }, []);

    // Own the subscriptions separately so a sign-in transition keeps the current route mounted.
    return React.createElement(UpdatesSummaryContext.Provider, { value: enabled ? summary : NOTHING_TO_SHOW },
        props.children,
        enabled ? React.createElement(DeferredUpdatesSummaryRuntime, { publish }) : null,
    );
}

export function useSharedUpdatesSummary(): UpdatesSummary {
    return React.useContext(UpdatesSummaryContext);
}

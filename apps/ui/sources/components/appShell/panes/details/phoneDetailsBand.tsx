import * as React from 'react';

import { useClaimedStackHeaderActions } from '@/components/navigation/stackHeaderActions';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { NavigationTitleChromeProvider, useNavigationTitleChromePublisher } from '@/components/ui/layout/navigationTitleChrome';

type TabBand = Readonly<{ title?: string | null; back?: React.ReactNode; trailing?: React.ReactNode }>;

/**
 * The one line above a phone's covering Details. A tab that is a page of its own (a Task) hands it its way back and its
 * buttons, so the page under it repeats neither; any other tab leaves it to the pane, which names where Back leads.
 */
export type PhoneDetailsBandStore = Readonly<{
    publish: (tabKey: string, change: TabBand | null) => void;
    show: (tabKey: string | null) => void;
    read: () => TabBand | null;
    subscribe: (listener: () => void) => () => void;
}>;

export function createPhoneDetailsBandStore(): PhoneDetailsBandStore {
    const bands = new Map<string, TabBand>();
    const listeners = new Set<() => void>();
    let shown: string | null = null;
    const emit = () => { for (const listener of listeners) listener(); };
    return {
        publish: (tabKey, change) => {
            if (change === null) bands.delete(tabKey);
            else bands.set(tabKey, { ...bands.get(tabKey), ...change });
            if (tabKey === shown) emit();
        },
        show: (tabKey) => {
            if (shown === tabKey) return;
            shown = tabKey;
            emit();
        },
        read: () => shown === null ? null : bands.get(shown) ?? null,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

/** A tab whose page draws its way back and its buttons in the band above it. */
export function PhoneDetailsTabPage(props: Readonly<{ store: PhoneDetailsBandStore; tabKey: string; active: boolean; children: React.ReactNode }>) {
    const { store, tabKey, active } = props;
    const setDetailTitle = useNavigationTitleChromePublisher()?.setDetailTitle;
    const publisher = React.useMemo(() => ({
        ...(setDetailTitle === undefined ? {} : { setDetailTitle }),
        namesPage: true,
        setTitle: (title: string | null | undefined) => store.publish(tabKey, { title }),
        setBack: (back: React.ReactNode) => store.publish(tabKey, { back }),
        setTrailing: (trailing: React.ReactNode) => store.publish(tabKey, { trailing }),
    }), [setDetailTitle, store, tabKey]);
    React.useEffect(() => {
        if (!active) return undefined;
        store.show(tabKey);
        return () => store.show(null);
    }, [active, store, tabKey]);
    React.useEffect(() => () => store.publish(tabKey, null), [store, tabKey]);
    // The band is this tab's only chrome: its Back closes the tab, so the group draws no strip above the page.
    useClaimedStackHeaderActions({ scopeOnly: true, release: !active });
    return <NavigationTitleChromeProvider showsTitle showsBack={false} publisher={publisher}>{props.children}</NavigationTitleChromeProvider>;
}

export function PhoneDetailsBand(props: Readonly<{ store: PhoneDetailsBandStore; testID: string; title: string; onBack: () => void; backTestID: string }>) {
    const band = React.useSyncExternalStore(props.store.subscribe, props.store.read, props.store.read);
    const { onBack, backTestID } = props;
    const back = band?.back ?? null;
    const navigation = React.useMemo(() => ({ onBack, includeTopInset: true, backTestID, ...(back === null ? {} : { back }) }), [back, backTestID, onBack]);
    return <PaneHeader testID={props.testID} title={back !== null ? '' : band?.title ?? props.title} navigation={navigation}
        actions={back === null ? undefined : band?.trailing} />;
}

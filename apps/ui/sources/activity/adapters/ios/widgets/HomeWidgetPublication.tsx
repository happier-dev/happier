import * as React from 'react';
import { Platform, type AppStateStatus } from 'react-native';

import { captureExceptionIfEnabled } from '@/utils/system/sentry';

import type { HomeWidgetSubject } from './homeWidgetData';
import { createHomeWidgetPublisher, homeWidgetRefreshIntervalMs } from './homeWidgetPublisher';
import { useHomeWidgetAccountSubjects } from './useHomeWidgetAccountSubjects';

type Publisher = ReturnType<typeof createHomeWidgetPublisher>;
type PublicationProps = Readonly<{
    fingerprint: string;
    enabled: boolean;
    appState: AppStateStatus;
    read: () => readonly HomeWidgetSubject[];
    localSettings: Readonly<Record<string, unknown>>;
}>;

let sharedPublisher: Publisher | null = null;

function reportPublicationFailure(): void {
    // Foundation may attach a path to its error. Only report the operation.
    captureExceptionIfEnabled(new Error('Home Screen widget publication failed'));
}

export function HomeWidgetPublication(props: PublicationProps) {
    const [publisher, setPublisher] = React.useState<Publisher | null>(null);
    React.useEffect(() => {
        if (Platform.OS !== 'ios') return;
        let mounted = true;
        void import('./iosHomeWidgetStorage').then(({ openIosHomeWidgetStorage }) => {
            if (!mounted) return;
            if (!sharedPublisher) {
                const storage = openIosHomeWidgetStorage();
                if (!storage) return;
                sharedPublisher = createHomeWidgetPublisher(storage);
            }
            setPublisher(sharedPublisher);
        }).catch(reportPublicationFailure);
        return () => {
            mounted = false;
            if (sharedPublisher) void sharedPublisher.publish([]).catch(reportPublicationFailure);
        };
    }, []);
    React.useEffect(() => {
        if (publisher && !props.enabled) void publisher.publish([]).catch(reportPublicationFailure);
    }, [publisher, props.enabled]);
    return publisher && props.enabled ? <ActiveHomeWidgetPublication {...props} publisher={publisher} /> : null;
}

function ActiveHomeWidgetPublication({ publisher, fingerprint, appState, read, localSettings }: PublicationProps & { publisher: Publisher }) {
    const [pinned, setPinned] = React.useState<ReadonlySet<string>>(() => new Set());
    const [readRevision, refreshReads] = React.useReducer((value: number) => value + 1, 0);
    const accountSubjects = useHomeWidgetAccountSubjects(pinned, localSettings, readRevision, appState === 'active');
    const latest = React.useRef({ read, accountSubjects });
    React.useEffect(() => { latest.current = { read, accountSubjects }; }, [read, accountSubjects]);
    const refresh = React.useCallback((periodic: boolean, isMounted: () => boolean) => {
        const current = latest.current;
        void publisher.publish([...current.read(), ...current.accountSubjects], periodic, placements => {
            if (!isMounted()) return;
            const ids = new Set(placements.map(placement => `${placement.kind}:${placement.entityId}`));
            setPinned(previous => previous.size === ids.size && [...ids].every(id => previous.has(id)) ? previous : ids);
        }).catch(reportPublicationFailure);
    }, [publisher]);

    React.useEffect(() => {
        let mounted = true;
        refresh(false, () => mounted);
        return () => { mounted = false; };
    }, [refresh, appState, fingerprint, accountSubjects]);
    React.useEffect(() => {
        if (appState !== 'active') return;
        let mounted = true;
        const interval = setInterval(() => {
            refreshReads();
            refresh(true, () => mounted);
        }, homeWidgetRefreshIntervalMs);
        return () => { mounted = false; clearInterval(interval); };
    }, [refresh, appState]);
    return null;
}

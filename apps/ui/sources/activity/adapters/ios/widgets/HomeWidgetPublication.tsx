import * as React from 'react';
import { Platform, type AppStateStatus } from 'react-native';

import { captureExceptionIfEnabled } from '@/utils/system/sentry';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import type { HomeWidgetDecisionTap, HomeWidgetPendingAction } from '@/activity/actions/homeWidgetActionOffer';

import type { HomeWidgetSubject } from './homeWidgetData';
import { readHomeWidgetWorkflowAction } from './homeWidgetActivitySubjects';
import { createHomeWidgetPublisher, homeWidgetRefreshIntervalMs } from './homeWidgetPublisher';
import { useHomeWidgetAccountSubjects } from './useHomeWidgetAccountSubjects';

type Publisher = ReturnType<typeof createHomeWidgetPublisher>;
type PublicationProps = Readonly<{
    fingerprint: string;
    enabled: boolean;
    appState: AppStateStatus;
    subjects: readonly HomeWidgetSubject[];
    pendingActions: ReadonlyMap<string, HomeWidgetPendingAction>;
    canPresentFailure: (tap: HomeWidgetDecisionTap) => boolean;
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

function ActiveHomeWidgetPublication({ publisher, fingerprint, appState, subjects, pendingActions, canPresentFailure, localSettings }: PublicationProps & { publisher: Publisher }) {
    const [pinned, setPinned] = React.useState<ReadonlySet<string>>(() => new Set());
    const [readRevision, refreshReads] = React.useReducer((value: number) => value + 1, 0);
    const accountSubjects = useHomeWidgetAccountSubjects(pinned, localSettings, readRevision, appState === 'active');
    const baseline = React.useRef<readonly HomeWidgetSubject[]>([]);
    const allSubjects = [...subjects, ...accountSubjects];
    const demand = baseline.current = retainDeep(baseline.current, allSubjects.filter(subject =>
        subject.privacy === 'include_preview' && subject.workflowDecision && pinned.has(`workflow:${subject.id}`)));
    const [offers, setOffers] = React.useState<ReadonlyMap<HomeWidgetSubject, HomeWidgetSubject>>(new Map());
    React.useEffect(() => {
        if (demand.length === 0) return;
        const controller = new AbortController();
        void Promise.all(demand.map(async subject => {
            const execute = scopedHomeActionExecutor(subject.workflowDecision!.scope);
            const resolved = await readHomeWidgetWorkflowAction(subject, execute, controller.signal).catch(() => subject);
            return [subject, resolved] as const;
        })).then(resolved => { if (!controller.signal.aborted) setOffers(new Map(resolved)); });
        return () => controller.abort();
    }, [demand, readRevision, appState]);
    const latest = React.useRef({ allSubjects, demand, offers, pendingActions, canPresentFailure });
    React.useEffect(() => { latest.current = { allSubjects, demand, offers, pendingActions, canPresentFailure }; });
    const refresh = React.useCallback((periodic: boolean, isMounted: () => boolean) => {
        const current = latest.current;
        const offered = new Map(current.demand.flatMap(subject => {
            const resolved = current.offers.get(subject);
            return resolved ? [[subject.id, resolved] as const] : [];
        }));
        const failures = new Map([...current.pendingActions].filter(([, failure]) => current.canPresentFailure(failure.tap)));
        void publisher.publish(current.allSubjects.map(subject => offered.get(subject.id) ?? subject), periodic, placements => {
            if (!isMounted()) return;
            const ids = new Set(placements.map(placement => `${placement.kind}:${placement.entityId}`));
            setPinned(previous => previous.size === ids.size && [...ids].every(id => previous.has(id)) ? previous : ids);
        }, failures).catch(reportPublicationFailure);
    }, [publisher]);

    React.useEffect(() => {
        let mounted = true;
        refresh(false, () => mounted);
        return () => { mounted = false; };
    }, [refresh, appState, fingerprint, accountSubjects, offers, pendingActions, canPresentFailure]);
    const hasPinnedWidgets = pinned.size > 0;
    React.useEffect(() => {
        if (appState !== 'active' || !hasPinnedWidgets) return;
        let mounted = true;
        const interval = setInterval(() => {
            refreshReads();
            refresh(true, () => mounted);
        }, homeWidgetRefreshIntervalMs);
        return () => { mounted = false; clearInterval(interval); };
    }, [refresh, appState, hasPinnedWidgets]);
    return null;
}

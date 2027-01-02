import * as React from 'react';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import type { LayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionAcceptedWorkspaceRef } from '@/sync/domains/session/sessionAcceptedWorkspace';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';

import { readReviewAppMap, type ReviewAppFeaturePage } from './readReviewAppMap';
import { readReviewStartDetachedProject, type ReviewStartProjectSubject } from './useReviewCreationAudience';
import { readReviewComparisonNames, type ReviewStartComparison } from './readReviewComparisonNames';
import { suggestReviewFeatures, type ReviewStartChosenFeature } from './suggestReviewFeatures';
import { appMapReadIssue, type AppMapReadIssue } from '../tryIt/appMap/AppMapReadWarning';
import { readTryItFeaturePageFace, type TryItFeatureFace } from '../tryIt/ReviewTryItFeatures';

export type ReviewStartFeatures = Readonly<{
    pages: readonly ReviewAppFeaturePage[];
    issue?: AppMapReadIssue;
    /** Reads the map again. */
    retry?(): void;
    retrying?: boolean;
    chosen: readonly ReviewStartChosenFeature[];
    add(name: string): void;
    remove(name: string): void;
    suggesting: boolean;
    /** What stands for a page of the map: its own picture, or when it works. */
    faceOf(name: string): TryItFeatureFace | null;
}>;

type Checkout = Readonly<{ account: ServerAccountScopeLifetime; workspaceId: string; machineId: string; rootPath: string }>;

function isSameCheckout(first: Checkout, second: Checkout): boolean {
    return first.account === second.account && first.workspaceId === second.workspaceId && first.machineId === second.machineId && first.rootPath === second.rootPath;
}

const EMPTY_CHOSEN: readonly ReviewStartChosenFeature[] = [];
const EMPTY_PAGES: readonly ReviewAppFeaturePage[] = [];

// Answers and silent failures stay with the current Account across Start openings. A cancelled call is asked again.
const answers = new WeakMap<ServerAccountScopeLifetime, Map<string, Promise<readonly ReviewStartChosenFeature[]>>>();

function readSuggestion(checkout: Checkout, pages: readonly ReviewAppFeaturePage[], changedFiles: readonly string[], signal: AbortSignal) {
    const owner = readServerAccountScopeOwnerLifetime(checkout.account);
    let accountAnswers = answers.get(owner);
    if (!accountAnswers) {
        accountAnswers = new Map();
        answers.set(owner, accountAnswers);
    }
    const namesAndTitles = pages.map(({ name, title }) => ({ name, title }));
    const key = JSON.stringify([checkout.workspaceId, checkout.machineId, checkout.rootPath, changedFiles,
        namesAndTitles.map(({ name, title }) => JSON.stringify([name, title])).sort()]);
    const previous = accountAnswers.get(key);
    if (previous) return previous;

    const pending = new Promise<readonly ReviewStartChosenFeature[]>(resolve => {
        const cancel = () => {
            accountAnswers.delete(key);
            resolve(EMPTY_CHOSEN);
        };
        signal.addEventListener('abort', cancel, { once: true });
        void suggestReviewFeatures({ ...checkout, pages: namesAndTitles, changedFiles, signal })
            .then(resolve, () => resolve(EMPTY_CHOSEN))
            .finally(() => signal.removeEventListener('abort', cancel));
    });
    accountAnswers.set(key, pending);
    return pending;
}

export function useReviewStartFeatures({
    account, subject, presentation, comparison, sessionId,
}: Readonly<{
    account: ServerAccountScopeLifetime | null;
    subject: ReviewStartProjectSubject | null;
    presentation: LayoutPresentationSignal;
    comparison: ReviewStartComparison | null;
    sessionId: string | null;
}>): ReviewStartFeatures & Readonly<{ finish(): void }> {
    const scope = account?.scope;
    const visible = React.useSyncExternalStore(presentation.subscribe, presentation.get, presentation.get);
    const workspace = useProjectAccountRows(rows => {
        if (!subject || !scope || !rows || !areServerAccountScopesEqual(scope, rows.scope)) return null;
        if (subject.kind === 'session') {
            return subject.session ? readSessionAcceptedWorkspaceRef(subject.session, scope, { projectAccountRows: rows }) : null;
        }
        const resolution = readReviewStartDetachedProject(rows, scope, subject);
        return resolution.kind === 'resolved' ? resolution.ref ?? null : null;
    }, visible && scope !== undefined && subject !== null);
    const checkout = workspace && !isManagedWorkspaceRefV2(workspace) ? workspace : null;
    const machineId = checkout?.machineId;
    const workspaceId = checkout?.id;
    const rootPath = checkout?.rootPath;

    const [map, setMap] = React.useState<Readonly<Checkout & { pages: readonly ReviewAppFeaturePage[]; issue?: AppMapReadIssue; attempt: number }>>();
    const [attempt, setAttempt] = React.useState(0);
    const retry = React.useCallback(() => setAttempt(count => count + 1), []);
    const [selection, setSelection] = React.useState<Readonly<{ checkout: Checkout; chosen: readonly ReviewStartChosenFeature[] }>>();
    const [suggestion, setSuggestion] = React.useState<Readonly<{
        map: Checkout; comparison: ReviewStartComparison; chosen?: readonly ReviewStartChosenFeature[];
    }>>();
    React.useEffect(() => {
        if (!visible) {
            setMap(undefined);
            return;
        }
        if (!account || !workspaceId || !machineId || !rootPath) return;
        const controller = new AbortController();
        const retirement = account.onRetire(() => controller.abort());
        const stopWatching = presentation.subscribe(() => {
            if (!presentation.get()) controller.abort();
        });
        void readReviewAppMap(account.scope, { workspaceId, machineId }, controller.signal).then(result => {
            if (!controller.signal.aborted) {
                setMap({ account, workspaceId, machineId, rootPath, attempt, pages: result?.state === 'ready' ? result.pages : EMPTY_PAGES, issue: appMapReadIssue(result) });
            }
        }, () => {
            if (!controller.signal.aborted) setMap({ account, workspaceId, machineId, rootPath, attempt, pages: EMPTY_PAGES, issue: {} });
        });
        return () => { controller.abort(); stopWatching(); retirement.dispose(); };
    }, [account, attempt, machineId, presentation, rootPath, visible, workspaceId]);

    const current = map?.account === account && map?.workspaceId === workspaceId
        && map?.machineId === machineId && map?.rootPath === rootPath ? map : undefined;
    const pages = current?.pages ?? EMPTY_PAGES;
    React.useEffect(() => {
        if (!visible || !current?.pages.length || !comparison) return;
        const controller = new AbortController();
        const { signal } = controller;
        const retirement = current.account.onRetire(() => controller.abort());
        const stopWatching = presentation.subscribe(() => {
            if (!presentation.get()) controller.abort();
        });
        const read = async () => {
            const changedFiles = await readReviewComparisonNames({ ...current, comparison, sessionId, signal });
            if (signal.aborted || changedFiles.length === 0) return;
            setSuggestion({ map: current, comparison });
            const chosen = await readSuggestion(current, current.pages, changedFiles, signal);
            if (!signal.aborted) setSuggestion({ map: current, comparison, chosen });
        };
        void read().catch(() => {
            if (!signal.aborted) setSuggestion({ map: current, comparison, chosen: EMPTY_CHOSEN });
        });
        return () => { controller.abort(); stopWatching(); retirement.dispose(); };
    }, [comparison, current, presentation, sessionId, visible]);

    const faces = React.useMemo(() => new Map(current?.pages.map(page => [page.name, readTryItFeaturePageFace(page,
        { serverId: current.account.scope.serverId, machineId: current.machineId, rootPath: current.rootPath })])), [current]);
    const faceOf = React.useCallback((name: string) => faces.get(name) ?? null, [faces]);
    const displayed = visible && suggestion?.map === current && suggestion?.comparison === comparison ? suggestion : undefined;
    const held = current && selection && isSameCheckout(selection.checkout, current) ? selection.chosen : undefined;
    const chosen = React.useMemo(() => (held ?? displayed?.chosen ?? EMPTY_CHOSEN).flatMap(feature => {
        const page = pages.find(candidate => candidate.name === feature.name);
        return page ? [{ ...feature, title: page.title }] : [];
    }), [displayed?.chosen, held, pages]);
    const finish = React.useCallback(() => {
        if (current) {
            setSelection(previous => previous && isSameCheckout(previous.checkout, current)
                ? previous
                : { checkout: current, chosen });
        }
    }, [chosen, current]);
    const changeSelection = (update: (features: readonly ReviewStartChosenFeature[]) => readonly ReviewStartChosenFeature[]) => {
        if (!current) return;
        setSelection(previous => {
            const before = previous && isSameCheckout(previous.checkout, current) ? previous.chosen : chosen;
            const after = update(before);
            return after === before ? previous : { checkout: current, chosen: after };
        });
    };
    const add = (name: string) => {
        const page = pages.find(candidate => candidate.name === name);
        if (!page) return;
        changeSelection(features => features.some(feature => feature.name === name)
            ? features
            : [...features, { name, title: page.title, reason: 'added_by_person' }]);
    };
    const remove = (name: string) => changeSelection(features => features.some(feature => feature.name === name)
        ? features.filter(feature => feature.name !== name)
        : features);
    return { pages, issue: current?.issue, retry, retrying: current !== undefined && current.attempt !== attempt, chosen, add, remove, finish, faceOf, suggesting: held === undefined && displayed !== undefined && displayed.chosen === undefined };
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { deploymentPageWhereChoices } from '@/components/projects/deployments/versions/deploymentPageWhereChoices';
import type { DeploymentPages } from '@/components/projects/deployments/versions/useDeploymentPages';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { readPageEditorAvailability, reopenConnectedPageInManagedBrowser } from '@/sync/domains/browser/pageEdits/availability';
import { randomUUID } from '@/platform/randomUUID';
import { isSamePart, partEntries } from '@/sync/domains/browser/pageEdits/draft';
import type { createPageEditorPreview } from '@/sync/domains/browser/pageEdits/preview';
import type { PageEditorSessionBinding } from '@/sync/domains/browser/pageEdits/sessionBinding';
import type {
    PageEditor, PageEditorCommand, PageEditorListedPart, PageEditorOperationResult, PageEditorPart, PageEditorPartStore, PageEditorPick,
    PageEditorPoint, PageEditorPublishedVersion, PageEditorRectStore, PageEditorResult, PageEditorSelection, PageEditorView, PageEditorWriteReply,
} from '@/sync/domains/browser/pageEdits/types';
import { createPageEditorVersions } from '@/sync/domains/browser/pageEdits/versions';

import { usePageEditorRecord, type PageEditorRecordBinding } from './usePageEditorRecord';

type Picker = Readonly<{
    pick: PageEditor['pick'];
    list?: () => Promise<readonly PageEditorListedPart[] | null>;
    hoveredPart?: PageEditorPartStore;
    watchHover?: () => Promise<void>;
    pointer?: (inside: boolean) => void;
    selectedRect?: PageEditorRectStore;
    clearSelection?: () => void;
    write?: (point: PageEditorPoint, onStarted: () => void) => Promise<PageEditorWriteReply>;
    pressWhileWriting?: (point: PageEditorPoint) => Promise<void>;
}>;

type Preview = Pick<ReturnType<typeof createPageEditorPreview>, 'getSnapshot' | 'subscribe' | 'apply' | 'tryEvent' | 'picture'>
    & Partial<Pick<ReturnType<typeof createPageEditorPreview>, 'dispose'>>;

export type PageEditorBinding = PageEditorView & Readonly<{
    accountId: string;
    projectSourceId?: string;
    draftSource: ReturnType<typeof createPageEditorVersions>;
    picker?: Picker;
    preview?: Preview;
    captureToday?: (url: string, signal: AbortSignal) => Promise<string | null>;
    countVersions?: readonly PageEditorPublishedVersion[];
    previewDevice?: PageEditor['deviceShown'];
    deploymentPages?: DeploymentPages;
    record?: PageEditorRecordBinding;
    session?: PageEditorSessionBinding;
}>;

const emptyDraft = createPageEditorVersions().getSnapshot();
const emptyPreview: Pick<PageEditor, 'preview' | 'blocked'> = { preview: {}, blocked: null };
const noChoices = [{ where: 'thisPage', visitorsPerWeek: null }] as const;
const unavailable = { kind: 'unavailable' } as const;

const readEmptyDraft = () => emptyDraft;
const readEmptyPreview = () => emptyPreview;
const readNull = () => null;
const subscribeEmpty = () => () => {};
const emptyRect: PageEditorRectStore & PageEditorPartStore = { getSnapshot: readNull, subscribe: subscribeEmpty };

function createPartSelection() {
    let selected: PageEditorPart | null = null;
    const listeners = new Set<() => void>();
    const subscribe = (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    };
    return {
        getSnapshot: () => selected,
        subscribe,
        rect: { subscribe, getSnapshot: () => selected?.rect ?? null },
        select(part: PageEditorPart | null) {
            if (selected === part) return;
            selected = part;
            listeners.forEach(listener => listener());
        },
    };
}

export function usePageEditor(view: PageEditorBinding | null): PageEditor {
    const availability = readPageEditorAvailability(view?.browser ?? null, view?.environmentId ?? null);
    const ready = availability.kind === 'ready';
    const source = ready ? view?.draftSource : undefined;
    const picker = ready ? view?.picker : undefined;
    const preview = ready ? view?.preview : undefined;
    const session = ready ? view?.session : undefined;
    const deploymentAddress = view?.deploymentPages?.address ?? null;
    const deploymentPages = ready ? view?.deploymentPages?.pages : undefined;
    const currentUrl = view?.browser?.currentUrl ?? null;
    const whereChoices = useMemo(() => deploymentPages
        ? deploymentPageWhereChoices({ address: deploymentAddress, pages: deploymentPages }, currentUrl)
        : noChoices, [currentUrl, deploymentAddress, deploymentPages]);
    const navigationKey = view?.navigationKey;
    // The part and its rect belong to the current document. The draft belongs to the editor.
    const selection = useMemo(() => createPartSelection(), [picker, navigationKey, source]);
    const latestSelection = useRef<typeof selection | null>(null);
    const latestPick = useRef<Promise<PageEditorPick> | null>(null);
    const activeWrite = useRef<{ selection: typeof selection; started: Promise<void> } | null>(null);
    const [writingIn, setWritingIn] = useState<typeof selection | null>(null);
    useLayoutEffect(() => {
        latestSelection.current = selection;
        return () => {
            latestSelection.current = null;
            activeWrite.current = null;
            picker?.clearSelection?.();
        };
    }, [picker, selection]);

    useEffect(() => { void picker?.watchHover?.(); }, [picker]);

    const selectedPart = useSyncExternalStore(selection.subscribe, selection.getSnapshot, selection.getSnapshot);
    const pick = useEventCallback(async (at: Parameters<PageEditor['pick']>[0]): Promise<PageEditorPick> => {
        if (!picker) return unavailable;
        activeWrite.current = null;
        setWritingIn(null);
        const request = picker.pick(at);
        latestPick.current = request;
        const result = await request;
        if (latestSelection.current !== selection || latestPick.current !== request) return unavailable;
        selection.select(result.kind === 'picked' ? result.part : null);
        return result;
    });
    const clearSelection = useEventCallback(() => {
        latestPick.current = null;
        activeWrite.current = null;
        setWritingIn(null);
        picker?.clearSelection?.();
        selection.select(null);
    });

    const readSnapshot = source?.getSnapshot ?? readEmptyDraft;
    const snapshot = useSyncExternalStore(source?.subscribe ?? subscribeEmpty, readSnapshot, readSnapshot);
    const readPreview = preview?.getSnapshot ?? readEmptyPreview;
    const previewSnapshot = useSyncExternalStore(preview?.subscribe ?? subscribeEmpty, readPreview, readPreview);
    const readAgentTurn = session?.getSnapshot ?? readNull;
    const agentTurn = useSyncExternalStore(session?.subscribe ?? subscribeEmpty, readAgentTurn, readAgentTurn);
    const deviceShown = view?.previewDevice ?? 'computers';
    const countVersions = view?.countVersions;
    const [countSelection, setCountSelection] = useState<PageEditorPublishedVersion>();
    const selectedVersion = countVersions?.find(version => version === countSelection);
    const activeVersionId = countVersions ? selectedVersion?.id ?? 'today' : snapshot.activeVersionId;
    const applied = useRef<{ preview: Preview; entries: typeof snapshot.previewEntries; device: PageEditor['deviceShown'];
        version: typeof selectedVersion } | null>(null);
    const applyPreview = useEventCallback((entries: typeof snapshot.previewEntries) => {
        if (!preview) return;
        if (applied.current?.preview === preview && applied.current.entries === entries
            && applied.current.device === deviceShown && applied.current.version === selectedVersion) return;
        applied.current = { preview, entries, device: deviceShown, version: selectedVersion };
        void preview.apply(countVersions ? entries.filter(entry => entry.payload.kind === 'event') : entries,
            deviceShown, selectedVersion?.page);
    });
    useEffect(() => {
        applyPreview(snapshot.previewEntries);
    }, [applyPreview, deviceShown, preview, selectedVersion, snapshot.previewEntries]);
    useEffect(() => {
        if (!preview) return;
        return () => {
            applied.current = null;
            if (preview.dispose) preview.dispose();
            else void preview.apply(emptyDraft.previewEntries, 'computers');
        };
    }, [preview]);

    const openManaged = useEventCallback(async (): Promise<PageEditorOperationResult> => {
        if (!view) return unavailable;
        const opening = reopenConnectedPageInManagedBrowser(view.browser, view.openTarget);
        if (!opening) return unavailable;
        return await opening ?? { kind: 'ok' };
    });
    const change = useEventCallback((command: PageEditorCommand) => {
        if (!source || !view) return;
        const by = { kind: 'person' as const, accountId: view.accountId };
        if (command.kind === 'setAllMatches' && command.all) {
            const part = selection.getSnapshot();
            if (part?.allTarget && isSamePart(part.target, command.partTarget)) {
                source.change({ ...command, allTarget: part.allTarget }, by);
            }
            return;
        }
        source.change(command, by);
    });
    const writeOnPage = useEventCallback(async (point: PageEditorPoint): Promise<PageEditorResult> => {
        const part = selection.getSnapshot();
        if (countVersions || !source || !picker?.write || !part?.words) return { kind: 'differentPart' };
        const before = source.getSnapshot();
        if (before.activeVersionId === 'today' || before.previewEntries !== before.draft.entries) return { kind: 'differentPart' };
        if (activeWrite.current?.selection === selection) {
            const active = activeWrite.current;
            await active.started;
            if (activeWrite.current === active) {
                await picker.pressWhileWriting?.(point);
                return { kind: 'ok' };
            }
            return { kind: 'differentPart' };
        }

        let finishStarting!: () => void;
        const started = new Promise<void>(resolve => { finishStarting = resolve; });
        const active = { selection, started };
        activeWrite.current = active;
        try {
            const result = await picker.write(point, () => {
                if (activeWrite.current === active) setWritingIn(selection);
                finishStarting();
            });
            if (activeWrite.current !== active || latestSelection.current !== selection) return unavailable;
            if (result.kind !== 'written') return result;
            const current = source.getSnapshot();
            if (current.activeVersionId !== before.activeVersionId) return { kind: 'changed' };
            const entries = partEntries(current.draft.entries, part);
            const previous = entries.find(entry => entry.payload.kind === 'text');
            change({ kind: 'put', entry: {
                id: previous?.id ?? randomUUID(),
                hidden: false,
                device: previous?.device ?? entries[0]?.device ?? 'both',
                partKind: part.kind,
                partName: part.partName,
                payload: { kind: 'text', target: part.target, text: result.text },
            } });
            return { kind: 'ok' };
        } finally {
            if (activeWrite.current === active) {
                activeWrite.current = null;
                setWritingIn(null);
            }
            finishStarting();
        }
    });
    const takeOutBlocked = useEventCallback(() => {
        const { blocked } = previewSnapshot;
        if (blocked && blocked.what !== 'loader') change({ kind: 'hideCode', what: blocked.what });
    });
    const addVersion = useEventCallback(() => { if (!countVersions) source?.addVersion(); });
    const selectVersion = useEventCallback((id: PageEditorSelection) => {
        if (!countVersions) { source?.selectVersion(id); return; }
        const version = countVersions.find(version => version.id === id);
        if ((id !== 'today' && !version) || version === selectedVersion) return;
        clearSelection();
        setCountSelection(version);
    });
    const showToday = useEventCallback((held: boolean) => { if (!countVersions) source?.showToday(held); });

    const record = usePageEditorRecord(source, ready ? view?.record : undefined);
    const captureToday = ready ? view?.captureToday : undefined;
    const todayRequests = useRef<AbortController | null>(null);
    useLayoutEffect(() => {
        if (!captureToday) return;
        const cancellation = new AbortController();
        todayRequests.current = cancellation;
        return () => {
            todayRequests.current = null;
            cancellation.abort();
        };
    }, [captureToday, currentUrl, navigationKey, source]);
    const tryEvent = useEventCallback(async (entryId: string) => {
        if (!preview || !source) return unavailable;
        applyPreview(source.getSnapshot().previewEntries);
        return preview.tryEvent(entryId);
    });
    const picture = useEventCallback(async (versionId: PageEditorSelection) => {
        const capturedVersion = countVersions || snapshot.previewEntries === snapshot.draft.entries ? activeVersionId : 'today';
        if (capturedVersion === versionId) return await preview?.picture() ?? null;
        const signal = todayRequests.current?.signal;
        return versionId === 'today' && currentUrl && signal ? await captureToday?.(currentUrl, signal) ?? null : null;
    });
    const say = useEventCallback(async (text: string) => {
        if (!session) throw new Error('The Page Editor Session is unavailable.');
        const prepareDraft = view?.environmentId && view.projectSourceId
            ? record.prepareAgentDraft(view.environmentId, view.projectSourceId) : undefined;
        return session.say(text, selection.getSnapshot(), prepareDraft);
    });

    const putAwayTurn = useEventCallback((turnId: string) => session?.putAwayTurn(turnId));

    return {
        availability, openManaged, pick, selectedPart, clearSelection, deviceShown,
        writing: writingIn === selection, writeOnPage,
        selectedRect: selectedPart ? picker?.selectedRect ?? selection.rect : emptyRect,
        hoveredPart: picker?.hoveredPart ?? emptyRect,
        versions: countVersions ?? snapshot.versions, activeVersionId, draft: snapshot.draft,
        change, takeOutBlocked, addVersion, selectVersion, showToday, canUndo: snapshot.canUndo, canRedo: snapshot.canRedo,
        ...previewSnapshot, ...record, whereChoices,
        tryEvent, picture, say, agentTurn, putAwayTurn,
    };
}

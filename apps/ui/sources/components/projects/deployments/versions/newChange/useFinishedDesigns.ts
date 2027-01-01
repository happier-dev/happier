import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { v5 as uuidv5 } from 'uuid';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ARTIFACT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { projectWorkspaceRefV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { buildProjectNewSessionOrigin, buildProjectNewSessionSeed } from '@/components/projects/detail/projectRouteState';
import { openOrdinaryNewSessionSeed, type SessionAuthoringPresentation } from '@/components/sessions/new/newSessionSeedNavigation';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { sessionScreenSingular } from '@/components/navigation/root/sessionScreenSingular';
import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { storage } from '@/sync/domains/state/storageStore';
import { selectMostRecentSourceCheckout } from '@/sync/domains/workspaces/workspaceRefs';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { createFrontDoorActionExecute, readActionApprovalRequestCreatedError, requireActionSuccess, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { readProjectWorkspaceRefs } from '@/sync/store/domains/projectAccountRows';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { useWorkspaceRefsSelector } from '@/sync/store/hooks';
import { readReachableSourceCheckout } from '@/sync/store/useReachableSourceCheckout';

export type FinishedDesign = Readonly<{ id: string; title: string; pictureUris: readonly string[]; updatedAt: number }>;
type ListedFinishedDesign = FinishedDesign & Readonly<{ seq: number }>;
const NO_PICTURES: readonly string[] = [];
type PictureTheme = 'light' | 'dark';
const EMPTY: readonly ListedFinishedDesign[] = [];
type ExecuteDesignAction = (...args: Parameters<FrontDoorActionExecute>) => ReturnType<FrontDoorActionExecute>;

export async function readFinishedDesigns(execute: ExecuteDesignAction, projectKey: string,
    lifetime: ServerAccountScopeLifetime, signal: AbortSignal): Promise<readonly ListedFinishedDesign[]> {
    const { serverId, accountId } = lifetime.scope;
    const rows: ListedFinishedDesign[] = [];
    let cursor: string | undefined;
    do {
        throwIfAborted(signal);
        const result = await execute('artifact.list', { kind: DESIGN_WORK_ARTIFACT_KIND_V1, projectKey, sort: 'updated_desc',
            ...(cursor ? { cursor } : {}) }, { surface: 'ui', serverId, expectedAccountId: accountId, signal });
        requireActionSuccess(result);
        const page = ArtifactActionOutputSchemasV1['artifact.list'].parse(result.result);
        for (const { artifactId, availability, header, updatedAt, seq } of page.items) {
            if (!availability && typeof header.title === 'string') rows.push({ id: artifactId, title: header.title, pictureUris: NO_PICTURES, updatedAt, seq });
        }
        cursor = page.nextCursor;
    } while (cursor);
    throwIfAborted(signal);
    return rows;
}

export function useFinishedDesigns(lifetime: ServerAccountScopeLifetime | null, projectSourceId: string | null, picturesWanted: boolean): readonly FinishedDesign[] {
    const presented = useLayoutPresentationActive();
    const serverId = lifetime?.scope.serverId;
    const projectKey = useWorkspaceRefsSelector(refs => {
        const checkout = projectSourceId && serverId ? selectMostRecentSourceCheckout(refs, projectSourceId, serverId) : null;
        return checkout ? projectWorkspaceRefV1(checkout).projectKey : null;
    });
    const [snapshot, setSnapshot] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; projectKey: string; rows: readonly ListedFinishedDesign[];
    }> | null>(null);

    React.useEffect(() => {
        if (!presented || !lifetime?.isCurrent() || !projectKey) return;
        const execute = createFrontDoorActionExecute();
        let pending: AbortController | undefined;
        const refresh = () => {
            if (!lifetime.isCurrent()) return;
            pending?.abort();
            const controller = new AbortController();
            pending = controller;
            const settle = (rows: readonly ListedFinishedDesign[]) => {
                if (controller.signal.aborted || !lifetime.isCurrent()) return;
                setSnapshot(previous => {
                    const previousRows = previous?.lifetime === lifetime && previous.projectKey === projectKey ? previous.rows : undefined;
                    const retained = retainKeyedRows(previousRows, rows, row => row.id);
                    return previous && previousRows === retained ? previous : { lifetime, projectKey, rows: retained };
                });
            };
            void readFinishedDesigns(execute, projectKey, lifetime, controller.signal).then(settle, () => settle(EMPTY));
        };
        const unsubscribe = subscribeHomeAccountChange(refresh, { serverIds: [lifetime.scope.serverId],
            artifactKinds: [DESIGN_WORK_ARTIFACT_KIND_V1], includeCatchUpPending: 'recovery', reconnect: 'refresh' });
        const stop = () => { pending?.abort(); unsubscribe(); };
        const retirement = lifetime.onRetire(() => { stop(); setSnapshot(null); });
        refresh();
        return () => { stop(); retirement.dispose(); };
    }, [lifetime, presented, projectKey]);

    const rows = snapshot && snapshot.lifetime === lifetime && snapshot.projectKey === projectKey && lifetime?.isCurrent() ? snapshot.rows : EMPTY;
    return useFinishedDesignPictures(rows, lifetime, projectSourceId, projectKey, picturesWanted && presented);
}

function useFinishedDesignPictures(rows: readonly ListedFinishedDesign[], lifetime: ServerAccountScopeLifetime | null,
    projectSourceId: string | null, projectKey: string | null, wanted: boolean): readonly FinishedDesign[] {
    const { theme } = useUnistyles();
    const colorScheme = theme.dark ? 'dark' : 'light';
    const active = wanted && Platform.OS === 'web';
    // The inventory retains the same row for the same revision and releases it on replacement.
    const [cache] = React.useState(() => new WeakMap<ListedFinishedDesign, Partial<Record<PictureTheme, FinishedDesign>>>());
    const [pictures, setPictures] = React.useState<Readonly<{
        theme: PictureTheme; byRow: ReadonlyMap<ListedFinishedDesign, FinishedDesign>;
    }> | null>(null);

    React.useEffect(() => {
        if (!active || !lifetime?.isCurrent() || !projectSourceId || !projectKey || rows.length === 0) return;
        const controller = new AbortController();
        const { signal } = controller;
        const retirement = lifetime.onRetire(() => controller.abort());
        const execute = createFrontDoorActionExecute();
        const read = async () => {
            const byRow = new Map<ListedFinishedDesign, FinishedDesign>();
            for (const row of rows) {
                if (signal.aborted) return;
                const cached = cache.get(row) ?? {};
                let pictured = cached[colorScheme];
                if (!pictured) {
                    const pictureUris = await readFinishedDesignPictureUris(execute, row, projectSourceId, projectKey, lifetime, colorScheme, signal);
                    if (signal.aborted) return;
                    pictured = pictureUris.length ? { ...row, pictureUris } : row;
                    cached[colorScheme] = pictured;
                    cache.set(row, cached);
                }
                byRow.set(row, pictured);
            }
            if (!signal.aborted) setPictures({ theme: colorScheme, byRow });
        };
        void read();
        return () => { controller.abort(); retirement.dispose(); };
    }, [active, cache, colorScheme, lifetime, projectKey, projectSourceId, rows]);

    return React.useMemo(() => active && pictures?.theme === colorScheme
        ? rows.map(row => pictures.byRow.get(row) ?? row)
        : rows, [active, colorScheme, pictures, rows]);
}

async function readFinishedDesignPictureUris(execute: ExecuteDesignAction, row: ListedFinishedDesign, projectSourceId: string,
    projectKey: string, lifetime: ServerAccountScopeLifetime, theme: PictureTheme, signal: AbortSignal): Promise<readonly string[]> {
    try {
        const opened = await openFinishedDesign(execute, row.id, projectSourceId, projectKey, lifetime, signal);
        if (!opened.ok || opened.artifact.seq !== row.seq) return NO_PICTURES;
        const { compileSavedDesignCover } = await import('@happier-dev/plugins-design/saved-cover');
        throwIfAborted(signal);
        return compileSavedDesignCover(opened.artifact, opened.bytes, theme)
            .map(({ svg }) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    } catch {
        return NO_PICTURES;
    }
}

async function openFinishedDesign(execute: ExecuteDesignAction, id: string, projectSourceId: string,
    projectKey: string, lifetime: ServerAccountScopeLifetime, signal: AbortSignal) {
    const { serverId, accountId } = lifetime.scope;
    let bytes: Uint8Array | undefined;
    const result = await execute(ARTIFACT_GET_ACTION_ID_V1, { artifactId: id, projectSourceId }, {
        surface: 'ui', serverId, expectedAccountId: accountId, signal,
        artifactBinaryTransfer: { expectedHomeServerId: serverId, opened: (artifactId, opened) => {
            if (artifactId === id) bytes = opened;
        } },
    });
    throwIfAborted(signal);
    requireActionSuccess(result);
    const parsed = ArtifactActionOutputSchemasV1[ARTIFACT_GET_ACTION_ID_V1].safeParse(result.result);
    if (!parsed.success) return { ok: false, reason: 'invalid_action_output' } as const;
    const { artifact } = parsed.data;
    if (!artifact || artifact.artifactId !== id || artifact.provenance?.projectKey !== projectKey) {
        return { ok: false, reason: 'not_found' } as const;
    }
    return { ok: true, artifact, bytes } as const;
}

type BuildFinishedDesignContext = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    environmentId: string;
    navigateToSession?: (sessionId: string, scope: Readonly<{ serverId: string }>) => void | Promise<void>;
    presentation?: SessionAuthoringPresentation;
}>;

type BuildFinishedDesignResult = Readonly<{ kind: 'opened'; draftId: string } | { kind: 'session'; sessionId: string }
    | { kind: 'approvalNeeded'; approvalId: string } | { kind: 'outcomeUnknown' }
    | { kind: 'unavailable'; reason: string; failure?: ActionExecuteFailure }>;

export async function buildFinishedDesign(id: string, context: BuildFinishedDesignContext,
    execute: ExecuteDesignAction = createFrontDoorActionExecute()): Promise<BuildFinishedDesignResult> {
    const { lifetime, projectSourceId, environmentId } = context;
    const { serverId, accountId } = lifetime.scope;
    if (!lifetime.isCurrent()) return { kind: 'unavailable', reason: 'host_retired' };
    const artifactCheckout = selectMostRecentSourceCheckout(readProjectWorkspaceRefs(storage.getState()), projectSourceId, serverId);
    if (!artifactCheckout) return { kind: 'unavailable', reason: 'workspace_unavailable' };
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    const { signal } = controller;
    const actionContext = { surface: 'ui' as const, serverId, expectedAccountId: accountId, signal };
    try {
        const opened = await openFinishedDesign(execute, id, projectSourceId, projectWorkspaceRefV1(artifactCheckout).projectKey, lifetime, signal);
        if (!opened.ok) return { kind: 'unavailable', reason: opened.reason };
        const { artifact, bytes } = opened;
        const [
            { prepareSavedDesignVisitorTest },
            { prepareDesignVisitorTestHandoff, visitorTestImplementMessage },
            { readDesignHandoff },
        ] = await Promise.all([
            import('@happier-dev/plugins-design/saved-visitor-test'),
            import('@happier-dev/plugins-design/visitor-test'),
            import('@happier-dev/plugins-design/handoff-messages'),
        ]);
        throwIfAborted(signal);
        const visitorTest = prepareSavedDesignVisitorTest({ serverId, projectSourceId, environmentId }, artifact, bytes);
        if (!visitorTest) return { kind: 'unavailable', reason: 'design_content_unavailable' };
        const author = artifact.provenance?.savedBy;
        if (author?.kind === 'agent' && author.accountId === accountId && author.sessionId) {
            const sent = await execute(ACTION_INVOKE_ACTION_ID_V1, {
                action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.mixHandoff },
                input: prepareDesignVisitorTestHandoff(visitorTest, author.sessionId),
            }, actionContext);
            throwIfAborted(signal);
            if (!sent.ok) return isActionOutcomeUnknownErrorCodeV1(sent.errorCode) ? { kind: 'outcomeUnknown' }
                : { kind: 'unavailable', reason: sent.errorCode, failure: sent };
            const settled = readDesignHandoff(sent.result);
            if (settled.delivered && settled.session) {
                const { sessionId, serverId: sessionServerId } = settled.session;
                if (context.navigateToSession) {
                    await context.navigateToSession(sessionId, { serverId: sessionServerId });
                } else {
                    const { router } = await import('expo-router');
                    throwIfAborted(signal);
                    router.navigate(buildScopedSessionRouteHref({ sessionId, serverId: sessionServerId }),
                        { dangerouslySingular: sessionScreenSingular });
                }
                return { kind: 'session', sessionId };
            }
            if (settled.approvalPending) return { kind: 'approvalNeeded', approvalId: settled.approvalPending.artifactId };
            const failure = settled.failure;
            const receipt = settled.sendResult;
            if (receipt && 'status' in receipt && receipt.status === 'outcomeUnknown' || isActionOutcomeUnknownErrorCodeV1(failure?.errorCode)) {
                return { kind: 'outcomeUnknown' };
            }
            return failure ? { kind: 'unavailable', reason: failure.errorCode, failure }
                : { kind: 'unavailable', reason: 'operation_unavailable' };
        }
        const checkout = readReachableSourceCheckout(storage.getState(), projectSourceId, serverId)?.ref;
        if (!checkout) return { kind: 'unavailable', reason: 'workspace_unavailable' };
        const origin = buildProjectNewSessionOrigin({ scope: lifetime.scope,
            workspace: workspaceAddressFromRefV2(checkout), page: 'deployments', routeParams: {} });
        if (!origin) return { kind: 'unavailable', reason: 'origin_unavailable' };
        const handoff = visitorTestImplementMessage(visitorTest);
        const draftId = uuidv5(serverAccountScopedResourceKey(lifetime.scope, 'happier.design-visitor-test.draft.v1',
            handoff.attachments[0].value.key), uuidv5.URL);
        const resultDraft = await openOrdinaryNewSessionSeed({
            seed: { ...buildProjectNewSessionSeed(workspaceScopeFromProject(checkout, checkout.rootPath), origin),
                prompt: handoff.text, attachments: handoff.attachments },
            reuseDraftId: draftId,
            pluginId: DESIGN_PLUGIN_ID, scope: lifetime.scope, isCurrent: lifetime.isCurrent,
            signal, afterSend: 'open', presentation: context.presentation,
        });
        return resultDraft.kind === 'opened' ? resultDraft
            : { kind: 'unavailable', reason: 'reason' in resultDraft ? resultDraft.reason : 'navigation_unavailable' };
    } catch (error) {
        const approval = readActionApprovalRequestCreatedError(error);
        if (approval) return { kind: 'approvalNeeded', approvalId: approval.artifactId };
        return { kind: 'unavailable', reason: readActionErrorCodeV1(error) ?? (signal.aborted ? 'host_retired' : 'operation_unavailable') };
    } finally {
        retirement.dispose();
    }
}

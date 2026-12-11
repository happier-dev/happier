import type { ActivityAttentionItem, ActivityOverviewSnapshot, SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import type { ActivitySurfacePolicy, ActivitySurfacePrivacyMode } from '@/activity/attention/resolveActivitySurfacePolicy';
import { buildActivitySurfaceCountsViewModel } from '@/activity/presentation/buildActivitySurfaceCountsViewModel';
import { projectLocalActivityAskFacts } from '@happier-dev/protocol/activity/live/remoteUpdates';
import { readLiveActivityAskRequest } from '@/activity/presentation/buildLiveActivitySessionFacts';
import {
    buildActivitySurfaceViewModels,
    buildActivitySurfaceItemViewModels,
    resolvePrimaryActivitySurfaceTarget,
    type ActivitySurfaceCandidatePrivacyModeResolver,
} from '@/activity/presentation/buildActivitySurfaceViewModel';
import type { ActivitySurfaceSessionViewModel } from '@/activity/presentation/activitySurfaceViewModels';
import { buildOtherActivityItemForms, resolveActivitySurfaceSlots } from '@/activity/selection/resolveActivitySurfaceSlots';
import { t } from '@/text';
import { readSessionListIdentityFacts } from '@/components/sessions/shell/SessionListIdentity';
import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { readSessionListPresentationDisplay } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { resolveSessionContextLine } from '@/sync/domains/session/presentation/sessionContextPresentation';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { getSettledMachineDisplayName, type MachineNameSource } from '@/utils/sessions/machineDisplayNames';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { NotchBotFaces, PinnedDesktopOverlayConversation } from './notchBotTypes';

import type { DesktopActivityOverlaySource } from '../runtime/useDesktopActivityOverlaySource';
import type { DesktopOverlayPolicy } from '../runtime/resolveDesktopOverlayPolicy';
import { resolveDesktopOverlaySelectionSpec } from '../runtime/resolveDesktopOverlaySelectionSpec';
import { buildDesktopActivityOverlayCompletionSnapshots } from './snapshot/buildDesktopActivityOverlayCompletionSnapshots';
import { buildDesktopActivityOverlayOverviewFromSource } from './snapshot/buildDesktopActivityOverlayOverviewFromSource';
import { buildDesktopActivityOverlayQuotaSummarySnapshots } from './snapshot/buildDesktopActivityOverlayQuotaSummarySnapshots';
import { buildDesktopActivityOverlayRequestSnapshots } from './snapshot/buildDesktopActivityOverlayRequestSnapshots';
import type {
    DesktopActivityOverlayRequestSnapshot,
    DesktopActivityOverlaySnapshot,
    DesktopActivityOverlaySnapshotLabels,
    DesktopActivityOverlaySessionSnapshot,
} from './snapshot/desktopActivityOverlaySnapshotTypes';

export type {
    DesktopActivityOverlayCompletionStateSnapshot,
    DesktopActivityOverlayQuotaSummarySnapshot,
    DesktopActivityOverlayRequestSnapshot,
    DesktopActivityOverlaySnapshot,
    DesktopActivityOverlaySnapshotLabels,
    DesktopActivityOverlaySnapshotState,
    DesktopActivityOverlaySessionSnapshot,
} from './snapshot/desktopActivityOverlaySnapshotTypes';

function buildDesktopActivityOverlaySnapshotLabels(): DesktopActivityOverlaySnapshotLabels {
    return {
        sessionsTitle: t('tabs.sessions'),
        emptyTitle: t('components.emptySessionsTablet.noActiveSessions'),
    };
}

export type DesktopActivityOverlayMachineDisplays = Readonly<Record<string, Readonly<Record<string, MachineNameSource>>>>;

/**
 * Where an asking Session runs: its project and Machine, plus whatever else its context says. The Machine
 * name comes from the same resolver as the Machine pickers, told apart only from the other listed Machines
 * (owner 11-19: the "· 2f4e" suffix appears only when two listed Machines share a name). Null when neither
 * is known, so the row keeps its ordinary context line.
 */
function resolveAskerContextLine(
    candidate: SessionActivityAttention,
    machineId: string | null | undefined,
    machineDisplays: DesktopActivityOverlayMachineDisplays[string] | undefined,
    listedMachines: readonly MachineNameSource[],
    showHome: boolean,
): string | null {
    const machine = machineId ? machineDisplays?.[machineId] : undefined;
    const machineName = machine ? getSettledMachineDisplayName(machine, listedMachines) : null;
    if (!machineName && !candidate.context?.workspace) return null;
    const context = resolveSessionContextLine(candidate.context, { showWorkspace: true, showHome });
    return [context, machineName].filter(Boolean).join(' · ');
}

/**
 * The where-line facts decided once for the whole rendered list (owner 11-19): the Home speaks only when the
 * listed Sessions span more than one Home, and a Machine is told apart only from the other listed Machines.
 */
const EMPTY_LISTED_MACHINES: readonly MachineNameSource[] = Object.freeze([]);

function resolveDesktopActivityOverlayListWhere(
    candidates: readonly SessionActivityAttention[],
    machineDisplaysByServerId: DesktopActivityOverlayMachineDisplays | undefined,
): Readonly<{ showHome: boolean; listedMachinesByServerId: ReadonlyMap<string, readonly MachineNameSource[]> }> {
    const homes = new Set<string | null>();
    const listedSets = new Map<string, Set<MachineNameSource>>();
    for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        const serverId = candidate.address?.serverId ?? candidate.serverId ?? candidate.session.serverId ?? null;
        homes.add(serverId);
        if (!serverId || !machineDisplaysByServerId) continue;
        const serverDisplays = machineDisplaysByServerId[serverId];
        if (!serverDisplays) continue;
        const machineId = readSessionListIdentityFacts(candidate.session, candidate.presentationSource).machineId;
        const machine = machineId ? serverDisplays[machineId] : undefined;
        if (!machine) continue;
        let machines = listedSets.get(serverId);
        if (!machines) {
            machines = new Set();
            listedSets.set(serverId, machines);
        }
        machines.add(machine);
    }
    const listed = new Map<string, readonly MachineNameSource[]>();
    for (const [serverId, machines] of listedSets) {
        listed.set(serverId, Array.from(machines));
    }
    return { showHome: homes.size > 1, listedMachinesByServerId: listed };
}

function buildDesktopActivityOverlaySessionSnapshots(
    sessionViewModels: readonly ActivitySurfaceSessionViewModel[],
    candidates: readonly SessionActivityAttention[],
    requests: readonly DesktopActivityOverlayRequestSnapshot[],
    machineDisplaysByServerId: DesktopActivityOverlayMachineDisplays | undefined,
    where: ReturnType<typeof resolveDesktopActivityOverlayListWhere>,
    resolvePrivacyMode: ActivitySurfaceCandidatePrivacyModeResolver | undefined,
): readonly DesktopActivityOverlaySessionSnapshot[] {
    // A request snapshot exists only where the privacy gates let the ask itself show, so that one
    // decision also admits saying where it comes from.
    const requestsByAddress = new Map<string, DesktopActivityOverlayRequestSnapshot[]>();
    for (const request of requests) {
        if (!request.serverId) continue;
        const key = sessionAddressKey({ serverId: request.serverId, sessionId: request.sessionId });
        const addressed = requestsByAddress.get(key);
        if (addressed) addressed.push(request);
        else requestsByAddress.set(key, [request]);
    }
    const candidateByAddress = new Map<string, SessionActivityAttention>();
    const uniqueCandidateBySessionId = new Map<string, SessionActivityAttention | null>();
    for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        if (candidate.address) {
            candidateByAddress.set(sessionAddressKey(candidate.address), candidate);
        }
        const sid = candidate.sessionId;
        if (uniqueCandidateBySessionId.has(sid)) {
            uniqueCandidateBySessionId.set(sid, null);
        } else {
            uniqueCandidateBySessionId.set(sid, candidate);
        }
    }

    const resolveLegacyCandidate = (sessionId: string): SessionActivityAttention | undefined =>
        uniqueCandidateBySessionId.get(sessionId) ?? undefined;

    return sessionViewModels.map((viewModel) => {
        const address = viewModel.serverId
            ? sessionAddressKey({ serverId: viewModel.serverId, sessionId: viewModel.sessionId }) : null;
        const candidate = address
            ? candidateByAddress.get(address)
            : resolveLegacyCandidate(viewModel.sessionId);
        const identity = candidate ? readSessionListIdentityFacts(candidate.session, candidate.presentationSource) : null;
        const addressed = address ? requestsByAddress.get(address) : undefined;
        const reduced = candidate && resolvePrivacyMode?.(candidate) === 'status_only';
        const ask = candidate && (addressed || reduced) ? readLiveActivityAskRequest(candidate) : null;
        const projectedAsk = ask && addressed?.find(request => request.requestId === ask.id);
        const askerContext = candidate && viewModel.serverId && addressed
            ? resolveAskerContextLine(candidate, identity?.machineId, machineDisplaysByServerId?.[viewModel.serverId],
                where.listedMachinesByServerId.get(viewModel.serverId) ?? EMPTY_LISTED_MACHINES, where.showHome)
            : null;
        return {
            sessionId: viewModel.sessionId,
            serverId: viewModel.serverId,
            title: viewModel.title,
            subtitle: askerContext ?? viewModel.contextLine ?? viewModel.subtitle ?? null,
            statusText: viewModel.statusText ?? null,
            ...(viewModel.statusLabelKey && { statusLabelKey: viewModel.statusLabelKey }),
            previewText: viewModel.previewText ?? null,
            attentionState: viewModel.attentionState,
            ...(viewModel.executionRun && { executionRun: viewModel.executionRun }),
            ...(projectedAsk?.askHeadline && { askHeadline: projectedAsk.askHeadline }),
            ...(projectedAsk?.askSinceMs !== undefined && { askSinceMs: projectedAsk.askSinceMs }),
            ...(reduced && ask && projectLocalActivityAskFacts({ sinceMs: ask.createdAt }, 'status_only', false)),
            active: (candidate?.presentationSource?.lifecycle.active ?? candidate?.session.active) === true,
            updatedAt: viewModel.updatedAt,
            tone: candidate?.workStatus.tone ?? 'neutral',
            ...identity,
            botFace: candidate ? readSessionBotFaceFacts(candidate.presentationSource
                ? readSessionListPresentationDisplay(candidate.presentationSource) : candidate.session, viewModel.serverId ?? null) : null,
        };
    });
}

export function buildDesktopActivityOverlaySnapshot(params: Readonly<{
    source: DesktopActivityOverlaySource;
    sourceOverview?: ActivityOverviewSnapshot;
    activityPolicy: ActivitySurfacePolicy;
    desktopPolicy: DesktopOverlayPolicy;
    previousPrimaryAddress?: SessionAddress | null;
    previousPrimaryChangedAtMs?: number | null;
    nowMs?: number;
    resolveCandidatePrivacyMode?: ActivitySurfaceCandidatePrivacyModeResolver;
    resolveItemPrivacyMode?: (item: ActivityAttentionItem) => ActivitySurfacePrivacyMode | null;
    bots?: NotchBotFaces;
    conversation?: PinnedDesktopOverlayConversation | null;
    pinnedCandidate?: SessionActivityAttention;
    machineDisplaysByServerId?: DesktopActivityOverlayMachineDisplays;
}>): DesktopActivityOverlaySnapshot {
    const nowMs = params.nowMs ?? Date.now();
    const overview = params.sourceOverview ?? buildDesktopActivityOverlayOverviewFromSource({
        source: params.source,
        nowMs,
    });
    const selectionSpec = resolveDesktopOverlaySelectionSpec(params.desktopPolicy);
    const desktopTiming = overview.candidates[0]?.surfaceTiming?.desktopOverlay;
    const slots = resolveActivitySurfaceSlots({
        overview,
        selection: {
            ...selectionSpec,
            dwellMs: desktopTiming?.dwellMs ?? selectionSpec.dwellMs,
            staleAfterMs: desktopTiming?.staleAfterMs ?? selectionSpec.staleAfterMs,
        },
        previousPrimaryAddress: params.previousPrimaryAddress ?? null,
        previousPrimaryChangedAtMs: params.previousPrimaryChangedAtMs ?? null,
        nowMs,
    });
    const pinnedCandidate = params.conversation ? params.pinnedCandidate : undefined;
    // The pinned header reads this same row projection even outside the overview slots.
    const presentedCandidates = pinnedCandidate && !slots.selectedSessions.includes(pinnedCandidate)
        ? [...slots.selectedSessions, pinnedCandidate] : slots.selectedSessions;
    const where = resolveDesktopActivityOverlayListWhere(presentedCandidates, params.machineDisplaysByServerId);
    const selectedSessions = buildActivitySurfaceViewModels({
        candidates: presentedCandidates,
        showHome: where.showHome,
        policy: params.activityPolicy,
        showMachinePath: true,
        // Expanded detail uses the admitted privacy policy, never the retired collapsed-preview preference.
        showPreviewText: true,
        nowMs,
        resolveCandidatePrivacyMode: params.resolveCandidatePrivacyMode,
    });
    const requestSnapshots = buildDesktopActivityOverlayRequestSnapshots({
        candidates: presentedCandidates,
        audienceScopes: params.source.audienceScopes,
        resolveCandidatePrivacyMode: params.resolveCandidatePrivacyMode,
    });
    const desktopSessions = buildDesktopActivityOverlaySessionSnapshots(
        selectedSessions,
        presentedCandidates,
        [...requestSnapshots.permissionRequests, ...requestSnapshots.userQuestions],
        params.machineDisplaysByServerId,
        where,
        params.resolveCandidatePrivacyMode,
    );
    const quotaSummaries = buildDesktopActivityOverlayQuotaSummarySnapshots(params.source.quotaSummaries);
    const completionStates = buildDesktopActivityOverlayCompletionSnapshots({
        candidates: slots.selectedSessions,
        sessionViewModels: selectedSessions,
        nowMs,
    });
    const items = buildActivitySurfaceItemViewModels({ selectedCandidates: slots.selectedCandidates,
        policy: params.activityPolicy, resolveItemPrivacyMode: params.resolveItemPrivacyMode });
    const state = slots.selectedCandidates.length > 0 ? 'content' : 'idle';
    const otherItems = buildOtherActivityItemForms(slots, slots.selectedCandidates[0]);

    return {
        version: 1,
        generatedAt: nowMs,
        state,
        counts: overview.counts,
        summaryCounts: buildActivitySurfaceCountsViewModel(overview.counts),
        primary: desktopSessions[0] ?? null,
        sessions: desktopSessions,
        ...(items.length ? { items } : {}),
        ...(otherItems && { otherItems }),
        bots: params.bots ?? { faces: [], overflowCount: 0 },
        conversation: params.conversation ?? null,
        permissionRequests: requestSnapshots.permissionRequests,
        userQuestions: requestSnapshots.userQuestions,
        quotaSummaries,
        completionStates,
        defaultTarget: resolvePrimaryActivitySurfaceTarget(
            params.activityPolicy,
            desktopSessions[0]?.sessionId ?? null,
            desktopSessions[0]?.serverId ?? null,
        ),
        labels: buildDesktopActivityOverlaySnapshotLabels(),
    };
}

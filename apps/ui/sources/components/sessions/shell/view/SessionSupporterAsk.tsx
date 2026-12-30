import * as React from 'react';
import { Platform } from 'react-native';
import { z } from 'zod/mini';

import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';

import { closeSupporterAsk, readGithubStarStatus, starHappierOnGitHub } from '@/components/plans/githubStar/githubStarFlow';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { useVisibleModalKind } from '@/modal';
import { fetchSupporterAsk } from '@/sync/api/account/apiAccountPlan';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { readCostsCovered } from '@/sync/api/supporters/readCostsCovered';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { derivePendingRequestFlagsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { subscribeSessionSupporterAskSignal } from '@/sync/domains/session/realtime/sessionSupporterAskSignal';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { isSessionSurfaceVisible } from '@/sync/domains/session/sessionSurfaceVisibility';
import { isSupporterAskClosedOnDevice } from '@/sync/domains/state/planOfferDismissalUiState';
import { getStorage } from '@/sync/domains/state/storageStore';
import { useSessionOpenApproval } from '@/sync/store/hooks';
import { tracking } from '@/track';
import { isRuntimeActive, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import { isHostWindowFocused } from '@/utils/runtime/readHostWindowFocus';
import { HAPPIER_GITHUB_URL } from '@/utils/url/happierGithubUrl';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

import type { SessionSurfacePresenceSignal } from '../sessionSurfacePresence';
import { StarAskCard, type StarAskPresentation } from './StarAskCard';
import { StarAskCorner } from './StarAskCorner';
import { createStarAskMoment } from './starAskMoment';

type Card = Readonly<{ lifetime: ActiveServerAccountScopeLifetime; machineId: string | null; presentation: StarAskPresentation }>;
const moment = createStarAskMoment<StarAskPresentation | 'closed'>();
const statsSchema = z.object({ stars: z.int().check(z.positive()) });
const webActivity = ['keydown', 'pointerdown', 'wheel'] as const;

export const touchSessionSupporterAsk = moment.touch;

async function readStars(signal: AbortSignal) {
    try {
        const response = await fetch('https://stats.happier.dev/github.json', { signal });
        if (!response.ok) return null;
        const parsed = statsSchema.safeParse(await response.json());
        return parsed.success ? parsed.data.stars : null;
    } catch {
        return null;
    }
}

function watchActivity(textStore?: Readonly<{ subscribe(listener: () => void): () => void }>) {
    const stopRuntime = subscribeToRuntimeActiveChange(moment.touch, { includeWindowFocus: true });
    const host = Platform.OS === 'web' && typeof window !== 'undefined' ? window : null;
    for (const event of webActivity) host?.addEventListener(event, moment.touch, true);
    const stopText = Platform.OS !== 'web' ? textStore?.subscribe(moment.touch) : undefined;
    return () => {
        stopRuntime();
        for (const event of webActivity) host?.removeEventListener(event, moment.touch, true);
        stopText?.();
    };
}

export function SessionSupporterAsk({ sessionId, serverId, presence, textStore }: Readonly<{
    sessionId: string;
    serverId: string | null;
    presence: SessionSurfacePresenceSignal;
    textStore?: Readonly<{ subscribe(listener: () => void): () => void }>;
}>) {
    const router = useRouter();
    const visibleModal = useVisibleModalKind();
    const modal = React.useRef(visibleModal);
    React.useLayoutEffect(() => { modal.current = visibleModal; }, [visibleModal]);
    const waitsForAnswer = useSessionOpenApproval(serverId, sessionId) !== null;
    const waiting = React.useRef(waitsForAnswer);
    React.useLayoutEffect(() => { waiting.current = waitsForAnswer; }, [waitsForAnswer]);
    const [card, setCard] = React.useState<Card | null>(null);
    const [state, setState] = React.useState<'ready' | 'pending' | 'web' | 'done'>('ready');
    const clearCard = React.useCallback(() => setCard(null), []);

    React.useEffect(() => {
        if (!serverId || isEmbedWindowContext()) return;
        let armed = false;
        const unsubscribe = subscribeSessionSupporterAskSignal((sourceServerId, id, event) => {
            const currentAddress = id === sessionId && areServerProfileIdentifiersEquivalent(sourceServerId, serverId);
            if (event === 'task_started') {
                if (armed && (currentAddress ? presence.get().visible : isSessionSurfaceVisible(id, sourceServerId))) moment.disarm();
                return;
            }
            if (!currentAddress || !presence.get().visible) return;
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, sourceServerId)) return;
            const readSession = () => selectHomeQualifiedSession(getStorage().getState(), sessionId, sourceServerId, lifetime.scope.serverId);
            const session = readSession();
            if (session?.access?.level !== 'owner') return;
            const snapshot = getCachedServerFeaturesSnapshot({ serverId: sourceServerId });
            if (snapshot?.status !== 'ready' || readServerEnabledBit(snapshot.features, 'supporter') !== true) return;

            try {
                if (isSupporterAskClosedOnDevice('supporter_prompt', lifetime.scope.accountId)) return;
            } catch {
                return;
            }
            const machineId = resolveSessionMachineId(session.metadata);
            let detach: (() => void) | undefined;
            armed = moment.arm({
                accountId: lifetime.scope.accountId,
                active: () => lifetime.isCurrent() && presence.get().visible && presence.get().focused
                    && isRuntimeActive() && (Platform.OS !== 'web' || isHostWindowFocused()),
                eligible: () => {
                    const current = readSession();
                    if (current?.access?.level !== 'owner' || modal.current !== null || waiting.current) return false;
                    const pending = derivePendingRequestFlagsFromSession(current);
                    return !pending.hasPendingPermissionRequests && !pending.hasPendingUserActionRequests;
                },
                prepare: async (signal) => {
                    const { due, starClosed } = await fetchSupporterAsk(signal);
                    if (signal.aborted) return null;
                    if (!due || isSupporterAskClosedOnDevice(due, lifetime.scope.accountId)) {
                        // The next quiet turn can only bring the star card. Once that is closed, wait for the next app start.
                        return starClosed === true || isSupporterAskClosedOnDevice('star', lifetime.scope.accountId) ? 'closed' : null;
                    }
                    if (due === 'supporter_prompt') return { kind: due, covered: await readCostsCovered() };
                    const result = await readGithubStarStatus(lifetime, machineId, signal);
                    if (signal.aborted) return null;
                    if (result.status === 'starred') {
                        tracking?.capture('star_ask', { outcome: 'already_starred' });
                        void closeSupporterAsk(lifetime, 'star');
                        return 'closed';
                    }
                    if (result.status === 'unknown') throw new Error('GitHub star status unavailable');
                    return { kind: 'star', count: await readStars(signal), ...(result.status === 'unstarred' ? { login: result.login, source: result.source } : {}) };
                },
                show: (presentation) => {
                    if (presentation === 'closed') return;
                    if (presentation.kind === 'star') tracking?.capture('star_ask', { outcome: 'shown' });
                    setState('ready');
                    setCard({ lifetime, machineId, presentation });
                },
                onDisarm: () => {
                    armed = false;
                    detach?.();
                },
            });
            if (armed) {
                const stopActivity = watchActivity(textStore);
                const stopPresence = presence.subscribe(moment.touch);
                const retirement = lifetime.onRetire(moment.disarm);
                detach = () => {
                    stopActivity();
                    stopPresence();
                    retirement.dispose();
                };
            }
        });
        return () => {
            unsubscribe();
            if (armed) moment.disarm();
        };
    }, [presence, serverId, sessionId, textStore]);

    const lifetime = card?.lifetime;
    React.useEffect(() => {
        if (!lifetime) return;
        const subscription = lifetime.onRetire(clearCard);
        const stopPresence = presence.subscribe(() => { if (!presence.get().visible) clearCard(); });
        return () => { subscription.dispose(); stopPresence(); };
    }, [clearCard, lifetime, presence]);

    // A question that opens under the card has its buttons there: the card comes back once it is answered.
    if (!card || waitsForAnswer || !card.lifetime.isCurrent()) return null;
    const { presentation, machineId } = card;
    const admitted = card.lifetime;

    function dismiss() {
        if (presentation.kind === 'star') tracking?.capture('star_ask', { outcome: 'dismissed' });
        clearCard();
        void closeSupporterAsk(admitted, presentation.kind);
    }

    async function primary() {
        if (!admitted.isCurrent() || state === 'pending') return;
        if (presentation.kind === 'supporter_prompt') {
            clearCard();
            void closeSupporterAsk(admitted, presentation.kind);
            router.push({ pathname: SETTINGS_ROUTES.plan, params: { offer: 'supporter' } });
            return;
        }
        if (state === 'web' || !presentation.login || !machineId) {
            if (await openExternalUrl(HAPPIER_GITHUB_URL)) {
                tracking?.capture('star_ask', { outcome: 'opened_github' });
                clearCard();
                void closeSupporterAsk(admitted, 'star');
            }
            return;
        }
        setState('pending');
        try {
            const outcome = await starHappierOnGitHub(admitted, machineId, presentation.login);
            if (!admitted.isCurrent()) return;
            if (outcome?.status === 'starred') {
                tracking?.capture('star_ask', { outcome: 'starred' });
                setState('done');
                void closeSupporterAsk(admitted, 'star');
            } else if (outcome?.status === 'account_changed') {
                // The Machine's GitHub account changed since the card named it: name the new one and ask again,
                // unless the person closed the card while the star was in flight.
                const renamed: Card = { lifetime: admitted, machineId, presentation: { ...presentation, login: outcome.login, source: outcome.source } };
                setCard((current) => current === card ? renamed : current);
                setState('ready');
            } else {
                setState('web');
            }
        } catch {
            if (admitted.isCurrent()) setState('web');
        }
    }

    return (
        <StarAskCorner>
            <StarAskCard presentation={presentation} state={state} primary={() => void primary()} dismiss={dismiss} onThanksFinished={clearCard} />
        </StarAskCorner>
    );
}

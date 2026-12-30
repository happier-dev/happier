import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';

import { WEEKLY_STORAGE_REVIEW_PROMPT } from '@/components/automations/storage/weeklyStorageReviewTemplate';
import type { IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';

/**
 * The one catalogue of ready first requests. Home's suggestion cards and the ways of working (Start as in a new
 * Session and the composer's slash menu) read it. Using one only fills the composer: nothing is created, sent or scheduled.
 */
export type HomeStarterIntent = 'explain' | 'fixTest' | 'automation';
export type WayOfWorkingId = 'buildFeature' | 'fixBug' | 'keepHealthy' | 'answerCustomers' | 'research';

type HomeStarter = Readonly<{ intent: HomeStarterIntent; icon: IconName; text?: string }>;

/** Home's cards: tasks named without claiming any activity. */
export const HOME_STARTERS = {
    explain: { intent: 'explain', icon: 'folder' },
    fixTest: { intent: 'fixTest', icon: 'bug' },
    automation: { intent: 'automation', icon: 'timer', text: WEEKLY_STORAGE_REVIEW_PROMPT },
} as const satisfies Readonly<Record<HomeStarterIntent, HomeStarter>>;

type WayOfWorkingFacts = Readonly<{
    id: WayOfWorkingId;
    icon: IconName;
    /** The built-in Crew that does the same work with several agents; its starter owns the roster and the words. */
    crewStarterId?: 'dev-crew' | 'bug-squad' | 'research';
    /** What the way says is missing without GitHub; absent when it reads nothing from there. */
    withoutGitHub?: () => string;
}>;

const WAYS_OF_WORKING: readonly WayOfWorkingFacts[] = [
    { id: 'buildFeature', icon: 'hammer', crewStarterId: 'dev-crew' },
    { id: 'fixBug', icon: 'bug', crewStarterId: 'bug-squad' },
    { id: 'keepHealthy', icon: 'shield-check', withoutGitHub: () => t('homeComposer.ways.items.keepHealthy.withoutGitHub') },
    { id: 'answerCustomers', icon: 'chat-circle', withoutGitHub: () => t('homeComposer.ways.items.answerCustomers.withoutGitHub') },
    { id: 'research', icon: 'magnifying-glass', crewStarterId: 'research' },
];

export type WayOfWorking = Readonly<{
    id: WayOfWorkingId;
    icon: IconName;
    title: string;
    summary: string;
    request: string;
    result: string;
    needs?: SetupNeedsV1;
    crewStarterId?: WayOfWorkingFacts['crewStarterId'];
}>;

/** The ways of working in the reader's language. */
export function listWaysOfWorking(): readonly WayOfWorking[] {
    return WAYS_OF_WORKING.map(({ withoutGitHub, ...way }) => ({
        ...way,
        title: t(`homeComposer.ways.items.${way.id}.title`),
        summary: t(`homeComposer.ways.items.${way.id}.summary`),
        request: t(`homeComposer.ways.items.${way.id}.request`),
        result: t(`homeComposer.ways.items.${way.id}.result`),
        ...(withoutGitHub ? { needs: { software: [], mcpServers: [], connectedAccounts: [{
            key: 'github', name: 'GitHub', serviceId: 'github', requirement: 'optional' as const, purpose: '', skipConsequence: withoutGitHub(),
        }] } } : {}),
    }));
}

/**
 * The composer's text with a way's request under what is already typed, so nothing typed is lost and references keep
 * their place. A request put there before and left as it was gives way to the new one.
 */
export function putWayRequest(typed: string, request: string): string {
    const before = listWaysOfWorking().find((way) => typed.trimEnd().endsWith(way.request));
    const own = (before ? typed.trimEnd().slice(0, -before.request.length) : typed).trimEnd();
    return own.length > 0 ? `${own}\n\n${request}` : request;
}

import type { ConnectedReleaseRow } from '@/components/projects/deployments/versions/connectedReleaseRead';

export const VISITOR_CONNECTED_RELEASES = [
    {
        id: '18', title: 'Quicker checkout', provider: 'PostHog',
        url: 'https://us.posthog.com/project/7/feature_flags/18', kind: 'flags', state: 'enabled',
        sharePercent: 25, onlyFor: false, canSwitch: true, enabled: true,
    },
    {
        id: '21', title: 'Basket button wording', provider: 'PostHog',
        url: 'https://us.posthog.com/project/7/experiments/21', kind: 'experiments', state: 'running',
        sharePercent: null, onlyFor: true, canSwitch: false, enabled: true,
    },
] as const satisfies readonly ConnectedReleaseRow[];

import * as React from 'react';
import type { UiSurfaceNetworkPolicyV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import { Switch } from '@/components/ui/forms/Switch';
import { t } from '@/text';

export type PublicLinkNetworkConsequence = Readonly<{
    visualCount: number; networkVisualCount: number; policies: readonly UiSurfaceNetworkPolicyV1[];
}>;

function networkPolicyKey(policy: UiSurfaceNetworkPolicyV1): string {
    return JSON.stringify([policy.network, [...new Set(policy.networkOrigins)].sort()]);
}

/** Compare the effect the person reviewed, not content revisions or declaration order. */
export function hasSamePublicLinkNetworkPolicy(left: UiSurfaceNetworkPolicyV1, right: UiSurfaceNetworkPolicyV1): boolean {
    return networkPolicyKey(left) === networkPolicyKey(right);
}

export function describePublicLinkNetworkConsequence(value: PublicLinkNetworkConsequence): string {
    return [t('session.collaboration.pane.linkNetworkCount', { count: value.networkVisualCount, total: value.visualCount }),
        ...value.policies.map(policy => policy.network === 'open' ? t('session.collaboration.pane.linkNetworkOpen')
            : policy.networkOrigins.join(', '))].filter(Boolean).join(' · ');
}

/** The off choice's words, shared by the link card's options and an original Action approval. */
export function describePublicLinkNetworkChoice(label?: string): Readonly<{ title: string; description: string }> {
    return { title: t('session.collaboration.pane.linkNetworkOff'),
        // A label that is already a sentence is followed by the next one; a fact ("2 of 3 visuals") takes the dot.
        description: [label, t('session.collaboration.pane.linkNetworkConsequence')].filter(Boolean)
            .join(label && /[.。]$/u.test(label) ? ' ' : ' · ') };
}

/** The off switch itself; the link card and the approval each place it in their own anatomy. */
export function PublicLinkNetworkSwitch(props: Readonly<{
    networkOff: boolean; onNetworkOffChange: (off: boolean) => void; disabled?: boolean;
}>) {
    return <Switch testID="session-public-link-network-off" accessibilityLabel={t('session.collaboration.pane.linkNetworkOff')}
        value={props.networkOff} onValueChange={props.onNetworkOffChange} disabled={props.disabled} />;
}

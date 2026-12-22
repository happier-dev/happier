import * as React from 'react';
import type { UiSurfaceNetworkPolicyV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { t } from '@/text';

type PublicLinkNetworkConsequence = Readonly<{
    visualCount: number; networkVisualCount: number; policies: readonly UiSurfaceNetworkPolicyV1[];
}>;

function networkPolicyKey(policy: UiSurfaceNetworkPolicyV1): string {
    return JSON.stringify([policy.network, [...new Set(policy.networkOrigins)].sort()]);
}

/** Compare the effect the person reviewed, not content revisions or declaration order. */
export function hasSamePublicLinkNetworkPolicy(left: UiSurfaceNetworkPolicyV1, right: UiSurfaceNetworkPolicyV1): boolean {
    return networkPolicyKey(left) === networkPolicyKey(right);
}

export function hasSamePublicLinkNetworkConsequence(left: PublicLinkNetworkConsequence, right: PublicLinkNetworkConsequence): boolean {
    return left.visualCount === right.visualCount && left.networkVisualCount === right.networkVisualCount
        && JSON.stringify([...new Set(left.policies.map(networkPolicyKey))].sort())
            === JSON.stringify([...new Set(right.policies.map(networkPolicyKey))].sort());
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

/** The off switch itself; the link card and the confirmation each place it in their own anatomy. */
export function PublicLinkNetworkSwitch(props: Readonly<{
    networkOff: boolean; onNetworkOffChange: (off: boolean) => void; disabled?: boolean;
}>) {
    return <Switch testID="session-public-link-network-off" accessibilityLabel={t('session.collaboration.pane.linkNetworkOff')}
        value={props.networkOff} onValueChange={props.onNetworkOffChange} disabled={props.disabled} />;
}

/**
 * The question before a link is issued or updated with visuals that can reach the network: the effect in full, the off
 * switch, then Cancel and Continue in the card's own footer.
 */
export function PublicLinkNetworkConfirmation(props: Readonly<{
    label: string; available: boolean; initiallyOff: boolean;
    defaultOff?: boolean;
    /** Something else the link will show to anyone who has it. */
    disclosure?: string | null;
    onConfirm: (networkOff: boolean) => void; onClose: () => void;
}> & Partial<Pick<CustomModalInjectedProps, 'setChrome'>>) {
    const [networkOff, setNetworkOff] = React.useState(props.defaultOff ?? props.initiallyOff);
    const copy = describePublicLinkNetworkChoice(props.label);
    const blocked = !props.available && !networkOff;
    const cancel = useEventCallback(() => props.onClose());
    const confirm = useEventCallback(() => {
        if (blocked) return;
        props.onConfirm(networkOff);
        props.onClose();
    });
    const footer = React.useMemo(() => (
        <ModalCardFooterActions cancel={{ onPress: cancel }}>
            <RoundButton testID="public-link-network-confirm" title={t('common.continue')} disabled={blocked} onPress={confirm} />
        </ModalCardFooterActions>
    ), [blocked, cancel, confirm]);
    const chrome = React.useMemo(() => ({
        kind: 'card' as const, title: t('session.sharing.publicLink'), phonePresentation: 'sheet' as const, footer,
    }), [footer]);
    useModalCardChrome(props.setChrome, chrome);
    return <View style={styles.body}>
        {props.disclosure ? <Text variant="body" style={styles.text}>{props.disclosure}</Text> : null}
        <View style={styles.choice}>
            <View style={styles.words}>
                <Text variant="body" emphasis="medium" style={styles.text}>{copy.title}</Text>
                <Text variant="meta" style={styles.consequence}>{copy.description}</Text>
            </View>
            <PublicLinkNetworkSwitch networkOff={networkOff} onNetworkOffChange={setNetworkOff} disabled={props.initiallyOff} />
        </View>
        {/* Without card chrome (an embedding host), the footer ends the body. */}
        {props.setChrome ? null : footer}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    // Card chrome pads only its header and footer; the body aligns with the title's edge.
    body: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s16, gap: theme.space.s12 },
    choice: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s16 },
    words: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    text: { color: theme.colors.text.primary },
    consequence: { color: theme.colors.text.secondary },
}));

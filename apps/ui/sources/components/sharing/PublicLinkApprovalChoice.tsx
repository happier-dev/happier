import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { presentApprovalFailure } from '@/components/tools/shell/approvals/approvalFailurePresentation';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { describePublicLinkNetworkChoice, describePublicLinkNetworkConsequence, PublicLinkNetworkSwitch } from './PublicLinkNetworkChoice';
import type { PublicLinkApprovalReading, PublicLinkApprovalReview } from './publicLinkApprovalPreparation';
import { describePublicLinkExpiry } from './publicLinkExpiry';
import { readPublicLinkApprovalRequest } from './publicLinkApprovalRequest';
import { useScopedSharingRead } from './sharePrincipalNames';

export type PublicLinkApprovalChoice = Readonly<{
    expiry: string;
    networkOff: boolean;
    setNetworkOff: (off: boolean) => void;
    /** The requester already asked for network access off; an approval never widens a request. */
    askedOff: boolean;
    reading: PublicLinkApprovalReading | null;
    resolving: boolean;
    failure: Readonly<{ error: unknown }> | null;
    retry: () => void;
    /** What Approve sends; null while nothing that was shown may be approved. */
    review: PublicLinkApprovalReview | null;
}>;

/** The network choice inside a public link's approval. Any other request, or one already answered, has none and reads nothing. */
export function usePublicLinkApprovalChoice(input: Readonly<{
    artifactId: string;
    /** The request while this viewer may answer it. */
    request: ApprovalRequest | null;
    serverId: string | null | undefined;
}>): PublicLinkApprovalChoice | null {
    const { artifactId } = input;
    const request = React.useMemo(() => readPublicLinkApprovalRequest(input.request), [input.request]);
    const { value: reading, resolving, failure, retry } = useScopedSharingRead(request ? artifactId : null, input.serverId ?? null,
        async (scope, signal, isCurrent) => {
            if (!request) return null;
            const { readPublicLinkApproval } = await import('./publicLinkApprovalPreparation');
            return await readPublicLinkApproval({ request, scope, signal, isCurrent });
        });
    const [chosen, setChosen] = React.useState<Readonly<{ artifactId: string; off: boolean }> | null>(null);
    const askedOff = request?.input.networkOff === true;
    const networkOff = askedOff || chosen?.artifactId === artifactId && chosen.off;
    return React.useMemo(() => request ? {
        expiry: request.input.expiresAt === undefined
            ? `${t('session.sharing.expiresIn')} ${t('session.sharing.days7')}`
            : describePublicLinkExpiry(request.input.expiresAt),
        networkOff, askedOff, reading, resolving, failure, retry,
        setNetworkOff: (off: boolean) => setChosen({ artifactId, off }),
        review: reading && (reading.consequence || networkOff) ? { networkOff, reading, reread: retry } : null,
    } : null, [request, artifactId, askedOff, failure, networkOff, reading, resolving, retry]);
}

/** Why Approve waits, for its hint; the choice itself says it on screen. */
export function readPublicLinkApprovalWithheldHint(choice: PublicLinkApprovalChoice): string {
    return choice.resolving ? t('common.loading') : readFailure(choice);
}

function readFailure(choice: PublicLinkApprovalChoice): string {
    return choice.failure ? presentApprovalFailure(choice.failure.error).reason : t('session.collaboration.pane.linkNetworkUnknown');
}

/** The off switch with what it changes, and what else the link shows: a section of the approval's page, or a field of its card. */
export function PublicLinkApprovalChoiceField(props: Readonly<{
    choice: PublicLinkApprovalChoice; disabled?: boolean; onCard?: boolean;
}>) {
    const { choice } = props;
    const consequence = choice.reading?.consequence;
    // While it is read, the usual sentence holds the place it will take.
    const label = consequence ? consequence.visualCount === 0 ? undefined : describePublicLinkNetworkConsequence(consequence)
        : choice.resolving ? describePublicLinkNetworkConsequence({ visualCount: 1, networkVisualCount: 1, policies: [] }) : undefined;
    const copy = describePublicLinkNetworkChoice(label);
    const field = (
        <View style={styles.field} testID="approvals.public-link-network">
            <Text variant="body" style={styles.title}>{choice.expiry}</Text>
            {choice.reading?.disclosures.map(line => <Text key={line} variant="body" testID="approvals.public-link-disclosure"
                style={styles.title}>{line}</Text>)}
            <View style={styles.choice}>
                <View style={styles.words}>
                    <Text variant="body" emphasis="medium" style={styles.title}>{copy.title}</Text>
                    <View>
                        <Text variant="meta" aria-hidden={choice.resolving} style={[styles.consequence, choice.resolving && styles.held]}>
                            {copy.description}
                        </Text>
                        {choice.resolving ? <Text variant="meta" testID="approvals.public-link-network-loading"
                            style={[styles.consequence, styles.loading]}>{t('common.loading')}</Text> : null}
                    </View>
                </View>
                <PublicLinkNetworkSwitch networkOff={choice.networkOff} onNetworkOffChange={choice.setNetworkOff}
                    disabled={props.disabled || choice.askedOff} />
            </View>
            {!choice.resolving && !consequence ? <SurfaceStateCard testID="approvals.public-link-network-unknown" size="line" kind="error"
                title={readFailure(choice)} action={{ label: t('common.retry'), onPress: choice.retry }} /> : null}
        </View>
    );
    return props.onCard ? field
        : <ItemGroup title={t('session.sharing.publicLink')}><SectionContentRow>{field}</SectionContentRow></ItemGroup>;
}

const styles = StyleSheet.create((theme) => ({
    field: { gap: theme.space.s8 },
    choice: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s16 },
    words: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    title: { color: theme.colors.text.primary },
    consequence: { color: theme.colors.text.secondary },
    held: { opacity: 0 },
    loading: { position: 'absolute', top: 0, left: 0 },
}));

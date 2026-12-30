import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import { HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1, type HomeMtlsMappingReviewV1 } from '@happier-dev/protocol/home/governance';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { NoticeLine } from '@/components/ui/lists/NoticeLine';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import type { FocusReturnRef } from '@/keyboard/focusReturn';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';

import { homeAdministrationAccountPath } from '../../governance/homeAdministrationRoutes';

type ImpactItem = HomeMtlsMappingReviewV1['impact']['items'][number];
type ReviewProps = Readonly<{
    serverId: string;
    canManageAccounts: boolean;
    /** The field people will be recognised by, as the card names it. */
    recogniseBy: string;
    /** Moving to fingerprints never carries a link over: only a new link under the new rule does. */
    startsFingerprints: boolean;
    viewerAccountId: string;
    review: HomeMtlsMappingReviewV1;
    onPage: (cursor: string) => Promise<HomeMtlsMappingReviewV1 | 'revision_conflict' | null>;
    onDecision: (confirmation: string | null) => void;
}>;

const TEST_ID = 'home-certificate-mapping-review';

function itemRemedy(reason: ImpactItem['reason'], startsFingerprints: boolean): string {
    switch (reason) {
        case 'collision': return t('homeGovernance.certificate.mappingReview.collision');
        case 'last_login': return t(startsFingerprints ? 'homeGovernance.certificate.mappingReview.lastLoginFingerprint' : 'homeGovernance.certificate.mappingReview.lastLogin');
        case 'team_required': return t('homeGovernance.certificate.mappingReview.teamRequired');
        case 'relink_required': return t(startsFingerprints ? 'homeGovernance.certificate.mappingReview.relinkFingerprint' : 'homeGovernance.certificate.mappingReview.relinkRequired');
        case null: return t('homeGovernance.certificate.mappingReview.updatesWithSave');
    }
}

function HomeCertificateMappingReviewSheet(props: ReviewProps & CustomModalInjectedProps) {
    const { serverId, canManageAccounts, startsFingerprints, viewerAccountId, onPage, onDecision, onClose, setChrome } = props;
    const [review, setReview] = React.useState(props.review);
    const [visibleCount, setVisibleCount] = React.useState(HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1);
    const [loadingPage, setLoadingPage] = React.useState(false);
    const [pageFailed, setPageFailed] = React.useState(false);
    const [impactChanged, setImpactChanged] = React.useState(false);
    const alive = React.useRef(false);
    const router = useRouter();
    const gutter = useFlowSheetGutterPx();
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);

    React.useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; };
    }, []);

    const choose = React.useCallback((confirmation: string | null) => {
        onDecision(confirmation);
        onClose();
    }, [onClose, onDecision]);

    const { confirmation, impact } = review;
    const { counts, items, nextCursor } = impact;
    const visibleItems = items.slice(0, visibleCount);
    const hasLocalPage = visibleCount < items.length;
    const loadMore = async () => {
        if (hasLocalPage) {
            setVisibleCount(count => count + HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1);
            return;
        }
        if (nextCursor === null || loadingPage || impactChanged) return;
        setLoadingPage(true);
        try {
            const page = await onPage(nextCursor);
            if (!alive.current) return;
            if (!page) {
                setPageFailed(true);
                return;
            }
            if (page === 'revision_conflict'
                || page.confirmation !== confirmation
                || !sameStrictJsonValue(page.impact.counts, counts)
                || page.impact.teamRequiresCertificate !== impact.teamRequiresCertificate) {
                setImpactChanged(true);
                return;
            }
            setPageFailed(false);
            const accountIds = new Set(items.map((item) => item.accountId));
            const mergedItems = [...items, ...page.impact.items.filter((item) => !accountIds.has(item.accountId))];
            setReview({ ...page, impact: { ...page.impact, items: mergedItems } });
            setVisibleCount(mergedItems.length);
        } finally {
            if (alive.current) setLoadingPage(false);
        }
    };

    const title = t('homeGovernance.certificate.mappingReview.title');
    const notReady = counts.needsAttention + counts.blocked;
    const subtitle = notReady > 0
        ? t('homeGovernance.certificate.mappingReview.notReady', { count: notReady })
        : t('homeGovernance.certificate.mappingReview.beforeSaving');
    React.useLayoutEffect(() => {
        setChrome?.({
            ...REVIEW_CHROME,
            title,
            subtitle,
            footer: (
                <ModalCardFooterActions note={notReady > 0 ? t('homeGovernance.certificate.mappingReview.untilThen') : undefined} cancel={{ testID: `${TEST_ID}-back`, title: t('common.back'), onPress: () => choose(null) }}>
                    <RoundButton
                        testID={`${TEST_ID}-confirm`}
                        title={t('common.save')}
                        disabled={!confirmation || impactChanged || loadingPage}
                        onPress={() => { if (confirmation && !impactChanged && !loadingPage) choose(confirmation); }}
                    />
                </ModalCardFooterActions>
            ),
        });
    }, [choose, confirmation, impactChanged, loadingPage, notReady, setChrome, subtitle, title]);

    // Whoever stands in the way first; those who move by themselves need nothing.
    const groups = [
        { status: 'blocked', count: counts.blocked, heading: t('homeGovernance.certificate.mappingReview.blocked', { count: counts.blocked }) },
        { status: 'needs_attention', count: counts.needsAttention, heading: t('homeGovernance.certificate.mappingReview.needsAttention', { count: counts.needsAttention }) },
        { status: 'automatic', count: counts.automatic, heading: t('homeGovernance.certificate.mappingReview.automatic', { count: counts.automatic }) },
    ] as const satisfies readonly Readonly<{ status: ImpactItem['status']; count: number; heading: string }>[];
    const facts = [{ label: t('homeGovernance.certificate.recogniseTitle'), value: props.recogniseBy }];
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]} testID={`${TEST_ID}-body`}>
            <HappierMetadata entries={facts} theme={pluginTheme} />
            {impact.teamRequiresCertificate ? (
                <NoticeLine testID={`${TEST_ID}-team`} iconName="warning-circle" iconColor={theme.colors.state.warning.foreground}
                    title={t('homeGovernance.certificate.mappingReview.teamRequired')} wrap />
            ) : null}
            {groups.filter((group) => group.count > 0).map((group) => (
                <View key={group.status} style={styles.group}>
                    <Text variant="body" emphasis="semiBold" accessibilityRole="header" style={styles.primary}>{group.heading}</Text>
                    {visibleItems.filter((item) => item.status === group.status).map((item) => {
                        const person = resolveAccountDisplayName({
                            profile: item.displayName ? { ...NO_PROFILE, name: item.displayName } : null,
                            accountId: item.accountId,
                            viewerAccountId,
                        });
                        return (
                            <View key={item.accountId} style={styles.person} testID={`${TEST_ID}-person:${item.accountId}`}>
                                <Avatar id={item.accountId} size={PERSON_MARK_PX} />
                                <View style={styles.personText}>
                                    {canManageAccounts && group.status !== 'automatic' ? (
                                        <TextLinkButton
                                            testID={`${TEST_ID}-open:${item.accountId}`}
                                            label={person.name}
                                            tone="strong"
                                            onPress={() => {
                                                choose(null);
                                                router.push(homeAdministrationAccountPath(serverId, item.accountId) as never);
                                            }}
                                        />
                                    ) : <Text variant="body" emphasis="semiBold" style={styles.primary}>{person.name}</Text>}
                                    {person.hint ? <Text variant="meta" style={styles.secondary}>{person.hint}</Text> : null}
                                    <Text variant="meta" style={styles.secondary}>{itemRemedy(item.reason, startsFingerprints)}</Text>
                                </View>
                            </View>
                        );
                    })}
                    {group.status === 'needs_attention' && !startsFingerprints ? (
                        <Text variant="meta" style={styles.secondary}>{t('homeGovernance.certificate.mappingReview.disconnectInstead')}</Text>
                    ) : null}
                    {group.status === 'needs_attention' ? (
                        <Text variant="meta" style={styles.secondary}>{t('homeGovernance.certificate.mappingReview.earlierChoice')}</Text>
                    ) : null}
                </View>
            ))}
            {impactChanged || pageFailed ? (
                <NoticeLine testID={`${TEST_ID}-failure`} iconName="warning-circle" iconColor={theme.colors.state.danger.foreground}
                    title={t(impactChanged ? 'homeSettings.page.conflictBody' : 'homeGovernance.certificate.mappingReview.pageFailed')} wrap />
            ) : null}
            {(hasLocalPage || nextCursor) && !impactChanged ? (
                <View style={styles.more}>
                    <RoundButton size="small" display="secondary" testID={`${TEST_ID}-load-more`} title={t('homeGovernance.loadMore')} loading={loadingPage} onPress={() => { void loadMore(); }} />
                </View>
            ) : null}
        </View>
    );
}

const PERSON_MARK_PX = 28;
/** The review carries only the person's display label. */
const NO_PROFILE = { name: null, firstName: null, lastName: null, username: null, avatarUrl: null } as const;

const styles = StyleSheet.create((theme) => ({
    body: { gap: theme.space.s16 },
    group: { gap: theme.space.s12 },
    person: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    personText: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    more: { alignItems: 'flex-start' },
    primary: { color: theme.colors.text.primary },
    secondary: { color: theme.colors.text.secondary },
}));

const REVIEW_CHROME = {
    kind: 'card',
    header: 'question',
    testID: TEST_ID,
    screenKey: 'mapping-impact',
    phonePresentation: 'sheet',
    scrollHost: 'bounded',
    bodyScroll: 'auto',
    dimensions: { size: 'md' },
} as const;

export function confirmHomeCertificateMapping({ focusReturnRef, ...props }: Omit<ReviewProps, 'onDecision'> & Readonly<{
    focusReturnRef?: FocusReturnRef;
}>): Promise<string | null> {
    return new Promise((resolve) => {
        Modal.show({
            component: HomeCertificateMappingReviewSheet,
            webPlacement: 'top',
            focusReturnRef,
            chrome: { ...REVIEW_CHROME, title: t('homeGovernance.certificate.mappingReview.title') },
            onHostUnmount: () => resolve(null),
            onRequestClose: () => resolve(null),
            props: { ...props, onDecision: resolve },
        });
    });
}

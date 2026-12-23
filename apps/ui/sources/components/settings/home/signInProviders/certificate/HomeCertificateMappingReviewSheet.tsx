import * as React from 'react';
import { View } from 'react-native';
import type { HomeMtlsMappingReviewV1 } from '@happier-dev/protocol/home/governance';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import type { FocusReturnRef } from '@/keyboard/focusReturn';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { t } from '@/text';

import { homeAdministrationAccountPath } from '../../governance/homeAdministrationRoutes';

type ImpactItem = HomeMtlsMappingReviewV1['impact']['items'][number];
type ReviewProps = Readonly<{
    serverId: string;
    canManageAccounts: boolean;
    review: HomeMtlsMappingReviewV1;
    onPage: (cursor: string) => Promise<HomeMtlsMappingReviewV1 | null>;
    onDecision: (confirmation: string | null) => void;
}>;

const TEST_ID = 'home-certificate-mapping-review';

function itemRemedy(reason: ImpactItem['reason']): string {
    switch (reason) {
        case 'collision': return t('homeGovernance.certificate.mappingReview.collision');
        case 'last_login': return t('homeGovernance.certificate.mappingReview.lastLogin');
        case 'team_required': return t('homeGovernance.certificate.mappingReview.teamRequired');
        case 'relink_required': return t('homeGovernance.certificate.mappingReview.relinkRequired');
        case null: return t('homeGovernance.certificate.mappingReview.updatesWithSave');
    }
}

function HomeCertificateMappingReviewSheet(props: ReviewProps & CustomModalInjectedProps) {
    const { serverId, canManageAccounts, onPage, onDecision, onClose, setChrome } = props;
    const [review, setReview] = React.useState(props.review);
    const [loadingPage, setLoadingPage] = React.useState(false);
    const [pageFailed, setPageFailed] = React.useState(false);
    const [impactChanged, setImpactChanged] = React.useState(false);
    const alive = React.useRef(false);
    const router = useRouter();
    const gutter = useFlowSheetGutterPx();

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
    const loadMore = async () => {
        if (nextCursor === null || loadingPage || impactChanged) return;
        setLoadingPage(true);
        try {
            const page = await onPage(nextCursor);
            if (!alive.current) return;
            if (!page) {
                setPageFailed(true);
                return;
            }
            if (page.confirmation !== confirmation
                || !sameStrictJsonValue(page.impact.counts, counts)
                || page.impact.teamRequiresCertificate !== impact.teamRequiresCertificate) {
                setImpactChanged(true);
                return;
            }
            setPageFailed(false);
            const accountIds = new Set(items.map((item) => item.accountId));
            setReview({ ...page, impact: { ...page.impact, items: [...items, ...page.impact.items.filter((item) => !accountIds.has(item.accountId))] } });
        } finally {
            if (alive.current) setLoadingPage(false);
        }
    };

    const title = t('homeGovernance.certificate.mappingReview.title');
    React.useLayoutEffect(() => {
        setChrome?.({
            ...REVIEW_CHROME,
            title,
            footer: (
                <ModalCardFooterActions cancel={{ testID: `${TEST_ID}-back`, title: t('common.back'), onPress: () => choose(null) }}>
                    <RoundButton
                        size="small"
                        testID={`${TEST_ID}-confirm`}
                        title={t('common.save')}
                        disabled={!confirmation || impactChanged || loadingPage}
                        onPress={() => { if (confirmation && !impactChanged && !loadingPage) choose(confirmation); }}
                    />
                </ModalCardFooterActions>
            ),
        });
    }, [choose, confirmation, impactChanged, loadingPage, setChrome, title]);

    const groupHeadings = {
        automatic: t('homeGovernance.certificate.mappingReview.automatic', { count: counts.automatic }),
        needs_attention: t('homeGovernance.certificate.mappingReview.needsAttention', { count: counts.needsAttention }),
        blocked: t('homeGovernance.certificate.mappingReview.blocked', { count: counts.blocked }),
    } satisfies Record<ImpactItem['status'], string>;
    return (
        <View style={{ paddingHorizontal: gutter }} testID={`${TEST_ID}-body`}>
            <Text variant="body">{t('homeGovernance.certificate.mappingReview.beforeSaving')}</Text>
            {impact.teamRequiresCertificate ? (
                <Text accessibilityRole="alert">{t('homeGovernance.certificate.mappingReview.teamRequired')}</Text>
            ) : null}
            {Object.entries(groupHeadings).map(([status, heading]) => (
                <View key={status}>
                    <Text variant="body" accessibilityRole="header">{heading}</Text>
                    {items.filter((item) => item.status === status).map((item) => (
                        <Item
                            key={item.accountId}
                            title={item.displayName ?? t('homeGovernance.certificate.mappingReview.unnamedAccount')}
                            subtitle={itemRemedy(item.reason)}
                            showChevron={canManageAccounts && status !== 'automatic'}
                            {...(canManageAccounts && status !== 'automatic' ? { onPress: () => {
                                choose(null);
                                router.push(homeAdministrationAccountPath(serverId, item.accountId) as never);
                            } } : {})}
                        />
                    ))}
                </View>
            ))}
            {impactChanged || pageFailed ? (
                <Text accessibilityRole="alert">{t(impactChanged ? 'homeSettings.page.conflictBody' : 'homeGovernance.certificate.mappingReview.pageFailed')}</Text>
            ) : null}
            {nextCursor && !impactChanged ? (
                <RoundButton size="small" display="inverted" testID={`${TEST_ID}-load-more`} title={t('homeGovernance.loadMore')} loading={loadingPage} onPress={() => { void loadMore(); }} />
            ) : null}
        </View>
    );
}

const REVIEW_CHROME = {
    kind: 'card',
    header: 'question',
    testID: TEST_ID,
    screenKey: 'mapping-impact',
    phonePresentation: 'sheet',
    scrollHost: 'bounded',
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

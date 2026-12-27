import * as React from 'react';
import { View } from 'react-native';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig, CustomModalInjectedProps } from '@/modal/types';
import type { AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { resolveAccountPlanStandingV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { t } from '@/text';

/** A Home limit's sheet opens as a flow sheet: the question, what holds the places, the quiet way out. */
export const PLAN_LIMIT_SHEET_CHROME: CustomModalChromeCardConfig = Object.freeze<CustomModalChromeCardConfig>({
    kind: 'card',
    header: 'question',
    phonePresentation: 'sheet',
    scrollHost: 'bounded',
    bodyScroll: 'auto',
    dimensions: { size: 'md' },
});

/** The plan's name for a limit's lead; null while the plan isn't known, so it never reads "Free" by mistake. */
export function readPlanLimitName({ data }: AccountPlanEntry): string | null {
    if (!data) return null;
    const standing = resolveAccountPlanStandingV1(data.plan);
    return standing.state === 'current' ? standing.plan.name : t('planSurface.free');
}

/** Deploy lab `f-h1` / `f-h2`. The rows are the caller's; each frees its own place through its existing Action. */
export function PlanLimitSheetFrame(props: Pick<CustomModalInjectedProps, 'setChrome' | 'onClose'> & Readonly<{
    testID: string;
    title: string;
    lead: string | null;
    note: string | null;
    children: React.ReactNode;
}>) {
    const { testID, title, lead, note, onClose, setChrome } = props;
    const router = useRouter();
    const gutter = useFlowSheetGutterPx();
    const plans = useFeatureEnabled('plans');
    useModalCardChrome(setChrome, React.useMemo(() => ({
        ...PLAN_LIMIT_SHEET_CHROME,
        testID,
        title,
        subtitle: lead,
        footer: (
            <ModalCardFooterActions note={note} cancel={{ title: t('planSurface.notNow'), onPress: onClose, testID: `${testID}.notNow` }}>
                {plans ? (
                    <RoundButton testID={`${testID}.plans`} size="small" display="secondary" title={t('planLimit.seePlans')} onPress={() => {
                        // The sheet can stand over the flow that was refused; both make way for the page.
                        Modal.hideAll();
                        router.push(SETTINGS_ROUTES.plan);
                    }} />
                ) : null}
            </ModalCardFooterActions>
        ),
    }), [lead, note, onClose, plans, router, testID, title]));
    return <View style={{ paddingHorizontal: gutter }}><ItemGroup>{props.children}</ItemGroup></View>;
}

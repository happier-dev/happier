import { useFeatureDecision, useFeatureDecisions } from '@/hooks/server/useFeatureDecision';
import { t } from '@/text';

type PlanSurfacePresentation = Readonly<{
    paidPlans: boolean;
    paidPlansResolved: boolean;
}>;

export type PlanSurfaceVisibility = PlanSurfacePresentation & Readonly<{
    /** The page, its Settings row and its routes exist only when one of the two bits is on. */
    visible: boolean;
    /** Plan limits and history (`plans` bit). */
    plans: boolean;
    /** The Supporter offer, ring and credits (`supporter` bit). */
    supporter: boolean;
    /** Both decisions are known; until then a direct route waits instead of redirecting. */
    resolved: boolean;
}>;

const PLAN_SURFACE_FEATURES = ['plans', 'supporter'] as const;

export function usePlanSurfaceVisibility(): PlanSurfaceVisibility {
    const availability = usePlanSurfaceAvailability();
    const presentation = usePlanSurfacePresentation(availability.plans);
    return { ...availability, ...presentation };
}

/** Both feature decisions fail closed, and only the plan presentation needs the paid-plan decision. */
export function usePlanSurfaceAvailability(
    scopeKind: 'main_selection' | 'runtime' = 'main_selection',
): Omit<PlanSurfaceVisibility, keyof PlanSurfacePresentation> {
    const { plans: plansDecision, supporter: supporterDecision } = useFeatureDecisions(PLAN_SURFACE_FEATURES, { scopeKind });
    const plans = plansDecision?.state === 'enabled';
    const supporter = supporterDecision?.state === 'enabled';
    return { visible: plans || supporter, plans, supporter, resolved: plansDecision != null && supporterDecision != null };
}

export function usePlanSurfacePresentation(plansEnabled: boolean): PlanSurfacePresentation {
    const decision = useFeatureDecision('plans.paid', { scopeKind: 'runtime' });
    return {
        paidPlans: plansEnabled && decision?.state === 'enabled',
        paidPlansResolved: !plansEnabled || decision != null,
    };
}

export type PlanSurfaceKind = 'paid' | 'supporter' | 'limits';

export function resolvePlanSurfaceKind({ paidPlans, supporter, isOfficialCloud }: Readonly<{
    paidPlans: boolean;
    supporter: boolean;
    isOfficialCloud: boolean;
}>): PlanSurfaceKind {
    if (paidPlans) return 'paid';
    return supporter && !isOfficialCloud ? 'supporter' : 'limits';
}

export function planSurfaceTitle(kind: PlanSurfaceKind): string {
    return kind === 'supporter' ? t('planSurface.titleSupport') : t('planSurface.titlePlans');
}

export function planSurfaceSubtitle(kind: PlanSurfaceKind): string {
    switch (kind) {
        case 'paid': return t('planSurface.rowSubtitlePlans');
        case 'supporter': return t('planSurface.rowSubtitleSupport');
        case 'limits': return t('artifacts.browser.storageView.settingsSubtitle');
    }
}

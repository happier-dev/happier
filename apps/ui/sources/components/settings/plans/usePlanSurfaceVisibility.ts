import { useFeatureDecision, useFeatureDecisions } from '@/hooks/server/useFeatureDecision';
import { t } from '@/text';

export type PlanSurfaceVisibility = Readonly<{
    /** The page, its Settings row and its routes exist only when one of the two bits is on. */
    visible: boolean;
    /** Plan limits and history (`plans` bit). */
    plans: boolean;
    /** The Supporter offer, ring and credits (`supporter` bit). */
    supporter: boolean;
    paidPlans: boolean;
    /** Both decisions are known; until then a direct route waits instead of redirecting. */
    resolved: boolean;
}>;

const PLAN_SURFACE_FEATURES = ['plans', 'supporter'] as const;

export function usePlanSurfaceVisibility(): PlanSurfaceVisibility {
    const availability = usePlanSurfaceAvailability();
    const { paidPlans } = usePlanSurfacePresentation(availability.plans);
    return { ...availability, paidPlans };
}

/** Both feature decisions fail closed, and only the plan presentation needs the paid-plan decision. */
export function usePlanSurfaceAvailability(): Omit<PlanSurfaceVisibility, 'paidPlans'> {
    const { plans: plansDecision, supporter: supporterDecision } = useFeatureDecisions(PLAN_SURFACE_FEATURES);
    const plans = plansDecision?.state === 'enabled';
    const supporter = supporterDecision?.state === 'enabled';
    return { visible: plans || supporter, plans, supporter, resolved: plansDecision != null && supporterDecision != null };
}

export function usePlanSurfacePresentation(plansEnabled: boolean): Readonly<{ paidPlans: boolean }> {
    const decision = useFeatureDecision('plans.paid', { scopeKind: 'runtime' });
    return { paidPlans: plansEnabled && decision?.state === 'enabled' };
}

export function planSurfaceTitle(visibility: Pick<PlanSurfaceVisibility, 'paidPlans'>): string {
    return visibility.paidPlans ? t('planSurface.titlePlans') : t('planSurface.titleSupport');
}

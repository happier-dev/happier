import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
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

/**
 * The one decider for whether the Plans & Supporter surfaces exist on this server (PROGRAM, Gates).
 * Both bits fail closed: a missing or malformed bit hides everything and issues no plan read.
 */
export function usePlanSurfaceVisibility(): PlanSurfaceVisibility {
    const plansDecision = useFeatureDecision('plans');
    const supporterDecision = useFeatureDecision('supporter');
    const plans = plansDecision?.state === 'enabled';
    const supporter = supporterDecision?.state === 'enabled';
    const { paidPlans } = usePlanSurfacePresentation(plans);
    return { paidPlans, visible: plans || supporter, plans, supporter, resolved: plansDecision !== null && supporterDecision !== null };
}

export function usePlanSurfacePresentation(plansEnabled: boolean): Readonly<{ paidPlans: boolean }> {
    const decision = useFeatureDecision('plans.paid', { scopeKind: 'runtime' });
    return { paidPlans: plansEnabled && decision?.state === 'enabled' };
}

export function planSurfaceTitle(visibility: Pick<PlanSurfaceVisibility, 'paidPlans'>): string {
    return visibility.paidPlans ? t('planSurface.titlePlans') : t('planSurface.titleSupport');
}

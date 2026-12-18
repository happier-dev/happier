import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';

/** An unbound surface cannot borrow a different Home's Supporter feature. */
export function useSupporterRingsForHome(serverId: string | undefined): boolean {
    return useFeatureDecision(serverId ? 'supporter' : null, { scopeKind: 'spawn', serverId })?.state === 'enabled';
}

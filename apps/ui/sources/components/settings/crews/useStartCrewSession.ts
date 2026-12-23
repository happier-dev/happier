import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { openSessionAuthoringAction } from '@/sync/ops/actions/sessionAuthoringActions';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Start session on a Crew: the ordinary New Session draft opens with the Crew chosen, on the Home that Crew was read
 * from. Nothing starts until Send, which admits the lead. The authoring owner shows any refusal.
 */
export function useStartCrewSession({ binding, execute }: Pick<ReturnType<typeof useMountedActionExecution>, 'binding' | 'execute'>) {
    return useEventCallback((crewId: string) => {
        if (!binding) return;
        fireAndForget(openSessionAuthoringAction({ seed: { crewId } }, binding, { executeAction: execute }),
            { tag: 'useStartCrewSession' });
    });
}

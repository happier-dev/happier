import { useHomeArrivalPhase } from '@/components/hub/homeArrival';
import { usePendingSetupIntent } from '@/components/onboarding/state/usePendingSetupIntent';
import { usePendingTerminalConnect } from '@/hooks/session/usePendingTerminalConnect';
import { useOptionalModal } from '@/modal';

/**
 * Whether the person is in the middle of something the App itself put in front of them: arriving from Welcome,
 * a dialog or sheet, setting up, or pairing a computer. What the App shows without being asked waits for it.
 */
export function useStepOpenOverApp(): boolean {
    const arriving = useHomeArrivalPhase(phase => phase !== 'none');
    const dialogs = useOptionalModal()?.state.modals.length ?? 0;
    const setup = usePendingSetupIntent();
    const pairing = usePendingTerminalConnect();
    return arriving || dialogs > 0 || (setup !== null && setup.phase !== 'dismissed') || pairing !== null;
}

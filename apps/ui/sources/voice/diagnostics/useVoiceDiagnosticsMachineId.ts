import { useStorage } from '@/sync/domains/state/storage';
import { useVoiceExecutionMachineId } from '@/voice/credentials/useExecutionMachinePresentation';

import { selectVoiceDiagnosticsMachineId } from './capturePolicy';

export function useVoiceDiagnosticsMachineId(): string | null {
  const executionMachineId = useVoiceExecutionMachineId();
  return useStorage(
    state => selectVoiceDiagnosticsMachineId(state, executionMachineId),
    { machines: executionMachineId ? [executionMachineId] : [] },
  );
}

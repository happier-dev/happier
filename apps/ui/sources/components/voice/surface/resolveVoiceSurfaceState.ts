import type {
  VoiceMachineErrorPresentation,
} from '@/voice/runtime/machine/voiceConversationRuntimeTypes';
import type { VoiceAttemptPresentation } from '@happier-dev/protocol/voice/attemptPresentation';
import type {
  VoiceSessionMode,
  VoiceSessionPresentationState,
  VoiceSessionStatus,
} from '@/voice/session/types';

export type VoiceSurfaceState = VoiceAttemptPresentation['surfaceState'];

export function resolveVoiceSurfaceState(input: Readonly<{
  status: VoiceSessionStatus;
  mode: VoiceSessionMode;
  errorPresentation?: VoiceMachineErrorPresentation;
  presentationState?: VoiceSessionPresentationState;
  inputHeld?: boolean;
}>): VoiceSurfaceState {
  if (input.presentationState === 'ending') return 'ending';
  if (input.presentationState === 'reconnecting') return 'reconnecting';
  if (input.presentationState === 'interrupted') return 'interrupted';
  if (input.errorPresentation === 'permission_required') return 'permission_required';
  // A retryable terminal failure retains its notice and recovery in the
  // lifecycle snapshot. Keep it visible after capture has disconnected.
  if (input.status === 'disconnected'
    && (input.errorPresentation === 'notice' || input.errorPresentation === 'error')) return 'error';
  if (input.status === 'error') return 'error';
  if (input.status === 'connecting') return 'connecting';
  if (input.status !== 'connected') return 'idle';
  // The person holding to talk is the one being heard, whatever the reply before it was doing.
  if (input.inputHeld === true) return 'listening';
  if (input.mode === 'speaking') return 'speaking';
  // `transcribing` is a canonical mode of its own (`VoiceSessionMode`); collapsing it into
  // `thinking` made the surface report the assistant as reasoning while it was still turning the
  // user's speech into text.
  if (input.mode === 'transcribing') return 'transcribing';
  if (input.mode === 'thinking') return 'thinking';
  if (input.mode === 'listening') return 'listening';
  return 'live';
}

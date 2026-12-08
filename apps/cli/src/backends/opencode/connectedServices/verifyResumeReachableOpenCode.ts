import { CONNECTED_SERVICE_RESUME_CONVERSATION_GONE_REASONS } from '@happier-dev/protocol';
import type {
  VerifyResumeReachableInput,
  VerifyResumeReachableResult,
} from '@/backends/connectedServices/verifyResumeReachableTypes';

export async function verifyResumeReachableOpenCode(
  _input: VerifyResumeReachableInput,
): Promise<VerifyResumeReachableResult> {
  return {
    ok: false,
    reason: CONNECTED_SERVICE_RESUME_CONVERSATION_GONE_REASONS.opencodeStateNotShared,
  };
}

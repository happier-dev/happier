import {
  isVoicePromptHotPathSpec,
  listVoiceActionBlockSpecs,
  listVoiceSdkSafeToolActionSpecs,
  listVoiceToolActionSpecs,
} from '@happier-dev/protocol/actions/actionSpecs';
import { VOICE_ACTION_FUNCTION_NAME } from '@happier-dev/protocol/voice/actions';

export {
  isVoicePromptHotPathSpec,
  listVoiceActionBlockSpecs,
  listVoiceSdkSafeToolActionSpecs,
  listVoiceToolActionSpecs,
};

export function getVoiceActionFunctionName(): string {
  return VOICE_ACTION_FUNCTION_NAME;
}

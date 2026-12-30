import { OPENAI_COMPAT_STT_DIRECT_SPEECH, OPENAI_COMPAT_TTS_DIRECT_SPEECH } from '../../voice/speech.js';
import { OPENAI_COMPAT_STT_PRESENTATION, OPENAI_COMPAT_TTS_PRESENTATION } from './entries.js';

export { VOICE_PROVIDER_PRESENTATIONS } from './entries.js';

export const DIRECT_SPEECH: readonly [
  Readonly<{ providerId: typeof OPENAI_COMPAT_STT_PRESENTATION.providerId; runtime: typeof OPENAI_COMPAT_STT_DIRECT_SPEECH }>,
  Readonly<{ providerId: typeof OPENAI_COMPAT_TTS_PRESENTATION.providerId; runtime: typeof OPENAI_COMPAT_TTS_DIRECT_SPEECH }>,
] = [
  { providerId: OPENAI_COMPAT_STT_PRESENTATION.providerId, runtime: OPENAI_COMPAT_STT_DIRECT_SPEECH },
  { providerId: OPENAI_COMPAT_TTS_PRESENTATION.providerId, runtime: OPENAI_COMPAT_TTS_DIRECT_SPEECH },
];

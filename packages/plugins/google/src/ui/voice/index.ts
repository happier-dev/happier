import { GOOGLE_GEMINI_DIRECT_SPEECH, GOOGLE_CLOUD_DIRECT_SPEECH } from '../../voice/speech.js';
import { GOOGLE_GEMINI_PRESENTATION, GOOGLE_CLOUD_PRESENTATION } from './entries.js';

export { VOICE_PROVIDER_PRESENTATIONS } from './entries.js';

export const DIRECT_SPEECH: readonly [
  Readonly<{ providerId: typeof GOOGLE_GEMINI_PRESENTATION.providerId; runtime: typeof GOOGLE_GEMINI_DIRECT_SPEECH }>,
  Readonly<{ providerId: typeof GOOGLE_CLOUD_PRESENTATION.providerId; runtime: typeof GOOGLE_CLOUD_DIRECT_SPEECH }>,
] = [
  { providerId: GOOGLE_GEMINI_PRESENTATION.providerId, runtime: GOOGLE_GEMINI_DIRECT_SPEECH },
  { providerId: GOOGLE_CLOUD_PRESENTATION.providerId, runtime: GOOGLE_CLOUD_DIRECT_SPEECH },
];

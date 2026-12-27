import { z } from '../../zodRuntimePolicy.js';
import { MAX_VOICE_TIMER_DELAY_MS } from './timing.js';

export const VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS = {
  silenceMs: 5000,
  minSpeechMs: 1000,
} as const;

export const VoiceHandsFreeSchema = z._default(z
    .object({
      enabled: z._default(z.boolean(), false),
      endpointing: z.prefault(z
        .object({
          silenceMs: z._default(z.number().check(z.int(), z.minimum(0), z.maximum(MAX_VOICE_TIMER_DELAY_MS)), VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs),
          minSpeechMs: z._default(z.number().check(z.int(), z.minimum(0), z.maximum(MAX_VOICE_TIMER_DELAY_MS)), VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs),
        }), {}),
    }), {
      enabled: false,
      endpointing: {
        silenceMs: VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs,
        minSpeechMs: VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs,
      },
    });

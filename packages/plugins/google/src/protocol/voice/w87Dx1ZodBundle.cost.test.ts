import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  GOOGLE_CLOUD_TTS_SETTINGS_DEFAULTS,
  GOOGLE_GEMINI_STT_SETTINGS_DEFAULTS,
  GoogleCloudTtsSettingsLegacySchema,
  GoogleCloudTtsSettingsSchema,
  GoogleGeminiSttSettingsLegacySchema,
  GoogleGeminiSttSettingsSchema,
} from './settings.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('google voice settings DX-1 zero-zod contract', () => {
  it('imports zero zod modules in settings.ts', () => {
    const source = readFileSync(join(here, 'settings.ts'), 'utf8');
    expect(source).not.toMatch(/from\s+['"]zod(?:\/[^'"]+)?['"]/u);
  });

  it('strictly rejects malformed Gemini STT and Cloud TTS settings', () => {
    expect(GoogleGeminiSttSettingsSchema.parse({ language: null })).toEqual(GOOGLE_GEMINI_STT_SETTINGS_DEFAULTS);
    expect(GoogleGeminiSttSettingsSchema.safeParse({ model: '   ' }).success).toBe(false);
    expect(GoogleGeminiSttSettingsSchema.safeParse({ model: 'a'.repeat(257) }).success).toBe(false);
    expect(GoogleGeminiSttSettingsSchema.safeParse({ model: 123 }).success).toBe(false);
    expect(GoogleGeminiSttSettingsSchema.safeParse({ extraKey: true }).success).toBe(false);
    expect(GoogleGeminiSttSettingsSchema.safeParse(null).success).toBe(false);
    expect(GoogleGeminiSttSettingsSchema.safeParse([]).success).toBe(false);
    expect(GoogleGeminiSttSettingsLegacySchema.safeParse({ language: '   ' }).success).toBe(false);

    expect(GoogleCloudTtsSettingsSchema.parse({ voiceName: null, languageCode: null, speakingRate: null, pitch: null }))
      .toEqual(GOOGLE_CLOUD_TTS_SETTINGS_DEFAULTS);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ format: 'ogg' }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ speakingRate: 0.24 }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ speakingRate: 4.01 }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ speakingRate: Number.NaN }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ speakingRate: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ pitch: -20.1 }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ pitch: 20.1 }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ pitch: '0' }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ unknownField: 1 }).success).toBe(false);
    expect(GoogleCloudTtsSettingsLegacySchema.safeParse({ speakingRate: Number.NaN }).success).toBe(false);
  });

  it('counts Unicode code points for Gemini STT and Cloud TTS length bounds', () => {
    expect(GoogleGeminiSttSettingsSchema.safeParse({ language: '😀'.repeat(64) }).success).toBe(true);
    expect(GoogleGeminiSttSettingsSchema.safeParse({ language: '😀'.repeat(65) }).success).toBe(false);
    expect(GoogleGeminiSttSettingsSchema.safeParse({ model: '😀'.repeat(256) }).success).toBe(true);
    expect(GoogleGeminiSttSettingsSchema.safeParse({ model: '😀'.repeat(257) }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ languageCode: '😀'.repeat(64) }).success).toBe(true);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ languageCode: '😀'.repeat(65) }).success).toBe(false);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ voiceName: '😀'.repeat(256) }).success).toBe(true);
    expect(GoogleCloudTtsSettingsSchema.safeParse({ voiceName: '😀'.repeat(257) }).success).toBe(false);
  });
});

type SafeParseResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: Error }>;

type StrictSchema<T> = Readonly<{
  safeParse(value: unknown): SafeParseResult<T>;
  parse(value: unknown): T;
}>;

function createStrictSchema<T>(
  validate: (value: unknown) => T | null,
  label: string,
): StrictSchema<T> {
  const safeParse = (value: unknown): SafeParseResult<T> => {
    const parsed = validate(value);
    if (parsed === null) {
      return { success: false, error: new Error(`Invalid ${label}`) };
    }
    return { success: true, data: parsed };
  };
  return Object.freeze({
    safeParse,
    parse(value: unknown): T {
      const result = safeParse(value);
      if (!result.success) throw result.error;
      return result.data;
    },
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function parseTrimmedString(value: unknown, minLen: number, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

function parseFiniteNumberInRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

export type GoogleGeminiSttSettingsLegacy = {
  apiKey: unknown;
  model: string;
  language: string | null;
};

export type GoogleGeminiSttSettings = {
  model: string;
  language: string;
};

export type GoogleCloudTtsSettingsLegacy = {
  apiKey: unknown;
  androidCertSha1: string | null;
  voiceName: string | null;
  languageCode: string | null;
  format: 'mp3' | 'wav';
  speakingRate: number | null;
  pitch: number | null;
};

export type GoogleCloudTtsSettings = {
  voiceName: string;
  languageCode: string;
  format: 'mp3' | 'wav';
  speakingRate: number;
  pitch: number;
};

const GEMINI_STT_KEYS: ReadonlySet<string> = new Set(['model', 'language']);
const CLOUD_TTS_KEYS: ReadonlySet<string> = new Set([
  'voiceName',
  'languageCode',
  'format',
  'speakingRate',
  'pitch',
]);

/** Read-only v1 migration input. Never use this schema for canonical writes. */
export const GoogleGeminiSttSettingsLegacySchema: StrictSchema<GoogleGeminiSttSettingsLegacy> =
  createStrictSchema((value) => {
    if (!isPlainRecord(value)) return null;
    const apiKey = value.apiKey === undefined ? null : value.apiKey;
    let model = 'gemini-2.5-flash';
    if (value.model !== undefined) {
      const parsed = parseTrimmedString(value.model, 1, 256);
      if (parsed === null) return null;
      model = parsed;
    }
    let language: string | null = null;
    if (value.language !== undefined && value.language !== null) {
      const parsed = parseTrimmedString(value.language, 1, 64);
      if (parsed === null) return null;
      language = parsed;
    }
    return { apiKey, model, language };
  }, 'GoogleGeminiSttSettingsLegacy');

export const GoogleGeminiSttSettingsSchema: StrictSchema<GoogleGeminiSttSettings> =
  createStrictSchema((value) => {
    if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, GEMINI_STT_KEYS)) return null;
    let model = 'gemini-2.5-flash';
    if (value.model !== undefined) {
      const parsed = parseTrimmedString(value.model, 1, 256);
      if (parsed === null) return null;
      model = parsed;
    }
    let language = '';
    if (value.language !== undefined && value.language !== null) {
      const parsed = parseTrimmedString(value.language, 0, 64);
      if (parsed === null) return null;
      language = parsed;
    }
    return { model, language };
  }, 'GoogleGeminiSttSettings');

/** Read-only v1 migration input. Never use this schema for canonical writes. */
export const GoogleCloudTtsSettingsLegacySchema: StrictSchema<GoogleCloudTtsSettingsLegacy> =
  createStrictSchema((value) => {
    if (!isPlainRecord(value)) return null;
    const apiKey = value.apiKey === undefined ? null : value.apiKey;
    let androidCertSha1: string | null = null;
    if (value.androidCertSha1 !== undefined && value.androidCertSha1 !== null) {
      const parsed = parseTrimmedString(value.androidCertSha1, 1, 256);
      if (parsed === null) return null;
      androidCertSha1 = parsed;
    }
    let voiceName: string | null = null;
    if (value.voiceName !== undefined && value.voiceName !== null) {
      const parsed = parseTrimmedString(value.voiceName, 1, 256);
      if (parsed === null) return null;
      voiceName = parsed;
    }
    let languageCode: string | null = null;
    if (value.languageCode !== undefined && value.languageCode !== null) {
      const parsed = parseTrimmedString(value.languageCode, 1, 64);
      if (parsed === null) return null;
      languageCode = parsed;
    }
    let format: 'mp3' | 'wav' = 'mp3';
    if (value.format !== undefined) {
      if (value.format !== 'mp3' && value.format !== 'wav') return null;
      format = value.format;
    }
    let speakingRate: number | null = null;
    if (value.speakingRate !== undefined && value.speakingRate !== null) {
      const parsed = parseFiniteNumberInRange(value.speakingRate, 0.25, 4);
      if (parsed === null) return null;
      speakingRate = parsed;
    }
    let pitch: number | null = null;
    if (value.pitch !== undefined && value.pitch !== null) {
      const parsed = parseFiniteNumberInRange(value.pitch, -20, 20);
      if (parsed === null) return null;
      pitch = parsed;
    }
    return { apiKey, androidCertSha1, voiceName, languageCode, format, speakingRate, pitch };
  }, 'GoogleCloudTtsSettingsLegacy');

export const GoogleCloudTtsSettingsSchema: StrictSchema<GoogleCloudTtsSettings> =
  createStrictSchema((value) => {
    if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, CLOUD_TTS_KEYS)) return null;
    let voiceName = '';
    if (value.voiceName !== undefined && value.voiceName !== null) {
      const parsed = parseTrimmedString(value.voiceName, 0, 256);
      if (parsed === null) return null;
      voiceName = parsed;
    }
    let languageCode = '';
    if (value.languageCode !== undefined && value.languageCode !== null) {
      const parsed = parseTrimmedString(value.languageCode, 0, 64);
      if (parsed === null) return null;
      languageCode = parsed;
    }
    let format: 'mp3' | 'wav' = 'mp3';
    if (value.format !== undefined) {
      if (value.format !== 'mp3' && value.format !== 'wav') return null;
      format = value.format;
    }
    let speakingRate = 1;
    if (value.speakingRate !== undefined && value.speakingRate !== null) {
      const parsed = parseFiniteNumberInRange(value.speakingRate, 0.25, 4);
      if (parsed === null) return null;
      speakingRate = parsed;
    }
    let pitch = 0;
    if (value.pitch !== undefined && value.pitch !== null) {
      const parsed = parseFiniteNumberInRange(value.pitch, -20, 20);
      if (parsed === null) return null;
      pitch = parsed;
    }
    return { voiceName, languageCode, format, speakingRate, pitch };
  }, 'GoogleCloudTtsSettings');

export const GOOGLE_GEMINI_STT_SETTINGS_DEFAULTS: GoogleGeminiSttSettings = Object.freeze(
  GoogleGeminiSttSettingsSchema.parse({}),
);

export const GOOGLE_CLOUD_TTS_SETTINGS_DEFAULTS: GoogleCloudTtsSettings = Object.freeze(
  GoogleCloudTtsSettingsSchema.parse({}),
);

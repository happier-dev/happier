type SafeParseResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: Error }>;

const SUPPORTED_LANGUAGE_HINTS = [
  'en', 'ar-EG', 'ar-SA', 'ar-AE', 'bn', 'zh', 'fr', 'de', 'hi', 'id', 'it', 'ja',
  'ko', 'pt-BR', 'pt-PT', 'ru', 'es-MX', 'es-ES', 'tr', 'vi',
] as const;

type XaiLanguageHint = (typeof SUPPORTED_LANGUAGE_HINTS)[number];
const SUPPORTED_LANGUAGE_HINT_SET: ReadonlySet<string> = new Set(SUPPORTED_LANGUAGE_HINTS);

export type XaiRealtimeSettingsV1 = {
  model: { kind: 'pinned'; id: string } | { kind: 'moving_alias'; id: 'grok-voice-latest' };
  voice: { kind: 'catalog'; id: string } | { kind: 'custom'; id: string };
  instructions: string | null;
  reasoningEffort: 'high' | 'none';
  outputSpeed: number;
  transcription: {
    languageHint: XaiLanguageHint | null;
    keyterms: string[];
  };
  turnDetection: {
    mode: 'server_vad';
    threshold: number | null;
    silenceDurationMs: number | null;
    prefixPaddingMs: number | null;
    idleTimeoutMs: number | null;
  };
  resumptionEnabled: boolean;
};

export const XAI_REALTIME_DEFAULT_SETTINGS = Object.freeze({
  model: Object.freeze({ kind: 'pinned' as const, id: 'grok-voice-think-fast-2.0' }),
  voice: Object.freeze({ kind: 'catalog' as const, id: 'eve' }),
  instructions: '',
  reasoningEffort: 'high' as const,
  outputSpeed: 1,
  transcription: Object.freeze({ languageHint: null, keyterms: Object.freeze([] as string[]) }),
  turnDetection: Object.freeze({
    mode: 'server_vad' as const,
    threshold: null,
    silenceDurationMs: null,
    prefixPaddingMs: null,
    idleTimeoutMs: null,
  }),
  resumptionEnabled: false,
});

function createDefaultKeyterms(): string[] {
  return [...XAI_REALTIME_DEFAULT_SETTINGS.transcription.keyterms];
}

function createDefaultTranscriptionSettings(): XaiRealtimeSettingsV1['transcription'] {
  return {
    languageHint: XAI_REALTIME_DEFAULT_SETTINGS.transcription.languageHint,
    keyterms: createDefaultKeyterms(),
  };
}

const TOP_KEYS: ReadonlySet<string> = new Set([
  'model',
  'voice',
  'instructions',
  'reasoningEffort',
  'outputSpeed',
  'transcription',
  'turnDetection',
  'resumptionEnabled',
]);
const KIND_ID_KEYS: ReadonlySet<string> = new Set(['kind', 'id']);
const TRANSCRIPTION_KEYS: ReadonlySet<string> = new Set(['languageHint', 'keyterms']);
const TURN_DETECTION_KEYS: ReadonlySet<string> = new Set([
  'mode',
  'threshold',
  'silenceDurationMs',
  'prefixPaddingMs',
  'idleTimeoutMs',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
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

function parseFiniteInRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return null;
  return value;
}

function parseIntInRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return null;
  return value;
}

function parseKeyterms(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const trimmed = parseTrimmedString(raw, 1, 50);
    if (trimmed === null) return null;
    const norm = trimmed.toLocaleLowerCase('en-US');
    if (seen.has(norm)) return null;
    seen.add(norm);
    out.push(trimmed);
  }
  return out;
}

function safeParseXaiRealtimeSettingsV1(value: unknown): SafeParseResult<XaiRealtimeSettingsV1> {
  const fail = (): SafeParseResult<XaiRealtimeSettingsV1> => ({
    success: false,
    error: new Error('Invalid XaiRealtimeSettingsV1'),
  });
  if (!isPlainRecord(value) || !hasOnlyKeys(value, TOP_KEYS)) return fail();

  let model: XaiRealtimeSettingsV1['model'] = XAI_REALTIME_DEFAULT_SETTINGS.model;
  if (value.model !== undefined) {
    if (!isPlainRecord(value.model) || !hasOnlyKeys(value.model, KIND_ID_KEYS)) return fail();
    if (value.model.kind === 'pinned') {
      const id = parseTrimmedString(value.model.id, 1, 128);
      if (id === null) return fail();
      model = { kind: 'pinned', id };
    } else if (value.model.kind === 'moving_alias' && value.model.id === 'grok-voice-latest') {
      model = { kind: 'moving_alias', id: 'grok-voice-latest' };
    } else {
      return fail();
    }
  }

  let voice: XaiRealtimeSettingsV1['voice'] = XAI_REALTIME_DEFAULT_SETTINGS.voice;
  if (value.voice !== undefined) {
    if (!isPlainRecord(value.voice) || !hasOnlyKeys(value.voice, KIND_ID_KEYS)) return fail();
    if (value.voice.kind === 'catalog' || value.voice.kind === 'custom') {
      const id = parseTrimmedString(value.voice.id, 1, 256);
      if (id === null) return fail();
      voice = { kind: value.voice.kind, id };
    } else {
      return fail();
    }
  }

  let instructions: string | null = '';
  if (value.instructions === null) {
    instructions = null;
  } else if (value.instructions !== undefined) {
    const parsed = parseTrimmedString(value.instructions, 0, 10_000);
    if (parsed === null) return fail();
    instructions = parsed;
  }

  let reasoningEffort: 'high' | 'none' = 'high';
  if (value.reasoningEffort !== undefined) {
    if (value.reasoningEffort !== 'high' && value.reasoningEffort !== 'none') return fail();
    reasoningEffort = value.reasoningEffort;
  }

  let outputSpeed = 1;
  if (value.outputSpeed !== undefined) {
    const parsed = parseFiniteInRange(value.outputSpeed, 0.7, 1.5);
    if (parsed === null) return fail();
    outputSpeed = parsed;
  }

  let transcription: XaiRealtimeSettingsV1['transcription'] = createDefaultTranscriptionSettings();
  if (value.transcription !== undefined) {
    if (!isPlainRecord(value.transcription) || !hasOnlyKeys(value.transcription, TRANSCRIPTION_KEYS)) return fail();
    let languageHint: XaiLanguageHint | null = null;
    if (value.transcription.languageHint !== undefined && value.transcription.languageHint !== null) {
      if (typeof value.transcription.languageHint !== 'string'
        || !SUPPORTED_LANGUAGE_HINT_SET.has(value.transcription.languageHint)) return fail();
      languageHint = value.transcription.languageHint as XaiLanguageHint;
    }
    let keyterms = createDefaultKeyterms();
    if (value.transcription.keyterms !== undefined) {
      const parsed = parseKeyterms(value.transcription.keyterms);
      if (parsed === null) return fail();
      keyterms = parsed;
    }
    transcription = { languageHint, keyterms };
  }

  let turnDetection: XaiRealtimeSettingsV1['turnDetection'] = XAI_REALTIME_DEFAULT_SETTINGS.turnDetection;
  if (value.turnDetection !== undefined) {
    if (!isPlainRecord(value.turnDetection) || !hasOnlyKeys(value.turnDetection, TURN_DETECTION_KEYS)) return fail();
    const td = value.turnDetection;
    if (td.mode !== undefined && td.mode !== 'server_vad') return fail();
    let threshold: number | null = null;
    if (td.threshold !== undefined && td.threshold !== null) {
      threshold = parseFiniteInRange(td.threshold, 0.1, 0.9);
      if (threshold === null) return fail();
    }
    let silenceDurationMs: number | null = null;
    if (td.silenceDurationMs !== undefined && td.silenceDurationMs !== null) {
      silenceDurationMs = parseIntInRange(td.silenceDurationMs, 0, 10_000);
      if (silenceDurationMs === null) return fail();
    }
    let prefixPaddingMs: number | null = null;
    if (td.prefixPaddingMs !== undefined && td.prefixPaddingMs !== null) {
      prefixPaddingMs = parseIntInRange(td.prefixPaddingMs, 0, 10_000);
      if (prefixPaddingMs === null) return fail();
    }
    let idleTimeoutMs: number | null = null;
    if (td.idleTimeoutMs !== undefined && td.idleTimeoutMs !== null) {
      idleTimeoutMs = parseIntInRange(td.idleTimeoutMs, 1, 10 * 60_000);
      if (idleTimeoutMs === null) return fail();
    }
    turnDetection = { mode: 'server_vad', threshold, silenceDurationMs, prefixPaddingMs, idleTimeoutMs };
  }

  let resumptionEnabled = false;
  if (value.resumptionEnabled !== undefined) {
    if (typeof value.resumptionEnabled !== 'boolean') return fail();
    resumptionEnabled = value.resumptionEnabled;
  }

  return {
    success: true,
    data: {
      model,
      voice,
      instructions,
      reasoningEffort,
      outputSpeed,
      transcription,
      turnDetection,
      resumptionEnabled,
    },
  };
}

export const XaiRealtimeSettingsV1Schema = Object.freeze({
  safeParse: safeParseXaiRealtimeSettingsV1,
  parse(value: unknown): XaiRealtimeSettingsV1 {
    const res = safeParseXaiRealtimeSettingsV1(value);
    if (!res.success) throw res.error;
    return res.data;
  },
});

export const XAI_SUPPORTED_LANGUAGE_HINTS = SUPPORTED_LANGUAGE_HINTS;

type SafeParseResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: Error }>;

type StrictSchema<T> = Readonly<{
  safeParse(value: unknown): SafeParseResult<T>;
  parse(value: unknown): T;
}>;

function createSchema<T>(parser: (value: unknown) => T | null, label: string): StrictSchema<T> {
  const safeParse = (value: unknown): SafeParseResult<T> => {
    const data = parser(value);
    return data === null
      ? { success: false, error: new Error(`Invalid ${label}`) }
      : { success: true, data };
  };
  return Object.freeze({
    safeParse,
    parse(value: unknown): T {
      const res = safeParse(value);
      if (!res.success) throw res.error;
      return res.data;
    },
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const LABEL_MAX = 16 * 1024;

function parseOpaqueId(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 1 || value.length > 512 || value.trim().length === 0) return null;
  return value;
}

function parseLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > LABEL_MAX) return null;
  return trimmed;
}

export type CursorModelChoice = {
  value: string;
  name: string;
  description?: string;
};

export type CursorAvailableModelConfigOption = {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: 'select';
  currentValue: string;
  options: CursorModelChoice[];
};

export type CursorAvailableModel = {
  value: string;
  name: string;
  configOptions?: CursorAvailableModelConfigOption[];
};

function parseConfigOption(value: unknown): CursorAvailableModelConfigOption | null {
  if (!isPlainRecord(value)) return null;
  const id = parseOpaqueId(value.id);
  const name = parseLabel(value.name);
  if (id === null || name === null) return null;
  let description: string | undefined;
  if (value.description !== undefined) {
    if (typeof value.description !== 'string' || value.description.length > LABEL_MAX) return null;
    description = value.description;
  }
  let category: string | undefined;
  if (value.category !== undefined) {
    const parsed = parseOpaqueId(value.category);
    if (parsed === null) return null;
    category = parsed;
  }
  if (value.type !== 'select') return null;
  const currentValue = parseOpaqueId(value.currentValue);
  if (currentValue === null) return null;
  if (!Array.isArray(value.options) || value.options.length > 256) return null;
  const options: CursorModelChoice[] = [];
  for (const rawOpt of value.options) {
    if (!isPlainRecord(rawOpt)) return null;
    const optValue = parseOpaqueId(rawOpt.value);
    const optName = parseLabel(rawOpt.name);
    if (optValue === null || optName === null) return null;
    let optDescription: string | undefined;
    if (rawOpt.description !== undefined) {
      if (typeof rawOpt.description !== 'string' || rawOpt.description.length > LABEL_MAX) return null;
      optDescription = rawOpt.description;
    }
    const choice: CursorModelChoice = { value: optValue, name: optName };
    if (optDescription !== undefined) choice.description = optDescription;
    options.push(choice);
  }
  const out: CursorAvailableModelConfigOption = { id, name, type: 'select', currentValue, options };
  if (description !== undefined) out.description = description;
  if (category !== undefined) out.category = category;
  return out;
}

function parseAvailableModel(value: unknown): CursorAvailableModel | null {
  if (!isPlainRecord(value)) return null;
  const modelValue = parseOpaqueId(value.value);
  const name = parseLabel(value.name);
  if (modelValue === null || name === null) return null;
  let configOptions: CursorAvailableModelConfigOption[] | undefined;
  if (value.configOptions !== undefined) {
    if (!Array.isArray(value.configOptions) || value.configOptions.length > 128) return null;
    configOptions = [];
    for (const rawOpt of value.configOptions) {
      const parsed = parseConfigOption(rawOpt);
      if (parsed === null) return null;
      configOptions.push(parsed);
    }
  }
  const out: CursorAvailableModel = { value: modelValue, name };
  if (configOptions !== undefined) out.configOptions = configOptions;
  return out;
}

export const cursorAvailableModelConfigOptionSchema: StrictSchema<CursorAvailableModelConfigOption> =
  createSchema(parseConfigOption, 'CursorAvailableModelConfigOption');

export const cursorAvailableModelSchema: StrictSchema<CursorAvailableModel> =
  createSchema(parseAvailableModel, 'CursorAvailableModel');

export const cursorListAvailableModelsResponseSchema: StrictSchema<{ models: CursorAvailableModel[] }> =
  createSchema((value) => {
    if (!isPlainRecord(value) || !Array.isArray(value.models) || value.models.length > 512) return null;
    const models: CursorAvailableModel[] = [];
    for (const raw of value.models) {
      const parsed = parseAvailableModel(raw);
      if (parsed === null) return null;
      models.push(parsed);
    }
    return { models };
  }, 'CursorListAvailableModelsResponse');

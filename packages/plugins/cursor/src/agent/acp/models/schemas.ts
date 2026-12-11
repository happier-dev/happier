import {
  createPlainValidator,
  isObjectRecord,
  parseBoundedString,
  type PlainValidator,
} from '@happier-dev/plugin-sdk/validation';
import {
  CURSOR_SHORT_TEXT_MAX,
  parseCursorOpaqueId,
  parseCursorShortText,
} from '../opaqueId.js';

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
  if (!isObjectRecord(value)) return null;
  const id = parseCursorOpaqueId(value.id);
  const name = parseCursorShortText(value.name);
  if (id === null || name === null) return null;
  let description: string | undefined;
  if (value.description !== undefined) {
    const bounded = parseBoundedString(value.description, 0, CURSOR_SHORT_TEXT_MAX);
    if (bounded === null) return null;
    description = bounded;
  }
  let category: string | undefined;
  if (value.category !== undefined) {
    const parsed = parseCursorOpaqueId(value.category);
    if (parsed === null) return null;
    category = parsed;
  }
  if (value.type !== 'select') return null;
  const currentValue = parseCursorOpaqueId(value.currentValue);
  if (currentValue === null) return null;
  if (!Array.isArray(value.options) || value.options.length > 256) return null;
  const options: CursorModelChoice[] = [];
  for (const rawOpt of value.options) {
    if (!isObjectRecord(rawOpt)) return null;
    const optValue = parseCursorOpaqueId(rawOpt.value);
    const optName = parseCursorShortText(rawOpt.name);
    if (optValue === null || optName === null) return null;
    let optDescription: string | undefined;
    if (rawOpt.description !== undefined) {
      const bounded = parseBoundedString(rawOpt.description, 0, CURSOR_SHORT_TEXT_MAX);
      if (bounded === null) return null;
      optDescription = bounded;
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
  if (!isObjectRecord(value)) return null;
  const modelValue = parseCursorOpaqueId(value.value);
  const name = parseCursorShortText(value.name);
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

export const cursorAvailableModelConfigOptionSchema: PlainValidator<CursorAvailableModelConfigOption> =
  createPlainValidator(parseConfigOption, 'CursorAvailableModelConfigOption');

export const cursorAvailableModelSchema: PlainValidator<CursorAvailableModel> =
  createPlainValidator(parseAvailableModel, 'CursorAvailableModel');

export const cursorListAvailableModelsResponseSchema: PlainValidator<{ models: CursorAvailableModel[] }> =
  createPlainValidator((value) => {
    if (!isObjectRecord(value) || !Array.isArray(value.models) || value.models.length > 512) return null;
    const models: CursorAvailableModel[] = [];
    for (const rawModel of value.models) {
      const parsed = parseAvailableModel(rawModel);
      if (parsed === null) return null;
      models.push(parsed);
    }
    return { models };
  }, 'CursorListAvailableModelsResponse');

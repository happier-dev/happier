import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';

/**
 * What one place chose, and nothing else. An id or value of a newer release stays in the record; the chooser
 * reads a value through its declaration, and the edit that sets one validates it.
 */
export const LeveledSettingChoicesV1Schema = lazyZodSchema(() =>
  z.record(z.string().check(z.minLength(1)), StrictJsonValueSchema));
export type LeveledSettingChoicesV1 = z.infer<typeof LeveledSettingChoicesV1Schema>;

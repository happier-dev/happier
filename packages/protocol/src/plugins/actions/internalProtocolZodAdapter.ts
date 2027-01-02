/** Protocol-internal Mini projection of the neutral composable schema. */
import * as mini from '../../zodRuntimePolicy.js';
import { createProtocolComposableSchema, createProtocolStoredReadSchema, embedProtocolJsonSchema, normalizePluginJsonSchema, projectProtocolStoredReadJsonSchema, ProtocolValidationError, type ProtocolComposableSchema, type ProtocolJsonValue } from './protocolComposableSchema.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../../json/storedReadSchema.js';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { actionInputRefinementMessage } from '../../actions/executor/actionInputValidation.js';

import type {
  ProtocolSchemaSafeParseResult,
} from './jsonSchemaValidation.js';

// Keep the native container kind when JSON admission narrows its contents.
// Intersecting an object union with primitive JSON arms defeats TS object spreads.
type ProtocolJsonOutput<T> = T extends readonly unknown[] ? T & readonly ProtocolJsonValue[]
  : T extends object ? T & { readonly [key: string]: ProtocolJsonValue }
    : T & ProtocolJsonValue;

/**
 * Projects an incumbent parser; domain validation and JSON derivation stay with
 * that owner. Successful output also passed the composable owner's strict JSON
 * normalization, even when the native schema carries opaque internal values.
 */
export function projectZodProtocolSchema<TSchema extends mini.core.$ZodType>(
  schema: TSchema,
): ProtocolComposableSchema<mini.input<TSchema>, ProtocolJsonOutput<mini.output<TSchema>>>;
export function projectZodProtocolSchema<TSchema extends mini.core.$ZodType>(
  schema: TSchema,
): ProtocolComposableSchema<mini.input<TSchema>, mini.output<TSchema>> {
  // Parsing and native composition do not consume a JSON document. Give its
  // construction to the composable owner's memoized projection lifetime.
  const stored = createStoredReadSchema(schema);
  const parse = (input: unknown, retained: boolean): ProtocolSchemaSafeParseResult<mini.output<TSchema>> => {
    const parsed = mini.safeParse(retained ? stored : schema, input);
    return parsed.success
      ? { success: true, data: parsed.data }
      : { success: false, error: new ProtocolValidationError(parsed.error.issues.map(issue => ({
        code: issue.code,
        message: issue.message,
        path: issue.path.filter((part): part is string | number => typeof part === 'string' || typeof part === 'number'),
      }))) };
  };
  return createProtocolComposableSchema<mini.input<TSchema>, mini.output<TSchema>>(
    () => zodSchemaToJsonSchemaObject(schema, { target: 'draft-7' }),
    input => parse(input, false), false,
    // A native parser can express more than the neutral DSL can rehydrate.
    // Its existing stored projection owns both field dropping and constraints.
    input => parse(input, true),
  );
}

/**
 * This private adapter receives the neutral parser surface structurally. Its
 * typed signature retains concrete input/output projections without publishing
 * a validator identity through the neutral authoring API.
 */
type ProtocolComposableSchemaForZod<TInput, TOutput> = Readonly<{
  readonly jsonSchema: object;
  parse(value: TInput): TOutput;
  safeParse(value: unknown): ProtocolSchemaSafeParseResult<TOutput>;
  optional(): unknown;
  nullable(): unknown;
}>;

// Catalog parents repeatedly compose the same immutable neutral definitions.
// Share their one adapter by definition identity, never by JSON document shape.
const protocolZodFacades = new WeakMap<object, mini.ZodMiniType>();

/** Keeps Zod's default internals parameter out of declarations for parent schemas. */
export interface ProtocolZodSchema<TOutput, TInput> extends mini.ZodMiniType<TOutput, TInput> {}

export function asProtocolZod<TInput, TOutput>(
  schema: ProtocolComposableSchemaForZod<TInput, TOutput>,
  repairMessage?: string,
): ProtocolZodSchema<TOutput, TInput> {
  const existing = repairMessage === undefined ? protocolZodFacades.get(schema) : undefined;
  const repair = repairMessage === undefined ? undefined : actionInputRefinementMessage(repairMessage);
  // Each definition identity fixes the input/output projections of its adapter.
  if (existing) return existing as ProtocolZodSchema<TOutput, TInput>;
  const facade = mini.lazy(() => {
    const createAdapter = (safeParse: (value: unknown) => ProtocolSchemaSafeParseResult<TOutput>, projectJsonSchema: () => object) => {
      // An absent field reaches this bridge as undefined from every object option a parent union
      // tries. Its outcome is a fixed fact of this immutable definition; deciding it per row
      // allocated a strict-JSON refusal and a validation error each time.
      let absent: ProtocolSchemaSafeParseResult<TOutput> | undefined;
      function parseValue(value: unknown, context: mini.core.ParsePayload): TOutput {
        const parsed = value === undefined ? absent ??= safeParse(undefined) : safeParse(value);
        if (parsed.success) return parsed.data;
        context.issues.push({
          code: 'custom',
          input: value,
          ...(repair ?? { message: parsed.error.issues[0]?.message ?? 'Value does not match the canonical Protocol schema' }),
        });
        // Admission has failed. Preserve its original input for parent checks
        // explicitly opting in; no rejected value can become a parsed output.
        return value as unknown as TOutput;
      }
      // Input and output use the same wire contract. The neutral parser owns
      // validation and canonicalization in both directions.
      const adapter = mini.codec(mini.custom<unknown, TInput>(), mini.custom<TOutput>(), {
        decode: parseValue,
        encode: parseValue,
      });
      const parse = adapter._zod.parse;
      // A codec marks callback issues as aborted. Keep the existing forward
      // contract that a parent refinement can explicitly observe rejected input.
      function allowOptedInRefinements(result: mini.core.ParsePayload): mini.core.ParsePayload {
        if (result.aborted) delete result.aborted;
        return result;
      }
      adapter._zod.run = adapter._zod.parse = (payload, context) => {
        const keepAbortState = context.direction === 'backward' || payload.aborted || payload.issues.length > 0;
        const result = parse(payload, context);
        if (keepAbortState) return result;
        return result instanceof Promise ? result.then(allowOptedInRefinements) : allowOptedInRefinements(result);
      };
      // Each native adapter projects its own canonical write or stored-read
      // document only when a JSON exporter actually traverses it.
      adapter._zod.processJSONSchema = (_context, jsonSchema, params) => {
        // This is a fragment of the parent's document. Its exporter owns the
        // root dialect; the neutral owner stays an unchanged draft-07 document.
        const { $schema: _dialect, ...fragment } = normalizePluginJsonSchema(projectJsonSchema());
        Object.assign(jsonSchema, embedProtocolJsonSchema(fragment, params.path));
      };
      return adapter;
    };
    const adapter = createAdapter((value) => schema.safeParse(value), () => schema.jsonSchema);

    return defineStoredReadProjection<mini.core.$ZodType<TOutput, TInput>>(adapter, () => {
      // The incumbent portable-schema owner already derives additive-open/drop
      // readers; keep its constraints rather than introducing another validator.
      const stored = createProtocolStoredReadSchema(schema);
      return createAdapter((value) => stored.safeParse(value), () => projectProtocolStoredReadJsonSchema(schema.jsonSchema).document);
    });
  });
  if (repairMessage === undefined) protocolZodFacades.set(schema, facade);
  return facade;
}

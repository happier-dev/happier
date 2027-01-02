import * as z from '../zodRuntimePolicy.js';

import {
  getResolvedLazyDefinitionSource, getResolvedLazyDefinitionValue, lazyDefinition, lazyZodSchema,
} from '../lazyZodSchema.js';

type ReadPolicy = Readonly<{
  reads: WeakMap<z.core.$ZodType, z.core.$ZodType>;
  answer: boolean;
}>;
const stored: ReadPolicy = { reads: new WeakMap(), answer: false };
const answers: ReadPolicy = { reads: new WeakMap(), answer: true };
type CustomRead = () => z.core.$ZodType;
const storedCustomReads = new WeakMap<z.core.$ZodType, { read: CustomRead; storedOnly?: true }>();
const answerCustomReads = new WeakMap<z.core.$ZodType, CustomRead>();
const answerWrappers = new WeakMap<z.core.$ZodType, z.core.$ZodType>();
const answerSources = new WeakMap<z.core.$ZodType, z.core.$ZodType>();
const exactRun = Symbol('exactAnswerRun');
type AnswerParseContext = z.core.ParseContextInternal & { [exactRun]?: true };

/** Custom projections also apply to answers unless scoped to storage. */
export function defineStoredReadProjection<T extends z.core.$ZodType>(
  schema: T,
  read: () => z.core.$ZodType<z.core.output<T>>,
  options?: Readonly<{ storedOnly: true; answer?: () => z.core.$ZodType<z.core.output<T>> }>,
): T {
  storedCustomReads.set(schema, { read, storedOnly: options?.storedOnly });
  if (options?.answer) answerCustomReads.set(schema, options.answer);
  return schema;
}

/**
 * Projection of a canonical schema for retained reads. Known-field checks,
 * refinements and transforms remain intact; unknown object fields are dropped.
 * Admission boundaries use exact schemas unless the owning contract explicitly
 * negotiates a payload, as with Machine capability advertisements.
 * Zod 4's documented core definitions keep this derivation at one owner.
 */
export function createStoredReadSchema<T extends z.core.$ZodType>(schema: T): T {
  return readSchema(schema, stored);
}

/**
 * Merge a validated replacement into the persisted object. The writer owns
 * omissions for its declared fields. Fields edited by presence (such as an
 * extensible settings map) remain untouched until the request names them.
 */
export function replaceStoredObject(
  shape: Readonly<Record<string, unknown>>,
  previous: unknown,
  replacement: object | null,
  editByPresence: readonly string[] = [],
): Record<string, unknown> | null {
  const prior = previous !== null && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};
  const retained = Object.entries(prior).filter(([key]) => !Object.hasOwn(shape, key) || editByPresence.includes(key));
  if (replacement === null && retained.length === 0) return null;
  return { ...Object.fromEntries(retained), ...replacement };
}

/**
 * Reads an answer or pushed update that a Home sends. A newer Home may add a field this release does not know: the
 * reader leaves it out, instead of refusing the whole answer. What was readable before reads the same, at the same cost;
 * only a refused answer is read again through the projection above. Unknown words still refuse, because one may
 * restrict. Never use this for what a client sends, nor for sign-in, identity or encryption facts.
 */
export function answerReader<T extends z.ZodMiniType>(schema: T) {
  const readSchema = createAnswerReadSchema(schema);
  const safeParse = (value: unknown): z.core.util.SafeParseResult<z.output<T>> => z.safeParse(readSchema, value);
  return {
    safeParse,
    parse(value: unknown): z.output<T> {
      const read = safeParse(value);
      if (!read.success) throw read.error;
      return read.data;
    },
  };
}

/** Reads an encryption envelope or access proof exactly as declared. Add fields to a new version beside it. */
export function exactAnswerPart<T extends z.core.$ZodType>(schema: T): T {
  const read = () => part;
  // Stored data keeps the read contract of the schema itself, also when it is registered later.
  const storedRead = () => readSchema(schema, stored);
  const part = lazyDefinition(() => {
    void schema._zod;
    const source = getResolvedLazyDefinitionValue(schema);
    const processJSONSchema: NonNullable<z.core.$ZodType['_zod']['processJSONSchema']> = (context, _json, params) => {
      // The exact mark is local to reading. Reflection still shares the original schema's refs.
      context.seen.delete(exact);
      z.core.process(schema, context, {
        ...params, schemaPath: params.schemaPath.map(item => item === exact ? schema : item),
      });
      context.seen.set(exact, context.seen.get(schema)!);
    };
    const exact = Object.create(source, {
      _zod: {
        value: Object.create(source._zod, {
          processJSONSchema: { value: processJSONSchema },
          toJSONSchema: { value: undefined },
          parent: { value: undefined },
        }),
      },
    }) as T;
    // A containing lazy definition can expose the concrete instance directly.
    answerCustomReads.set(exact, read);
    storedCustomReads.set(exact, { read: storedRead });
    return exact;
  }, schema);
  answerCustomReads.set(part, read);
  storedCustomReads.set(part, { read: storedRead });
  return part;
}

/** Projects immediately when an enclosing reader already owns the refusal retry. */
export function projectAnswerReadSchema<T extends z.core.$ZodType>(schema: T): T {
  return readSchema(schema, answers);
}

/** Keeps the original schema for composition and reflection. Only a refused read needs a projection. */
export function createAnswerReadSchema<T extends z.core.$ZodType>(schema: T): T {
  const cached = answerWrappers.get(schema);
  if (cached) return cached as T;
  if (getAnswerSource(schema)) return schema;
  const wrapped = lazyZodSchema(() => {
    // Resolve the source on use and keep the native definition, methods and checks.
    void schema._zod;
    const source = getResolvedLazyDefinitionValue(schema);
    const internals = source._zod;
    const run = (payload: z.core.ParsePayload, context: AnswerParseContext) => {
      if (context[exactRun] || context.direction === 'backward') return internals.run(payload, context);
      // The exact pass of a composed answer must try all its exact union forms
      // before a wrapped member can project away fields belonging to a later form.
      const exactContext: AnswerParseContext = { ...context, [exactRun]: true };
      const input = payload.value;
      const result = internals.run(payload, exactContext);
      const retryIfRefused = (exact: z.core.ParsePayload) => exact.issues.length === 0
        ? exact
        : readSchema(schema, answers)._zod.run({ value: input, issues: [] }, exactContext);
      return result instanceof Promise ? result.then(retryIfRefused) : retryIfRefused(result);
    };
    // A Mini schema may already have memoized methods bound to the exact source.
    // Run those entry points against the answer's internals even when the source was read first.
    type Context = z.core.ParseContext<z.core.$ZodIssue>;
    const exact = Object.create(source, {
      _zod: { value: Object.create(internals, { run: { value: run } }) },
      parse: { configurable: true, writable: true, value: (input: unknown, context?: Context) => z.parse(exact, input, context) },
      safeParse: { configurable: true, writable: true, value: (input: unknown, context?: Context) => z.safeParse(exact, input, context) },
      parseAsync: { configurable: true, writable: true, value: (input: unknown, context?: Context) => z.parseAsync(exact, input, context) },
      safeParseAsync: { configurable: true, writable: true, value: (input: unknown, context?: Context) => z.safeParseAsync(exact, input, context) },
    }) as T;
    const metadata = z.globalRegistry.get(schema);
    if (metadata) z.globalRegistry.add(exact, metadata);
    return exact;
  });
  answerWrappers.set(schema, wrapped);
  answerSources.set(wrapped, schema);
  return wrapped;
}

function getAnswerSource(schema: z.core.$ZodType): z.core.$ZodType | undefined {
  const definition = getResolvedLazyDefinitionSource(schema);
  return answerSources.get(schema) ?? (definition && answerSources.get(definition));
}

/** An optional part of an answer that only presents. The answer reader treats an unreadable one as absent. */
export function optionalAnswerSection<T extends z.core.$ZodType>(schema: T): z.ZodMiniOptional<T> {
  const section = z.optional(schema);
  answerCustomReads.set(section, () => z.catch(z.optional(readSchema(schema, answers)), undefined));
  return section;
}

function readSchema<T extends z.core.$ZodType>(schema: T, policy: ReadPolicy): T {
  const { reads } = policy;
  const admitted = reads.get(schema);
  if (admitted) return admitted as T;
  const ownCustom = getCustomRead(schema, policy);
  const answerSource = !ownCustom && getAnswerSource(schema);
  if (answerSource) return readSchema(answerSource, policy) as T;
  // Native composition can return the concrete schema behind a resolved lazy
  // definition. Share their reader unless the concrete schema owns a distinct
  // explicitly registered read contract.
  const source = getResolvedLazyDefinitionSource(schema);
  const identity = source && !ownCustom ? source : schema;
  const cached = reads.get(identity);
  if (cached) {
    reads.set(schema, cached);
    return cached as T;
  }
  // Registration after this admission must not replace the selected read contract.
  const custom = ownCustom ?? (source && getCustomRead(source, policy));
  const read = lazyDefinition(() => deriveReadSchema(identity, custom, policy), identity);
  reads.set(identity, read);
  reads.set(schema, read);
  return read as T;
}

function getCustomRead(schema: z.core.$ZodType, policy: ReadPolicy): CustomRead | undefined {
  const projection = storedCustomReads.get(schema);
  if (!policy.answer) return projection?.read;
  return answerCustomReads.get(schema) ?? (projection?.storedOnly ? undefined : projection?.read);
}

function deriveReadSchema<T extends z.core.$ZodType>(schema: T, custom: (() => z.core.$ZodType) | undefined, policy: ReadPolicy): T {
  const project = <Child extends z.core.$ZodType>(child: Child): Child => readSchema(child, policy);
  if (custom) {
    const read = custom();
    return read as T;
  }
  const def = (schema as unknown as z.core.$ZodTypes)._zod.def;
  // Resolving a lazy part can reveal an exact mark owned by its concrete schema.
  const resolvedRead = policy.answer && answerCustomReads.get(getResolvedLazyDefinitionValue(schema));
  if (resolvedRead) return resolvedRead() as T;
  // Children share this same identity/lifetime owner. Eager recursive cloning
  // would admit untouched defaults while projecting their containing object.
  let overrides: Record<string, unknown>;
  switch (def.type) {
    case 'object':
      overrides = {
        shape: Object.fromEntries(Object.entries(def.shape).map(([key, value]) => [key, project(value)])),
        // A genuine catchall describes data fields (for example a JSON bag).
        // Closed and passthrough objects both drop undeclared fields on read.
        // An answer's passthrough object stays open: its callers read undeclared fields.
        catchall: def.catchall?._zod.def.type === 'never' ? undefined
          : ['unknown', 'any'].includes(def.catchall?._zod.def.type ?? '') ? policy.answer ? def.catchall : undefined
          : def.catchall && project(def.catchall),
      };
      break;
    case 'array': overrides = { element: project(def.element) }; break;
    case 'record': overrides = { keyType: project(def.keyType), valueType: project(def.valueType) }; break;
    case 'union': {
      if (!policy.answer || 'discriminator' in def || def.inclusive === false) {
        overrides = { options: def.options.map(project) };
        break;
      }
      // An answer that one closed member reads completely never loses a field to an earlier, smaller member.
      const forms = unionForms(def.options, policy);
      overrides = { options: [...def.options, ...forms.map(form => refuseFullerForms(form, project(form), forms))] };
      break;
    }
    case 'intersection': overrides = { left: project(def.left), right: project(def.right) }; break;
    case 'tuple': overrides = { items: def.items.map(project), rest: def.rest ? project(def.rest) : null }; break;
    case 'optional': case 'nullable': case 'default': case 'prefault': case 'nonoptional': case 'readonly': case 'catch':
      overrides = { innerType: project(def.innerType) }; break;
    case 'pipe': overrides = { in: project(def.in), out: project(def.out) }; break;
    // Native lazy parsing caches this inner definition. Calling def.getter()
    // again would build a second source graph instead of projecting that one.
    case 'lazy': overrides = {
      getter: () => project((schema as unknown as z.core.$ZodLazy)._zod.innerType),
      // Native lazy clones cache their inner schema on the definition. A warm
      // canonical cache would bypass this reader's projected getter entirely.
      _cachedInner: undefined,
    }; break;
    default: return schema;
  }
  // Spreading the definition would evaluate native default/prefault getters
  // during construction and cache their values across later reads.
  const readDefinition = Object.defineProperties({ type: def.type }, {
    ...Object.getOwnPropertyDescriptors(def),
    ...Object.getOwnPropertyDescriptors(overrides),
  });
  const read = z.core.clone(schema, readDefinition);
  // Structural clones preserve the canonical output and parser class.
  return read as T;
}

/** The forms of an answer. Those inside a nested union have fuller forms beside that union too. */
function unionForms(options: readonly z.core.$ZodType[], policy: ReadPolicy): readonly z.core.$ZodType[] {
  return options.flatMap(option => {
    if (getCustomRead(option, policy)) return [option];
    const source = getAnswerSource(option) ?? option;
    const { def } = (source as unknown as z.core.$ZodTypes)._zod;
    if (answerCustomReads.has(getResolvedLazyDefinitionValue(source))) return [source];
    return def.type === 'union' && ('discriminator' in def || def.inclusive !== false) && !def.checks?.length
      ? unionForms(def.options, policy) : [source];
  });
}

/** Keeps a compatible fuller form's fields out of a smaller form's projection. */
function refuseFullerForms(option: z.core.$ZodType, read: z.core.$ZodType, options: readonly z.core.$ZodType[]): z.core.$ZodType {
  const ownDef = objectDefinition(option);
  // An open form keeps the fields it doesn't declare.
  if (!ownDef || ownDef.catchall?._zod.def.type !== 'never') return read;
  const own = ownDef.shape;
  const fullerForms = options.flatMap(other => {
    const shape = other === option ? undefined : objectDefinition(other)?.shape;
    if (!shape || Object.keys(own).some(key => key in shape && haveDifferentTags(own[key], shape[key]))) return [];
    const foreign = Object.keys(shape).filter(key => !(key in own));
    if (foreign.length === 0) return [];
    // Some forms use different discriminator keys. A declared tag on the
    // selected form can rule out a fuller form whose own tag is absent.
    const ownTags = Object.entries(own).filter(([, schema]) => tagValues(schema));
    const hasDistinctTag = ownTags.some(([key, schema]) => !(key in shape)
      && tagValues(schema)?.some(value => value !== undefined))
      && !ownTags.some(([key]) => key in shape && tagValues(shape[key]));
    const tags = Object.entries(shape).flatMap(([key, schema]) => {
      const values = key in own || hasDistinctTag ? tagValues(schema) : undefined;
      return values ? [{ key, values }] : [];
    });
    return [{ foreign, tags }];
  });
  if (fullerForms.length === 0) return read;
  return z.pipe(z.custom(value => {
    if (value === null || typeof value !== 'object') return true;
    const input = value as Record<string, unknown>;
    return !fullerForms.some(({ foreign, tags }) =>
      foreign.some(key => Object.hasOwn(input, key) && input[key] !== undefined)
        && tags.every(({ key, values }) => values.includes(input[key])),
    );
  }), read);
}

function objectDefinition(schema: z.core.$ZodType): z.core.$ZodObjectDef | undefined {
  const def = (schema as unknown as z.core.$ZodTypes)._zod.def;
  return def.type === 'object' ? def : undefined;
}

function haveDifferentTags(left: z.core.$ZodType, right: z.core.$ZodType): boolean {
  const a = tagValues(left);
  const b = tagValues(right);
  return a !== undefined && b !== undefined && !a.some(value => b.includes(value));
}

function tagValues(schema: z.core.$ZodType): readonly unknown[] | undefined {
  const { def } = (schema as unknown as z.core.$ZodTypes)._zod;
  if (def.type === 'optional' && def.innerType._zod.def.type === 'never') return [undefined];
  return def.type === 'literal' ? def.values : def.type === 'enum' ? Object.values(def.entries) : undefined;
}

import * as z from '../zodRuntimePolicy.js';

import { getResolvedLazyDefinitionSource, lazyDefinition } from '../lazyZodSchema.js';

type ReadPolicy = Readonly<{
  reads: WeakMap<z.core.$ZodType, z.core.$ZodType>;
  customReads: WeakMap<z.core.$ZodType, () => z.core.$ZodType>;
  /** An answer keeps what its open objects carry; a stored record drops every undeclared field. */
  answer: boolean;
}>;
const stored: ReadPolicy = { reads: new WeakMap(), customReads: new WeakMap(), answer: false };
const answers: ReadPolicy = { reads: new WeakMap(), customReads: new WeakMap(), answer: true };

/** Custom parsers supply their read projection at their existing owner. */
export function defineStoredReadProjection<T extends z.core.$ZodType>(schema: T, read: () => z.core.$ZodType<z.core.output<T>>): T {
  stored.customReads.set(schema, read);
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
  const safeParse = (value: unknown): z.core.util.SafeParseResult<z.output<T>> => {
    const known = z.safeParse(schema, value);
    return known.success ? known : z.safeParse(readSchema(schema, answers), value);
  };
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
  answers.customReads.set(schema, () => schema);
  return schema;
}

/** The projection alone, to compose into a larger answer schema. Where an answer is read, use `answerReader`. */
export function createAnswerReadSchema<T extends z.core.$ZodType>(schema: T): T {
  return readSchema(schema, answers);
}

/** An optional part of an answer that only presents. The answer reader treats an unreadable one as absent. */
export function optionalAnswerSection<T extends z.core.$ZodType>(schema: T): z.ZodMiniOptional<T> {
  const section = z.optional(schema);
  answers.customReads.set(section, () => z.catch(z.optional(readSchema(schema, answers)), undefined));
  return section;
}

function readSchema<T extends z.core.$ZodType>(schema: T, policy: ReadPolicy): T {
  const { reads } = policy;
  const customRead = (candidate: z.core.$ZodType) => policy.customReads.get(candidate) ?? stored.customReads.get(candidate);
  const admitted = reads.get(schema);
  if (admitted) return admitted as T;
  // Native composition can return the concrete schema behind a resolved lazy
  // definition. Share their reader unless the concrete schema owns a distinct
  // explicitly registered read contract.
  const source = getResolvedLazyDefinitionSource(schema);
  const ownCustom = customRead(schema);
  const identity = source && !ownCustom ? source : schema;
  const cached = reads.get(identity);
  if (cached) {
    reads.set(schema, cached);
    return cached as T;
  }
  // Registration after this admission must not replace the selected read contract.
  const custom = ownCustom ?? (source && customRead(source));
  const read = lazyDefinition(() => deriveReadSchema(identity, custom, policy), identity);
  reads.set(identity, read);
  reads.set(schema, read);
  return read as T;
}

function deriveReadSchema<T extends z.core.$ZodType>(schema: T, custom: (() => z.core.$ZodType) | undefined, policy: ReadPolicy): T {
  const project = <Child extends z.core.$ZodType>(child: Child): Child => readSchema(child, policy);
  if (custom) {
    const read = custom();
    return read as T;
  }
  const def = (schema as unknown as z.core.$ZodTypes)._zod.def;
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
    const { def } = (option as unknown as z.core.$ZodTypes)._zod;
    const ownsRead = policy.customReads.has(option) || stored.customReads.has(option);
    return def.type === 'union' && ('discriminator' in def || def.inclusive !== false) && !def.checks?.length && !ownsRead
      ? unionForms(def.options, policy) : [option];
  });
}

/** A field that a fuller form of the same answer declares is known: a smaller form refuses it instead of leaving it out. */
function refuseFullerForms(option: z.core.$ZodType, read: z.core.$ZodType, options: readonly z.core.$ZodType[]): z.core.$ZodType {
  const ownDef = objectDefinition(option);
  // An open form keeps the fields it doesn't declare.
  if (!ownDef || ownDef.catchall?._zod.def.type !== 'never') return read;
  const own = ownDef.shape;
  const refused: Record<string, z.core.$ZodType> = {};
  for (const other of options) {
    const shape = other === option ? undefined : objectDefinition(other)?.shape;
    if (!shape || Object.keys(own).some(key => key in shape && haveDifferentTags(own[key], shape[key]))) continue;
    for (const key of Object.keys(shape)) if (!(key in own)) refused[key] = z.optional(z.never());
  }
  const reader = read as z.core.$ZodObject;
  const { def } = reader._zod;
  return Object.keys(refused).length === 0 ? read : z.core.clone(reader, { ...def, shape: { ...def.shape, ...refused } });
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
  return def.type === 'literal' ? def.values : def.type === 'enum' ? Object.values(def.entries) : undefined;
}

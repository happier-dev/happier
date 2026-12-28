import type { ActionDiscoveryDefinitionV1 } from './actionDefinitionV1.js';
import type { JsonSchemaObject } from './actionInputJsonSchema.js';
import { ACTION_IDS } from './actionIds.js';

const ACTION_ID_SET = new Set<string>(ACTION_IDS);
const LOCAL_DEF_REF_RE = /^#\/(?:definitions|\$defs)\//;
const SECTIONED_SCHEMA_GUIDANCE = 'Full schema and sections: action_spec_get (Voice: getActionSpec).';
const VOICE_VALIDATION_KEYWORDS = ['$schema', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems'] as const;
const ADVERTISEMENT_MAP_KEYWORDS = ['properties', 'patternProperties', 'dependentSchemas'] as const;
const ADVERTISEMENT_ARRAY_KEYWORDS = ['anyOf', 'oneOf', 'allOf', 'prefixItems'] as const;
const ADVERTISEMENT_SINGLE_KEYWORDS = [
  'not', 'if', 'then', 'else', 'items', 'contains', 'additionalItems',
  'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'propertyNames',
] as const;

function clonePlainJsonValue<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i += 1) out[i] = clonePlainJsonValue(value[i]);
    return out as T;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key in src) {
    if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = clonePlainJsonValue(src[key]);
  }
  return out as T;
}

/**
 * Named grammar belongs to sectioned discovery, not every tool advertisement.
 * Keep inline fields and scalar choices; references to named sections advertise
 * their value type and description. The executable parser and section reader remain unchanged.
 */
export function projectActionSchemaForToolAdvertisement(
  schema: JsonSchemaObject,
  options?: Readonly<{ conciseVoice?: boolean }>,
): JsonSchemaObject {
  let sectioned = false;

  const transform = (value: unknown): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const orig = value as Record<string, unknown>;
    let node: Record<string, unknown> | null = null;
    const ensureCopy = (): Record<string, unknown> => {
      if (node === null) node = { ...orig };
      return node;
    };

    const ref = orig.$ref;
    if (typeof ref === 'string' && LOCAL_DEF_REF_RE.test(ref)) {
      let target: unknown = schema;
      const parts = ref.slice(2).split('/');
      for (let i = 0; i < parts.length; i += 1) {
        const key = parts[i]!.replace(/~1/g, '/').replace(/~0/g, '~');
        target = target && typeof target === 'object' && Object.hasOwn(target, key)
          ? Reflect.get(target, key) : undefined;
      }
      if (target && typeof target === 'object' && !Array.isArray(target)) {
        const type = Reflect.get(target, 'type');
        let merged = ensureCopy();
        delete merged.$ref;
        // Scalar constraints are useful inline choices, rather than nested grammar.
        if (typeof type === 'string' && type !== 'object' && type !== 'array') {
          const clonedTarget = clonePlainJsonValue(target as Record<string, unknown>);
          merged = { ...clonedTarget, ...merged };
          node = merged;
        }
        if (type !== undefined && merged.type === undefined) merged.type = type;
        const description = Reflect.get(target, 'description');
        if (typeof description === 'string' && merged.description === undefined) merged.description = description;
        if (type === 'array' && merged.items === undefined) merged.items = {};
        sectioned = true;
      }
    }

    const current = node ?? orig;
    // A catalog identifier is discovered, rather than enumerated on every turn.
    if (Array.isArray(current.enum) && current.enum.length === ACTION_ID_SET.size
        && current.enum.every(id => typeof id === 'string' && ACTION_ID_SET.has(id))) {
      const copy = ensureCopy();
      delete copy.enum;
      copy.type = 'string';
      sectioned = true;
    }

    if (Object.hasOwn(current, 'definitions') || Object.hasOwn(current, '$defs')) {
      const copy = ensureCopy();
      delete copy.definitions;
      delete copy.$defs;
    }

    if (options?.conciseVoice) {
      // The named tool exposes the inputs and choices. Exact validation and
      // the full constraints remain available through getActionSpec.
      for (const keyword of VOICE_VALIDATION_KEYWORDS) {
        if (Object.hasOwn(current, keyword)) delete ensureCopy()[keyword];
      }
      const extra = current.additionalProperties;
      if (extra && typeof extra === 'object' && !Array.isArray(extra) && Object.keys(extra).length === 0) {
        delete ensureCopy().additionalProperties;
      }
    }

    const active = node ?? orig;
    for (let i = 0; i < ADVERTISEMENT_MAP_KEYWORDS.length; i += 1) {
      const kw = ADVERTISEMENT_MAP_KEYWORDS[i]!;
      const mapVal = active[kw];
      if (!mapVal || typeof mapVal !== 'object' || Array.isArray(mapVal)) continue;
      const mapObj = mapVal as Record<string, unknown>;
      let nextMap: Record<string, unknown> | null = null;
      for (const propKey in mapObj) {
        if (!Object.prototype.hasOwnProperty.call(mapObj, propKey)) continue;
        const child = mapObj[propKey];
        const nextChild = transform(child);
        if (nextChild !== child) {
          if (nextMap === null) nextMap = { ...mapObj };
          nextMap[propKey] = nextChild;
        }
      }
      if (nextMap !== null) {
        ensureCopy()[kw] = nextMap;
      }
    }

    for (let i = 0; i < ADVERTISEMENT_ARRAY_KEYWORDS.length; i += 1) {
      const kw = ADVERTISEMENT_ARRAY_KEYWORDS[i]!;
      const arrVal = active[kw];
      if (!Array.isArray(arrVal)) continue;
      let nextArr: unknown[] | null = null;
      for (let j = 0; j < arrVal.length; j += 1) {
        const child = arrVal[j];
        const nextChild = transform(child);
        if (nextChild !== child) {
          if (nextArr === null) nextArr = arrVal.slice();
          nextArr[j] = nextChild;
        }
      }
      if (nextArr !== null) {
        ensureCopy()[kw] = nextArr;
      }
    }

    for (let i = 0; i < ADVERTISEMENT_SINGLE_KEYWORDS.length; i += 1) {
      const kw = ADVERTISEMENT_SINGLE_KEYWORDS[i]!;
      const child = active[kw];
      if (child === undefined) continue;
      if (kw === 'items' && Array.isArray(child)) {
        let nextArr: unknown[] | null = null;
        for (let j = 0; j < child.length; j += 1) {
          const item = child[j];
          const nextItem = transform(item);
          if (nextItem !== item) {
            if (nextArr === null) nextArr = child.slice();
            nextArr[j] = nextItem;
          }
        }
        if (nextArr !== null) {
          ensureCopy()[kw] = nextArr;
        }
      } else {
        const nextChild = transform(child);
        if (nextChild !== child) {
          ensureCopy()[kw] = nextChild;
        }
      }
    }

    return node ?? orig;
  };

  const document = transform(schema) as JsonSchemaObject;
  return sectioned && !options?.conciseVoice
    ? { ...document, description: [document.description, SECTIONED_SCHEMA_GUIDANCE].filter(Boolean).join(' ') }
    : document;
}

function escapePointer(value: string): string {
  return value.replace(/~/g, '~0').replace(/\//g, '~1');
}

function describeDefinition(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const schema = body as JsonSchemaObject;
  if (typeof schema.description === 'string') return schema.description;
  if (typeof schema.title === 'string') return schema.title;
  if (Array.isArray(schema.enum)) return `${schema.enum.length} allowed values`;
  // The path already names this section. Its shape belongs to the retrievable
  // grammar; repeating it for hundreds of sections overflowed the LiveKit result packet.
  return undefined;
}

const TERMINAL_OUTPUT_SCHEMA_PATH = '/completion/terminalOutputSchema';

export function isActionOutputSchemaPath(path: string | undefined): boolean {
  return path !== undefined && ['/outputSchema', TERMINAL_OUTPUT_SCHEMA_PATH]
    .some(root => path === root || path.startsWith(`${root}/`));
}

function schemaSectionPathParts(path: string): string[] {
  const parts = path.split('/').slice(1).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  const below = parts[0] === 'inputSchema' || parts[0] === 'outputSchema' ? parts.slice(1)
    : parts[0] === 'completion' && parts[1] === 'terminalOutputSchema' ? parts.slice(2) : null;
  if (!path.startsWith('/') || !below || below.length % 2 !== 0
    || below.some((part, index) => index % 2 === 0 && part !== 'definitions')) throw new Error('invalid_schema_path');
  return parts;
}

/** Read only own schema properties; a pointer never addresses metadata or prototypes. */
function readSchemaSection(definition: ActionDiscoveryDefinitionV1, path: string): JsonSchemaObject {
  const parts = schemaSectionPathParts(path);
  let value: unknown = definition;
  for (const part of parts) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) throw new Error('invalid_schema_path');
    value = (value as Readonly<Record<string, unknown>>)[part];
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_schema_path');
  return value as JsonSchemaObject;
}

/**
 * Tools read the same canonical schema in named sections, never a truncated schema.
 * Definitions are already emitted by Zod's shared-schema projection. Keep their
 * local references intact; section paths are relative to the original full spec.
 */
export function projectActionSpecSchemaSections(definition: ActionDiscoveryDefinitionV1, schemaPath?: string) {
  const reference = (path: string) => ({ $ref: `happier-action-spec:${encodeURIComponent(definition.id)}#${path}` });
  const schemaSections: { path: string; description?: string }[] = [];
  const project = (schema: JsonSchemaObject, root: string): JsonSchemaObject => {
    const definitions = schema.definitions;
    if (!definitions || typeof definitions !== 'object' || Array.isArray(definitions)) return schema;
    for (const [name, body] of Object.entries(definitions)) {
      const path = `/${root}/definitions/${escapePointer(name)}`;
      const description = describeDefinition(body);
      schemaSections.push({ path, ...(description === undefined ? {} : { description }) });
    }
    const { definitions: _definitions, ...rootSchema } = schema;
    return rootSchema;
  };
  if (schemaPath !== undefined) {
    // Section fetches return one named grammar fragment; repeating completion
    // terminal schemas on every section inflates wire packets and re-validation.
    const { completion: _completion, ...sectionActionSpec } = definition;
    return {
      actionSpec: { ...sectionActionSpec, inputSchema: reference('/inputSchema'),
        ...(definition.outputSchema ? { outputSchema: reference('/outputSchema') } : {}) },
      schemaSection: { path: schemaPath, schema: project(readSchemaSection(definition, schemaPath), schemaPath.slice(1)) }, schemaSections,
    };
  }
  const actionSpec = { ...definition, inputSchema: project(definition.inputSchema, 'inputSchema'),
    ...(definition.outputSchema ? { outputSchema: project(definition.outputSchema, 'outputSchema') } : {}),
    // What a waiting caller finally receives can be hundreds of kilobytes. Name it
    // as one section, with the contract-relative reference a frozen Workflow uses.
    ...(definition.completion ? { completion: { ...definition.completion,
      terminalOutputSchema: { $ref: `#${TERMINAL_OUTPUT_SCHEMA_PATH}` } } } : {}) };
  if (definition.completion) schemaSections.push({ path: TERMINAL_OUTPUT_SCHEMA_PATH });
  return { actionSpec, schemaSections };
}

type ActionSpecGetOutputResultV1 = Readonly<{
  actionSpec: ActionDiscoveryDefinitionV1;
  schemaSections?: readonly Readonly<{ path: string; description?: string | undefined }>[];
  schemaSection?: Readonly<{ path: string; schema: JsonSchemaObject }>;
}>;

type ActionSpecGetOutputParserV1 = Readonly<{
  parse: (value: unknown) => ActionSpecGetOutputResultV1;
}>;

let actionSpecGetOutputSchemaPromise: Promise<ActionSpecGetOutputParserV1> | undefined;

function loadActionSpecGetOutputSchema(): Promise<ActionSpecGetOutputParserV1> {
  actionSpecGetOutputSchemaPromise ??= import('./actionSpecsAsync.js')
    .then(async ({ loadActionSpecAsync }) => {
      const spec = await loadActionSpecAsync('action.spec.get');
      const outputSchema = spec?.surfaceBindings?.api?.outputSchema ?? spec?.outputSchema;
      if (!outputSchema) throw new Error('missing_action_spec_get_output_schema');
      return outputSchema as unknown as ActionSpecGetOutputParserV1;
    })
    .catch((error) => {
      actionSpecGetOutputSchemaPromise = undefined;
      throw error;
    });
  return actionSpecGetOutputSchemaPromise;
}

/** Restore the existing sectioned discovery format before freezing executable schemas. */
export async function readCompleteActionSpecV1(params: Readonly<{
  actionId: string;
  signal?: AbortSignal;
  /** An input-admission caller (a Session send) reads no output grammar; contract readers keep the default. */
  includeOutputSchema?: boolean;
  read: (input: Readonly<{ id: string; includeOutputSchema: boolean; schemaPath?: string }>) => Promise<unknown>;
}>): Promise<ActionDiscoveryDefinitionV1> {
  const includeOutputSchema = params.includeOutputSchema ?? true;
  const read = async (schemaPath?: string) => {
    params.signal?.throwIfAborted();
    const result = await params.read({ id: params.actionId, includeOutputSchema,
      ...(schemaPath !== undefined ? { schemaPath } : {}) });
    params.signal?.throwIfAborted();
    const outputSchema = await loadActionSpecGetOutputSchema();
    params.signal?.throwIfAborted();
    const parsed = outputSchema.parse(result);
    if (parsed.actionSpec.id !== params.actionId || (schemaPath === undefined
      ? parsed.schemaSection !== undefined : parsed.schemaSection?.path !== schemaPath)) {
      throw new Error('invalid_action_schema_section');
    }
    return parsed;
  };
  const root = await read();
  const restore = async (schema: JsonSchemaObject, path: string,
    sections: readonly Readonly<{ path: string }>[]): Promise<JsonSchemaObject> => {
    if (sections.length === 0) return schema;
    const parent = schemaSectionPathParts(path);
    // Sibling sections can be read independently from the discovery projection.
    // Serial transport here multiplied every machine/Account admission read
    // by the complete grammar size before a Workflow could admit its Run.
    const definitions = await Promise.all(sections.map(async (section): Promise<readonly [string, JsonSchemaObject]> => {
      const parts = schemaSectionPathParts(section.path);
      if (parts.length !== parent.length + 2 || !parent.every((part, index) => parts[index] === part)) {
        throw new Error('invalid_action_schema_section');
      }
      const response = await read(section.path);
      if (!response.schemaSection) throw new Error('invalid_action_schema_section');
      return [parts[parts.length - 1], await restore(response.schemaSection.schema, section.path, response.schemaSections ?? [])];
    }));
    const prior = schema.definitions;
    return { ...schema, definitions: {
      ...(prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : {}),
      ...Object.fromEntries<JsonSchemaObject>(definitions),
    } };
  };
  const sections = root.schemaSections ?? [];
  const inputSections = sections.filter(section => schemaSectionPathParts(section.path)[0] === 'inputSchema');
  const outputSections = sections.filter(section => schemaSectionPathParts(section.path)[0] === 'outputSchema');
  if (!root.actionSpec.outputSchema && outputSections.length) throw new Error('invalid_action_schema_section');
  // UI, CLI and API reads carry the terminal schema whole and name no section for it.
  const restoreTerminal = async () => {
    const section = await read(TERMINAL_OUTPUT_SCHEMA_PATH);
    if (!section.schemaSection) throw new Error('invalid_action_schema_section');
    const { ActionCompletionContractV1Schema } = await import('./actionCompletion.js');
    return ActionCompletionContractV1Schema.shape.terminalOutputSchema.parse(
      await restore(section.schemaSection.schema, TERMINAL_OUTPUT_SCHEMA_PATH, section.schemaSections ?? []));
  };
  const terminalSectioned = sections.some(section => section.path === TERMINAL_OUTPUT_SCHEMA_PATH);
  const [inputSchema, outputSchema, terminalOutputSchema] = await Promise.all([
    restore(root.actionSpec.inputSchema, '/inputSchema', inputSections),
    includeOutputSchema && root.actionSpec.outputSchema
      ? restore(root.actionSpec.outputSchema, '/outputSchema', outputSections) : undefined,
    includeOutputSchema && terminalSectioned ? restoreTerminal() : undefined,
  ]);
  const { outputSchema: _advertisedOutput, completion, ...definition } = root.actionSpec;
  return { ...definition, inputSchema, ...(outputSchema ? { outputSchema } : {}),
    ...(includeOutputSchema && completion ? { completion: terminalOutputSchema ? { ...completion, terminalOutputSchema } : completion } : {}) };
}

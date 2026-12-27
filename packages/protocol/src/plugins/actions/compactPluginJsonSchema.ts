/**
 * Canonical JSON Schema draft-07 structural deduplicator for plugin declarations.
 *
 * Repeated subschemas are hoisted into root `definitions` with content-derived
 * keys (`d_<10hex>`) and replaced with `{ $ref: '#/definitions/...' }`. Existing
 * `definitions`/`$defs` and existing `$ref` pointer target paths stay intact so
 * validation semantics are 100% preserved while shrinking serialized declarations
 * and AJV compilation work by an order of magnitude on composed action schemas.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

import type { PluginJsonSchemaV2 } from '../contributions/jsonSchema.js';
import { readLocalJsonPointerSegments } from './inputSchemaTraversal.js';

const OBJECT_MAP_KEYWORDS = ['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'] as const;
const ARRAY_KEYWORDS = ['anyOf', 'oneOf', 'allOf', 'prefixItems'] as const;
const SINGLE_OR_TUPLE_KEYWORDS = [
  'not',
  'if',
  'then',
  'else',
  'items',
  'contains',
  'additionalItems',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'propertyNames',
] as const;

const MIN_SUBSCHEMA_JSON_BYTES = 48;
const REF_OVERHEAD_BYTES = 32;
const MIN_NET_SAVINGS_BYTES = 48;

function isSchemaObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function escapePointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function toJsonPointer(segments: readonly string[]): string {
  return segments.length === 0 ? '#' : `#/${segments.map(escapePointerSegment).join('/')}`;
}

function visitSchemaChildren(
  node: Record<string, unknown>,
  segments: readonly string[],
  visit: (child: Record<string, unknown>, childSegments: readonly string[]) => void,
): void {
  for (const keyword of OBJECT_MAP_KEYWORDS) {
    const map = node[keyword];
    if (!isSchemaObject(map)) continue;
    for (const [key, value] of Object.entries(map)) {
      if (isSchemaObject(value)) visit(value, [...segments, keyword, key]);
    }
  }
  for (const keyword of ARRAY_KEYWORDS) {
    const list = node[keyword];
    if (!Array.isArray(list)) continue;
    for (let index = 0; index < list.length; index += 1) {
      const value = list[index];
      if (isSchemaObject(value)) visit(value, [...segments, keyword, String(index)]);
    }
  }
  for (const keyword of SINGLE_OR_TUPLE_KEYWORDS) {
    const value = node[keyword];
    if (value === undefined) continue;
    if (keyword === 'items' && Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const entry = value[index];
        if (isSchemaObject(entry)) visit(entry, [...segments, keyword, String(index)]);
      }
    } else if (isSchemaObject(value)) {
      visit(value, [...segments, keyword]);
    }
  }
}

export function compactPluginJsonSchemaV2(schema: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  if (!isSchemaObject(schema)) return schema;

  // Protect any path prefix targeted by an existing document-local $ref so
  // hoisting never invalidates a caller-authored JSON Pointer.
  const protectedPointers = new Set<string>();
  const collectExistingRefs = (node: Record<string, unknown>): void => {
    const parts = typeof node.$ref === 'string' ? readLocalJsonPointerSegments(node.$ref) : null;
    for (let length = 1; parts && length <= parts.length; length += 1) {
      protectedPointers.add(toJsonPointer(parts.slice(0, length)));
    }
    visitSchemaChildren(node, [], (child) => collectExistingRefs(child));
  };
  collectExistingRefs(schema as Record<string, unknown>);

  const serializedByNode = new WeakMap<object, string>();
  const countsBySerialized = new Map<string, number>();
  const sampleNodeBySerialized = new Map<string, Record<string, unknown>>();

  const countWalk = (node: Record<string, unknown>, segments: readonly string[]): void => {
    const serialized = JSON.stringify(node);
    serializedByNode.set(node, serialized);
    if (
      segments.length > 0
      && node.$ref === undefined
      && serialized.length >= MIN_SUBSCHEMA_JSON_BYTES
      && !protectedPointers.has(toJsonPointer(segments))
    ) {
      countsBySerialized.set(serialized, (countsBySerialized.get(serialized) ?? 0) + 1);
      if (!sampleNodeBySerialized.has(serialized)) sampleNodeBySerialized.set(serialized, node);
    }
    visitSchemaChildren(node, segments, countWalk);
  };
  countWalk(schema as Record<string, unknown>, []);

  const candidates = [...countsBySerialized.entries()]
    .filter(([serialized, count]) => count >= 2 && (count - 1) * (serialized.length - REF_OVERHEAD_BYTES) > MIN_NET_SAVINGS_BYTES)
    .sort((left, right) => right[0].length - left[0].length || (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));

  if (candidates.length === 0) return schema;

  const existingDefinitionNames = new Set(
    isSchemaObject(schema.definitions) ? Object.keys(schema.definitions) : [],
  );
  const refBySerialized = new Map<string, string>();
  const serializedByRef = new Map<string, string>();

  for (const [serialized] of candidates) {
    const digest = bytesToHex(sha256(utf8ToBytes(serialized))).slice(0, 10);
    let name = `d_${digest}`;
    let salt = 0;
    while (existingDefinitionNames.has(name)) {
      name = `d_${digest}_${salt++}`;
    }
    existingDefinitionNames.add(name);
    const ref = `#/definitions/${name}`;
    refBySerialized.set(serialized, ref);
    serializedByRef.set(ref, serialized);
  }

  const rewriteNode = (
    node: Record<string, unknown>,
    segments: readonly string[],
    skipSelfSerialized: string | null,
  ): Record<string, unknown> => {
    const serialized = serializedByNode.get(node);
    if (
      segments.length > 0
      && serialized !== undefined
      && serialized !== skipSelfSerialized
      && !protectedPointers.has(toJsonPointer(segments))
    ) {
      const ref = refBySerialized.get(serialized);
      if (ref !== undefined) return { $ref: ref };
    }

    const out: Record<string, unknown> = { ...node };
    for (const keyword of OBJECT_MAP_KEYWORDS) {
      const map = out[keyword];
      if (!isSchemaObject(map)) continue;
      const next: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(map)) {
        next[key] = isSchemaObject(value) ? rewriteNode(value, [...segments, keyword, key], skipSelfSerialized) : value;
      }
      out[keyword] = next;
    }
    for (const keyword of ARRAY_KEYWORDS) {
      const list = out[keyword];
      if (!Array.isArray(list)) continue;
      out[keyword] = list.map((value, index) => (
        isSchemaObject(value) ? rewriteNode(value, [...segments, keyword, String(index)], skipSelfSerialized) : value
      ));
    }
    for (const keyword of SINGLE_OR_TUPLE_KEYWORDS) {
      const value = out[keyword];
      if (value === undefined) continue;
      if (keyword === 'items' && Array.isArray(value)) {
        out[keyword] = value.map((entry, index) => (
          isSchemaObject(entry) ? rewriteNode(entry, [...segments, keyword, String(index)], skipSelfSerialized) : entry
        ));
      } else if (isSchemaObject(value)) {
        out[keyword] = rewriteNode(value, [...segments, keyword], skipSelfSerialized);
      }
    }
    return out;
  };

  const rewrittenRoot = rewriteNode(schema as Record<string, unknown>, [], null);
  const newDefinitions: Record<string, unknown> = {};
  const visitedRefs = new Set<string>();

  const materializeReferencedDefinitions = (node: Record<string, unknown>): void => {
    if (typeof node.$ref === 'string' && serializedByRef.has(node.$ref)) {
      if (visitedRefs.has(node.$ref)) return;
      visitedRefs.add(node.$ref);
      const name = node.$ref.slice('#/definitions/'.length);
      const origSerialized = serializedByRef.get(node.$ref)!;
      const sampleNode = sampleNodeBySerialized.get(origSerialized)!;
      const defNode = rewriteNode(sampleNode, ['definitions', name], origSerialized);
      newDefinitions[name] = defNode;
      materializeReferencedDefinitions(defNode);
      return;
    }
    visitSchemaChildren(node, [], (child) => materializeReferencedDefinitions(child));
  };
  materializeReferencedDefinitions(rewrittenRoot);

  if (Object.keys(newDefinitions).length === 0) return schema;
  return {
    ...rewrittenRoot,
    definitions: {
      ...(isSchemaObject(rewrittenRoot.definitions) ? rewrittenRoot.definitions : {}),
      ...newDefinitions,
    },
  } as PluginJsonSchemaV2;
}

import type { PluginJsonSchemaV2 } from '../contributions/publicTypes.js';

function resolveLocalJsonSchemaReference(
  root: PluginJsonSchemaV2,
  pointer: string,
): PluginJsonSchemaV2 | null {
  if (pointer === '#') return root;
  if (!pointer.startsWith('#/')) return null;
  let current: unknown = root;
  for (const segment of pointer.slice(2).split('/')) {
    if (!current || typeof current !== 'object') return null;
    current = Reflect.get(current, segment.replace(/~1/g, '/').replace(/~0/g, '~'));
  }
  if (!current || typeof current !== 'object' || Array.isArray(current)) return null;
  return current as PluginJsonSchemaV2;
}

function dereferenceSchemaNode(
  schema: PluginJsonSchemaV2,
  root: PluginJsonSchemaV2,
  seen: Set<PluginJsonSchemaV2> = new Set(),
): PluginJsonSchemaV2 {
  let current = schema;
  while (typeof current.$ref === 'string') {
    if (seen.has(current)) return current;
    seen.add(current);
    const target = resolveLocalJsonSchemaReference(root, current.$ref);
    if (!target) return current;
    current = target;
  }
  return current;
}

/**
 * Expands one declared schema position into the exact alternatives an input
 * value can take there. A union contributes every arm, so a path proven across
 * the expansion is proven for every representable input. A schema that already
 * declares its own `type` or `properties` is its own single alternative, which
 * keeps a nullable credential-ref leaf intact rather than splitting it.
 */
export function expandDeclaredInputAlternatives(
  schema: PluginJsonSchemaV2,
  root: PluginJsonSchemaV2,
  visited?: Set<PluginJsonSchemaV2>,
): readonly PluginJsonSchemaV2[];
export function expandDeclaredInputAlternatives(
  schema: PluginJsonSchemaV2,
  visited: Set<PluginJsonSchemaV2>,
): readonly PluginJsonSchemaV2[];
export function expandDeclaredInputAlternatives(
  schema: PluginJsonSchemaV2,
): readonly PluginJsonSchemaV2[];
export function expandDeclaredInputAlternatives(
  schema: PluginJsonSchemaV2,
  rootOrVisited?: PluginJsonSchemaV2 | Set<PluginJsonSchemaV2>,
  visited?: Set<PluginJsonSchemaV2>,
): readonly PluginJsonSchemaV2[] {
  const root = rootOrVisited && typeof rootOrVisited === 'object' && !(rootOrVisited instanceof Set)
    ? rootOrVisited
    : schema;
  const activeVisited = visited instanceof Set
    ? visited
    : rootOrVisited instanceof Set
      ? rootOrVisited
      : new Set<PluginJsonSchemaV2>();
  const resolved = dereferenceSchemaNode(schema, root);
  if (activeVisited.has(resolved)) return [resolved];
  const alternatives = resolved.oneOf ?? resolved.anyOf;
  if (
    !alternatives
    || alternatives.length === 0
    || resolved.type !== undefined
    || resolved.properties !== undefined
  ) return [resolved];
  const nextVisited = new Set(activeVisited);
  nextVisited.add(resolved);
  return alternatives.flatMap(alternative => expandDeclaredInputAlternatives(alternative, root, nextVisited));
}

/**
 * Resolves one declared input path. By default every representable input arm
 * must carry the path. Conditional ordinary hints may instead resolve only
 * the branches declaring it; no declaration anywhere still returns `null`.
 * Read-only confirmation fields additionally traverse array members. Editing
 * and credential bindings retain their existing object-only path contract.
 */
export function resolveDeclaredInputLeaves(
  inputSchema: PluginJsonSchemaV2,
  path: string,
  policy: 'every-arm' | 'conditional-field' | 'review-field' = 'every-arm',
): readonly PluginJsonSchemaV2[] | null {
  let frontier: readonly PluginJsonSchemaV2[] = [inputSchema];
  for (const segment of path.split('.')) {
    const next: PluginJsonSchemaV2[] = [];
    for (const position of frontier) {
      for (const arm of expandDeclaredInputAlternatives(position, inputSchema)) {
        const property = policy === 'review-field' && segment === '[]' && arm.type === 'array' ? arm.items
          : arm.type === 'object' ? arm.properties?.[segment] : undefined;
        if (Array.isArray(property)) {
          next.push(...property.map(item => dereferenceSchemaNode(item, inputSchema)));
          if (typeof arm.additionalItems === 'object') {
            next.push(dereferenceSchemaNode(arm.additionalItems, inputSchema));
          }
          continue;
        }
        if (!property) {
          if (policy !== 'every-arm') continue;
          return null;
        }
        next.push(dereferenceSchemaNode(property, inputSchema));
      }
    }
    if (next.length === 0) return null;
    frontier = next;
  }
  return frontier.length > 0 ? frontier : null;
}

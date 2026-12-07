/**
 * Shared lossless JSON subtree-pool codec for packaged UI declaration bundles
 * (`declaration.json.bundle` and `targeted-declaration.json.bundle`).
 *
 * Cross-action schema duplication repeats identical JSON objects dozens to
 * hundreds of times within a single plugin declaration. Pooling them at the
 * asset codec seam cuts serialized payload size and main-thread `JSON.parse`
 * work by ~80-95% while sharing sub-objects in JS heap on decode.
 * Top-level keys (such as `pluginId`) stay at the root object intact.
 */

const POOL_KEY = '$happierSharedPoolV1';
const REF_KEY = '$r';
const ESCAPE_KEY = '$e';

const MIN_POOLED_BYTES = 28;
const REF_OVERHEAD_BYTES = 12;
const MIN_NET_SAVINGS_BYTES = 24;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @template T
 * @param {T} root
 * @returns {T}
 */
export function encodeBundledDeclarationJson(root) {
  if (!isPlainRecord(root) || Object.hasOwn(root, POOL_KEY)) return root;

  /** @type {Map<string, number>} */
  const counts = new Map();
  /** @type {WeakMap<object, string>} */
  const serializedByNode = new WeakMap();

  /**
   * @param {unknown} node
   * @param {boolean} isRoot
   * @returns {void}
   */
  const walk = (node, isRoot) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, false);
      return;
    }
    for (const child of Object.values(node)) walk(child, false);
    if (isRoot) return;
    const serialized = JSON.stringify(node);
    serializedByNode.set(node, serialized);
    if (serialized.length >= MIN_POOLED_BYTES) {
      counts.set(serialized, (counts.get(serialized) ?? 0) + 1);
    }
  };
  walk(root, true);

  /** @type {Map<string, number>} */
  const poolIndexBySerialized = new Map();
  const candidates = [...counts.entries()]
    .filter(([serialized, count]) => count >= 2 && (count - 1) * (serialized.length - REF_OVERHEAD_BYTES) > MIN_NET_SAVINGS_BYTES)
    .sort((left, right) => right[0].length - left[0].length || (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));

  for (const [serialized] of candidates) poolIndexBySerialized.set(serialized, -1);
  if (poolIndexBySerialized.size === 0) return root;

  /** @type {unknown[]} */
  const pool = [];
  /**
   * @param {unknown} node
   * @param {boolean} isRoot
   * @param {string | null} skipSelfSerialized
   * @returns {unknown}
   */
  const rewrite = (node, isRoot, skipSelfSerialized) => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((item) => rewrite(item, false, skipSelfSerialized));
    const serialized = serializedByNode.get(node);
    if (!isRoot && serialized !== undefined && serialized !== skipSelfSerialized && poolIndexBySerialized.has(serialized)) {
      let index = poolIndexBySerialized.get(serialized);
      if (index === undefined) return node;
      if (index === -1) {
        index = pool.length;
        poolIndexBySerialized.set(serialized, index);
        pool.push(null);
        pool[index] = rewrite(node, false, serialized);
      }
      return { [REF_KEY]: index };
    }
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      out[key] = rewrite(value, false, skipSelfSerialized);
    }
    // Escape literal objects that happen to collide with our marker shape.
    if (!isRoot && Object.keys(out).length === 1 && (Object.hasOwn(out, REF_KEY) || Object.hasOwn(out, ESCAPE_KEY))) {
      return { [ESCAPE_KEY]: out };
    }
    return out;
  };

  const encoded = /** @type {Record<string, unknown>} */ (rewrite(root, true, null));
  return /** @type {T} */ (pool.length > 0 ? { ...encoded, [POOL_KEY]: pool } : root);
}

/**
 * Hydrates a freshly `JSON.parse()`d declaration in place so shared pool entries
 * resolve to identical object references without extra allocations or cross-realm
 * prototype changes.
 *
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function decodeBundledDeclarationJson(value) {
  if (!isPlainRecord(value) || !Array.isArray(value[POOL_KEY])) return value;
  /** @type {unknown[]} */
  const pool = value[POOL_KEY];
  delete value[POOL_KEY];
  /** @type {unknown[]} */
  const hydratedPool = new Array(pool.length);

  /**
   * @param {unknown} node
   * @param {boolean} isRoot
   * @returns {unknown}
   */
  const hydrate = (node, isRoot) => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) {
      for (let index = 0; index < node.length; index += 1) {
        node[index] = hydrate(node[index], false);
      }
      return node;
    }
    const record = /** @type {Record<string, unknown>} */ (node);
    if (!isRoot) {
      const hasRef = Object.hasOwn(record, REF_KEY);
      const hasEscape = !hasRef && Object.hasOwn(record, ESCAPE_KEY);
      if (hasRef || hasEscape) {
        let keyCount = 0;
        for (const key in record) {
          if (Object.hasOwn(record, key)) {
            keyCount += 1;
            if (keyCount > 1) break;
          }
        }
        if (keyCount === 1) {
          if (hasRef && typeof record[REF_KEY] === 'number') {
            const index = record[REF_KEY];
            if (hydratedPool[index] === undefined) {
              hydratedPool[index] = hydrate(pool[index], false);
            }
            return hydratedPool[index];
          }
          if (hasEscape && isPlainRecord(record[ESCAPE_KEY])) {
            const inner = record[ESCAPE_KEY];
            for (const key in inner) {
              if (Object.hasOwn(inner, key)) {
                inner[key] = hydrate(inner[key], false);
              }
            }
            return inner;
          }
        }
      }
    }
    for (const key in record) {
      if (Object.hasOwn(record, key)) {
        record[key] = hydrate(record[key], false);
      }
    }
    return record;
  };

  return /** @type {T} */ (hydrate(value, true));
}

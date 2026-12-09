/**
 * Deterministic JSON utilities for consistent object serialization and hashing
 * 
 * Provides stable JSON stringification with sorted keys and consistent handling
 * of edge cases like undefined, circular references, and special types.
 * 
 * Used for:
 * - Consistent encryption/decryption in API communication
 * - Reliable message deduplication in session scanning
 * - Stable object comparison for optimistic concurrency
 */

import { createHash } from 'crypto';

/**
 * Options for deterministic JSON stringification
 */
export interface DeterministicJsonOptions {
    /** How to handle undefined values */
    undefinedBehavior?: 'omit' | 'null' | 'throw';
    /** Whether to sort array contents (default: false) */
    sortArrays?: boolean;
    /** Custom replacer function */
    replacer?: (key: string, value: any) => any;
    /** Whether to include Symbol properties (default: false) */
    includeSymbols?: boolean;
}

function isSortedKeys(keys: readonly string[]): boolean {
    for (let i = 1; i < keys.length; i += 1) {
        if (keys[i - 1]! > keys[i]!) return false;
    }
    return true;
}

/**
 * Deterministically stringify a JSON object with sorted keys
 * 
 * @param obj Object to stringify
 * @param options Stringification options
 * @returns Deterministic JSON string
 */
export function deterministicStringify(
    obj: any,
    options: DeterministicJsonOptions = {}
): string {
    const {
        undefinedBehavior = 'omit',
        sortArrays = false,
        replacer,
        includeSymbols = false
    } = options;

    let seen: WeakSet<object> | null = null;

    function stringifyValue(value: any, key?: string): string | undefined {
        // Handle replacer function
        if (replacer && key !== undefined) {
            value = replacer(key, value);
        }

        // Handle primitive types
        if (value === null) return 'null';
        if (value === undefined) {
            switch (undefinedBehavior) {
                case 'omit': return undefined;
                case 'null': return 'null';
                case 'throw': throw new Error(`Undefined value at key: ${key}`);
            }
        }
        const type = typeof value;
        if (type === 'boolean') return value ? 'true' : 'false';
        if (type === 'number') return Number.isFinite(value) ? String(value) : 'null';
        if (type === 'string') return JSON.stringify(value);

        // Handle special types
        if (value instanceof Date) {
            return JSON.stringify(value.toISOString());
        }
        if (value instanceof RegExp) {
            return JSON.stringify(value.toString());
        }
        if (type === 'function') {
            return undefined; // Functions are omitted
        }
        if (type === 'symbol') {
            return includeSymbols ? JSON.stringify(value.toString()) : undefined;
        }
        if (type === 'bigint') {
            return JSON.stringify(value.toString() + 'n');
        }

        // Handle circular references (lazy WeakSet allocation on first container)
        const activeSeen = seen ?? (seen = new WeakSet<object>());
        if (activeSeen.has(value)) {
            throw new Error('Circular reference detected');
        }
        activeSeen.add(value);

        // Handle arrays
        if (Array.isArray(value)) {
            const parts: string[] = [];
            for (let i = 0; i < value.length; i += 1) {
                const formatted = stringifyValue(value[i], String(i));
                if (formatted !== undefined) {
                    parts.push(formatted);
                }
            }

            if (sortArrays && parts.length > 1) {
                // Elements are already canonically serialized once (O(N)); sort directly by string.
                parts.sort((a, b) => a.localeCompare(b));
            }

            activeSeen.delete(value);
            return `[${parts.join(',')}]`;
        }

        // Handle objects
        if (value.constructor === Object || value.constructor === undefined) {
            const keys = Object.keys(value);
            if (keys.length > 1 && !isSortedKeys(keys)) {
                keys.sort();
            }

            let out = '{';
            let first = true;
            for (let i = 0; i < keys.length; i += 1) {
                const k = keys[i]!;
                const formatted = stringifyValue(value[k], k);
                if (formatted !== undefined) {
                    if (!first) out += ',';
                    first = false;
                    out += `${JSON.stringify(k)}:${formatted}`;
                }
            }

            activeSeen.delete(value);
            return out + '}';
        }

        // Handle other object types (like class instances)
        // Try to convert to plain object
        try {
            const plain = { ...value };
            activeSeen.delete(value);
            return stringifyValue(plain, key);
        } catch {
            activeSeen.delete(value);
            return JSON.stringify(String(value));
        }
    }

    return stringifyValue(obj) as string;
}

/**
 * Calculate SHA-256 hash of an object using deterministic JSON stringification
 * 
 * @param obj Object to hash
 * @param options Stringification options
 * @param encoding Output encoding (default: 'hex')
 * @returns Hash string
 */
export function hashObject(
    obj: any,
    options?: DeterministicJsonOptions,
    encoding: 'hex' | 'base64' | 'base64url' = 'hex'
): string {
    const jsonString = deterministicStringify(obj, options);
    return createHash('sha256').update(jsonString).digest(encoding);
}

/**
 * Compare two objects for deep equality using deterministic stringification
 * 
 * @param a First object
 * @param b Second object
 * @param options Stringification options
 * @returns True if objects are deeply equal
 */
export function deepEqual(
    a: any,
    b: any,
    options?: DeterministicJsonOptions
): boolean {
    try {
        return deterministicStringify(a, options) === deterministicStringify(b, options);
    } catch {
        return false;
    }
}

/**
 * Create a stable hash key for an object suitable for use as a Map key
 * 
 * @param obj Object to create key for
 * @param options Stringification options
 * @returns Stable string key
 */
export function objectKey(
    obj: any,
    options?: DeterministicJsonOptions
): string {
    return hashObject(obj, options, 'base64url');
}
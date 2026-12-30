// A package-owned JSON graph: links retain the indexes' and projections' shared rows.
import { isAbsolute, join, relative, sep } from 'node:path';
import {
    attachPrecomputedDeclarationFields,
    defineDeferredDeclarationField,
    forwardPrecomputedDeclarationFields,
    isDeclarationFieldJsonObject,
    readDeferredDeclarationDescriptor,
} from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';

type Cell = string | number | boolean | null | [] | [number] | ['path', string] | ['deferred', number, boolean];
type Entries = readonly (readonly [string, Cell])[];
type Row =
    | readonly ['object', boolean, Entries, Cell]
    | readonly ['null-object', boolean, Entries, Cell]
    | readonly ['array', boolean, readonly Cell[]]
    | readonly ['set', boolean, readonly Cell[]]
    | readonly ['map', boolean, readonly (readonly [Cell, Cell])[]];

export type PackagedRegistryGraph = Readonly<{ root: Cell; rows: readonly Row[]; deferred: readonly string[] }>;

const runtimePathFields = new Set(['pluginRootPath', 'bundledActivationManifestPath', 'manifestPath']);

export function encodePackagedRegistryGraph(
    data: unknown,
    runtimeRoot: string,
    executableFields: ReadonlyMap<object, ReadonlySet<string>> = new Map(),
    publication?: Readonly<{
        fields: ReadonlyMap<object, Readonly<Record<string, unknown>>>;
        deferredSchemas: ReadonlyMap<object, string>;
    }>,
): PackagedRegistryGraph {
    const rows: Row[] = [];
    const deferred: string[] = [];
    const rowByObject = new Map<object, number>();
    const deferredByValue = new Map<unknown, number>();
    function encode(value: unknown, key?: string): Cell {
        if (typeof value === 'string') {
            if (value.startsWith(runtimeRoot + sep)) {
                if (!key || !runtimePathFields.has(key)) throw new Error(`Unexpected packaged registry path: ${key}`);
                return ['path', relative(runtimeRoot, value).split(sep).join('/')];
            }
            return value;
        }
        if (value === undefined) return [];
        if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
        if (typeof value !== 'object') throw new Error(`Unsupported packaged registry value: ${key ?? typeof value}`);
        const retained = rowByObject.get(value);
        if (retained !== undefined) return [retained];
        const id = rows.length;
        rowByObject.set(value, id);
        // Reserve the identity before traversing child links.
        rows.length += 1;
        const frozen = Object.isFrozen(value);
        if (Array.isArray(value)) {
            rows[id] = ['array', frozen, value.map(item => encode(item))];
        } else if (value instanceof Map) {
            rows[id] = ['map', frozen, Array.from(value, ([k, v]) => [encode(k), encode(v)])];
        } else if (value instanceof Set) {
            rows[id] = ['set', frozen, Array.from(value, item => encode(item))];
        } else {
            const prototype: unknown = Object.getPrototypeOf(value);
            if (prototype !== Object.prototype && prototype !== null) throw new Error('Unsupported packaged registry object');
            const sidecar: Record<symbol, unknown> = {};
            forwardPrecomputedDeclarationFields(value, sidecar);
            const [sidecarKey] = Object.getOwnPropertySymbols(sidecar);
            const published = publication?.fields.get(value);
            const existing = sidecarKey ? sidecar[sidecarKey] : undefined;
            const metadata = published ? Object.freeze({ ...(existing as object), ...published }) : existing;
            const fields: [string, Cell][] = [];
            for (const field of Reflect.ownKeys(value)) {
                if (field === sidecarKey) continue;
                if (typeof field !== 'string') throw new Error('Unsupported packaged registry symbol');
                const descriptor = Object.getOwnPropertyDescriptor(value, field)!;
                if (!descriptor.enumerable) throw new Error(`Unsupported packaged registry property: ${field}`);
                if (descriptor.get || publication?.deferredSchemas.get(value) === field) {
                    const deferredValue = descriptor.get
                        ? readDeferredDeclarationDescriptor(value, descriptor)
                        : { value: descriptor.value };
                    if (!deferredValue) throw new Error(`Unsupported packaged registry getter: ${field}`);
                    let index = deferredByValue.get(deferredValue.value);
                    if (index === undefined) {
                        index = deferred.length;
                        deferredByValue.set(deferredValue.value, index);
                        deferred.push(JSON.stringify(encodePackagedRegistryGraph(deferredValue.value, runtimeRoot)));
                    }
                    fields.push([field, ['deferred', index, isDeclarationFieldJsonObject(value, field)]]);
                } else if (typeof descriptor.value === 'function' && executableFields.get(value)?.has(field)) {
                    // Reserve the original property position for its owner to rebind.
                    fields.push([field, []]);
                } else {
                    fields.push([field, encode(descriptor.value, field)]);
                }
            }
            rows[id] = [prototype === null ? 'null-object' : 'object', frozen, fields, encode(metadata)];
        }
        return [id];
    }
    const root = encode(data);
    return { root, rows, deferred };
}

function bindEncodedDeclarationField(encoded: string, runtimeRoot: string): () => unknown {
    return () => readEncodedDeclarationField(encoded, runtimeRoot);
}

export function readEncodedDeclarationField(encoded: string, runtimeRoot: string): unknown {
    const graph = JSON.parse(encoded) as PackagedRegistryGraph;
    return decodePackagedRegistryGraph(graph, runtimeRoot, undefined, index =>
        bindEncodedDeclarationField(graph.deferred[index]!, runtimeRoot));
}

function bindDeclarationField(read: () => unknown): () => unknown {
    let source: (() => unknown) | undefined = read;
    let value: unknown;
    return () => {
        if (source) {
            value = source();
            source = undefined;
        }
        return value;
    };
}

export function decodePackagedRegistryGraph(
    graph: Pick<PackagedRegistryGraph, 'root' | 'rows'>,
    runtimeRoot: string,
    bind?: (data: unknown) => void,
    deferredRead?: (index: number) => () => unknown,
): unknown {
    const rows: object[] = graph.rows.map(([kind]) => {
        switch (kind) {
            case 'array': return [];
            case 'map': return new Map();
            case 'set': return new Set();
            case 'null-object': return Object.create(null) as object;
            case 'object': return {};
        }
    });
    const schemas = new Map<number, () => unknown>();
    function decode(cell: Cell): unknown {
        if (!Array.isArray(cell)) return cell;
        if (cell[0] === 'path') {
            const path = cell[1];
            if (isAbsolute(path) || path.split('/').includes('..')) throw new Error('Invalid packaged registry path');
            return join(runtimeRoot, path);
        }
        if (cell.length === 0) return undefined;
        if (typeof cell[0] !== 'number' || rows[cell[0]] === undefined) throw new Error('Invalid packaged registry link');
        return rows[cell[0]];
    }
    graph.rows.forEach((row, id) => {
        const [kind, , entries] = row;
        const target = rows[id]!;
        if (kind === 'array') {
            (target as unknown[]).push(...entries.map(decode));
        } else if (kind === 'set') {
            for (const entry of entries) (target as Set<unknown>).add(decode(entry));
        } else if (kind === 'map') {
            for (const [k, v] of entries) (target as Map<unknown, unknown>).set(decode(k), decode(v));
        } else {
            for (const [key, cell] of entries) {
                if (Array.isArray(cell) && cell[0] === 'deferred') {
                    const [, index, jsonObject] = cell;
                    let read = schemas.get(index);
                    if (!read) {
                        if (!deferredRead) throw new Error('Missing packaged declaration field reader');
                        read = bindDeclarationField(deferredRead(index));
                        schemas.set(index, read);
                    }
                    defineDeferredDeclarationField(target, key, read, jsonObject ? { jsonObject: true } : undefined);
                } else if (key === '__proto__') {
                    Object.defineProperty(target, key, { value: decode(cell), enumerable: true, writable: true, configurable: true });
                } else {
                    (target as Record<string, unknown>)[key] = decode(cell);
                }
            }
        }
    });
    // The sidecar owner copies its record. Install it after all its fields have been linked.
    graph.rows.forEach((row, id) => {
        if ((row[0] === 'object' || row[0] === 'null-object') && Array.isArray(row[3]) && row[3].length !== 0) {
            attachPrecomputedDeclarationFields(rows[id]!, decode(row[3]) as Readonly<Record<string, unknown>>);
        }
    });
    const data = decode(graph.root);
    bind?.(data);
    graph.rows.forEach((row, id) => { if (row[1]) Object.freeze(rows[id]); });
    return data;
}

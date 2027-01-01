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
    return decodePackagedRegistryGraph(packRegistryRows(graph), runtimeRoot, undefined, index =>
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

// Let JSON.parse construct the actual objects. Only links and non-JSON fields need fixing up.
export function packRegistryRows(graph: Pick<PackagedRegistryGraph, 'root' | 'rows'>) {
    const links: (number | string)[] = [];
    const other: [number, string, Cell][] = [];
    const maps: [number, readonly (readonly [Cell, Cell])[]][] = [];
    const sets: [number, readonly Cell[]][] = [];
    const nulls: number[] = [];
    const freeze: number[] = [];
    const side: [number, Cell][] = [];
    const rows = graph.rows.map((row, id): object => {
        if (row[1]) freeze.push(id);
        const scalar = (key: string | number, cell: Cell) => {
            if (!Array.isArray(cell)) return cell;
            if (typeof cell[0] === 'number') links.push(id, key, cell[0]);
            else other.push([id, String(key), cell]);
            return null;
        };
        switch (row[0]) {
            case 'map': maps.push([id, row[2]]); return {};
            case 'set': sets.push([id, row[2]]); return {};
            case 'array': return row[2].map((cell, index) => scalar(index, cell));
            case 'object':
            case 'null-object':
                if (row[0] === 'null-object') nulls.push(id);
                if (Array.isArray(row[3]) && row[3].length) side.push([id, row[3]]);
                return Object.fromEntries(row[2].map(([key, cell]) => [key, scalar(key, cell)]));
        }
    });
    return { root: graph.root, rows, links, other, maps, sets, nulls, freeze, side };
}

export function decodePackagedRegistryGraph(
    graph: ReturnType<typeof packRegistryRows>,
    runtimeRoot: string,
    bind?: (data: unknown) => void,
    deferredRead?: (index: number) => () => unknown,
): unknown {
    const { rows, links } = graph;
    for (const id of graph.nulls) Object.setPrototypeOf(rows[id]!, null);
    for (const [id] of graph.maps) rows[id] = new Map();
    for (const [id] of graph.sets) rows[id] = new Set();
    function linked(id: string | number): object {
        if (typeof id !== 'number' || rows[id] === undefined) throw new Error('Invalid packaged registry link');
        return rows[id];
    }
    const schemas = new Map<number, () => unknown>();
    function decode(cell: Cell): unknown {
        if (!Array.isArray(cell)) return cell;
        if (cell[0] === 'path') {
            const path = cell[1];
            if (isAbsolute(path) || path.split('/').includes('..')) throw new Error('Invalid packaged registry path');
            return join(runtimeRoot, path);
        }
        if (cell.length === 0) return undefined;
        if (cell[0] === 'deferred') throw new Error('Unexpected packaged declaration link');
        return linked(cell[0]);
    }
    for (let n = 0; n < links.length; n += 3) {
        const owner = linked(links[n]!) as Record<string, unknown>;
        owner[links[n + 1]!] = linked(links[n + 2]!);
    }
    for (const [id, key, cell] of graph.other) {
        const target = rows[id]!;
        if (!Array.isArray(cell) || cell[0] !== 'deferred') {
            (target as Record<string, unknown>)[key] = decode(cell);
            continue;
        }
        const [, index, jsonObject] = cell;
        let read = schemas.get(index);
        if (!read) {
            if (!deferredRead) throw new Error('Missing packaged declaration field reader');
            read = bindDeclarationField(deferredRead(index));
            schemas.set(index, read);
        }
        defineDeferredDeclarationField(target, key, read, jsonObject ? { jsonObject: true } : undefined);
    }
    for (const [id, entries] of graph.maps) {
        for (const [k, v] of entries) (rows[id] as Map<unknown, unknown>).set(decode(k), decode(v));
    }
    for (const [id, entries] of graph.sets) {
        for (const entry of entries) (rows[id] as Set<unknown>).add(decode(entry));
    }
    for (const [id, cell] of graph.side) {
        attachPrecomputedDeclarationFields(rows[id]!, decode(cell) as Readonly<Record<string, unknown>>);
    }
    const data = decode(graph.root);
    bind?.(data);
    for (const id of graph.freeze) Object.freeze(rows[id]);
    return data;
}

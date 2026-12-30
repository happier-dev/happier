import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const PREFIX_BYTES = 13;
const SEPARATOR = ',\n';
const END = '\n]\n';
const DEFINITION_ROOT = '#/$defs/';
export const SCHEMA_SECTIONS = ['inputSchema', 'resultSchema'];

function renderPublication(summary, input, result, definitions) {
    const header = JSON.stringify({
        ...summary,
        sectionBytes: {
            inputSchema: Buffer.byteLength(input), resultSchema: Buffer.byteLength(result),
            ...(definitions === undefined ? {} : { schemaDefinitions: Buffer.byteLength(definitions) }),
        },
    });
    const headerLength = Buffer.byteLength(header).toString(16).padStart(8, '0');
    const schemaTable = definitions === undefined ? '' : SEPARATOR + definitions;
    return `["${headerLength}",\n${header}${SEPARATOR}${input}${SEPARATOR}${result}${schemaTable}${END}`;
}

function shareActionSchemaDefinitions(maps, namespace) {
    const candidates = new Map();
    const entryByObject = new WeakMap();
    const collect = value => {
        if (!value || typeof value !== 'object') return;
        const seen = entryByObject.get(value);
        if (seen) {
            seen.uses += 1;
            return;
        }
        const key = JSON.stringify(value);
        const known = candidates.get(key);
        if (known) {
            known.uses += 1;
            entryByObject.set(value, known);
            return;
        }
        const entry = { uses: 1, packed: undefined, json: key };
        candidates.set(key, entry);
        entryByObject.set(value, entry);
        // Count children once per distinct parent. A shared parent will only
        // store its children once, so repeated parents don't create false savings.
        for (const child of Object.values(value)) collect(child);
    };
    for (const map of maps) for (const schema of Object.values(map)) collect(schema);
    const definitions = Object.create(null);
    let next = 0;
    const pack = value => {
        if (!value || typeof value !== 'object') return value;
        const entry = entryByObject.get(value) ?? candidates.get(JSON.stringify(value));
        if (entry.packed !== undefined) return entry.packed;
        let changed = false;
        let packed;
        if (Array.isArray(value)) {
            const items = new Array(value.length);
            for (let i = 0; i < value.length; i += 1) {
                const child = value[i];
                const nextChild = pack(child);
                if (nextChild !== child) changed = true;
                items[i] = nextChild;
            }
            packed = changed ? items : value;
        } else {
            const keys = Object.keys(value);
            const entries = new Array(keys.length);
            for (let i = 0; i < keys.length; i += 1) {
                const key = keys[i];
                const child = value[key];
                const nextChild = pack(child);
                if (nextChild !== child) changed = true;
                entries[i] = [key, nextChild];
            }
            packed = changed ? Object.fromEntries(entries) : value;
        }
        if (entry.uses > 1) {
            const name = namespace + next.toString(36);
            const reference = { $ref: DEFINITION_ROOT + name };
            const packedBytes = Buffer.byteLength(changed ? JSON.stringify(packed) : entry.json);
            const repeatedBytes = (entry.uses - 1) * packedBytes;
            const referenceBytes = entry.uses * (19 + name.length);
            if (repeatedBytes > referenceBytes + name.length + 4) {
                definitions[name] = packed;
                next += 1;
                entry.packed = reference;
                return reference;
            }
        }
        entry.packed = packed;
        return packed;
    };
    const values = maps.map(map => Object.fromEntries(Object.entries(map).map(([action, schema]) => [action, pack(schema)])));
    return next ? { values, definitions } : null;
}

/** Render the publisher's summary and two lazily readable maps. */
export function renderIndexedBundledDeclaration(projection) {
    const maps = [projection.inputSchema.valuesByActionId, projection.resultSchema.valuesByActionId];
    const [input, result] = maps.map(map => JSON.stringify(map));
    const inline = renderPublication(projection.summary, input, result);
    // Existing local refs (and identical-looking annotation data) retain their
    // original spelling and scope. The asset codec owns this private namespace.
    let schemaReferenceNamespace = 'b';
    while (input.includes(DEFINITION_ROOT + schemaReferenceNamespace)
        || result.includes(DEFINITION_ROOT + schemaReferenceNamespace)) schemaReferenceNamespace += 'b';
    const shared = shareActionSchemaDefinitions(maps, schemaReferenceNamespace);
    if (!shared) return inline;
    const [sharedInput, sharedResult] = shared.values.map(map => JSON.stringify(map));
    const compact = renderPublication({ ...projection.summary, v: 2, schemaReferenceNamespace },
        sharedInput, sharedResult, JSON.stringify({ $defs: shared.definitions }));
    return Buffer.byteLength(compact) < Buffer.byteLength(inline) ? compact : inline;
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSectionLength(value) {
    return Number.isSafeInteger(value) && value >= 2;
}

function admitHeader(header) {
    if (!isRecord(header) || (header.v !== 1 && header.v !== 2) || !isRecord(header.manifest)
        || !isRecord(header.inputHintsByActionId) || typeof header.declarationDigest !== 'string'
        || typeof header.canonicalDeclarationDigest !== 'string'
        || !isSectionLength(header.sectionBytes?.inputSchema)
        || !isSectionLength(header.sectionBytes?.resultSchema)
        || (header.v === 2 && (typeof header.schemaReferenceNamespace !== 'string'
            || !/^b+$/u.test(header.schemaReferenceNamespace) || !isSectionLength(header.sectionBytes?.schemaDefinitions)))) {
        throw new Error('Invalid bundled plugin declaration header');
    }
    return header;
}

function admitValues(values) {
    if (!isRecord(values)) throw new Error('Invalid bundled plugin declaration schema section');
    return values;
}

function resolveDefinitionReferences(value, prefix, definitions) {
    if (!value || typeof value !== 'object') return value;
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === '$ref' && typeof value.$ref === 'string' && value.$ref.startsWith(prefix)) {
        const definition = definitions.get(value.$ref);
        if (definition === undefined) throw new Error('Unknown bundled Action schema definition');
        return definition;
    }
    for (const key of keys) value[key] = resolveDefinitionReferences(value[key], prefix, definitions);
    return value;
}

export function readBundledDeclarationUtf8Range(fd, offset, length) {
    const bytes = Buffer.allocUnsafe(length);
    let done = 0;
    while (done < length) {
        const count = readSync(fd, bytes, done, length - done, offset + done);
        if (count === 0) throw new Error('Truncated bundled plugin declaration');
        done += count;
    }
    return bytes.toString('utf8');
}

function decodePublication(size, read, consume) {
    const prefix = /^\["([a-f0-9]{8})",\n$/u.exec(read(0, PREFIX_BYTES));
    const headerLength = prefix ? Number.parseInt(prefix[1], 16) : 0;
    if (!headerLength || headerLength > size - PREFIX_BYTES) {
        throw new Error('Invalid bundled plugin declaration index');
    }
    const header = admitHeader(JSON.parse(read(PREFIX_BYTES, headerLength)));
    const inputOffset = PREFIX_BYTES + headerLength + SEPARATOR.length;
    const resultOffset = inputOffset + header.sectionBytes.inputSchema + SEPARATOR.length;
    const resultEnd = resultOffset + header.sectionBytes.resultSchema;
    const tableOffset = resultEnd + SEPARATOR.length;
    const end = header.v === 2 ? tableOffset + header.sectionBytes.schemaDefinitions : resultEnd;
    if (end + END.length !== size) {
        throw new Error('Invalid bundled plugin declaration section lengths');
    }
    let definitions;
    return consume(header, section => {
        const values = admitValues(JSON.parse(read(section === 'inputSchema' ? inputOffset : resultOffset, header.sectionBytes[section])));
        if (header.v === 1 || Object.keys(values).length === 0) return values;
        const prefix = DEFINITION_ROOT + header.schemaReferenceNamespace;
        if (!definitions) {
            const table = JSON.parse(read(tableOffset, header.sectionBytes.schemaDefinitions));
            if (!isRecord(table?.$defs)) throw new Error('Invalid bundled Action schema definitions');
            definitions = new Map();
            for (const [name, value] of Object.entries(table.$defs)) {
                // Children were emitted before their parents, so this also
                // rejects cyclic references and avoids a second graph walk.
                definitions.set(DEFINITION_ROOT + name, resolveDefinitionReferences(value, prefix, definitions));
            }
        }
        for (const key of Object.keys(values)) values[key] = resolveDefinitionReferences(values[key], prefix, definitions);
        return values;
    });
}

/** Read one admitted publication on a single descriptor, including any requested schema map. */
export function withIndexedBundledDeclaration(path, consume) {
    const fd = openSync(path, 'r');
    try {
        return decodePublication(fstatSync(fd).size, (offset, length) => readBundledDeclarationUtf8Range(fd, offset, length), consume);
    } finally {
        closeSync(fd);
    }
}

function materializeManifest(header, readSection) {
    const values = { inputSchema: readSection('inputSchema'), resultSchema: readSection('resultSchema') };
    const actions = header.manifest.contributes?.actions;
    if (Array.isArray(actions)) {
        for (const action of actions) {
            for (const section of SCHEMA_SECTIONS) {
                if (Object.hasOwn(action, section)) action[section] = values[section][action.id];
            }
        }
    }
    return header.manifest;
}

/** Restore the publisher's manifest, including schema positions, for full consumers. */
export function readIndexedBundledDeclarationManifest(path) {
    return withIndexedBundledDeclaration(path, materializeManifest);
}

/** For Git/tree consumers that already own the complete publication bytes. */
export function decodeIndexedBundledDeclarationManifest(bytes) {
    return decodePublication(bytes.length, (offset, length) => bytes.toString('utf8', offset, offset + length), materializeManifest);
}

/** Source builders can also read the object publications of earlier revisions. */
export function decodeBundledDeclarationManifest(bytes) {
    return bytes[0] === 0x5b
        ? decodeIndexedBundledDeclarationManifest(bytes)
        : JSON.parse(bytes.toString('utf8'));
}

import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgDump } from '@electric-sql/pglite-tools/pg_dump';
import { PGlite as LegacyPglite, type PGliteOptions } from 'pglite-pg17';
import type { CreatePrismaMigrationLedgerClient } from '../migrations/readPrismaMigrationLedger';

export type AdmitPglitePg17 = (createClient: CreatePrismaMigrationLedgerClient) => Promise<void>;

declare const __HAPPIER_EMBED_LEGACY_PGLITE_ASSETS__: boolean;

// Node supplies this API even in consumers that compile without the WebAssembly value declaration.
declare const WebAssembly: {
    compile(bytes: Uint8Array): Promise<NonNullable<PGliteOptions['wasmModule']>>;
};

// The pinned dump tool uses these three PG17 operations. Its published declaration
// names the full PGlite class, which pnpm resolves to the active engine's declaration.
const dumpPg17 = pgDump as (options: {
    pg: Pick<LegacyPglite, 'exec' | 'execProtocolRawSync' | 'query'>;
}) => Promise<File>;

async function loadEmbeddedLegacyAssets(): Promise<PGliteOptions> {
    if (typeof __HAPPIER_EMBED_LEGACY_PGLITE_ASSETS__ === 'undefined') return {};
    const [wasm, data] = await Promise.all([
        readFile(new URL('./pg17-pglite.wasm', import.meta.url)),
        readFile(new URL('./pg17-pglite.data', import.meta.url)),
    ]);
    return { wasmModule: await WebAssembly.compile(wasm), fsBundle: new Blob([data]) };
}

export async function restorePglitePg17(sourceCopy: string, restored: string, admit?: AdmitPglitePg17): Promise<void> {
    const legacy = await LegacyPglite.create(sourceCopy, await loadEmbeddedLegacyAssets());
    let dump: File;
    try {
        await admit?.(async () => ({
            $connect: async () => {},
            $disconnect: async () => {},
            $queryRawUnsafe: async (sql, ...values) => (await legacy.query<Record<string, unknown>>(sql, values)).rows,
        }));
        dump = await dumpPg17({ pg: legacy });
    } finally {
        await legacy.close();
    }

    const target = await PGlite.create(restored);
    try {
        await target.exec(await dump.text());
    } finally {
        await target.close();
    }
}

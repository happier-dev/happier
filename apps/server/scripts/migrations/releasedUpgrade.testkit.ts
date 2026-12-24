import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';

import released from '../migrationsConsistency.released.json';
import { applyPostgresMigrations, applySqliteMigrations } from '../prismaMigrations';

export type EmbeddedProvider = 'sqlite' | 'postgres';

export interface ReleasedDatabase {
    /** The SQLite file. PostgreSQL runs in memory. */
    databasePath: string;
    execute(sql: string): Promise<void>;
    query(sql: string): Promise<Record<string, unknown>[]>;
    /** Deploys every migration that follows the released chain. */
    upgrade(): Promise<{ applied: string[] }>;
    close(): Promise<void>;
}

/** An empty database exactly as the last released 0.2 Server leaves it, on the embedded engines. */
export async function openReleasedDatabase(provider: EmbeddedProvider): Promise<ReleasedDatabase> {
    const directory = await mkdtemp(join(tmpdir(), 'happier-released-upgrade-'));
    const databasePath = join(directory, 'home.sqlite');
    const migrationsDir = join(directory, 'migrations');
    const source = join(import.meta.dirname, '../../prisma', ...(provider === 'sqlite' ? ['sqlite'] : []), 'migrations');
    const postgres = provider === 'postgres' ? new PGlite() : null;
    const sqlite = provider === 'sqlite' ? new DatabaseSync(databasePath) : null;
    const deploy = () => sqlite ? applySqliteMigrations({ databasePath, migrationsDir })
        : applyPostgresMigrations({ db: postgres!, migrationsDir });
    const close = async () => {
        sqlite?.close();
        await postgres?.close();
        await rm(directory, { recursive: true, force: true });
    };
    try {
        for (const name of Object.keys(released.providers[provider])) {
            await cp(join(source, name), join(migrationsDir, name), { recursive: true });
        }
        await deploy();
        sqlite?.exec('PRAGMA foreign_keys=ON');
    } catch (error) {
        await close();
        throw error;
    }
    return {
        databasePath,
        execute: async sql => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); },
        query: async sql => sqlite ? sqlite.prepare(sql).all()
            : (await postgres!.query<Record<string, unknown>>(sql)).rows,
        upgrade: async () => {
            for (const entry of await readdir(source, { withFileTypes: true })) {
                if (entry.isDirectory()) await cp(join(source, entry.name), join(migrationsDir, entry.name), { recursive: true });
            }
            return await deploy();
        },
        close,
    };
}

/** The final schema on an empty database. */
export async function openCurrentDatabase(provider: EmbeddedProvider): Promise<ReleasedDatabase> {
    const database = await openReleasedDatabase(provider);
    try {
        await database.upgrade();
        return database;
    } catch (error) {
        await database.close();
        throw error;
    }
}

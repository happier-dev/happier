import { describe, expect, it, vi } from 'vitest';
import { openPostgresqlConnection } from './postgresql.js';

type DriverResult = { fields: { name: string }[]; rows: (string | null)[][] };
const driver = vi.hoisted(() => ({ roundTrip: vi.fn<(sql: string) => DriverResult>() }));

// Keep the real connection and read-role planner. Replace the external PostgreSQL driver transport.
vi.mock('pg', async (importOriginal) => {
    const { EventEmitter } = await import('node:events');
    const pg = await importOriginal<typeof import('pg')>();
    class Client extends EventEmitter {
        connection = new EventEmitter();
        async connect() {
            this.connection.emit('parameterStatus', { parameterName: 'standard_conforming_strings', parameterValue: 'on' });
        }
        query(request: { text: string; callback: (error: Error | null, result?: DriverResult) => void }) {
            queueMicrotask(() => {
                try { request.callback(null, driver.roundTrip(request.text)); }
                catch (error) { request.callback(error instanceof Error ? error : new Error(String(error))); }
            });
        }
        async end() {}
    }
    return { ...pg, Client };
});

const role = 'happier_ro_0123456789abcdef';
const database = 'physical"db';
const frame = (columns: string[], rows: DriverResult['rows']): DriverResult => ({
    fields: columns.map(name => ({ name })), rows,
});

describe('PostgreSQL read-role review', () => {
    it.each([{ schemas: ['sales', 'app"data'] }, { schemas: [] }])('reads database and schemas in one native request ($schemas)', async ({ schemas }) => {
        driver.roundTrip.mockReset().mockImplementation(sql => {
            if (sql.includes("set_config('standard_conforming_strings'")) {
                return frame(['database', 'database_oid', 'current_user', 'server_version', 'engine_started_at'],
                    [[database, '42', 'fixture_admin', '170000', '2026-12-20 00:00:00+00']]);
            }
            if (sql.includes('pg_catalog.pg_namespace')) {
                return sql.includes('current_database()')
                    ? frame(['database', 'nspname'], schemas.length ? schemas.map(name => [database, name]) : [[database, null]])
                    : frame(['nspname'], schemas.map(name => [name]));
            }
            throw new Error('Unrecognized fixture request');
        });
        const connection = await openPostgresqlConnection('postgresql://admin@unreachable.invalid/proxy_alias');
        try {
            const plan = await connection.prepareReadRole(role);
            expect(plan.database).toBe(database);
            expect(plan.statements).toContain(`GRANT CONNECT ON DATABASE "physical""db" TO "${role}"`);
            const grants = plan.statements.filter(sql => sql.startsWith('GRANT USAGE ON SCHEMA'));
            expect(grants).toEqual([...schemas].sort().map(name => `GRANT USAGE ON SCHEMA "${name.replaceAll('"', '""')}" TO "${role}"`));
            expect(driver.roundTrip).toHaveBeenCalledTimes(1);
        } finally { await connection.close(); }
    });
});

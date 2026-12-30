import { describe, expect, it, vi } from 'vitest';
import type { DatabaseTls } from '../connection.js';
import { openPostgresqlConnection } from './postgresql.js';

type DriverResult = { fields: { name: string }[]; rows: (string | null)[][] };
const driver = vi.hoisted(() => ({ roundTrip: vi.fn<(sql: string, values?: readonly unknown[]) => DriverResult>() }));

// Keep the real connection and read-role planner. Replace the external PostgreSQL driver transport.
vi.mock('pg', async (importOriginal) => {
    const { EventEmitter } = await import('node:events');
    const pg = await importOriginal<typeof import('pg')>();
    class Client extends EventEmitter {
        connection = new EventEmitter();
        async connect() {
            this.connection.emit('parameterStatus', { parameterName: 'standard_conforming_strings', parameterValue: 'on' });
        }
        query(request: { text: string; values?: readonly unknown[]; callback: (error: Error | null, result?: DriverResult) => void }) {
            queueMicrotask(() => {
                try { request.callback(null, driver.roundTrip(request.text, request.values)); }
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

    it('sends the reviewed PostgreSQL setup in one native request regardless of schema count', async () => {
        const schemas = ['app"data', ...Array.from({ length: 19 }, (_, index) => `report_${index}`)];
        const nativeRequests: string[] = [];
        driver.roundTrip.mockReset().mockImplementation(sql => {
            if (sql.includes('has_database_privilege')) {
                nativeRequests.push('proof');
                return frame(['verified'], [['t']]);
            }
            if (sql.includes('pg_catalog.pg_namespace')) {
                nativeRequests.push('scope');
                return frame(['database', 'nspname', 'nothing_to_share', 'omitted'], [
                    ...schemas.map(schema => [database, schema, 'f', 'f']),
                    [database, 'vendor', 'f', 't'],
                ]);
            }
            if (/^(CREATE ROLE|GRANT|ALTER ROLE)\b/u.test(sql)) {
                nativeRequests.push('ddl');
                return frame([], []);
            }
            nativeRequests.push(sql);
            return frame([], []);
        });
        const connection = await openPostgresqlConnection('postgresql://admin@unreachable.invalid/proxy_alias');
        try {
            const reviewed = await connection.prepareReadRole(role);
            nativeRequests.length = 0;
            const setup = await connection.setupReadRole(reviewed);
            expect(setup).toMatchObject({ ok: true, omittedSchemas: ['vendor'] });
            expect(reviewed.statements.join('\n')).not.toContain('"vendor"');
            expect(nativeRequests).toEqual(['scope', 'BEGIN', 'ddl', 'proof', 'COMMIT']);
        } finally { await connection.close(); }
    });

    const setUpLogin = async (tls: DatabaseTls, createError?: (values: readonly unknown[]) => Error) => {
        const statements: string[] = [];
        const parameters: unknown[] = [];
        driver.roundTrip.mockReset().mockImplementation((sql, values) => {
            statements.push(sql);
            parameters.push(...values ?? []);
            if (sql.includes('has_database_privilege')) return frame(['verified'], [['t']]);
            if (sql.includes('pg_catalog.pg_namespace')) return frame(['database', 'nspname'], [[database, 'public']]);
            if (createError && sql.includes('CREATE ROLE')) throw createError(parameters);
            return frame([], []);
        });
        const connection = await openPostgresqlConnection('postgresql://admin@unreachable.invalid/proxy_alias', undefined, { tls });
        try { return { setup: await connection.setupReadRole(await connection.prepareReadRole(role)), sql: statements.join('\n'), parameters }; }
        finally { await connection.close(); }
    };

    it('lets a verified server hash the password and keeps it out of SQL text', async () => {
        // Neon refuses a SCRAM verifier; pg_stat_statements keeps the text of every statement.
        const { setup, sql, parameters } = await setUpLogin({ trust: 'verified' });
        if (!setup.ok) throw new Error(setup.code);
        expect(sql).toContain(`CREATE ROLE "${role}" LOGIN NOSUPERUSER`);
        expect(sql).not.toContain('SCRAM-SHA-256$');
        expect(sql).not.toContain(setup.password);
        expect(parameters).toContain(setup.password);
    });

    it('never sends the password to a server whose identity is not verified', async () => {
        const { setup, sql, parameters } = await setUpLogin({ trust: 'encrypted_unverified' });
        if (!setup.ok) throw new Error(setup.code);
        expect(sql).toContain('SCRAM-SHA-256$');
        expect(sql).not.toContain(setup.password);
        expect(parameters).not.toContain(setup.password);
    });

    it('leaves the password out of a refused setup', async () => {
        let password: unknown;
        const { setup } = await setUpLogin({ trust: 'verified' }, values => {
            password = values.find(value => typeof value === 'string' && value.length === 43);
            return Object.assign(new Error(`could not create role with ${String(password)}`),
                { code: '42501', where: `SQL statement "CREATE ROLE x PASSWORD '${String(password)}'"` });
        });
        expect(password).toEqual(expect.any(String));
        expect(setup).toMatchObject({ ok: false, code: 'database_read_role_setup_failed', cause: { code: '42501' } });
        expect(JSON.stringify(setup)).not.toContain(password);
    });
});

import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { expect, it } from 'vitest';

import { keepPostgresqlAccessRights } from './postgresqlAccessRights.js';

const run = promisify(execFile);
const binaries = process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';

it('keeps every login’s access when a backup without access rights replaces the data', async () => {
    const socket = await mkdtemp(join(tmpdir(), 'dbw-pg-rights-'));
    const data = join(socket, 'data');
    const command = (name: string, args: string[]) => run(join(binaries, name), args);
    const address = (user: string) => `postgresql://${user}@localhost/postgres?host=${encodeURIComponent(socket)}`;
    const connect = async (user: string) => {
        const client = new Client({ host: socket, user, database: 'postgres' });
        await client.connect();
        return client;
    };
    // The managed backup's own flags.
    const dump = (name: string) => command('pg_dump', ['-Fc', '--no-owner', '--no-acl', '-f', join(socket, name), address('shop_owner')]);
    const restore = (name: string) => command('pg_restore', ['--no-owner', '--no-acl', '--clean', '--if-exists', '--exit-on-error',
        '--single-transaction', `--dbname=${address('shop_owner')}`, join(socket, name)]);
    const clients: Client[] = [];
    let started = false;
    try {
        await command('initdb', ['-D', data, '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await command('pg_ctl', ['-D', data, '-l', join(socket, 'postgres.log'), '-o', `-c listen_addresses='' -k ${socket}`, '-w', 'start']);
        started = true;
        const admin = await connect('fixture');
        clients.push(admin);
        await admin.query(`
            CREATE ROLE shop_owner LOGIN; CREATE ROLE shop_app LOGIN; CREATE ROLE shop_reader LOGIN; CREATE ROLE former LOGIN;
            GRANT CREATE ON DATABASE postgres TO shop_owner;
            GRANT CREATE ON SCHEMA public TO shop_owner;
            SET ROLE shop_owner;
            CREATE TABLE orders(id serial PRIMARY KEY, note text, price int);
            INSERT INTO orders(note, price) VALUES ('kept', 1);
            CREATE VIEW recent AS SELECT id FROM orders;
            CREATE TYPE public.status AS ENUM ('ready', 'sent');
            CREATE DOMAIN public.ordinary AS text;
            ALTER DEFAULT PRIVILEGES REVOKE USAGE ON TYPES FROM PUBLIC;
            CREATE SCHEMA "Report's";
            CREATE TABLE "Report's"."Daily ""sum"""(id int);
            CREATE FUNCTION secret(a int, OUT b int) LANGUAGE sql SECURITY DEFINER AS 'SELECT 7';
            CREATE TABLE tenants(owner text);
            INSERT INTO tenants VALUES ('shop_reader'), ('somebody else');
            GRANT SELECT ON orders TO former;
            CREATE TABLE notes(owner text);
            INSERT INTO notes VALUES ('shop_reader'), ('somebody else');
            ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
            CREATE POLICY readable ON notes USING (true);
            CREATE TABLE same(owner text);
            ALTER TABLE same ENABLE ROW LEVEL SECURITY;
            CREATE POLICY own_rows ON same TO shop_reader, shop_app USING (owner = current_user);
        `);
        await dump('old.dump');
        // The rights of this moment, not those of the backup, are the ones to keep.
        await admin.query(`
            REVOKE SELECT ON orders FROM former;
            REVOKE USAGE ON TYPE public.status FROM PUBLIC;
            GRANT USAGE ON TYPE public.status TO shop_app;
            GRANT SELECT, INSERT, UPDATE ON orders TO shop_app WITH GRANT OPTION;
            GRANT USAGE ON SEQUENCE orders_id_seq TO shop_app;
            GRANT SELECT (id, note) ON orders TO shop_reader;
            GRANT SELECT ON recent TO shop_reader;
            GRANT USAGE ON SCHEMA "Report's" TO shop_reader;
            GRANT SELECT ON "Report's"."Daily ""sum""" TO shop_reader;
            ALTER DEFAULT PRIVILEGES IN SCHEMA "Report's" GRANT SELECT ON TABLES TO shop_reader;
            DROP FUNCTION secret(int);
            CREATE FUNCTION secret(renamed int, OUT b int) LANGUAGE sql SECURITY DEFINER AS 'SELECT 7';
            REVOKE EXECUTE ON FUNCTION secret(int) FROM PUBLIC;
            GRANT EXECUTE ON FUNCTION secret(int) TO shop_app;
            CREATE TABLE later(id int);
            GRANT SELECT ON later TO shop_app;
            INSERT INTO orders(note, price) VALUES ('undone', 2);
            ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO shop_app WITH GRANT OPTION;
            GRANT SELECT ON recent TO shop_app;
            GRANT SELECT ON tenants TO shop_reader, shop_app;
            ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
            CREATE POLICY own_rows ON tenants USING (owner = current_user);
            GRANT SELECT ON notes, same TO shop_reader;
            ALTER POLICY readable ON notes USING (owner = current_user);
            RESET ROLE;
        `);
        const [app, reader, former] = [await connect('shop_app'), await connect('shop_reader'), await connect('former')];
        clients.push(app, reader, former);
        expect((await reader.query('SELECT owner FROM tenants')).rows).toEqual([{ owner: 'shop_reader' }]);
        const rights = async () => (await admin.query(`
            SELECT n.nspname || '.' || c.relname AS object, c.relacl::text AS acl, pg_get_userbyid(c.relowner) AS owner,
                (SELECT string_agg(attname || attacl::text, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid = c.oid AND attacl IS NOT NULL) AS columns
                FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'Report''s') AND c.relkind IN ('r', 'v', 'S') AND c.relname <> 'tenants'
            UNION ALL SELECT 'schema ' || nspname, nspacl::text, pg_get_userbyid(nspowner), NULL FROM pg_namespace WHERE nspname IN ('public', 'Report''s')
            UNION ALL SELECT 'function', proacl::text, pg_get_userbyid(proowner), NULL FROM pg_proc WHERE proname = 'secret'
            UNION ALL SELECT typname, COALESCE(typacl, acldefault('T', typowner))::text, pg_get_userbyid(typowner), NULL
                FROM pg_type WHERE typnamespace = 'public'::regnamespace AND typname IN ('status', 'ordinary')
            UNION ALL SELECT 'default ' || defaclnamespace::regnamespace, defaclacl::text, pg_get_userbyid(defaclrole), NULL FROM pg_default_acl
            ORDER BY 1`)).rows;
        const sorted = (rows: Awaited<ReturnType<typeof rights>>) => rows.map(row => ({ ...row,
            acl: row.acl?.slice(1, -1).split(',').sort() }));
        const before = sorted(await rights());

        const kept = await keepPostgresqlAccessRights({ connectionString: address('shop_owner') }, async () => {
            await restore('old.dump');
            return 'restored';
        });
        expect(kept).toEqual({ result: 'restored', refused: [
            expect.stringMatching(/^TABLE public\.tenants: .*row level security/u),
            // The policy belongs to the restored state, so access comes back and the change is named. An equal policy is not.
            expect.stringMatching(/^TABLE public\.notes: .*row policies/u)] });
        expect((await reader.query('SELECT owner FROM notes')).rows).toHaveLength(2);

        expect(sorted(await rights())).toEqual(before);
        await app.query('CREATE TEMP TABLE derived(status public.status); DROP TABLE derived');
        await expect(reader.query('CREATE TEMP TABLE derived(status public.status)')).rejects.toMatchObject({ code: '42501' });
        await reader.query('CREATE TEMP TABLE control(value public.ordinary); DROP TABLE control');
        expect((await app.query("INSERT INTO orders(note, price) VALUES ('new', 3) RETURNING (SELECT count(*)::int FROM orders) AS before")).rows)
            .toEqual([{ before: 1 }]);
        expect((await app.query('SELECT secret(1)')).rows).toEqual([{ secret: 7 }]);
        await expect(reader.query('SELECT secret(1)')).rejects.toMatchObject({ code: '42501' });
        await expect(reader.query('SELECT price FROM orders')).rejects.toMatchObject({ code: '42501' });
        await expect(former.query('SELECT id FROM orders')).rejects.toMatchObject({ code: '42501' });
        // The backup knows no row level security, so these logins would read everybody's rows.
        for (const login of [reader, app]) await expect(login.query('SELECT owner FROM tenants')).rejects.toMatchObject({ code: '42501' });

        // A lost answer, a right an admin took away meanwhile on a table the backup lacks, one it can't grant, and a removed login.
        await dump('new.dump');
        await admin.query(`SET ROLE shop_owner; CREATE TABLE extra(id int); GRANT SELECT ON extra TO shop_reader; RESET ROLE;
            CREATE ROLE gone LOGIN; GRANT SELECT ON orders TO gone;`);
        await expect(keepPostgresqlAccessRights({ connectionString: address('shop_owner') }, async () => {
            await restore('new.dump');
            await admin.query('REVOKE SELECT ON extra FROM shop_reader');
            throw new Error('answer lost');
        })).rejects.toThrow('answer lost');
        expect((await reader.query('SELECT id, note FROM orders ORDER BY id')).rows).toHaveLength(2);
        expect((await app.query('SELECT id FROM later')).rows).toEqual([]);
        await expect(reader.query('SELECT id FROM extra')).rejects.toMatchObject({ code: '42501' });
        await admin.query('GRANT SELECT ON extra TO shop_reader');

        const partly = await keepPostgresqlAccessRights({ connectionString: address('shop_owner') }, async () => {
            await restore('new.dump');
            await admin.query('DROP ROLE gone; DROP TABLE extra; CREATE TABLE extra(id int); GRANT SELECT ON extra TO shop_owner');
        });
        expect(partly.refused).toContain('GRANT SELECT ON TABLE public.orders TO gone: 42704');
        expect(partly.refused).toContain('GRANT SELECT ON TABLE public.extra TO shop_reader: not permitted');
        expect((await reader.query('SELECT id FROM recent')).rows).toHaveLength(2);

        // The server can no longer be asked: the logins are named, without the driver's message.
        const cut = await keepPostgresqlAccessRights({ connectionString: address('shop_owner') }, async () => {
            await admin.query('ALTER ROLE shop_owner NOLOGIN');
        });
        expect(cut.refused).toContain('shop_app: 28000');
        expect(cut.refused).toContain('shop_reader: 28000');
    } finally {
        try { await Promise.all(clients.map(client => client.end())); }
        finally {
            try { if (started) await command('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']); }
            finally { await rm(socket, { recursive: true, force: true }); }
        }
    }
}, 60_000);

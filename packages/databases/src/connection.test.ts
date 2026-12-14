import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { parseDatabaseConnectionUrl, maskDatabaseConnectionUrl, withDatabaseConnectionUrlOptions, sqliteDatabaseFileUrl } from './connection.js';

describe('shared connection URL parsing and masking', () => {
    it('decodes credentials once and never carries credentials or query values in a masked address', () => {
        const input = 'postgresql://user%40tenant:p%40ss%3Aword@[::1]:5440/db%2Fname?sslmode=require&password=secret&token=sensitive#private';
        expect(parseDatabaseConnectionUrl(input)).toEqual({ engine: 'postgresql', hostname: '[::1]', port: 5440,
            database: new Client({ connectionString: input }).database, username: 'user@tenant', password: 'p@ss:word',
            options: { sslmode: 'require', password: 'secret', token: 'sensitive' } });
        const masked = maskDatabaseConnectionUrl(input);
        expect(masked).toBe('postgresql://[::1]:5440/db%2Fname?sslmode=%5Bredacted%5D&password=%5Bredacted%5D&token=%5Bredacted%5D');
        expect(masked).not.toMatch(/user|p%40ss|secret|sensitive|private/);
    });
    it.each(['db%2Fname', 'db%23name', 'db%252Fname', 'db%20name'])(
        'matches the PostgreSQL driver database identity for %s before connection', database => {
        const connectionString = `postgresql://fixture:synthetic@selected/${database}`;
        expect(parseDatabaseConnectionUrl(connectionString).database)
            .toBe(new Client({ connectionString }).database);
    });
    it('keeps mysql and SQLite schemes under their engine owner without treating arbitrary URLs as databases', () => {
        expect(parseDatabaseConnectionUrl('mysql://user:password@localhost/schema').engine).toBe('mysql');
        expect(parseDatabaseConnectionUrl('mysql://user:password@localhost/db%2Fname').database).toBe('db/name');
        expect(parseDatabaseConnectionUrl('file:///tmp/data%20one.sqlite?mode=ro')).toMatchObject({ engine: 'sqlite', database: '/tmp/data one.sqlite' });
        for (const input of ['https://host/secret', 'postgresql://user:secret@host:bad/db', 'postgresql://host/%ZZ']) {
            expect(() => parseDatabaseConnectionUrl(input)).toThrow(expect.objectContaining({ code: 'invalid_database_connection_url', message: 'The database connection URL is invalid' }));
        }
    });
});

it('preserves SQLite file URL authority, Windows drive paths and escaped filenames for native path conversion', () => {
    for (const [input, expected] of [
        ['file:///C:/data/db%20one.sqlite', 'file:///C:/data/db%20one.sqlite'],
        ['file://server/share/db%23one.sqlite', 'file://server/share/db%23one.sqlite'],
        ['sqlite:///C:/data/db%20one.sqlite?mode=ro', 'file:///C:/data/db%20one.sqlite?mode=ro'],
        ['sqlite://server/share/db%23one.sqlite', 'file://server/share/db%23one.sqlite'],
        ['sqlite:///tmp/db%2520one.sqlite', 'file:///tmp/db%2520one.sqlite'],
    ]) expect(sqliteDatabaseFileUrl(input)).toBe(expected);
    expect(fileURLToPath(sqliteDatabaseFileUrl('sqlite:///C:/data/db%20one.sqlite'), { windows: true }))
        .toBe('C:\\data\\db one.sqlite');
    expect(fileURLToPath(sqliteDatabaseFileUrl('sqlite://server/share/db%23one.sqlite'), { windows: true }))
        .toBe('\\\\server\\share\\db#one.sqlite');
});

it('refuses non-SQLite and relative addresses without including private URL material in errors', () => {
    for (const input of ['postgresql://user:secret@host/db', 'sqlite:relative.sqlite', 'sqlite://user:secret@host/db']) {
        expect(() => sqliteDatabaseFileUrl(input)).toThrow(expect.objectContaining({
            code: 'invalid_database_connection_url', message: 'The database connection URL is invalid',
        }));
    }
});


it('overrides driver-sensitive URI options at the shared URL owner without dropping credentials or TLS configuration', () => {
    const url = withDatabaseConnectionUrlOptions('mysql://user:password@host/db?multipleStatements=true&debug=true&ssl=%7B%22rejectUnauthorized%22%3Atrue%7D', { multipleStatements: null, debug: null, rowsAsArray: 'true' });
    expect(parseDatabaseConnectionUrl(url)).toEqual({ engine: 'mysql', hostname: 'host', database: 'db', username: 'user', password: 'password',
        options: { ssl: '{"rejectUnauthorized":true}', rowsAsArray: 'true' } });
});

import assert from 'node:assert/strict';

/** @param {{ host: string, port: string, database: string, user: string, password: string }} entry */
export function serializePostgresPassfileEntry({ host, port, database, user, password }) {
    const fields = [host, port, database, user, password];
    assert(fields.every(field => field && !/[\r\n]/u.test(field)), 'Expected single-line PostgreSQL fixture login fields');
    return fields.map(field => field.replace(/[:\\]/gu, '\\$&')).join(':') + '\n';
}

import { expect, it } from 'vitest';
import { executePostgresqlOperation, type PostgresqlQuery } from './operations.js';

const input = { operation: 'stats.read', target: { kind: 'connection', ownerAccountId: 'account', connectionId: 'fixture' },
    request: { kind: 'stats.read', group: 'indexAdvice', selection: { statementKey: '1:2:3:true' } } } as const;
const stats = { database: 'neondb', serverVersion: '170012', pgStatStatements: { schema: 'public', version: '1.11' },
    intervalBasis: { bindingKey: 'binding', databaseIdentity: 'neondb', selectionKey: 'advice' } };

/** Answers as PostgreSQL. A provider's proxy announces its own process id at connect, so none is asked for here. */
const query: PostgresqlQuery = async ({ text }) => {
    const answer = (rows: (string | null)[][], names: string[] = rows[0]?.map((_, index) => `c${index}`) ?? []) =>
        ({ rows, fields: names.map(name => ({ name, dataTypeID: 25 })), command: 'SELECT', rowCount: rows.length });
    if (text.includes('EXPLAIN')) return answer([[JSON.stringify([{ Plan: { 'Total Cost': explains++ === 0 ? 1500 : 45, 'Index Name': 'hypo' } }])]]);
    if (text.includes('hypopg_create_index')) return answer([['hypo']]);
    if (text.includes('hypopg_reset')) return answer([[null]]);
    if (text.includes("'hypopg'")) return answer([['public', '']]);
    if (text.includes('pg_attribute')) return answer([['public', 'orders', 'customer_id']]);
    return answer([['SELECT * FROM public.orders WHERE customer_id = $1', 'f']], ['query', 'visibility_restricted']);
};
let explains = 0;
const read = async (transport: { holdsSession?: true }) => {
    explains = 0;
    const result = await executePostgresqlOperation(input, query, { stats: { ...stats, ...transport } });
    if (!result.ok || result.operation !== 'stats.read') throw new Error(JSON.stringify(result));
    return result.observation;
};

it('suggests an index on a held session, whatever process id its proxy announced', async () => {
    expect(await read({ holdsSession: true })).toMatchObject({ status: 'available', group: 'indexAdvice',
        data: [{ relation: { schema: 'public', name: 'orders' }, column: 'customer_id', baselineCost: 1500, candidateCost: 45 }] });
});

it('refuses a transport that does not hold one session, where a hypothetical index would not reach the next statement', async () => {
    expect(await read({})).toMatchObject({ status: 'unavailable', reason: 'unsupported_transport' });
});

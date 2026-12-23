import type { SqlDriverAdapter, SqlQuery, Transaction } from '@prisma/driver-adapter-utils';
import { vi } from 'vitest';

import * as drivers from '@/storage/prismaDriverAdapters';

type Statement = { sql: string; rows: number; ms: number; plan?: unknown[][] };

/** Observe real statement and transaction costs below Prisma's relation loader. */
export function observeDiscussionAttentionSql(inspectQuery?: (query: SqlQuery) => void) {
    let capture: { statements: Statement[]; explain: Array<() => Promise<void>>; explainStatement?: (sql: string) => boolean } | undefined;
    const original = drivers.createPrismaDriverAdapter;
    const spy = vi.spyOn(drivers, 'createPrismaDriverAdapter').mockImplementation((provider, url, options) => {
        const driver = original(provider, url, options);
        const { factory } = driver;
        const wrap = <T extends SqlDriverAdapter | Transaction>(target: T, connection: SqlDriverAdapter): T => new Proxy(target, {
            get(owner, property, receiver) {
                if (property === 'queryRaw') return async (query: SqlQuery) => {
                    if (!capture) return owner.queryRaw(query);
                    inspectQuery?.(query);
                    const statement = { sql: query.sql, rows: 0, ms: 0 } as Statement;
                    capture.statements.push(statement);
                    if (capture.explainStatement?.(query.sql)
                        || (process.env.HAPPIER_PROFILE_DISCUSSION_ATTENTION === '1' && /^\s*(SELECT|WITH)\b/i.test(query.sql))) {
                        const prefix = provider === 'sqlite' ? 'EXPLAIN QUERY PLAN ' : 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ';
                        capture.explain.push(async () => {
                            const plan = await connection.queryRaw({ ...query, sql: prefix + query.sql });
                            statement.plan = plan.rows;
                        });
                    }
                    const start = performance.now();
                    const result = await owner.queryRaw(query);
                    statement.ms = performance.now() - start;
                    statement.rows = result.rows.length;
                    return result;
                };
                if (property === 'executeRaw') return async (query: SqlQuery) => {
                    if (!capture) return owner.executeRaw(query);
                    const start = performance.now();
                    const result = await owner.executeRaw(query);
                    capture.statements.push({ sql: query.sql, rows: 0, ms: performance.now() - start });
                    return result;
                };
                const member: unknown = Reflect.get(owner, property, receiver);
                return typeof member === 'function' ? member.bind(owner) : member;
            },
        });
        return { ...driver, factory: {
            provider: factory.provider,
            adapterName: factory.adapterName,
            async connect() {
                const connection = await factory.connect();
                const adapter = wrap(connection, connection);
                const startTransaction = connection.startTransaction.bind(connection);
                adapter.startTransaction = async isolation => {
                    const start = performance.now();
                    const tx = await startTransaction(isolation);
                    const ms = performance.now() - start;
                    if (capture) {
                        // startTransaction executes these statements inside the adapters, below queryRaw.
                        capture.statements.push({ sql: provider === 'sqlite' ? 'PRAGMA query_only' : 'BEGIN', rows: 0, ms });
                        capture.statements.push({ sql: provider === 'sqlite' ? 'BEGIN DEFERRED' : 'SET TRANSACTION ISOLATION LEVEL', rows: 0, ms: 0 });
                    }
                    return wrap(tx, connection);
                };
                return adapter;
            },
        } };
    });
    return {
        restore: () => spy.mockRestore(),
        async measure<T>(run: () => Promise<T>, explainStatement?: (sql: string) => boolean) {
            const observed = { statements: [] as Statement[], explain: [] as Array<() => Promise<void>>, explainStatement };
            capture = observed;
            const start = performance.now();
            let result: T;
            try { result = await run(); }
            finally { capture = undefined; }
            const ms = performance.now() - start;
            for (const explain of observed.explain) await explain();
            return { result, ms, statements: observed.statements };
        },
    };
}

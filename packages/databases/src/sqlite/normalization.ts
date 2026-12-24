import { normalizeScannedStatement } from '../statement.js';
import { scanSqliteStatements } from './statement.js';

/** Fingerprinting needs the SDK's digest; executing a statement doesn't, so its worker never loads this. */
export const normalizeSqliteStatement = (sql: string) => normalizeScannedStatement(sql, scanSqliteStatements(sql));

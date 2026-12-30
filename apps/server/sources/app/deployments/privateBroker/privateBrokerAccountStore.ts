import type { Pool, PoolClient } from 'pg';

type BrokerAccount = Readonly<{ homeId: string; accountId: string }>;

export const brokerAccountClosureSchema = `
    CREATE TABLE IF NOT EXISTS broker_closed_account (
        home_id text NOT NULL,
        account_id text NOT NULL,
        PRIMARY KEY (home_id, account_id)
    );`;

export async function inBrokerTransaction<T>(pool: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await run(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
}

export async function lockBrokerAccount(client: PoolClient, { homeId, accountId }: BrokerAccount): Promise<void> {
    // The row for a closed Account may not exist yet. Serialize its creation with first admissions.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array('broker-account'::text, $1::text, $2::text)::text, 0))",
        [homeId, accountId]);
}

export async function isBrokerAccountClosed(database: Pool | PoolClient, { homeId, accountId }: BrokerAccount): Promise<boolean> {
    const closed = await database.query('SELECT 1 FROM broker_closed_account WHERE home_id = $1 AND account_id = $2', [homeId, accountId]);
    return Boolean(closed.rowCount);
}

export async function admitBrokerAccount<T>(pool: Pool, account: BrokerAccount, admit: (client: PoolClient) => Promise<T>): Promise<T | null> {
    return await inBrokerTransaction(pool, async client => {
        await lockBrokerAccount(client, account);
        return await isBrokerAccountClosed(client, account) ? null : await admit(client);
    });
}

export async function closeBrokerAccount(pool: Pool, account: BrokerAccount, erase: (client: PoolClient) => Promise<void>): Promise<void> {
    await inBrokerTransaction(pool, async client => {
        await lockBrokerAccount(client, account);
        await client.query('INSERT INTO broker_closed_account (home_id, account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [account.homeId, account.accountId]);
        await erase(client);
    });
}

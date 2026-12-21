import { DuckDBInstance } from '@duckdb/node-api';

export async function seedDuckDbFixture(path: string): Promise<void> {
    const instance = await DuckDBInstance.create(path);
    try {
        const connection = await instance.connect();
        try {
            const result = await connection.run('CREATE TABLE fixture AS SELECT 9007199254740993 + range AS value FROM range(2)');
            result.closeSync();
        } finally { connection.closeSync(); }
    } finally { instance.closeSync(); }
}

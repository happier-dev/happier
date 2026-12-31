import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { sqlTimestampParam, storageSql } from "@/storage/storageSql";

type Value = string | number | bigint | Uint8Array | Date | null;
type Columns = Readonly<Record<string, Value>>;
type ColumnType = "text" | "bigint" | "timestamp" | "bytea" | "jsonb" | "enum";
export type RowValueUpdate = Readonly<{ where: Columns; set: Columns }>;

export async function updateRowsFromValuesInTx(tx: Tx, input: Readonly<{
    table: "AutomationTrigger" | "AutomationRun" | "AutomationRunEvent" | "WorkflowRunInvocation" | "WorkflowRunDestination" | "SimpleCache" | "ManagedMachine";
    rows: readonly RowValueUpdate[];
    matchTypes?: Readonly<Record<string, ColumnType>>;
    setTypes?: Readonly<Record<string, ColumnType>>;
    increment?: string;
    updatedAt?: Date;
}>): Promise<boolean> {
    const { sql, identifier, dialect, mysql } = storageSql();
    const groups = new Map<string, { match: string[]; set: string[]; rows: RowValueUpdate[] }>();
    for (const row of input.rows) {
        const match = Object.keys(row.where).sort();
        const set = Object.keys(row.set).sort();
        const key = JSON.stringify([match, set]);
        const group = groups.get(key);
        if (group) group.rows.push(row);
        else groups.set(key, { match, set, rows: [row] });
    }
    const target = (column: string) => sql.sql`r.${identifier(column)}`;
    const source = (alias: string) => sql.sql`s.${identifier(alias)}`;
    const bind = (value: Value) => value instanceof Date
        ? sqlTimestampParam(sql, dialect, value)
        : sql.sql`${value}`;
    for (const { match, set, rows } of groups.values()) {
        const nullMatches = new Set(match.filter(column => rows.every(row => row.where[column] === null)));
        const nullAssignments = new Set(set.filter(column => rows.every(row => row.set[column] === null)));
        const columns = [
            ...match.map(column => ({ column, alias: `source_${column}`, type: input.matchTypes?.[column] ?? "text" as const, key: "where" as const })),
            ...set.map(column => ({ column, alias: `target_${column}`, type: input.setTypes?.[column] ?? "text" as const, key: "set" as const })),
        ].filter(({ column, key }) => !(key === "where" ? nullMatches : nullAssignments).has(column));
        const comparisons = match.map(column => {
            if (nullMatches.has(column)) return sql.sql`${target(column)} IS NULL`;
            const from = source(`source_${column}`);
            const into = dialect === "postgres" && input.matchTypes?.[column] === "enum"
                ? sql.sql`CAST(${target(column)} AS text)` : target(column);
            if (column === "id" || column === "rootRecordId" || column === "ordinal"
                || (input.table === "SimpleCache" && column === "key")) {
                return sql.sql`${into} = ${from}`;
            }
            if (mysql) return sql.sql`${into} <=> ${from}`;
            if (dialect === "sqlite") return sql.sql`${into} IS ${from}`;
            return sql.sql`${into} IS NOT DISTINCT FROM ${from}`;
        });
        const assignments = set.map(column => {
            const value = nullAssignments.has(column) ? sql.raw("NULL") : source(`target_${column}`);
            return sql.sql`${mysql ? target(column) : identifier(column)} = ${value}`;
        });
        if (input.increment) assignments.push(sql.sql`${mysql ? target(input.increment) : identifier(input.increment)} = ${target(input.increment)} + 1`);
        if (input.updatedAt) assignments.push(sql.sql`${mysql ? target("updatedAt") : identifier("updatedAt")} = ${sqlTimestampParam(sql, dialect, input.updatedAt)}`);

        const where = sql.join(comparisons, " AND ");
        const table = identifier(input.table);
        const writes = sql.join(assignments);
        const aliases = sql.join(columns.map(({ alias }) => identifier(alias)));
        if (dialect === "postgres") {
            // Bind the set through one recordset parameter per chunk. Keep exact
            // bigint, timestamp and byte values through PostgreSQL's input types.
            const fields = sql.join(columns.map(({ alias, type }) =>
                sql.sql`${identifier(alias)} ${sql.raw(type === "enum" ? "text" : type)}`));
            for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 1 })) {
                const records = chunk.map(row => Object.fromEntries(columns.map(({ column, alias, key, type }) => {
                    const value = row[key][column]!;
                    const encoded = typeof value === "bigint" ? value.toString()
                        : value instanceof Uint8Array ? `\\x${Buffer.from(value).toString("hex")}`
                        : type === "jsonb" && typeof value === "string" ? JSON.parse(value)
                        : value;
                    return [alias, encoded];
                })));
                const updated = await tx.$executeRaw(sql.sql`
                    UPDATE ${table} AS r SET ${writes}
                    FROM jsonb_to_recordset(${JSON.stringify(records)}::jsonb) AS s(${fields})
                    WHERE ${where}
                `);
                if (updated !== chunk.length) return false;
            }
            continue;
        }
        for (const chunk of portableQueryChunks({
            values: rows,
            bindingsPerValue: columns.length,
            fixedBindings: input.updatedAt ? 1 : 0,
            compoundSelectsPerValue: mysql ? 1 : undefined,
        })) {
            const batch = chunk.map(row => columns.map(({ column, key }) => bind(row[key][column]!)));
            let updated: number;
            if (mysql) {
                const values = sql.join(batch.map((row, index) => {
                    const select = index === 0 ? row.map((value, column) => sql.sql`${value} AS ${identifier(columns[column]!.alias)}`) : row;
                    return sql.sql`SELECT ${sql.join(select)}`;
                }), " UNION ALL ");
                updated = await tx.$executeRaw(sql.sql`UPDATE ${table} AS r JOIN (${values}) AS s ON ${where} SET ${writes}`);
            } else {
                const values = sql.join(batch.map(row => sql.sql`(${sql.join(row)})`));
                updated = await tx.$executeRaw(sql.sql`
                    WITH s(${aliases}) AS (VALUES ${values})
                    UPDATE ${table} AS r SET ${writes} FROM s WHERE ${where}
                `);
            }
            if (updated !== chunk.length) return false;
        }
    }
    return true;
}

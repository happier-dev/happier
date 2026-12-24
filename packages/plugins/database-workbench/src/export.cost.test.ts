import { describe, expect, it, vi } from 'vitest';
import type { DatabaseSelectedRowsExportInputV1 } from '@happier-dev/database-protocol';
import { exportSelectedRows } from './selectedExport.js';

describe('Database Workbench export cost contract', () => {
    it('exports CSV in a single cell-array pass without nested flatMap empty-array churn while preserving exact fidelity', () => {
        const rowCount = 200;
        let cellsPropertyReads = 0;
        const rows = Array.from({ length: rowCount }, (_, i) => {
            const rawCells: DatabaseSelectedRowsExportInputV1['result']['rows'][number]['cells'] = [
                { type: 'integer', value: String(i) },
                { type: 'text', value: i % 5 === 0 ? '' : i % 5 === 1 ? '\\N' : i % 5 === 2 ? 'a,"b"\nc' : `row-${i}` },
                { type: 'null' },
                { type: 'boolean', value: i % 2 === 0 },
                { type: 'decimal', value: '12345678901234567890.125' },
                { type: 'float', value: 3.5 },
                { type: 'binary', encoding: 'base64', value: i % 10 === 0 ? '' : 'AA==' },
                i === 17
                    ? { type: 'partial', valueType: 'text', value: 'cut', encoding: 'utf8', range: { offset: 0, length: 3, total: 99, unit: 'utf8_bytes' } }
                    : { type: 'json', value: '{"k":"v"}' },
            ];
            return Object.defineProperty({} as { cells: typeof rawCells }, 'cells', {
                enumerable: true,
                get() {
                    cellsPropertyReads += 1;
                    return rawCells;
                },
            });
        });

        const columns: DatabaseSelectedRowsExportInputV1['result']['columns'] = [
            { name: 'id', nativeType: 'int8', semanticType: 'integer', nullable: false, generated: false },
            { name: 'note,1', nativeType: 'text', semanticType: 'text', nullable: true, generated: false },
            { name: 'empty', nativeType: 'text', semanticType: 'text', nullable: true, generated: false },
            { name: 'ok', nativeType: 'bool', semanticType: 'boolean', nullable: false, generated: false },
            { name: 'amount', nativeType: 'numeric', semanticType: 'decimal', nullable: false, generated: false },
            { name: 'ratio', nativeType: 'float8', semanticType: 'float', nullable: false, generated: false },
            { name: 'blob', nativeType: 'bytea', semanticType: 'binary', nullable: true, generated: false },
            { name: 'meta', nativeType: 'jsonb', semanticType: 'json', nullable: true, generated: false },
        ];

        const flatMapSpy = vi.spyOn(Array.prototype, 'flatMap');
        try {
            const exported = exportSelectedRows({
                format: 'csv',
                result: { columns, rows, completeness: { complete: true } },
            });

            // Cost contract: single-pass CSV serialization with zero flatMap churn.
            expect(flatMapSpy).toHaveBeenCalledTimes(0);
            expect(cellsPropertyReads).toBe(rowCount);

            expect(exported.rowCount).toBe(rowCount);
            expect(exported.partialCells).toEqual([{
                row: 17,
                column: 7,
                range: { offset: 0, length: 3, total: 99, unit: 'utf8_bytes' },
            }]);
            const lines = exported.content.split('\r\n');
            expect(lines[0]).toBe('id,"note,1",empty,ok,amount,ratio,blob,meta');
            expect(lines[1]).toBe('0,"",\\N,true,12345678901234567890.125,3.5,"","{""k"":""v""}"');
            expect(lines[2]).toBe('1,"\\N",\\N,false,12345678901234567890.125,3.5,AA==,"{""k"":""v""}"');
            expect(lines[3]).toBe('2,"a,""b""\nc",\\N,true,12345678901234567890.125,3.5,AA==,"{""k"":""v""}"');
            expect(lines[18]).toBe('17,"a,""b""\nc",\\N,false,12345678901234567890.125,3.5,AA==,cut');
        } finally {
            flatMapSpy.mockRestore();
        }
    });
});

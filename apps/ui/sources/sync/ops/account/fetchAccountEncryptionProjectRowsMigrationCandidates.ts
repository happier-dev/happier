import {
    PROJECT_ACCOUNT_ROWS_ROUTE_V1, PROJECT_ACCOUNT_ROW_KINDS_V1,
    ProjectAccountRowInvalidParamsResponseV1Schema, ProjectAccountRowListResponseV1Schema,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { HappyError } from '@/utils/errors/errors';
import { createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import type { AccountEncryptionProjectRowMigrationCandidate } from './buildAccountEncryptionProjectRowsDirective';

/** Census every registered family at the captured Home, never a local projected subset. */
export async function fetchAccountEncryptionProjectRowsMigrationCandidates(params: Readonly<{
    storage: Parameters<typeof createProjectAccountRowReaderV1>[0];
    request(path: string, init?: RequestInit): Promise<Response>;
}>): Promise<readonly AccountEncryptionProjectRowMigrationCandidate[]> {
    const reader = createProjectAccountRowReaderV1(params.storage);
    const response = await params.request(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
        // Every registered family by name: a list without kinds is the older Project-only census.
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kinds: [...PROJECT_ACCOUNT_ROW_KINDS_V1] }),
    });
    if (!response.ok) {
        if (response.status === 400) {
            const refusal = ProjectAccountRowInvalidParamsResponseV1Schema.safeParse(await response.json().catch(() => null));
            if (refusal.success) throw new HappyError(`Project Account row census refused (${refusal.data.error})`, false, {
                code: refusal.data.error, status: response.status,
            });
        }
        throw new Error(`Project Account row census failed (${response.status})`);
    }
    const result = ProjectAccountRowListResponseV1Schema.parse(await response.json());
    if (result.status !== 'listed') throw new Error(`Project Account row census refused (${result.status})`);
    const rows = result.rows.flatMap(row => row.content === null ? [] : [{ ...row, content: row.content }]);
    const payloads = reader.openStoredRows ? await reader.openStoredRows(rows) : rows.map(row => reader.open(row.key, row.content));
    return payloads.map((payload, index) => ({ revision: rows[index]!.revision, payload }));
}

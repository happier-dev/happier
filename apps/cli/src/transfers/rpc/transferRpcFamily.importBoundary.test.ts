import { readdir, readFile } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const CANONICAL_TRANSFER_RPC_TOKENS = [
    'RPC_METHODS.DAEMON_TRANSFER_UPLOAD_',
    'RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_',
] as const;

const CANONICAL_TRANSFER_RPC_LITERAL_PREFIXES = [
    'daemon.transfer.upload.',
    'daemon.transfer.download.',
] as const;

const LEGACY_BULK_TRANSFER_RPC_TOKENS = [
    'daemon.bulkTransfer.',
    ['DAEMON_SESSION_', 'FILES_'].join(''),
    ['DAEMON_SESSION_ATTACHMENTS_', 'UPLOAD_'].join(''),
    ['ATTACHMENTS_', 'CONFIGURE'].join(''),
    ['daemon.sessionFiles.', 'upload.'].join(''),
    ['daemon.sessionFiles.', 'download.'].join(''),
    ['daemon.sessionAttachments.', 'upload.'].join(''),
] as const;

async function listFilesRecursively(directory: string): Promise<string[]> {
    let entries: Dirent[];
    try {
        entries = await readdir(directory, { withFileTypes: true, encoding: 'utf8' });
    } catch (error) {
        const code = typeof error === 'object' && error && 'code' in error ? (error as any).code : null;
        if (code === 'ENOENT') {
            return [];
        }
        throw error;
    }
    const results: string[] = [];
    for (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'node_modules') {
                continue;
            }
            if (entry.name.includes('__sync_tmp__') || entry.name.includes('__sync_backup__')) {
                continue;
            }
            results.push(...(await listFilesRecursively(path)));
        } else {
            results.push(path);
        }
    }
    return results;
}

function isProductionTsFile(filePath: string): boolean {
    if (!filePath.endsWith('.ts')) return false;
    if (filePath.endsWith('.d.ts')) return false;
    if (filePath.endsWith('.test.ts')) return false;
    if (filePath.endsWith('.spec.ts')) return false;
    return true;
}

describe('transfer rpc family (import-boundary)', () => {
    it('confines canonical DAEMON_TRANSFER_* tokens to transfer rpc, handler wiring, and transport admission', async () => {
        const cliRoot = fileURLToPath(new URL('../../..', import.meta.url)); // apps/cli/src
        const transfersRoot = fileURLToPath(new URL('..', import.meta.url)); // apps/cli/src/transfers
        const rpcHandlersRoot = fileURLToPath(new URL('../../rpc/handlers', import.meta.url)); // apps/cli/src/rpc/handlers
        const transportOwners = new Set([
            fileURLToPath(new URL('../../api/machine/machineRpcAuthorization.ts', import.meta.url)),
            fileURLToPath(new URL('../../api/machine/rpcHandlers.preparedTransfers.ts', import.meta.url)),
            fileURLToPath(new URL('../../api/rpc/RpcHandlerManager.ts', import.meta.url)),
            fileURLToPath(new URL('../../api/apiMachine.ts', import.meta.url)),
        ]);

        const files = (await listFilesRecursively(cliRoot)).filter(isProductionTsFile);

        for (const filePath of files) {
            const content = await readFile(filePath, 'utf8');

            for (const prefix of CANONICAL_TRANSFER_RPC_LITERAL_PREFIXES) {
                expect(content).not.toContain(prefix);
            }

            for (const token of LEGACY_BULK_TRANSFER_RPC_TOKENS) {
                expect(content, filePath).not.toContain(token);
            }

            // The prepared-transfer carrier registers phases; RPC admission validates their authority.
            if (filePath.startsWith(transfersRoot) || filePath.startsWith(rpcHandlersRoot) || transportOwners.has(filePath)) {
                continue;
            }
            for (const token of CANONICAL_TRANSFER_RPC_TOKENS) {
                expect(content, filePath).not.toContain(token);
            }
        }
    });
});

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { PGlite } from '@electric-sql/pglite';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

const prismaRoot = join(import.meta.dirname, '..', '..', 'prisma');
const migrationId = '20261206050000_invalidate_predecessor_pairing_requests';
const predecessorRecipient = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(40));
const predecessorResponse = encodeBase64(sealBoxBundle({
    plaintext: new Uint8Array(32).fill(41),
    recipientPublicKey: predecessorRecipient.publicKey,
    randomBytes: length => new Uint8Array(length).fill(42),
}));

// 0.2 (8497861ba4a) wrote response + responseAccountId in both request
// tables, claimSecretHash + claimedAt on terminal requests, and a pending
// AuthPairingSession keyed by requestedPublicKey. The fixture includes the
// additive 0.3 columns already present when this migration runs.
const predecessorRows = `
    CREATE TABLE "Account" ("id" TEXT PRIMARY KEY, "tokenEpoch" INTEGER NOT NULL);
    INSERT INTO "Account" VALUES ('account', 7);
    CREATE TABLE "AccountAuthRequest" (
        "id" TEXT PRIMARY KEY, "publicKey" TEXT UNIQUE, "response" TEXT,
        "responseAccountId" TEXT REFERENCES "Account"("id"), "tokenEncrypted" TEXT
    );
    CREATE TABLE "TerminalAuthRequest" (
        "id" TEXT PRIMARY KEY, "publicKey" TEXT UNIQUE, "response" TEXT,
        "responseAccountId" TEXT REFERENCES "Account"("id"),
        "claimSecretHash" TEXT, "claimedAt" TIMESTAMP
    );
    CREATE TABLE "AuthPairingSession" (
        "id" TEXT PRIMARY KEY, "accountId" TEXT REFERENCES "Account"("id"),
        "flow" TEXT DEFAULT 'direct_qr', "requestedPublicKey" TEXT, "requestedBindingProof" TEXT
    );
    INSERT INTO "AccountAuthRequest" VALUES
        ('answered', 'qr-answered', '${predecessorResponse}', 'account', NULL),
        ('waiting', 'qr-awaiting-approval', NULL, NULL, NULL);
    INSERT INTO "TerminalAuthRequest" VALUES
        ('answered', 'terminal-answered', '${predecessorResponse}', 'account', NULL, NULL),
        ('waiting', 'terminal-unclaimed', '${predecessorResponse}', 'account', 'claim-hash', NULL),
        ('claimed', 'terminal-claimed', '${predecessorResponse}', 'account', 'claim-hash', CURRENT_TIMESTAMP);
    INSERT INTO "AuthPairingSession" VALUES
        ('old-qr', 'account', 'direct_qr', 'qr-awaiting-approval', NULL),
        ('old-unbound', 'account', 'direct_qr', NULL, NULL),
        ('directory', 'account', 'account_assertion', 'directory-key', NULL),
        ('hardened', 'account', 'direct_qr', 'hardened-key', 'binding-proof');
`;

describe('pairing response cutover migration', () => {
    it.each(['postgres', 'sqlite'] as const)('removes predecessor responses and claims on %s', async (provider) => {
        const sqlite = provider === 'sqlite' ? new DatabaseSync(':memory:') : null;
        const postgres = provider === 'postgres' ? new PGlite() : null;
        const migrations = join(prismaRoot, ...(provider === 'sqlite' ? ['sqlite'] : []), 'migrations');
        const exec = async (sql: string) => {
            if (sqlite) sqlite.exec(sql);
            else await postgres!.exec(sql);
        };
        const query = async (sql: string) => sqlite
            ? sqlite.prepare(sql).all()
            : (await postgres!.query(sql)).rows;
        try {
            await exec(predecessorRows);
            if ((await readdir(migrations)).includes(migrationId)) {
                await exec(await readFile(join(migrations, migrationId, 'migration.sql'), 'utf8'));
            }
            expect(await query('SELECT "id" FROM "AccountAuthRequest"')).toEqual([]);
            expect(await query('SELECT "id" FROM "TerminalAuthRequest"')).toEqual([]);
            expect(await query('SELECT "id" FROM "AuthPairingSession" ORDER BY "id"')).toEqual([
                { id: 'directory' }, { id: 'hardened' },
            ]);
            expect(await query('SELECT "id", "tokenEpoch" FROM "Account"')).toEqual([{ id: 'account', tokenEpoch: 7 }]);

            await exec(`
                INSERT INTO "AccountAuthRequest" VALUES ('new', 'new-qr-key', 'hardened-box', 'account', 'sealed-bearer');
                INSERT INTO "TerminalAuthRequest" VALUES ('new', 'new-terminal-key', 'hardened-box', 'account', 'new-claim', NULL);
            `);
            expect(await query('SELECT "response", "tokenEncrypted" FROM "AccountAuthRequest"')).toEqual([
                { response: 'hardened-box', tokenEncrypted: 'sealed-bearer' },
            ]);
            expect(await query('SELECT "response", "claimSecretHash" FROM "TerminalAuthRequest"')).toEqual([
                { response: 'hardened-box', claimSecretHash: 'new-claim' },
            ]);
        } finally {
            sqlite?.close();
            await postgres?.close();
        }
    });
});

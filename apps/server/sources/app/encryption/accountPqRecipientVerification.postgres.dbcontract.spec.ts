import * as pqCurrentBinding from "@happier-dev/protocol/crypto/accountPqCurrentBinding";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, getDbProviderFromEnv, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createEnrolledE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { readCurrentAccountResourceRecipientsInTx } from "./accountContentKeyAdmission";

// Every Team credential write reads its E2EE recipients while holding the Team
// row; a cold PQ proof costs ~10 ms of synchronous Ed25519 + ML-DSA-65 work.
// Repeated reads of an unchanged recipient must not repeat that work, and a
// changed proof must be verified again and fail closed.
describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("Account PQ recipient verification cost (PostgreSQL)", () => {
    beforeAll(async () => {
        if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Use the disposable PostgreSQL DB-contract harness");
        }
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await db.$disconnect(); });

    it("verifies an unchanged recipient proof once and re-verifies a changed proof", async () => {
        const recipient = await createEnrolledE2eeFixtureAccount();
        const verify = vi.spyOn(pqCurrentBinding, "verifyAccountPqCurrentBinding");
        try {
            for (let write = 0; write < 3; write += 1) {
                const recipients = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [recipient.id]));
                expect(recipients.has(recipient.id)).toBe(true);
            }
            expect(verify).toHaveBeenCalledTimes(1);

            const { pqEnrollmentPossessionSignature } = await db.account.findUniqueOrThrow({
                where: { id: recipient.id }, select: { pqEnrollmentPossessionSignature: true },
            });
            const tampered = new Uint8Array(pqEnrollmentPossessionSignature!);
            tampered[0] ^= 0xff;
            await db.account.update({ where: { id: recipient.id }, data: { pqEnrollmentPossessionSignature: tampered } });

            const after = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [recipient.id]));
            expect(after.has(recipient.id)).toBe(false);
            expect(verify).toHaveBeenCalledTimes(2);
        } finally {
            verify.mockRestore();
            await db.account.delete({ where: { id: recipient.id } });
        }
    });
});

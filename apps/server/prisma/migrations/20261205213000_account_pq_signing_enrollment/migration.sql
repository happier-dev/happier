ALTER TABLE "Account"
    ADD COLUMN "pqSigningPublicKey" BYTEA,
    ADD COLUMN "xWingContentPublicKey" BYTEA,
    ADD COLUMN "pqEnrollmentIncumbentSignature" BYTEA,
    ADD COLUMN "pqEnrollmentPossessionSignature" BYTEA,
    ADD COLUMN "pqEnrollmentPredecessorInstallations" JSONB;

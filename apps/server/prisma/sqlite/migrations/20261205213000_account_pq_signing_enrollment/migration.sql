ALTER TABLE "Account" ADD COLUMN "pqSigningPublicKey" BLOB;
ALTER TABLE "Account" ADD COLUMN "xWingContentPublicKey" BLOB;
ALTER TABLE "Account" ADD COLUMN "pqEnrollmentIncumbentSignature" BLOB;
ALTER TABLE "Account" ADD COLUMN "pqEnrollmentPossessionSignature" BLOB;
ALTER TABLE "Account" ADD COLUMN "pqEnrollmentPredecessorInstallations" JSONB;

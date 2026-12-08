ALTER TABLE `Account`
    ADD COLUMN `pqSigningPublicKey` LONGBLOB,
    ADD COLUMN `xWingContentPublicKey` LONGBLOB,
    ADD COLUMN `pqEnrollmentIncumbentSignature` LONGBLOB,
    ADD COLUMN `pqEnrollmentPossessionSignature` LONGBLOB,
    ADD COLUMN `pqEnrollmentPredecessorInstallations` JSON;

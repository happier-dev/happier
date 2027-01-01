-- The foreign key needs an index, so its automatic one comes back.
ALTER TABLE `AccountChange` RENAME INDEX `AccountChange_accountPetPackageId_idx` TO `AccountChange_accountPetPackageId_fkey`;

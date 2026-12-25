-- The person's sealed choice to turn encryption off, for their own devices. The Home can't read it.
ALTER TABLE `Account` ADD COLUMN `encryptionOffStatement` TEXT;

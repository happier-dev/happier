-- The key of a comment thread, sealed with the key of the item it comments on, for whoever can open that item.
ALTER TABLE `Discussion` ADD COLUMN `artifactWrappedKey` LONGBLOB NULL;

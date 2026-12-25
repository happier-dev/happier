-- Which Account wrote the current body. Rows from before stay empty: nobody recorded it.
ALTER TABLE `Artifact` ADD COLUMN `bodyWrittenBy` VARCHAR(191) NULL;

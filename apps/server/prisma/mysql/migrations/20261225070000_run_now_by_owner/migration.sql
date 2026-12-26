-- Whether the Run's Account pressed Run now itself. Rows from before stay empty: nobody recorded it.
ALTER TABLE `AutomationRun` ADD COLUMN `causeInvokedByOwner` BOOLEAN NULL;

-- AlterTable
ALTER TABLE `TeamCredentialResource` ADD COLUMN `quotaVisible` BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE `ConnectedServiceAuthGroup` ADD COLUMN `active_team_credential_member_key` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `ConnectedServiceAuthGroupMember` ADD COLUMN `team_credential_resource_id` VARCHAR(191) NULL,
    MODIFY `credential_id` VARCHAR(191) NULL,
    MODIFY `qualified_identity_digest` CHAR(64) NULL;

-- CreateIndex
CREATE INDEX `csagm_team_resource_idx` ON `ConnectedServiceAuthGroupMember`(`team_credential_resource_id`);

-- CreateIndex
CREATE UNIQUE INDEX `csagm_group_team_resource_key` ON `ConnectedServiceAuthGroupMember`(`groupDbId`, `team_credential_resource_id`);

-- AddForeignKey
ALTER TABLE `ConnectedServiceAuthGroupMember` ADD CONSTRAINT `csagm_team_resource_fkey` FOREIGN KEY (`team_credential_resource_id`) REFERENCES `TeamCredentialResource`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

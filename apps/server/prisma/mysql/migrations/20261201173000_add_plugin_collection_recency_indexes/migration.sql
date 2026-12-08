CREATE INDEX `PluginCollectionRow_own_recency_idx` ON `PluginCollectionRow` (`accountId`, `pluginId`, `collectionId`, `deletedAt`, `updatedAt`, `id`);
CREATE INDEX `PluginCollectionRow_shared_recency_idx` ON `PluginCollectionRow` (`pluginId`, `collectionId`, `deletedAt`, `updatedAt`, `id`);

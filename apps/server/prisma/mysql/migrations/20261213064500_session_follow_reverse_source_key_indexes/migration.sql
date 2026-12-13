-- Reverse sourceKey lookup indexes for SessionFollowEdge follower listings/invalidation and AccountSessionFollow personal census.
CREATE INDEX `SessionFollowEdge_sourceKey_relation_dest_idx` ON `SessionFollowEdge`(`sourceKey`, `relation`, `destinationSessionId`);
CREATE INDEX `AccountSessionFollow_sourceKey_idx` ON `AccountSessionFollow`(`sourceKey`);

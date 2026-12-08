CREATE INDEX "DiscussionMessage_openProposalAttention_idx"
ON "DiscussionMessage" ("discussionId", "createdAt" DESC, "id" DESC)
WHERE "docEditProposalDispositionV1" = '{"state":"open"}'::jsonb;

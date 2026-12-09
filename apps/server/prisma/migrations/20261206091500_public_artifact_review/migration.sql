ALTER TABLE "PublicSessionShare" ADD COLUMN "commentMode" TEXT NOT NULL DEFAULT 'off';
ALTER TABLE "PublicSessionShare" ADD COLUMN "commentVisibility" TEXT NOT NULL DEFAULT 'own_and_replies';
ALTER TABLE "PublicSessionShare" ADD COLUMN "reviewDiscussionId" TEXT;
CREATE UNIQUE INDEX "PublicSessionShare_reviewDiscussionId_key" ON "PublicSessionShare"("reviewDiscussionId");
ALTER TABLE "PublicSessionShare" ADD COLUMN "sealedDiscussionKey" BYTEA;
ALTER TABLE "DiscussionMessage" ADD COLUMN "publicReviewGuestHash" TEXT;
ALTER TABLE "DiscussionMessage" ADD COLUMN "publicReviewReplyGuestHash" TEXT;
ALTER TABLE "DiscussionMessage" ADD COLUMN "publicReviewEmail" JSONB;
ALTER TABLE "DiscussionMessage" ADD COLUMN "publicReviewHidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PublicSessionShare" ADD CONSTRAINT "PublicSessionShare_reviewDiscussionId_fkey" FOREIGN KEY ("reviewDiscussionId") REFERENCES "Discussion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE TABLE "PublicShareGuestGrant" (
    "publicShareId" TEXT NOT NULL,
    "guestSecretHash" TEXT NOT NULL,
    PRIMARY KEY ("publicShareId", "guestSecretHash"),
    CONSTRAINT "PublicShareGuestGrant_publicShareId_fkey" FOREIGN KEY ("publicShareId")
        REFERENCES "PublicSessionShare"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

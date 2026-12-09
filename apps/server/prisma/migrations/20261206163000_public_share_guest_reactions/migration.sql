ALTER TABLE "PublicShareGuestGrant" ADD COLUMN "id" TEXT;
UPDATE "PublicShareGuestGrant" SET "id" = md5("publicShareId" || ':' || "guestSecretHash") WHERE "id" IS NULL;
ALTER TABLE "PublicShareGuestGrant" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "PublicShareGuestGrant" DROP CONSTRAINT "PublicShareGuestGrant_pkey";
ALTER TABLE "PublicShareGuestGrant" ADD CONSTRAINT "PublicShareGuestGrant_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "PublicShareGuestGrant_publicShareId_guestSecretHash_key" ON "PublicShareGuestGrant"("publicShareId", "guestSecretHash");

CREATE TABLE "PublicShareGuestReaction" (
    "targetId" TEXT NOT NULL,
    "guestGrantId" TEXT NOT NULL,
    "equalityToken" TEXT NOT NULL,
    "encryptedPayload" JSONB NOT NULL,
    CONSTRAINT "PublicShareGuestReaction_pkey" PRIMARY KEY ("targetId", "guestGrantId", "equalityToken"),
    CONSTRAINT "PublicShareGuestReaction_guestGrantId_fkey" FOREIGN KEY ("guestGrantId") REFERENCES "PublicShareGuestGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PublicShareGuestReaction_guest_target_idx" ON "PublicShareGuestReaction"("guestGrantId", "targetId");

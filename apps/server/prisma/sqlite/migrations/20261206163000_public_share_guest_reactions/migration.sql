PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_PublicShareGuestGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "publicShareId" TEXT NOT NULL,
    "guestSecretHash" TEXT NOT NULL,
    CONSTRAINT "PublicShareGuestGrant_publicShareId_fkey" FOREIGN KEY ("publicShareId")
        REFERENCES "PublicSessionShare"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_PublicShareGuestGrant" ("id", "publicShareId", "guestSecretHash")
SELECT "publicShareId" || ':' || "guestSecretHash", "publicShareId", "guestSecretHash" FROM "PublicShareGuestGrant";
DROP TABLE "PublicShareGuestGrant";
ALTER TABLE "new_PublicShareGuestGrant" RENAME TO "PublicShareGuestGrant";
CREATE UNIQUE INDEX "PublicShareGuestGrant_publicShareId_guestSecretHash_key" ON "PublicShareGuestGrant"("publicShareId", "guestSecretHash");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

CREATE TABLE "PublicShareGuestReaction" (
    "targetId" TEXT NOT NULL,
    "guestGrantId" TEXT NOT NULL,
    "equalityToken" TEXT NOT NULL,
    "encryptedPayload" JSONB NOT NULL,
    PRIMARY KEY ("targetId", "guestGrantId", "equalityToken"),
    CONSTRAINT "PublicShareGuestReaction_guestGrantId_fkey" FOREIGN KEY ("guestGrantId") REFERENCES "PublicShareGuestGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PublicShareGuestReaction_guest_target_idx" ON "PublicShareGuestReaction"("guestGrantId", "targetId");

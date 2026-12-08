CREATE TABLE "MessageReaction" (
    "targetKind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "equalityToken" TEXT NOT NULL,
    "encryptedPayload" JSONB NOT NULL,
    "wakeLocalId" TEXT,
    CONSTRAINT "MessageReaction_pkey" PRIMARY KEY ("targetKind", "targetId", "actorId", "equalityToken"),
    CONSTRAINT "MessageReaction_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "MessageReaction_actor_target_idx" ON "MessageReaction"("actorId", "targetKind", "targetId");

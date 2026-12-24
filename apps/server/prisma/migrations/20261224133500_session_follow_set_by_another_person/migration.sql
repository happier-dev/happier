-- A wake from a follow that someone else set in a shared Session doesn't count as the Session owner's request.
ALTER TABLE "SessionFollowEdge" ADD COLUMN "setByAnotherPerson" BOOLEAN NOT NULL DEFAULT false;

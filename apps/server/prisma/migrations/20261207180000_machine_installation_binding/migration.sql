ALTER TABLE "TerminalAuthRequest" ADD COLUMN "installationBindingCandidate" JSONB;
ALTER TABLE "TerminalAuthRequest" ADD COLUMN "installationBinding" JSONB;
ALTER TABLE "Machine" ADD COLUMN "installationBinding" JSONB;

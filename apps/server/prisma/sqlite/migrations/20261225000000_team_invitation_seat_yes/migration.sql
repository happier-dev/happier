-- An owner who saw the seat's price agreed to its charge when they made this invitation.
ALTER TABLE "TeamInvitation" ADD COLUMN "seatApproved" BOOLEAN NOT NULL DEFAULT false;

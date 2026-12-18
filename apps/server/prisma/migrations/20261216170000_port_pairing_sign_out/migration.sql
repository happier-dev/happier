-- Carry forward the released 0.2 sign-out epoch once.
UPDATE "Account" SET "tokenEpoch" = "tokenEpoch" + "signInEpoch";

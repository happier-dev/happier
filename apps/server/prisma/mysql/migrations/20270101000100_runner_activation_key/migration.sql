-- An ML-DSA-65 public key has 2,603 characters. No index or unique key uses this column.
ALTER TABLE `EphemeralRunnerActivation` MODIFY `activationSigningPublicKey` TEXT NOT NULL;

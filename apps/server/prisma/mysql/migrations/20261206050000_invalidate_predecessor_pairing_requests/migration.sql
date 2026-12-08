-- Pairing responses and pending receiver requests from 0.2 must not cross the cutover.
DELETE FROM `AccountAuthRequest`;
DELETE FROM `TerminalAuthRequest`;
DELETE FROM `AuthPairingSession` WHERE `flow` = 'direct_qr' AND `requestedBindingProof` IS NULL;

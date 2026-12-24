import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import tweetnacl from 'tweetnacl';
import { inTx } from '@/storage/inTx';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

type Tx = Parameters<typeof setMachineAccessGrantInTx>[0];

/**
 * Fixture writer: makes an Account recipient the actor's friend (the one share-eligibility rule),
 * then grants through the real Machine grant writer.
 */
export async function setEligibleMachineAccessGrantInTx(
  tx: Tx,
  input: Parameters<typeof setMachineAccessGrantInTx>[1],
): ReturnType<typeof setMachineAccessGrantInTx> {
  if (input.principal.kind === 'account') {
    await makeShareEligibleForTest(input.actorAccountId, input.principal.accountId, tx);
  }
  return setMachineAccessGrantInTx(tx, input);
}

/** Seal a Machine key for another person as the owner's client does: only to that person's current signed key. */
export async function sealMachineRecipientEnvelopeFixture(accountId: string, dataKey: Uint8Array) {
  const signed = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId);
  if (!signed) throw new Error("Expected the recipient's signed current key");
  return sealAccountRecipientDataKey({ purpose: 'machine', dataKey, recipient: { kind: 'other', recipient: signed.recipient },
    randomBytes: tweetnacl.randomBytes });
}

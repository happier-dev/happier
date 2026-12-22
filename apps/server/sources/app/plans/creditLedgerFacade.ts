import type { Tx } from '@/storage/inTx';
import { readKnownVoicePackOrderIds, readKnownVoicePackOrderIdsByAccount, readVoicePackBalanceInTx, reconcileVoicePackOrdersInTx,
    type PolarVoicePackOrder } from '@/app/voice/voicePackLedger';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { prepaidLotBalance } from './prepaidLotBalance';

export type PrepaidCreditMeter = 'voice_seconds' | 'sandbox_credits';

/** Billing order reconciliation remains owned by the voice pack ledger. */
export { readKnownVoicePackOrderIds, readKnownVoicePackOrderIdsByAccount, reconcileVoicePackOrdersInTx, type PolarVoicePackOrder };

interface PrepaidCreditInput {
    meter: PrepaidCreditMeter;
    accountId: string;
    key: string;
    amount: number;
}

function assertCreditInput(input: PrepaidCreditInput): void {
    if (!input.key || !Number.isSafeInteger(input.amount) || input.amount === 0) {
        throw new RangeError('Invalid paid credit movement');
    }
}

/** Billing-facing paid balance. Free period allowances are owned by the quota window. */
export async function readPrepaidBalanceInTx(tx: Tx, input: Pick<PrepaidCreditInput, 'meter' | 'accountId'>,
    now: Date = new Date()): Promise<number> {
    if (input.meter === 'voice_seconds') return (await readVoicePackBalanceInTx(tx, input.accountId, now)).balance;
    const entries = await tx.sandboxCreditEntry.findMany({
        where: { accountId: input.accountId, bucket: 'purchased' }, select: { credits: true, createdAt: true },
    });
    return prepaidLotBalance(entries.map(entry => ({ amount: entry.credits, createdAt: entry.createdAt })), now).balance;
}

async function writePaidMovementInTx(tx: Tx, input: PrepaidCreditInput, amount: number): Promise<Readonly<{ created: boolean }>> {
    assertCreditInput(input);
    const key = `billing:${input.meter}:${input.key}`;
    if (input.meter === 'voice_seconds') {
        const existing = await tx.voicePackCreditEntry.findUnique({ where: { key } });
        if (existing) {
            if (existing.accountId !== input.accountId || existing.seconds !== amount) throw new RangeError('Conflicting paid credit key');
            return { created: false };
        }
        await tx.voicePackCreditEntry.create({ data: { key, accountId: input.accountId, seconds: amount } });
        return { created: true };
    }
    const existing = await tx.sandboxCreditEntry.findUnique({ where: { key } });
    if (existing) {
        if (existing.accountId !== input.accountId || existing.credits !== amount || existing.bucket !== 'purchased') {
            throw new RangeError('Conflicting paid credit key');
        }
        return { created: false };
    }
    await recordSandboxCreditEntryInTx(tx, {
        key, accountId: input.accountId, kind: amount > 0 ? 'adjustment' : 'refund',
        bucket: 'purchased', credits: amount,
    });
    return { created: true };
}

/** A signed, keyed Admin adjustment of paid prepaid credit. */
export async function adjustPrepaidCreditsInTx(tx: Tx, input: PrepaidCreditInput): Promise<Readonly<{ created: boolean }>> {
    return writePaidMovementInTx(tx, input, input.amount);
}

/** A verified refund or reversal debits only the purchased balance. */
export async function reversePrepaidCreditsInTx(tx: Tx, input: PrepaidCreditInput): Promise<Readonly<{ created: boolean }>> {
    if (input.amount < 0) throw new RangeError('Invalid paid credit reversal');
    return writePaidMovementInTx(tx, input, -input.amount);
}

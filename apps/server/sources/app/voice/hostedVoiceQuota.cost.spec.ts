import { expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';
import { readDailyHostedVoiceUsage } from './hostedVoiceQuota';

vi.mock(import('@/storage/prisma'), async (original) => {
    const actual = await original();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});

it('reads settled, reserved and attested daily spend in one database round trip', async () => {
    const settled = vi.fn().mockResolvedValue({ _sum: { durationSeconds: 30 } });
    const leased = vi.fn()
        .mockResolvedValueOnce({ _sum: { reservedSeconds: 45 } })
        .mockResolvedValueOnce({ _sum: { attestedDurationSeconds: 15 } });
    const queryRaw = vi.fn().mockResolvedValue([{ used: 90n }]);
    const tx = {
        voiceConversation: { aggregate: settled },
        voiceSessionLease: { aggregate: leased },
        $queryRaw: queryRaw,
    } as unknown as Tx;

    await expect(readDailyHostedVoiceUsage(tx, new Date('2026-12-09T12:00Z'), 'account-1')).resolves.toBe(90);
    expect(settled.mock.calls.length + leased.mock.calls.length + queryRaw.mock.calls.length).toBe(1);
});

import { randomUUID } from 'node:crypto';

import { db } from '@/storage/db';

export async function seedCountedUsageFacts(accountId: string, execution: 'outside' | 'happier',
    rows: ReadonlyArray<{ id: string; observedAtMs: number; sessionId?: string; turnId?: string; tokens?: number; measured?: boolean }>) {
    const { usageCountedAmountMask, usageCountedSourceIdentity } = await import('@/app/usage/counted/usageCountedRow');
    const conversation = await db.usageCountedConversation.create({ data: {
        accountId, id: randomUUID(), generation: randomUUID(), subject: '[]', written: 1, counted: 1, firstCount: false,
    } });
    const path = execution === 'outside' ? 'native' : 'runtime';
    const facts = rows.map(row => ({ accountId, conversationId: conversation.id, contributionId: row.id,
        observedAt: new Date(row.observedAtMs), createdAt: new Date(row.observedAtMs), lastAt: new Date(row.observedAtMs),
        inputTokens: row.tokens ?? 3, totalTokens: row.tokens ?? 3, events: 1, contributions: 1, estimatedPicoUsd: 100_000_000_000n,
        sessionId: row.sessionId, turnId: row.turnId,
        ...(row.measured ? { records: 1, status: 'available', historyComplete: true, asOfMs: BigInt(row.observedAtMs) } : {}) }));
    const dimensions = { path, execution, publicEligible: false, currency: 'USD', modelId: 'claude-haiku-4-5', agentId: 'codex' };
    const first = { ...facts[0]!, ...dimensions };
    const amountMask = usageCountedAmountMask(first);
    const source = await db.usageCountedSource.create({ data: { accountId, ...dimensions,
        identity: usageCountedSourceIdentity(first, amountMask), amountMask } });
    await db.usageCounted.createMany({ data: facts.map(row => ({ ...row, sourceId: source.id })) });
}

import type { HomeMonitorDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';

import { writeAccountNotice, writeAccountNoticeInTx } from '@/app/activity/writeAccountNotice';
import { deleteArtifact } from '@/app/artifacts/artifactWriteService';
import type { Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

type HomeMonitorNotice = Readonly<{
    accountId: string;
    automationId: string;
    triggerId: string;
    name: string | undefined;
    body?: string;
}>;

/** What an unnamed check watches, as its list shows it. A query can hold a token, so it stays out. */
export function homeMonitorAddress({ target }: HomeMonitorDefinitionV1): string | undefined {
    if ('endpoint' in target) {
        const { host, pathname } = new URL(target.endpoint);
        return pathname === '/' ? host : host + pathname;
    }
    if ('hostname' in target) return target.hostname;
    return 'host' in target ? `${target.host}:${target.port}` : undefined;
}

export async function publishHomeMonitorNotice(
    { accountId, automationId, triggerId, name, body }: HomeMonitorNotice,
    healthPhase: 'open' | 'recovered',
    tx?: Tx,
    production = false,
): Promise<string | null> {
    const title = `${name ?? 'Check'} ${healthPhase === 'open' ? 'is failing' : 'is passing again'}`;
    const input: Parameters<typeof writeAccountNotice>[0] = { accountId, title, logModule: 'home-monitor', body: {
        v: 1, source: { kind: 'host', topic: 'home_check' }, type: healthPhase === 'open' && production ? 'blocked' : 'update',
        ...(healthPhase === 'open' && body ? { body } : {}),
        resolved: false, healthPhase, homeCheck: { automationId, triggerId, ...(name ? { name } : {}) },
    } };
    return tx ? await writeAccountNoticeInTx(tx, input) : await writeAccountNotice(input);
}

export async function removeHomeMonitorNotice(accountId: string, noticeId: string): Promise<boolean> {
    try {
        const result = await deleteArtifact({ actorUserId: accountId, artifactId: noticeId });
        if (result.ok || result.error === 'not-found') return true;
        warn({ module: 'home-monitor', noticeId, reason: result.error }, 'Failed to remove Home check Inbox notice');
    } catch (error) {
        warn({ module: 'home-monitor', noticeId, errorName: error instanceof Error ? error.name : undefined },
            'Failed to remove Home check Inbox notice');
    }
    return false;
}

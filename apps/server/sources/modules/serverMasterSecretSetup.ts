import { readLegacyServerMasterSecret } from '@/modules/serverKeyring';
import type { PrismaClientType } from '@/storage/db';
import { isPrismaErrorCode } from '@/storage/prismaErrors';

export const SERVER_SAMPLE_MASTER_SECRET_CODE = 'server_sample_master_secret';

const PUBLISHED_SAMPLE_MASTER_SECRETS: ReadonlySet<string> = new Set([
    'change-me-to-a-long-random-string',
    'replace-with-a-long-random-secret',
    'YOUR_LONG_RANDOM_SECRET',
]);

export function usesPublishedSampleMasterSecret(env: NodeJS.ProcessEnv): boolean {
    const masterSecret = readLegacyServerMasterSecret(env);
    return masterSecret !== undefined && PUBLISHED_SAMPLE_MASTER_SECRETS.has(masterSecret);
}

export async function assertSampleMasterSecretHasAccounts(db: Pick<PrismaClientType, 'account'>): Promise<void> {
    const account = await db.account.findFirst({ select: { id: true } }).catch((error: unknown) => {
        // A pre-migration database has no Account relation yet.
        if (isPrismaErrorCode(error, 'P2021')) return null;
        throw error;
    });
    if (account) return;

    throw Object.assign(new Error(
        'Replace the published HANDY_MASTER_SECRET sample with a generated value (openssl rand -hex 32) and restart.',
    ), { code: SERVER_SAMPLE_MASTER_SECRET_CODE });
}

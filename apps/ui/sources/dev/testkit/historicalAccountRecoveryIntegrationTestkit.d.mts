import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

export function recoverHistoricalAccountAndOpenSession(input: Readonly<{
    endpointUrl: string;
    recoverySecret: Uint8Array;
    previousToken: string;
    sessionId: string;
}>): Promise<Readonly<{
    enrolledBefore: boolean;
    enrolledAfter: boolean;
    mode: AccountEncryptionCurrentnessResponse['mode'];
    messages: readonly unknown[];
}>>;

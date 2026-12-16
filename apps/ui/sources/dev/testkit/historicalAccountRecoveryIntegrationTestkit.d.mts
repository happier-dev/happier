import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

import type { AuthCredentials } from '../../auth/storage/authCredentials.js';

export function rotateAccountRecoveryKeyAndSignIn(input: Readonly<{
    serverUrl: string;
    serverId: string;
    accountId: string;
    token: string;
    recoverySecret: Uint8Array;
}>): Promise<Readonly<{
    credentials: AuthCredentials;
    secret: Uint8Array;
    locator: Uint8Array;
}>>;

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

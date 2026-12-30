import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type NotificationSoundInfo = Readonly<{
    id: string;
    label: string;
    durationSeconds: number;
    kind: 'user' | 'plugin';
    src?: string;
}>;

export type NotificationSoundInput = Omit<NotificationSoundInfo, 'kind'> &
    (Readonly<{ kind: 'plugin' }> | Readonly<{ kind: 'user'; accountScope: ServerAccountScope }>);

export type StoredNotificationSoundInfo = NotificationSoundInfo & Readonly<{ accountKey?: string }>;

export function storeSoundInfo(input: NotificationSoundInput): StoredNotificationSoundInfo {
    if (input.kind === 'plugin') return input;
    const { accountScope, ...info } = input;
    return { ...info, accountKey: serverAccountScopeKeySuffix(accountScope) };
}

export function readSoundInfo({ accountKey: _accountKey, ...info }: StoredNotificationSoundInfo): NotificationSoundInfo {
    return info;
}

export function personalSoundMatches(info: StoredNotificationSoundInfo | undefined, matches: (accountKey: string) => boolean): info is StoredNotificationSoundInfo {
    return info?.kind === 'user' && typeof info.accountKey === 'string' && matches(info.accountKey);
}

export function soundMatchesScope(scope?: ServerAccountScope | null) {
    const accountKey = scope ? serverAccountScopeKeySuffix(scope) : undefined;
    return (key: string) => key === accountKey;
}

export type NotificationSoundRecord = NotificationSoundInfo & Readonly<{ bytes: ArrayBuffer }>;

export type NotificationSoundRecords = Readonly<{
    get(id: string): Promise<NotificationSoundRecord | undefined>;
    put(info: NotificationSoundInput, bytes: ArrayBuffer): Promise<void>;
    list(scope?: ServerAccountScope | null): Promise<readonly NotificationSoundInfo[]>;
    rename(id: string, label: string, scope: ServerAccountScope): Promise<NotificationSoundInfo | undefined>;
    remove(id: string, scope: ServerAccountScope): Promise<void>;
    forgetAccounts(matches: (accountKey: string) => boolean): Promise<void>;
}>;

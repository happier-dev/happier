import { HOME_RETENTION_DOMAINS } from '@happier-dev/protocol/home/governance/retention';
import type { TranslationKeyNoParams } from '@/text';

export type ServerRetentionDomainMetadata = Readonly<{
    key: string;
    titleKey: TranslationKeyNoParams;
    /** The domain's clean-up runs even while automatic deletion is off (`runsWhenGlobalPolicyIsDisabled`). */
    runsWhenDeletionOff?: true;
    /** Records expire on their own; there is no age to choose. */
    expiresAutomatically?: true;
}>;

export const SERVER_RETENTION_DOMAIN_METADATA: readonly ServerRetentionDomainMetadata[] = HOME_RETENTION_DOMAINS;

export function getServerRetentionDomainMetadata(id: string): ServerRetentionDomainMetadata | null {
    return SERVER_RETENTION_DOMAIN_METADATA.find((entry) => entry.key === id) ?? null;
}

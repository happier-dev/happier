import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useTeamCredentialResourceCatalog } from '@/hooks/teams/useTeamCredentialResources';
import type { TeamCredentialPoolAccount, TeamCredentialPoolAccounts } from '@/hooks/teams/useTeamCredentialPoolAccounts';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamCredentialUnencryptedMember } from '@/sync/domains/teams/teamCredentialShareContract';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { useOpenedTeamCredentialDisplayNames } from './teamCredentialPrivateLabels';

/** Where a person adds their encryption key to this device. */
export const ACCOUNT_ENCRYPTION_SETTINGS_PATH = '/settings/account/security';

/** Sharing needs the person's encryption key: say so before the form, with the way to add it here. */
export function TeamCredentialShareKeyRequired() {
    const router = useRouter();
    return (
        <SurfaceStateCard
            testID="team-credential-share-key-required"
            kind="unavailable"
            size="pane"
            iconName="key"
            title={t('teams.credentials.share.keyTitle')}
            reason={t('teams.credentials.share.keyBody')}
            action={{
                label: t('teams.credentials.share.keyAction'),
                onPress: () => router.push(ACCOUNT_ENCRYPTION_SETTINGS_PATH),
                testID: 'team-credential-share-open-encryption',
            }}
        />
    );
}

/** An account somebody shared with this person, by the name its sharer gave it. */
function BorrowedPoolAccountRow(props: Readonly<{
    scope: ServerAccountScope;
    account: TeamCredentialPoolAccount & Readonly<{ borrowedFrom: NonNullable<TeamCredentialPoolAccount['borrowedFrom']> }>;
    testID: string;
}>) {
    const { scope, account } = props;
    const { teamId, resourceId } = account.borrowedFrom;
    const address = React.useMemo(() => ({ serverId: scope.serverId, teamId }), [scope.serverId, teamId]);
    const { resources } = useTeamCredentialResourceCatalog({ scope, address, resourceId, enabled: true });
    const names = useOpenedTeamCredentialDisplayNames({ scope, resources, enabled: true });
    return (
        <Item
            testID={props.testID}
            title={names[resourceId] ?? t('teams.credentials.title')}
            titleLines={0}
            subtitle={[t('teams.credentials.share.accountBorrowed'), account.enabled ? null : t('teams.credentials.share.accountOff')]
                .filter(Boolean).join(' · ')}
            subtitleLines={0}
            showChevron={false}
        />
    );
}

/** Every account a Pool share covers, by name: what the person agrees to is exactly this list. */
export const TeamCredentialPoolAccountsSection = React.memo(function TeamCredentialPoolAccountsSection(props: Readonly<{
    scope: ServerAccountScope;
    pool: TeamCredentialPoolAccounts;
    /** Accounts the Pool gained since it was last shared. */
    newAccountIds?: readonly string[];
    /** The list changed while the person was looking at it. */
    notice?: string | null;
    testIDPrefix: string;
}>) {
    const { pool, newAccountIds, testIDPrefix } = props;
    return (
        <ItemGroup
            testID={testIDPrefix}
            title={t('teams.credentials.share.accountsTitle')}
            description={t('teams.credentials.share.accountsDescription')}
        >
            {props.notice ? <SurfaceStateCard testID={`${testIDPrefix}:changed`} kind="error" size="line"
                title={props.notice} accessibilitySemantics="alert" /> : null}
            {pool.status === 'loading' ? <ItemLoadStateRows testID={`${testIDPrefix}:loading`} state={{ kind: 'loading' }}
                rows={2} accessibilityLabel={t('common.loading')} /> : null}
            {pool.status === 'unavailable' ? <SurfaceStateCard testID={`${testIDPrefix}:unavailable`} kind="error" size="line"
                title={t('teams.credentials.share.accountsUnavailable')} /> : null}
            {pool.accounts.map(account => account.borrowedFrom ? (
                <BorrowedPoolAccountRow key={account.key} scope={props.scope} account={{ ...account, borrowedFrom: account.borrowedFrom }}
                    testID={`${testIDPrefix}:${account.key}`} />
            ) : (
                <Item
                    key={account.key}
                    testID={`${testIDPrefix}:${account.key}`}
                    title={account.name ?? t('common.unavailable')}
                    // The whole name, never cut: it is what the person agrees to.
                    titleLines={0}
                    subtitle={[
                        account.detail,
                        account.accountId !== null && newAccountIds?.includes(account.accountId) ? t('teams.credentials.share.accountNew') : null,
                        account.enabled ? null : t('teams.credentials.share.accountOff'),
                    ].filter(Boolean).join(' · ') || undefined}
                    subtitleLines={0}
                    showChevron={false}
                />
            ))}
        </ItemGroup>
    );
});

/** The Pool is confirmed only once every own account in it is on screen by name. */
export function teamCredentialPoolIsReviewable(pool: TeamCredentialPoolAccounts | null): boolean {
    return pool === null || (pool.status === 'ready'
        && pool.accounts.every(account => account.accountId === null || account.name !== null));
}

/** Who a readable copy concerns, by name: beside the choice, or where the share is in use without one. */
export function teamCredentialReadableCopiesText(key: 'copiesBody' | 'copiesNone', recipients: readonly TeamCredentialUnencryptedMember[]): string {
    const names = recipients.flatMap(member => member.displayName?.trim() || []);
    const unnamed = recipients.length - names.length;
    return t(`teams.credentials.share.${key}`, {
        names: joinList(unnamed > 0 ? [...names, t('teams.credentials.share.peopleCount', { count: unnamed })] : names),
        count: recipients.length,
    });
}

/** Who would get a copy the server can read, and the choice to give it. Absent when that concerns nobody. */
export function TeamCredentialReadableCopiesSection(props: Readonly<{
    recipients: readonly TeamCredentialUnencryptedMember[];
    value: boolean;
    disabled: boolean;
    onChange: (value: boolean) => void;
    /** A form's section title; the sheet's one question needs none. */
    title?: string;
    testIDPrefix: string;
}>) {
    const { recipients, value, disabled, onChange } = props;
    if (recipients.length === 0) return null;
    return (
        <ItemGroup title={props.title}>
            <Item
                testID={`${props.testIDPrefix}:readable-copies`}
                title={t('teams.credentials.share.copiesAllow')}
                subtitle={teamCredentialReadableCopiesText('copiesBody', recipients)}
                subtitleLines={0}
                accessibilityRole="switch"
                accessibilityChecked={value}
                disabled={disabled}
                onPress={() => onChange(!value)}
                rightElement={<Switch testID={`${props.testIDPrefix}:readable-copies-switch`} value={value} onValueChange={onChange} disabled={disabled} />}
                showChevron={false}
            />
        </ItemGroup>
    );
}

import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { QualifiedConnectedAccountPoolCredentialRef } from '@/sync/domains/connectedServices/qualifiedConnectedAccountUiSource';

import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import {
    presentQualifiedConnectedAccountTarget,
    type QualifiedConnectedAccountPresentationAccount,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { t } from '@/text';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { useConnectedAccountStatusConsentConfirm } from '../consent/useConnectedAccountStatusConsentConfirm';

const TEST_ID = 'connected-services-pool-draft';

/** An account the new pool can switch between, as the page already names it. */
export type QualifiedPoolDraftAccount = Readonly<{
    accountId: string;
    name: string;
    identity: string | null;
}>;

export type QualifiedPoolSharedCandidate = Readonly<{
    teamCredential: QualifiedConnectedAccountPoolCredentialRef;
    title: string;
    subtitle?: string;
    eligible: boolean;
}>;

export type QualifiedPoolDraftSubmission = Readonly<{
    displayName: string;
    accountIds: readonly string[];
    teamCredentials?: readonly QualifiedConnectedAccountPoolCredentialRef[];
}>;

/**
 * A new pool before it exists (lab `csvc` rail Pools "+", `COLLECTION-REQUIREMENTS.md` §2.2): the
 * page a saved pool has, reduced to what creating one needs — its name (the title follows the typing)
 * and the accounts it switches between. Nothing is written until Create; Discard leaves.
 */
export const QualifiedPoolDraftView = React.memo(function QualifiedPoolDraftView(props: Readonly<{
    /** The pool's service: a pool is consent to read its accounts' status, so Create asks for it first. */
    service: PluginContributionIdentityV1;
    serviceLabel: string;
    accounts: readonly QualifiedPoolDraftAccount[];
    creating: boolean;
    error?: string | null;
    sharedCandidates?: readonly QualifiedPoolSharedCandidate[];
    onCreate: (input: QualifiedPoolDraftSubmission) => void;
    onDiscard: () => void;
}>) {
    const { theme } = useUnistyles();
    const [name, setName] = React.useState('');
    const [selected, setSelected] = React.useState<ReadonlySet<string>>(() => new Set());
    const sharedCandidates = props.sharedCandidates?.filter((candidate) => candidate.eligible) ?? [];
    const trimmed = name.trim();
    const confirmAccountStatusConsent = useConnectedAccountStatusConsentConfirm();
    const { publish: publishDraftTitle } = useCollectionDraftTitle();
    React.useEffect(() => { publishDraftTitle(trimmed); }, [publishDraftTitle, trimmed]);
    React.useEffect(() => () => publishDraftTitle(''), [publishDraftTitle]);
    const toggle = React.useCallback((key: string) => {
        setSelected((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }, []);

    return (
        // The same column and header actions as every Settings draft (gateway, provider): the page is the
        // pool's detail-to-be, named like its draft row until the name is typed (lab s2svc:poolNew).
        <ItemList testID={TEST_ID} pageColumn="wide">
            <SettingsPageHeader
                title={trimmed || t('connectedServicesCollection.newPoolDraft', { service: props.serviceLabel })}
                alwaysShowTitle
                cancelAction={{
                    testID: `${TEST_ID}:discard`,
                    title: t('connectedServicesPool.discard'),
                    onPress: props.onDiscard,
                }}
                primaryAction={{
                    testID: `${TEST_ID}:create`,
                    title: t('connectedServicesPool.create'),
                    disabled: trimmed.length === 0 || props.creating,
                    loading: props.creating,
                    onPress: () => {
                        const accountIds = props.accounts.map(({ accountId }) => accountId)
                            .filter(accountId => selected.has(`owned:${accountId}`));
                        const teamCredentials = sharedCandidates.map(({ teamCredential }) => teamCredential)
                            .filter(({ resourceId }) => selected.has(`team:${resourceId}`));
                        const input = { displayName: trimmed, accountIds, ...(teamCredentials.length > 0 ? { teamCredentials } : {}) };
                        void confirmAccountStatusConsent([props.service]).then((confirmed) => {
                            if (confirmed) props.onCreate(input);
                        });
                    },
                }}
                description={t('connectedServicesPool.newPoolDescription', { service: props.serviceLabel })}
                leading={(
                    <PageHeaderMarkIcon name="stack" />
                )}
            />
            {props.error ? (
                <AttentionBanner testID={TEST_ID + ':error'} title={t('common.error')} description={props.error} />
            ) : null}
            <ItemGroup>
                <FieldValueItem
                    testID={`${TEST_ID}:name`}
                    fieldTestID={`${TEST_ID}:name:field`}
                    title={t('connectedServicesPool.nameTitle')}
                    placeholder={t('connectedServicesPool.namePlaceholder')}
                    value={name}
                    allowEmpty
                    autoFocus
                    onDraftChange={setName}
                    onCommit={(draft) => { setName(draft); }}
                />
            </ItemGroup>
            <ItemGroup
                title={t('connectedServicesPool.membersTitle')}
                description={t('connectedServicesPool.draftMembersDescription')}
            >
                {[
                    ...props.accounts.map((account) => ({ key: `owned:${account.accountId}`, testId: account.accountId, title: account.name, subtitle: account.identity ?? undefined })),
                    ...sharedCandidates.map((candidate) => ({ key: `team:${candidate.teamCredential.resourceId}`, testId: `team:${candidate.teamCredential.resourceId}`, title: candidate.title, subtitle: candidate.subtitle })),
                ].map((candidate) => {
                    const checked = selected.has(candidate.key);
                    return (
                        <Item
                            key={candidate.key}
                            testID={`${TEST_ID}:member:${candidate.testId}`}
                            title={candidate.title}
                            subtitle={candidate.subtitle}
                            leftElement={(
                                <Icon
                                    name={checked ? 'check-square' : 'square'}
                                    size={20}
                                    weight={checked ? 'fill' : 'regular'}
                                    color={checked ? theme.colors.text.primary : theme.colors.text.tertiary}
                                />
                            )}
                            accessibilityRole="checkbox"
                            selected={checked}
                            onPress={() => toggle(candidate.key)}
                            showChevron={false}
                        />
                    );
                })}
            </ItemGroup>
        </ItemList>
    );
});

/**
 * The live new-pool draft: names this service's accounts through the canonical presenter and renders
 * identities through the one privacy presenter.
 */
export const QualifiedPoolDraft = React.memo(function QualifiedPoolDraft(props: Readonly<{
    service: PluginContributionIdentityV1;
    serviceLabel: string;
    accounts: ReadonlyArray<QualifiedConnectedAccountPresentationAccount>;
    accountLabels: Readonly<Record<string, string | undefined>>;
    creating: boolean;
    error?: string | null;
    sharedCandidates?: readonly QualifiedPoolSharedCandidate[];
    onCreate: (input: QualifiedPoolDraftSubmission) => void;
    onDiscard: () => void;
}>) {
    const { present } = useConnectedAccountIdentityPrivacy();
    const { accounts, accountLabels, serviceLabel } = props;
    const draftAccounts = React.useMemo(() => accounts.map((account) => {
        const presentation = presentQualifiedConnectedAccountTarget({
            target: { kind: 'account', account: account.ref },
            accounts,
            groups: [],
            labelsByKey: {},
            accountLabelsByAccountId: accountLabels,
            serviceTitle: serviceLabel,
            presentIdentity: present,
        });
        return { accountId: account.ref.accountId, name: presentation.primaryLabel, identity: presentation.identityLabel ?? null };
    }), [accountLabels, accounts, present, serviceLabel]);
    return (
        <QualifiedPoolDraftView
            service={props.service}
            serviceLabel={serviceLabel}
            accounts={draftAccounts}
            sharedCandidates={props.sharedCandidates}
            creating={props.creating}
            error={props.error}
            onCreate={props.onCreate}
            onDiscard={props.onDiscard}
        />
    );
});

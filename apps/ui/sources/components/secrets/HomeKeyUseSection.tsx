import * as React from 'react';
import type { SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

import { readHomeName } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { changeHomeKeyUse, readHomeKeyUse, readHomeUsableKeyId } from './homeKeyUse';

/** Says that the Home may read this key, and takes that back. A key that was never allowed shows nothing here. */
export function HomeKeyUseSection(props: Readonly<{ testID: string; scope: ServerAccountScope; entry: SavedSecretCatalogEntryV1; disabled: boolean }>) {
    const { testID, scope, entry } = props;
    const { serverId, accountId } = scope;
    const resourceId = readHomeUsableKeyId(entry);
    const [read, setRead] = React.useState<Readonly<{ key: string; allowed: boolean }> | null>(null);
    const key = JSON.stringify([serverId, accountId, resourceId, entry.revision]);
    React.useEffect(() => {
        if (!resourceId) return;
        const abort = new AbortController();
        readHomeKeyUse({ serverId, accountId }, resourceId, abort.signal)
            .then(allowed => { if (!abort.signal.aborted) setRead({ key, allowed: allowed === true }); }, () => undefined);
        return () => abort.abort();
    }, [accountId, key, resourceId, serverId]);
    if (!resourceId || read?.key !== key || !read.allowed) return null;
    return (
        <ItemGroup title={t('secretsSettings.homeUseTitle')}>
            <Item
                testID={testID}
                title={t('secretsSettings.homeUseGranted', { home: readHomeName(serverId) })}
                titleLines={0}
                mode="info"
                showChevron={false}
                showDivider={false}
                accessoryLayout="adaptive"
                rightElement={(
                    <RoundButton
                        testID={`${testID}:withdraw`}
                        size="small"
                        display="secondary"
                        title={t('secretsSettings.homeUseWithdraw')}
                        disabled={props.disabled}
                        action={async () => {
                            if (!await changeHomeKeyUse(scope, resourceId, 'withdraw')) return;
                            setRead({ key, allowed: false });
                            Modal.alert(t('secretsSettings.homeUseWithdrawnTitle'), t('secretsSettings.homeUseWithdrawn'));
                        }}
                    />
                )}
            />
        </ItemGroup>
    );
}

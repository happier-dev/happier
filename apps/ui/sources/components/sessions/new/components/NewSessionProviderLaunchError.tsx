import * as React from 'react';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';

import { ProviderErrorItems } from '@/components/settings/providers/ProviderErrorItems';
import { describeOwnUnreadableKey } from '@/providers/connection/unreadableKey';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';

export function NewSessionProviderLaunchError(props: Readonly<{
    error: ProviderErrorV1 | null | undefined;
    serverId?: string | null;
    retry?: () => void;
}>): React.ReactElement | null {
    if (!props.error) return null;

    return (
        <ItemGroup>
            <ProviderErrorItems error={props.error} reason={describeOwnUnreadableKey(props.error)} serverId={props.serverId} retry={props.retry} />
        </ItemGroup>
    );
}

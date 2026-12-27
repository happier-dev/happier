import { Item } from '@happier-dev/plugin-ui';

import { say } from './designText.js';

export function DesignOwnerRow({ label, onPress, compact = false, disabled = false }: Readonly<{
    label?: string;
    onPress(): void;
    compact?: boolean;
    disabled?: boolean;
}>) {
    return <Item
        title={say('plugins.design.ui.owner', 'Owner')}
        detail={label ?? say('plugins.design.ui.yours', 'Yours')}
        onPress={onPress}
        disabled={disabled}
        {...(compact ? { density: 'compact' } : {})}
    />;
}

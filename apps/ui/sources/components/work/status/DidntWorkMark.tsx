import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';

/** A row under "Didn’t work": the mark says that it failed, its line says why. */
export function DidntWorkMark() {
    const { theme } = useUnistyles();
    return <Icon name="warning-circle" size={18} color={theme.colors.state.danger.textForeground} />;
}

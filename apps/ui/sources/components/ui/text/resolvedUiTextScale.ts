import { useUnistyles } from 'react-native-unistyles';

import { useLocalSetting } from '@/sync/store/settingsReadHooks';

/**
 * The scale text is drawn at: the person's in-app text size times the system's. Layout that reserves room for text
 * (and the shared plugin-ui environment) reads this one value. Unistyles reports a system scale of 1 on web, where the
 * browser's own zoom needs no layout arithmetic.
 */
export function useResolvedUiTextScale(): number {
    const uiFontScale = useLocalSetting('uiFontScale');
    const { rt } = useUnistyles();
    return uiFontScale * rt.fontScale;
}

import { Platform } from 'react-native';

/**
 * Whether the app's stylesheet draws text at the in-app size itself. On web, Unistyles compiles every text style
 * (shared plugin-ui ones included) into CSS that `useWebUiFontScale` scales, so a text's own style metrics stay
 * unscaled there; native text applies the size in its styles.
 */
export function isUiTextScaleAppliedByStylesheet(): boolean {
    return Platform.OS === 'web';
}

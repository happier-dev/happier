import { StyleSheet } from 'react-native-unistyles';
import type { HappierMarkdownRenderInput } from '@happier-dev/plugin-ui/presentation';

import { Typography } from '@/constants/Typography';

/**
 * The app's one text style for each Markdown emphasis role, shared by the plugin Markdown host and the native
 * Review finding: a lead line in the body's semibold face, a secondary line in the secondary ink. `undefined` leaves
 * the caller's own prose style.
 */
export function resolveMarkdownEmphasisTextStyle(emphasis: HappierMarkdownRenderInput['emphasis']) {
    return emphasis === undefined ? undefined : styles[emphasis];
}

const styles = StyleSheet.create((theme) => ({
    lead: {
        color: theme.colors.text.primary,
        ...Typography.variant('body', 'semiBold'),
    },
    secondary: {
        color: theme.colors.text.secondary,
        ...Typography.variant('body'),
    },
}));

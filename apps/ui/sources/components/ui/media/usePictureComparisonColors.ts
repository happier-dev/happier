import { useUnistyles } from 'react-native-unistyles';
import type { HappierPictureComparisonColors } from '@happier-dev/plugin-ui/presentation';

/** The App's own colours around two pictures of the same thing. */
export function usePictureComparisonColors(): HappierPictureComparisonColors {
    const { text, surface, border, accent } = useUnistyles().theme.colors;
    return { text: text.primary, secondaryText: text.secondary, inset: surface.inset, edge: border.default,
        mark: accent.blue, onMark: surface.base, handle: surface.base, onHandle: text.primary };
}

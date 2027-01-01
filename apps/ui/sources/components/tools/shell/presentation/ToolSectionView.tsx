import { Typography } from '@/constants/Typography';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import type { FindTextRange } from '@happier-dev/plugin-ui/presentation';


interface ToolSectionViewProps {
    title?: string;
    titleFindRanges?: readonly FindTextRange[];
    fullWidth?: boolean;
    children: React.ReactNode;
}

/** `page`: a tool's details page, where section titles start at the page's text edge. */
type ToolSectionSpacing = 'default' | 'compact' | 'page';

const TOOL_SECTION_BOTTOM_SPACING: Record<ToolSectionSpacing, number> = {
    default: 12,
    compact: 8,
    page: 12,
};

const ToolSectionSpacingContext = React.createContext<ToolSectionSpacing>('default');

export function ToolSectionSpacingProvider(props: {
    spacing: ToolSectionSpacing;
    children: React.ReactNode;
}) {
    return (
        <ToolSectionSpacingContext.Provider value={props.spacing}>
            {props.children}
        </ToolSectionSpacingContext.Provider>
    );
}

export const ToolSectionView = React.memo<ToolSectionViewProps>(({ title, titleFindRanges, children, fullWidth }) => {
    const spacing = React.useContext(ToolSectionSpacingContext);
    return (
        <View style={[
            styles.section,
            { marginBottom: TOOL_SECTION_BOTTOM_SPACING[spacing] },
            fullWidth && styles.fullWidthSection,
        ]}>
            {title && <Text style={[styles.sectionTitle, spacing === 'page' && !fullWidth ? styles.pageSectionTitle : null]}>{titleFindRanges?.length ? <FindHighlightedText text={title} ranges={titleFindRanges} /> : title}</Text>}
            <View style={fullWidth ? styles.fullWidthContent : undefined}>
                {children}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    section: {
        overflow: 'visible',
    },
    fullWidthSection: {
        marginHorizontal: -12, // Compensate for parent padding
    },
    fullWidthContent: {
        // No negative margins needed since we're moving the whole section
    },
    sectionTitle: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.secondary,
        marginBottom: theme.space.s6,
        marginHorizontal: theme.space.s12, // Add padding back for title when full width
        textTransform: 'uppercase',
    },
    pageSectionTitle: {
        marginHorizontal: 0,
    },
}));

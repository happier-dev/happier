import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierRaisedEdgeStyle } from '@happier-dev/plugin-ui/presentation';

import { ComposerFieldTextStyleContext } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { fieldBoxShapeStyle, resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Typography } from '@/constants/Typography';

const { fontSize, lineHeight } = Typography.variant('body');
const promptTextStyle = { fontSize, lineHeight };

/** A prompt on the Step page: no card stands around it there, so the shared field box is its edge (lab io-inspector). */
export function WorkflowStepIoPromptBox(props: Readonly<{ testID?: string; children: React.ReactNode }>): React.ReactElement {
    const { theme } = useUnistyles();
    const box = resolveFieldBoxColors(theme);
    return (
        <View testID={props.testID} style={[fieldBoxShapeStyle, styles.box,
            { borderColor: box.borderColor, backgroundColor: box.backgroundColor }, happierRaisedEdgeStyle(box.edge)]}>
            <ComposerFieldTextStyleContext.Provider value={promptTextStyle}>
                {props.children}
            </ComposerFieldTextStyleContext.Provider>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    box: { paddingVertical: theme.space.s12 },
}));

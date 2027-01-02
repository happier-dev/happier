import * as React from 'react';
import { Image, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useExperimentPicture, useExperimentPictureWanted, type ExperimentPicture } from './useExperimentPicture';

/** What one version looks like, small on its step: of a long page the top. Its place stays empty until it is there, and goes when it can't be read. */
export function ExperimentStepPicture(props: Readonly<{ id: string; picture: ExperimentPicture; lifetime: ServerAccountScopeLifetime; width: number; height: number; style?: StyleProp<ViewStyle> }>) {
    const { picture, width, height } = props;
    const target = React.useRef<View>(null);
    const { uri, unreadable } = useExperimentPicture(picture, props.lifetime, useExperimentPictureWanted(target));
    if (unreadable) return null;
    return (
        <View ref={target} testID={`experiment-step-picture-${props.id}`} style={[{ width, height }, props.style]}>
            {uri === null ? null : <View style={styles.page}>
                <Image source={{ uri }} resizeMode="stretch" style={{ width, height: width * picture.height / picture.width }} accessible={false} />
            </View>}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, overflow: 'hidden', borderRadius: theme.borderRadius.sm, backgroundColor: theme.colors.surface.base, boxShadow: '0 0 0 1px rgba(40, 25, 10, 0.08), 0 2px 6px rgba(40, 25, 10, 0.16)' },
}));

import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';

export type ScmChangesSelectionHeaderRowProps = Readonly<{
    theme: any;
    selectedCount: number;
    totalCount: number;
    onSelectAll?: () => void;
    onSelectNone?: () => void;
    disableSelectAll?: boolean;
    disableSelectNone?: boolean;
}>;

export const ScmChangesSelectionHeaderRow = React.memo((props: ScmChangesSelectionHeaderRowProps) => {
    const canSelectAll = Boolean(props.onSelectAll) && !props.disableSelectAll;
    const canSelectNone = Boolean(props.onSelectNone) && !props.disableSelectNone;

    return (
        <View
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                paddingHorizontal: 12,
                paddingTop: 10,
                paddingBottom: 8,
                borderBottomWidth: Platform.select({ ios: 0.33, default: 1 }),
                borderBottomColor: props.theme.colors.border.default,
                backgroundColor: props.theme.colors.surface.inset,
            }}
        >
            <View style={{ flex: 1 }}>
                {props.selectedCount > 0 ? (
                    <Text style={{ ...Typography.variant('meta', 'semiBold'), color: props.theme.colors.text.secondary,  }}>
                        {t('files.sourceControlOperations.selection', { count: props.selectedCount })}
                    </Text>
                ) : null}
                <Text style={{ marginTop: props.selectedCount > 0 ? 2 : 0, ...Typography.variant('micro'), color: props.theme.colors.text.secondary,  }}>
                    {t('files.repositoryChangedFiles', { count: props.totalCount })}
                </Text>
            </View>

            {(props.onSelectAll || props.onSelectNone) ? (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                    {props.onSelectAll ? (
                        <ToolbarButton
                            label={t('common.all')}
                            disabled={!canSelectAll}
                            onPress={props.onSelectAll}
                            labelColor={props.theme.colors.text.link}
                        />
                    ) : null}
                    {props.onSelectNone ? (
                        <ToolbarButton
                            label={t('files.sourceControlOperations.clear')}
                            disabled={!canSelectNone}
                            onPress={props.onSelectNone}
                            labelColor={props.theme.colors.text.link}
                        />
                    ) : null}
                </View>
            ) : null}
        </View>
    );
});

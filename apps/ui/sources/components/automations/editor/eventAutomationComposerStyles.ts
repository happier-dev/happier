import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';
import { Typography } from '@/constants/Typography';
import { motionTokens } from '@/components/ui/motion/motionTokens';

const minimumInteractiveTargetSize = HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE;

export const eventAutomationComposerStyles = StyleSheet.create((theme) => ({
    section: {
        gap: theme.space.s10,
        minWidth: 0,
        width: '100%',
    },
    labelledTaskQueueRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        columnGap: theme.space.s12,
    },
    labelledTaskQueueGroup: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        columnGap: theme.space.s8,
    },
    labelledTaskQueueLink: {
        justifyContent: 'center',
        minHeight: minimumInteractiveTargetSize,
    },
    labelledTaskQueueLinkText: {
        ...Typography.variant('label'),
        color: theme.colors.accent.blue,
    },
    eventFields: {
        minWidth: 0,
        gap: theme.space.s8,
    },
    fieldLabel: {
        ...Typography.variant('label', 'regular'),
        color: theme.colors.text.secondary,
    },
    // The press target around a shared field box: it keeps the touch floor, the box draws the field.
    fieldPress: {
        minWidth: minimumInteractiveTargetSize,
        minHeight: minimumInteractiveTargetSize,
        justifyContent: 'center',
        alignSelf: 'stretch',
    },
    fieldValueText: {
        ...Typography.variant('label'),
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
        color: theme.colors.text.primary,
    },
    optionList: {
        gap: theme.space.s2,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 10,
        backgroundColor: theme.colors.surface.base,
        padding: theme.space.s4,
    },
    watcherRemedies: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.default,
        paddingHorizontal: theme.space.s12,
        paddingTop: theme.space.s8,
        paddingBottom: theme.space.s4,
    },
    watcherRemedyActions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s6,
    },
    optionRow: {
        minHeight: minimumInteractiveTargetSize,
        minWidth: minimumInteractiveTargetSize,
        gap: theme.space.s2,
        borderRadius: 8,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s8,
    },
    optionRowSelected: {
        backgroundColor: theme.colors.surface.selected,
    },
    eventOptionHeader: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: theme.space.s8,
    },
    eventOptionCopy: {
        flex: 1,
        gap: 1,
    },
    optionTitle: {
        ...Typography.variant('meta'),
        color: theme.colors.text.primary,
    },
    pluginTitle: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    optionDescription: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    availableText: {
        ...Typography.variant('meta'),
        color: theme.colors.state.success.textForeground,
    },
    webhookEndpoint: {
        gap: theme.space.s6,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 10,
        backgroundColor: theme.colors.surface.base,
        padding: theme.space.s10,
    },
    webhookEndpointTitle: {
        ...Typography.variant('meta'),
        color: theme.colors.text.primary,
    },
    webhookEndpointInstructions: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    webhookEndpointValue: {
        ...Typography.mono(),
        color: theme.colors.text.primary,
    },
    filterBuilder: {
        gap: theme.space.s8,
    },
    filterHeader: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: theme.space.s8,
    },
    // A quiet text action (lab "+ Filter"): no border or fill, it keeps the touch floor.
    filterAddButton: {
        minHeight: minimumInteractiveTargetSize,
        minWidth: minimumInteractiveTargetSize,
        alignItems: 'center',
        alignSelf: 'flex-start',
        flexDirection: 'row',
        gap: theme.space.s4,
        borderRadius: theme.borderRadius.md,
        paddingHorizontal: theme.space.s4,
    },
    filterActionText: {
        ...Typography.variant('label'),
        color: theme.colors.text.secondary,
    },
    filterClause: {
        gap: theme.space.s8,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 10,
        backgroundColor: theme.colors.surface.base,
        padding: theme.space.s8,
    },
    filterClauseControls: {
        flexDirection: 'row',
        gap: theme.space.s6,
    },
    filterPicker: {
        minHeight: minimumInteractiveTargetSize,
        minWidth: minimumInteractiveTargetSize,
        alignItems: 'center',
        flex: 1,
        flexDirection: 'row',
        justifyContent: 'space-between',
        gap: theme.space.s6,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 8,
        backgroundColor: theme.colors.input.background,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s8,
    },
    filterPickerText: {
        ...Typography.variant('meta'),
        flexShrink: 1,
        color: theme.colors.text.primary,
    },
    filterRemoveButton: {
        minHeight: minimumInteractiveTargetSize,
        minWidth: minimumInteractiveTargetSize,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 8,
        backgroundColor: theme.colors.surface.base,
    },
    filterOptionList: {
        gap: theme.space.s2,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 8,
        backgroundColor: theme.colors.surface.base,
        padding: theme.space.s4,
    },
    filterOption: {
        minHeight: minimumInteractiveTargetSize,
        minWidth: minimumInteractiveTargetSize,
        justifyContent: 'center',
        borderRadius: 6,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s8,
    },
    filterOptionText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.primary,
    },
    // The shared page field fills the width it is given; its touch floor is the field owner's.
    fieldInput: {
        minWidth: 0,
        alignSelf: 'stretch',
    },
    unavailableText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    sourceRemediation: {
        minHeight: minimumInteractiveTargetSize,
        minWidth: minimumInteractiveTargetSize,
        alignItems: 'center',
        alignSelf: 'flex-start',
        flexDirection: 'row',
        gap: theme.space.s6,
        borderRadius: 8,
        paddingHorizontal: theme.space.s4,
    },
    sourceRemediationText: {
        ...Typography.variant('meta'),
        color: theme.colors.accent.blue,
    },
    disabled: {
        opacity: 0.56,
    },
    pressed: {
        opacity: motionTokens.press.opacity,
    },
}));

import * as React from 'react';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text, TextInput } from '@/components/ui/text/Text';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Switch } from '@/components/ui/forms/Switch';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useSettingMutable } from '@/sync/domains/state/storage';
import type { TranscriptMessageTimestampDisplayMode } from '@/sync/domains/settings/registry/account/accountTranscriptToolSettingDefinitions';
import { Icon } from '@/components/ui/icons/Icon';
import {
    resolveToolViewDetailLevelDefaultForChromeMode,
    resolveToolViewExpandedDetailLevelDefaultForChromeMode,
    type ToolTimelineChromeMode,
    type ToolViewDetailLevelSetting,
    type ToolViewExpandedDetailLevelSetting,
} from '@/components/tools/normalization/policy/resolveToolViewDetailDefaultsForChromeMode';
import {
    TOOL_DETAIL_LEVEL_WITH_STYLE_DEFAULT_OPTIONS,
    TOOL_EXPANDED_DETAIL_LEVEL_WITH_STYLE_DEFAULT_OPTIONS,
} from '@/components/settings/session/toolRendering/toolRenderingSettingOptions';

type TranscriptGroupingMode = 'linear' | 'turns';
type TranscriptMotionPreset = 'off' | 'subtle' | 'full';
type ToolCallsGroupStrategy = 'consecutive_tools' | 'all_tools_in_turn';
type ToolTapAction = 'expand' | 'open';
type TranscriptBulkCopyFormat = 'markdown_labeled' | 'plain';

function clampInt(value: number, bounds: Readonly<{ min: number; max: number }>): number {
    if (!Number.isFinite(value)) return bounds.min;
    return Math.min(bounds.max, Math.max(bounds.min, Math.trunc(value)));
}

export const TranscriptSettingsView = React.memo(function TranscriptSettingsView() {
    const { theme } = useUnistyles();
    const router = useRouter();
    const popoverBoundaryRef = React.useRef<any>(null);

    const [transcriptGroupingMode, setTranscriptGroupingMode] = useSettingMutable('transcriptGroupingMode');
    const [transcriptGroupToolCalls, setTranscriptGroupToolCalls] = useSettingMutable('transcriptGroupToolCalls');
    const [transcriptTurnToolCallsGroupStrategy, setTranscriptTurnToolCallsGroupStrategy] = useSettingMutable('transcriptTurnToolCallsGroupStrategy');
    const [transcriptToolCallsCollapsedPreviewCount, setTranscriptToolCallsCollapsedPreviewCount] = useSettingMutable('transcriptToolCallsCollapsedPreviewCount');
    const [transcriptToolCallsGroupShowBackground, setTranscriptToolCallsGroupShowBackground] = useSettingMutable('transcriptToolCallsGroupShowBackground');
    const [transcriptMessageTimestampDisplayMode, setTranscriptMessageTimestampDisplayMode] = useSettingMutable('transcriptMessageTimestampDisplayMode');
    const [transcriptHideSuggestedRepliesAfterReply, setTranscriptHideSuggestedRepliesAfterReply] = useSettingMutable('transcriptHideSuggestedRepliesAfterReply');
    const [transcriptMessageSelectionEnabled, setTranscriptMessageSelectionEnabled] = useSettingMutable('transcriptMessageSelectionEnabled');
    const [transcriptMessageSendToSessionEnabled, setTranscriptMessageSendToSessionEnabled] = useSettingMutable('transcriptMessageSendToSessionEnabled');
    const [transcriptMessageSendToSessionTemplate, setTranscriptMessageSendToSessionTemplate] = useSettingMutable('transcriptMessageSendToSessionTemplate');
    const [transcriptBulkCopyFormat, setTranscriptBulkCopyFormat] = useSettingMutable('transcriptBulkCopyFormat');

    const [sessionThinkingDisplayMode, setSessionThinkingDisplayMode] = useSettingMutable('sessionThinkingDisplayMode');
    const [sessionThinkingInlinePresentation, setSessionThinkingInlinePresentation] = useSettingMutable('sessionThinkingInlinePresentation');
    const [sessionThinkingInlineChrome, setSessionThinkingInlineChrome] = useSettingMutable('sessionThinkingInlineChrome');

    const [toolViewTimelineChromeMode, setToolViewTimelineChromeMode] = useSettingMutable('toolViewTimelineChromeMode');
    const [toolViewDetailLevelDefault, setToolViewDetailLevelDefault] = useSettingMutable('toolViewDetailLevelDefault');
    const [toolViewExpandedDetailLevelDefault, setToolViewExpandedDetailLevelDefault] = useSettingMutable('toolViewExpandedDetailLevelDefault');
    const [toolViewTapAction, setToolViewTapAction] = useSettingMutable('toolViewTapAction');
    const [toolViewShowDebugByDefault, setToolViewShowDebugByDefault] = useSettingMutable('toolViewShowDebugByDefault');

    const [toolViewTimelineFeedDefaultExpanded, setToolViewTimelineFeedDefaultExpanded] = useSettingMutable('toolViewTimelineFeedDefaultExpanded');

    const [transcriptMotionPreset, setTranscriptMotionPreset] = useSettingMutable('transcriptMotionPreset');

    const [transcriptScrollPinEnabled, setTranscriptScrollPinEnabled] = useSettingMutable('transcriptScrollPinEnabled');
    const [transcriptScrollJumpToBottomEnabled, setTranscriptScrollJumpToBottomEnabled] = useSettingMutable('transcriptScrollJumpToBottomEnabled');

    // Code & Diffs settings (moved from Appearance)
    const [showLineNumbers, setShowLineNumbers] = useSettingMutable('showLineNumbers');
    const [showLineNumbersInToolViews, setShowLineNumbersInToolViews] = useSettingMutable('showLineNumbersInToolViews');
    const [wrapLinesInDiffs, setWrapLinesInDiffs] = useSettingMutable('wrapLinesInDiffs');

    const [openGroupingMenu, setOpenGroupingMenu] = React.useState(false);
    const [openTimestampMenu, setOpenTimestampMenu] = React.useState(false);
    const [openBulkCopyFormatMenu, setOpenBulkCopyFormatMenu] = React.useState(false);
    const [openThinkingDisplayMenu, setOpenThinkingDisplayMenu] = React.useState(false);
    const [openToolChromeMenu, setOpenToolChromeMenu] = React.useState(false);
    const [openToolDetailMenu, setOpenToolDetailMenu] = React.useState<null | string>(null);
    const [openMotionMenu, setOpenMotionMenu] = React.useState(false);

    const normalizedGroupingMode: TranscriptGroupingMode = transcriptGroupingMode === 'turns' ? 'turns' : 'linear';
    const normalizedMotionPreset: TranscriptMotionPreset =
        transcriptMotionPreset === 'off' || transcriptMotionPreset === 'full' ? transcriptMotionPreset : 'subtle';

    const normalizedToolChromeMode: ToolTimelineChromeMode =
        toolViewTimelineChromeMode === 'activity_feed' ? 'activity_feed' : 'cards';

    const normalizedToolViewDetailLevelDefaultSetting: ToolViewDetailLevelSetting =
        toolViewDetailLevelDefault === 'default' ||
        toolViewDetailLevelDefault === 'title' ||
        toolViewDetailLevelDefault === 'compact' ||
        toolViewDetailLevelDefault === 'summary' ||
        toolViewDetailLevelDefault === 'full'
            ? toolViewDetailLevelDefault
            : 'default';

    const normalizedToolViewExpandedDetailLevelDefaultSetting: ToolViewExpandedDetailLevelSetting =
        toolViewExpandedDetailLevelDefault === 'default' ||
        toolViewExpandedDetailLevelDefault === 'summary' ||
        toolViewExpandedDetailLevelDefault === 'full'
            ? toolViewExpandedDetailLevelDefault
            : 'default';

    const resolvedDetailLevelDefaultLabel = resolveToolViewDetailLevelDefaultForChromeMode({
        chromeMode: normalizedToolChromeMode,
        setting: normalizedToolViewDetailLevelDefaultSetting,
    });
    const resolvedExpandedDetailLevelDefaultLabel = resolveToolViewExpandedDetailLevelDefaultForChromeMode({
        chromeMode: normalizedToolChromeMode,
        setting: normalizedToolViewExpandedDetailLevelDefaultSetting,
    });

    const normalizedStrategy: ToolCallsGroupStrategy =
        transcriptTurnToolCallsGroupStrategy === 'all_tools_in_turn' ? 'all_tools_in_turn' : 'consecutive_tools';

    const groupingOptions: Array<{ key: TranscriptGroupingMode; title: string; subtitle: string }> = [
        {
            key: 'linear',
            title: t('settingsSession.transcript.layout.linearTitle'),
            subtitle: t('settingsSession.transcript.layout.linearSubtitle'),
        },
        {
            key: 'turns',
            title: t('settingsSession.transcript.layout.turnsTitle'),
            subtitle: t('settingsSession.transcript.layout.turnsSubtitle'),
        },
    ];

    const normalizedTimestampDisplayMode: TranscriptMessageTimestampDisplayMode =
        transcriptMessageTimestampDisplayMode === 'hover_web_always_mobile' ||
        transcriptMessageTimestampDisplayMode === 'always' ||
        transcriptMessageTimestampDisplayMode === 'never'
            ? transcriptMessageTimestampDisplayMode
            : 'hover_web_hidden_mobile';

    const timestampDisplayOptions: Array<{ key: TranscriptMessageTimestampDisplayMode; title: string; subtitle: string }> = [
        {
            key: 'hover_web_hidden_mobile',
            title: t('settingsSession.transcript.messageTimestamps.hoverWebHiddenMobileTitle'),
            subtitle: t('settingsSession.transcript.messageTimestamps.hoverWebHiddenMobileSubtitle'),
        },
        {
            key: 'hover_web_always_mobile',
            title: t('settingsSession.transcript.messageTimestamps.hoverWebAlwaysMobileTitle'),
            subtitle: t('settingsSession.transcript.messageTimestamps.hoverWebAlwaysMobileSubtitle'),
        },
        {
            key: 'always',
            title: t('settingsSession.transcript.messageTimestamps.alwaysTitle'),
            subtitle: t('settingsSession.transcript.messageTimestamps.alwaysSubtitle'),
        },
        {
            key: 'never',
            title: t('settingsSession.transcript.messageTimestamps.neverTitle'),
            subtitle: t('settingsSession.transcript.messageTimestamps.neverSubtitle'),
        },
    ];

    const normalizedBulkCopyFormat: TranscriptBulkCopyFormat = transcriptBulkCopyFormat === 'plain' ? 'plain' : 'markdown_labeled';
    const bulkCopyFormatOptions: Array<{ key: TranscriptBulkCopyFormat; title: string; subtitle: string }> = [
        {
            key: 'markdown_labeled',
            title: t('settingsSession.transcript.messageActions.bulkCopyFormat.markdownLabeled'),
            subtitle: t('settingsSession.transcript.messageActions.bulkCopyFormat.subtitle'),
        },
        {
            key: 'plain',
            title: t('settingsSession.transcript.messageActions.bulkCopyFormat.plain'),
            subtitle: t('settingsSession.transcript.messageActions.bulkCopyFormat.subtitle'),
        },
    ];

    const strategyOptions: Array<{ key: ToolCallsGroupStrategy; title: string; subtitle: string }> = [
        {
            key: 'consecutive_tools',
            title: t('settingsSession.transcript.advanced.toolCallsStrategy.consecutiveTitle'),
            subtitle: t('settingsSession.transcript.advanced.toolCallsStrategy.consecutiveSubtitle'),
        },
        {
            key: 'all_tools_in_turn',
            title: t('settingsSession.transcript.advanced.toolCallsStrategy.allToolsTitle'),
            subtitle: t('settingsSession.transcript.advanced.toolCallsStrategy.allToolsSubtitle'),
        },
    ];

    const normalizedCollapsedPreviewCount = clampInt(
        typeof transcriptToolCallsCollapsedPreviewCount === 'number'
            ? transcriptToolCallsCollapsedPreviewCount
            : 5,
        { min: 0, max: 15 },
    );

    const collapsedPreviewOptions: Array<{ key: number; title: string; subtitle: string }> = [
        {
            key: 0,
            title: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.offTitle'),
            subtitle: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.offSubtitle'),
        },
        ...Array.from({ length: 15 }, (_, i) => i + 1).map((count) => {
            if (count === 1) {
                return {
                    key: 1,
                    title: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.oneTitle'),
                    subtitle: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.oneSubtitle'),
                };
            }
            if (count === 2) {
                return {
                    key: 2,
                    title: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.twoTitle'),
                    subtitle: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.twoSubtitle'),
                };
            }
            if (count === 3) {
                return {
                    key: 3,
                    title: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.threeTitle'),
                    subtitle: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.threeSubtitle'),
                };
            }
            return {
                key: count,
                title: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.countTitle', { value: String(count) }),
                subtitle: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCount.countSubtitle', { value: String(count) }),
            };
        }),
    ];

    const motionOptions: Array<{ key: TranscriptMotionPreset; title: string; subtitle: string }> = [
        {
            key: 'off',
            title: t('settingsSession.transcript.motion.offTitle'),
            subtitle: t('settingsSession.transcript.motion.offSubtitle'),
        },
        {
            key: 'subtle',
            title: t('settingsSession.transcript.motion.subtleTitle'),
            subtitle: t('settingsSession.transcript.motion.subtleSubtitle'),
        },
        {
            key: 'full',
            title: t('settingsSession.transcript.motion.fullTitle'),
            subtitle: t('settingsSession.transcript.motion.fullSubtitle'),
        },
    ];

    const chromeModeOptions: Array<{ key: ToolTimelineChromeMode; title: string; subtitle: string }> = [
        {
            key: 'cards',
            title: t('settingsSession.toolRendering.timelineChrome.cardsTitle'),
            subtitle: t('settingsSession.toolRendering.timelineChrome.cardsSubtitle'),
        },
        {
            key: 'activity_feed',
            title: t('settingsSession.toolRendering.timelineChrome.activityFeedTitle'),
            subtitle: t('settingsSession.toolRendering.timelineChrome.activityFeedSubtitle'),
        },
    ];

    const tapActionOptions: Array<{ key: ToolTapAction; title: string; subtitle: string }> = [
        {
            key: 'expand',
            title: t('settingsSession.toolRendering.activityFeed.tapAction.expandTitle'),
            subtitle: t('settingsSession.toolRendering.activityFeed.tapAction.expandSubtitle'),
        },
        {
            key: 'open',
            title: t('settingsSession.toolRendering.activityFeed.tapAction.openTitle'),
            subtitle: t('settingsSession.toolRendering.activityFeed.tapAction.openSubtitle'),
        },
    ];

    const normalizedToolTapAction: ToolTapAction = toolViewTapAction === 'open' ? 'open' : 'expand';

    const advancedRoute = '/settings/session/transcript/advanced';
    const toolOverridesRoute = '/settings/session/tool-rendering';

    type ThinkingOptionId = 'inline_summary' | 'inline_full' | 'tool' | 'hidden';
    const normalizedThinkingSelectedId: ThinkingOptionId =
        sessionThinkingDisplayMode === 'tool'
            ? 'tool'
            : sessionThinkingDisplayMode === 'hidden'
                ? 'hidden'
                : sessionThinkingInlinePresentation === 'full'
                    ? 'inline_full'
                    : 'inline_summary';

    const thinkingDisplayOptions: Array<{ id: ThinkingOptionId; title: string; subtitle: string }> = [
        {
            id: 'inline_summary',
            title: t('settingsSession.thinking.displayMode.inlineSummaryTitle'),
            subtitle: t('settingsSession.thinking.displayMode.inlineSummarySubtitle'),
        },
        {
            id: 'inline_full',
            title: t('settingsSession.thinking.displayMode.inlineTitle'),
            subtitle: t('settingsSession.thinking.displayMode.inlineSubtitle'),
        },
        {
            id: 'tool',
            title: t('settingsSession.thinking.displayMode.toolTitle'),
            subtitle: t('settingsSession.thinking.displayMode.toolSubtitle'),
        },
        {
            id: 'hidden',
            title: t('settingsSession.thinking.displayMode.hiddenTitle'),
            subtitle: t('settingsSession.thinking.displayMode.hiddenSubtitle'),
        },
    ];

    const tToolDetail = t as (key: any) => string;

    return (
        <ItemList ref={popoverBoundaryRef} style={{ paddingTop: 0 }}>
            <ItemGroup title={t('settingsSession.transcript.layoutTitle')} footer={t('settingsSession.transcript.layoutFooter')}>
                <DropdownMenu
                    open={openGroupingMenu}
                    onOpenChange={setOpenGroupingMenu}
                    variant="selectable"
                    search={false}
                    selectedId={normalizedGroupingMode as any}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.transcript.layoutPickerTitle'),
                        icon: <Icon name="chat-circle-dots" size={29} color={theme.colors.accent.blue} />,
                        itemProps: { testID: 'settings-session-transcript-layout-picker' },
                    }}
                    items={groupingOptions.map((opt) => ({
                        id: opt.key,
                        title: opt.title,
                        subtitle: opt.subtitle,
                        icon: (
                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="chat-circle-dots" size={20} color={theme.colors.text.secondary} />
                            </View>
                        ),
                    }))}
                    onSelect={(id) => {
                        setTranscriptGroupingMode(id as any);
                        setOpenGroupingMenu(false);
                    }}
                />
                <DropdownMenu
                    open={openTimestampMenu}
                    onOpenChange={setOpenTimestampMenu}
                    variant="selectable"
                    search={false}
                    selectedId={normalizedTimestampDisplayMode}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.transcript.messageTimestampsTitle'),
                        subtitle: t('settingsSession.transcript.messageTimestampsSubtitle'),
                        icon: <Icon name="clock" size={29} color={theme.colors.text.secondary} />,
                        itemProps: { testID: 'settings-session-transcript-message-timestamps' },
                    }}
                    items={timestampDisplayOptions.map((opt) => ({
                        id: opt.key,
                        title: opt.title,
                        subtitle: opt.subtitle,
                        icon: (
                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="clock" size={20} color={theme.colors.text.secondary} />
                            </View>
                        ),
                    }))}
                    onSelect={(id) => {
                        setTranscriptMessageTimestampDisplayMode(id as TranscriptMessageTimestampDisplayMode);
                        setOpenTimestampMenu(false);
                    }}
                />
                <Item
                    testID="settings-session-transcript-hide-suggested-replies"
                    title={t('settingsSession.transcript.hideSuggestedRepliesTitle')}
                    subtitle={t('settingsSession.transcript.hideSuggestedRepliesSubtitle')}
                    icon={<Icon name="chat-circle-dots" size={29} color={theme.colors.text.secondary} />}
                    rightElement={<Switch value={transcriptHideSuggestedRepliesAfterReply !== false} onValueChange={setTranscriptHideSuggestedRepliesAfterReply} />}
                    showChevron={false}
                    onPress={() => setTranscriptHideSuggestedRepliesAfterReply(transcriptHideSuggestedRepliesAfterReply === false)}
                />
            </ItemGroup>

            <ItemGroup title={t('settingsSession.transcript.messageActions.groupTitle')} footer={t('settingsSession.transcript.messageActions.groupFooter')}>
                <Item
                    testID="settings-session-transcript-message-selection-enabled"
                    title={t('settingsSession.transcript.messageActions.selectionEnabled.title')}
                    subtitle={t('settingsSession.transcript.messageActions.selectionEnabled.subtitle')}
                    rightElement={<Switch value={transcriptMessageSelectionEnabled === true} onValueChange={setTranscriptMessageSelectionEnabled} />}
                    showChevron={false}
                    onPress={() => setTranscriptMessageSelectionEnabled(!(transcriptMessageSelectionEnabled === true))}
                />
                <Item
                    testID="settings-session-transcript-message-send-to-session-enabled"
                    title={t('settingsSession.transcript.messageActions.sendToSessionEnabled.title')}
                    subtitle={t('settingsSession.transcript.messageActions.sendToSessionEnabled.subtitle')}
                    rightElement={<Switch value={transcriptMessageSendToSessionEnabled === true} onValueChange={setTranscriptMessageSendToSessionEnabled} />}
                    showChevron={false}
                    onPress={() => setTranscriptMessageSendToSessionEnabled(!(transcriptMessageSendToSessionEnabled === true))}
                />
                <View testID="settings-session-transcript-message-send-template-field" style={styles.templateFieldContainer}>
                    <Text style={[styles.templateFieldLabel, { color: theme.colors.text.secondary }]}>
                        {t('settingsSession.transcript.messageActions.template.title')}
                    </Text>
                    <Text style={[styles.templateFieldHint, { color: theme.colors.text.secondary }]}>
                        {t('settingsSession.transcript.messageActions.template.subtitle')}
                    </Text>
                    <TextInput
                        testID="settings-session-transcript-message-send-template-input"
                        accessibilityLabel={t('settingsSession.transcript.messageActions.template.title')}
                        value={typeof transcriptMessageSendToSessionTemplate === 'string' ? transcriptMessageSendToSessionTemplate : '{{MESSAGES}}'}
                        onChangeText={setTranscriptMessageSendToSessionTemplate}
                        placeholder={t('settingsSession.transcript.messageActions.template.placeholder')}
                        placeholderTextColor={theme.colors.input.placeholder}
                        multiline
                        autoCorrect={false}
                        autoCapitalize="none"
                        style={[
                            styles.templateTextInput,
                            {
                                color: theme.colors.input.text,
                                backgroundColor: theme.colors.input.background,
                                borderColor: theme.colors.border.default,
                            },
                        ]}
                    />
                </View>
                {typeof transcriptMessageSendToSessionTemplate === 'string' && !transcriptMessageSendToSessionTemplate.includes('{{MESSAGES}}') ? (
                    <Item
                        mode="info"
                        title={<Text style={{ color: theme.colors.state.warning.foreground }}>{t('settingsSession.transcript.messageActions.template.warningMissingPlaceholder')}</Text>}
                        showChevron={false}
                    />
                ) : null}
                <DropdownMenu
                    open={openBulkCopyFormatMenu}
                    onOpenChange={setOpenBulkCopyFormatMenu}
                    variant="selectable"
                    search={false}
                    selectedId={normalizedBulkCopyFormat}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.transcript.messageActions.bulkCopyFormat.title'),
                        subtitle: t('settingsSession.transcript.messageActions.bulkCopyFormat.subtitle'),
                        icon: <Icon name="copy" size={29} color={theme.colors.text.secondary} />,
                        itemProps: { testID: 'settings-session-transcript-bulk-copy-format' },
                    }}
                    items={bulkCopyFormatOptions.map((opt) => ({
                        id: opt.key,
                        title: opt.title,
                        subtitle: opt.subtitle,
                        icon: (
                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="copy" size={20} color={theme.colors.text.secondary} />
                            </View>
                        ),
                    }))}
                    onSelect={(id) => {
                        setTranscriptBulkCopyFormat(id as TranscriptBulkCopyFormat);
                        setOpenBulkCopyFormatMenu(false);
                    }}
                />
            </ItemGroup>

            <ItemGroup title={t('settingsSession.thinking.title')} footer={t('settingsSession.thinking.footer')}>
                <DropdownMenu
                    open={openThinkingDisplayMenu}
                    onOpenChange={setOpenThinkingDisplayMenu}
                    variant="selectable"
                    search={false}
                    selectedId={normalizedThinkingSelectedId as any}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.thinking.displayModeTitle'),
                        icon: <Icon name="lightbulb" size={29} color={theme.colors.accent.blue} />,
                        itemProps: { testID: 'settings-session-thinking-display-mode' },
                    }}
                    items={thinkingDisplayOptions.map((opt) => ({
                        id: opt.id,
                        title: opt.title,
                        subtitle: opt.subtitle,
                        icon: (
                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="lightbulb" size={20} color={theme.colors.text.secondary} />
                            </View>
                        ),
                    }))}
                    onSelect={(id) => {
                        const opt = String(id) as ThinkingOptionId;
                        switch (opt) {
                            case 'inline_summary':
                                setSessionThinkingDisplayMode('inline' as any);
                                setSessionThinkingInlinePresentation('summary' as any);
                                break;
                            case 'inline_full':
                                setSessionThinkingDisplayMode('inline' as any);
                                setSessionThinkingInlinePresentation('full' as any);
                                break;
                            case 'tool':
                                setSessionThinkingDisplayMode('tool' as any);
                                break;
                            case 'hidden':
                                setSessionThinkingDisplayMode('hidden' as any);
                                break;
                        }
                        setOpenThinkingDisplayMenu(false);
                    }}
                />

                {sessionThinkingDisplayMode === 'inline' ? (
                    <Item
                        title={t('settingsSession.thinking.inlineChromeTitle')}
                        subtitle={t('settingsSession.thinking.inlineChromeSubtitle')}
                        icon={<Icon name="stack" size={29} color={theme.colors.text.secondary} />}
                        testID="settings-session-thinking-inline-chrome"
                        rightElement={
                            <Switch
                                value={sessionThinkingInlineChrome !== 'plain'}
                                onValueChange={(v) => setSessionThinkingInlineChrome((v ? 'card' : 'plain') as any)}
                            />
                        }
                        showChevron={false}
                        onPress={() => setSessionThinkingInlineChrome(((sessionThinkingInlineChrome !== 'plain') ? 'plain' : 'card') as any)}
                    />
                ) : null}
            </ItemGroup>

            <ItemGroup title={t('settingsSession.toolRendering.title')} footer={t('settingsSession.toolRendering.footer')}>
                <DropdownMenu
                    open={openToolChromeMenu}
                    onOpenChange={setOpenToolChromeMenu}
                    variant="selectable"
                    search={false}
                    selectedId={normalizedToolChromeMode as any}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.toolRendering.timelineChrome.title'),
                        icon: <Icon name="wrench" size={29} color={theme.colors.accent.blue} />,
                    }}
                    items={chromeModeOptions.map((opt) => ({
                        id: opt.key,
                        title: opt.title,
                        subtitle: opt.subtitle,
                        icon: (
                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="wrench" size={20} color={theme.colors.text.secondary} />
                            </View>
                        ),
                    }))}
                    onSelect={(id) => {
                        setToolViewTimelineChromeMode(id as any);
                        setOpenToolChromeMenu(false);
                    }}
                />

                {normalizedToolChromeMode === 'activity_feed' ? (
                    <>
                        <Item
                            title={t('settingsSession.transcript.toolCallsGroupTitle')}
                            subtitle={t('settingsSession.transcript.toolCallsGroupSubtitle')}
                            icon={<Icon name="stack-simple" size={29} color={theme.colors.accent.indigo} />}
                            testID="settings-session-transcript-tool-calls-group"
                            rightElement={
                                <Switch
                                    value={transcriptGroupToolCalls === true}
                                    onValueChange={(v) => setTranscriptGroupToolCalls(Boolean(v) as any)}
                                />
                            }
                            showChevron={false}
                            onPress={() => setTranscriptGroupToolCalls((transcriptGroupToolCalls !== true) as any)}
                        />

                        {transcriptGroupToolCalls === true ? (
                            <>
                                {normalizedGroupingMode === 'turns' ? (
                                    <DropdownMenu
                                        open={openToolDetailMenu === 'transcriptTurnToolCallsGroupStrategy'}
                                        onOpenChange={(next) => setOpenToolDetailMenu(next ? 'transcriptTurnToolCallsGroupStrategy' : null)}
                                        variant="selectable"
                                        search={false}
                                        selectedId={normalizedStrategy as any}
                                        showCategoryTitles={false}
                                        matchTriggerWidth={true}
                                        connectToTrigger={true}
                                        rowKind="item"
                                        popoverBoundaryRef={popoverBoundaryRef}
                                        itemTrigger={{
                                            title: t('settingsSession.transcript.advanced.toolCallsStrategyTitle'),
                                            icon: <Icon name="git-branch" size={29} color={theme.colors.text.secondary} />,
                                        }}
                                        items={strategyOptions.map((opt) => ({
                                            id: opt.key,
                                            title: opt.title,
                                            subtitle: opt.subtitle,
                                            icon: (
                                                <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                                    <Icon name="git-branch" size={20} color={theme.colors.text.secondary} />
                                                </View>
                                            ),
                                        }))}
                                        onSelect={(id) => {
                                            setTranscriptTurnToolCallsGroupStrategy(id as any);
                                            setOpenToolDetailMenu(null);
                                        }}
                                    />
                                ) : null}

                                <DropdownMenu
                                    open={openToolDetailMenu === 'transcriptToolCallsCollapsedPreviewCount'}
                                    onOpenChange={(next) => setOpenToolDetailMenu(next ? 'transcriptToolCallsCollapsedPreviewCount' : null)}
                                    variant="selectable"
                                    search={false}
                                    selectedId={String(normalizedCollapsedPreviewCount)}
                                    showCategoryTitles={false}
                                    matchTriggerWidth={true}
                                    connectToTrigger={true}
                                    rowKind="item"
                                    popoverBoundaryRef={popoverBoundaryRef}
                                    itemTrigger={{
                                        title: t('settingsSession.transcript.advanced.toolCallsCollapsedPreviewCountTitle'),
                                        icon: <Icon name="eye" size={29} color={theme.colors.text.secondary} />,
                                    }}
                                    items={collapsedPreviewOptions.map((opt) => ({
                                        id: String(opt.key),
                                        title: opt.title,
                                        subtitle: opt.subtitle,
                                        icon: (
                                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                                <Icon name="eye" size={20} color={theme.colors.text.secondary} />
                                            </View>
                                        ),
                                    }))}
                                    onSelect={(id) => {
                                        const parsed = Number(id);
                                        if (!Number.isFinite(parsed)) return;
                                        setTranscriptToolCallsCollapsedPreviewCount(clampInt(parsed, { min: 0, max: 15 }) as any);
                                        setOpenToolDetailMenu(null);
                                    }}
                                />

                                <Item
                                    title={t('settingsSession.transcript.toolCallsGroupBackgroundTitle')}
                                    subtitle={t('settingsSession.transcript.toolCallsGroupBackgroundSubtitle')}
                                    icon={<Icon name="stack" size={29} color={theme.colors.text.secondary} />}
                                    testID="settings-session-transcript-tool-calls-group-background"
                                    rightElement={
                                        <Switch
                                            value={transcriptToolCallsGroupShowBackground === true}
                                            onValueChange={(v) => setTranscriptToolCallsGroupShowBackground(Boolean(v) as any)}
                                        />
                                    }
                                    showChevron={false}
                                    onPress={() => setTranscriptToolCallsGroupShowBackground((transcriptToolCallsGroupShowBackground !== true) as any)}
                                />
                            </>
                        ) : null}
                    </>
                ) : null}

                <DropdownMenu
                    open={openToolDetailMenu === 'toolViewDetailLevelDefault'}
                    onOpenChange={(next) => setOpenToolDetailMenu(next ? 'toolViewDetailLevelDefault' : null)}
                    variant="selectable"
                    search={false}
                    selectedId={normalizedToolViewDetailLevelDefaultSetting as any}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.toolRendering.defaultToolDetailLevelTitle'),
                        icon: <Icon name="list" size={29} color={theme.colors.text.secondary} />,
                        subtitle: (() => {
                            const key = TOOL_DETAIL_LEVEL_WITH_STYLE_DEFAULT_OPTIONS.find((opt) => opt.key === normalizedToolViewDetailLevelDefaultSetting)?.titleKey;
                            return key ? tToolDetail(key) : String(resolvedDetailLevelDefaultLabel);
                        })(),
                    }}
                    items={TOOL_DETAIL_LEVEL_WITH_STYLE_DEFAULT_OPTIONS.map((opt) => ({
                        id: opt.key,
                        title: tToolDetail(opt.titleKey),
                        subtitle: tToolDetail(opt.subtitleKey),
                        icon: (
                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="list" size={20} color={theme.colors.text.secondary} />
                            </View>
                        ),
                    }))}
                    onSelect={(id) => {
                        setToolViewDetailLevelDefault(id as any);
                        setOpenToolDetailMenu(null);
                    }}
                />

                <DropdownMenu
                    open={openToolDetailMenu === 'toolViewExpandedDetailLevelDefault'}
                    onOpenChange={(next) => setOpenToolDetailMenu(next ? 'toolViewExpandedDetailLevelDefault' : null)}
                    variant="selectable"
                    search={false}
                    selectedId={normalizedToolViewExpandedDetailLevelDefaultSetting as any}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.toolRendering.expandedToolDetailLevelTitle'),
                        icon: <Icon name="arrows-out" size={29} color={theme.colors.text.secondary} />,
                        subtitle: (() => {
                            const key = TOOL_EXPANDED_DETAIL_LEVEL_WITH_STYLE_DEFAULT_OPTIONS.find((opt) => opt.key === normalizedToolViewExpandedDetailLevelDefaultSetting)?.titleKey;
                            return key ? tToolDetail(key as any) : String(resolvedExpandedDetailLevelDefaultLabel);
                        })(),
                    }}
                    items={TOOL_EXPANDED_DETAIL_LEVEL_WITH_STYLE_DEFAULT_OPTIONS.map((opt) => ({
                        id: opt.key,
                        title: tToolDetail(opt.titleKey),
                        subtitle: tToolDetail(opt.subtitleKey),
                        icon: (
                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="arrows-out" size={20} color={theme.colors.text.secondary} />
                            </View>
                        ),
                    }))}
                    onSelect={(id) => {
                        setToolViewExpandedDetailLevelDefault(id as any);
                        setOpenToolDetailMenu(null);
                    }}
                />

                <DropdownMenu
                    open={openToolDetailMenu === 'toolViewTapAction'}
                    onOpenChange={(next) => setOpenToolDetailMenu(next ? 'toolViewTapAction' : null)}
                    variant="selectable"
                    search={false}
                    selectedId={normalizedToolTapAction as any}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.toolRendering.cardTapActionTitle'),
                        icon: <Icon name="hand" size={29} color={theme.colors.text.secondary} />,
                    }}
                    items={tapActionOptions.map((opt) => ({
                        id: opt.key,
                        title: opt.title,
                        subtitle: opt.subtitle,
                        icon: (
                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="hand" size={20} color={theme.colors.text.secondary} />
                            </View>
                        ),
                    }))}
                    onSelect={(id) => {
                        setToolViewTapAction(id as any);
                        setOpenToolDetailMenu(null);
                    }}
                />

                {normalizedToolChromeMode === 'activity_feed' ? (
                    <>
                        <Item
                            title={t('settingsSession.toolRendering.activityFeed.defaultExpandedTitle')}
                            subtitle={t('settingsSession.toolRendering.activityFeed.defaultExpandedSubtitle')}
                            icon={<Icon name="caret-down" size={29} color={theme.colors.text.secondary} />}
                            rightElement={
                                <Switch
                                    value={toolViewTimelineFeedDefaultExpanded === true}
                                    onValueChange={(v) => setToolViewTimelineFeedDefaultExpanded(Boolean(v) as any)}
                                />
                            }
                            showChevron={false}
                            onPress={() => setToolViewTimelineFeedDefaultExpanded((toolViewTimelineFeedDefaultExpanded !== true) as any)}
                        />
                    </>
                ) : null}

                <Item
                    title={t('settingsSession.toolRendering.showDebugByDefaultTitle')}
                    subtitle={t('settingsSession.toolRendering.showDebugByDefaultSubtitle')}
                    icon={<Icon name="code" size={29} color={theme.colors.accent.indigo} />}
                    rightElement={<Switch value={toolViewShowDebugByDefault} onValueChange={setToolViewShowDebugByDefault} />}
                    showChevron={false}
                    onPress={() => setToolViewShowDebugByDefault(!toolViewShowDebugByDefault)}
                />

                <Item
                    title={t('settingsSession.toolDetailOverrides.title')}
                    subtitle={t('settingsSession.toolDetailOverrides.entrySubtitle')}
                    icon={<Icon name="sliders-horizontal" size={29} color={theme.colors.text.secondary} />}
                    onPress={() => router.push(toolOverridesRoute)}
                />
            </ItemGroup>

            <ItemGroup title={t('settingsSession.transcript.motionTitle')} footer={t('settingsSession.transcript.motionFooter')}>
                <DropdownMenu
                    open={openMotionMenu}
                    onOpenChange={setOpenMotionMenu}
                    variant="selectable"
                    search={false}
                    selectedId={normalizedMotionPreset as any}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.transcript.motionPickerTitle'),
                        icon: <Icon name="sparkle" size={29} color={theme.colors.accent.orange} />,
                    }}
                    items={motionOptions.map((opt) => ({
                        id: opt.key,
                        title: opt.title,
                        subtitle: opt.subtitle,
                        icon: (
                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="sparkle" size={20} color={theme.colors.text.secondary} />
                            </View>
                        ),
                    }))}
                    onSelect={(id) => {
                        setTranscriptMotionPreset(id as any);
                        setOpenMotionMenu(false);
                    }}
                />

                <Item
                    title={t('settingsSession.transcript.advancedMotionTitle')}
                    subtitle={t('settingsSession.transcript.advancedMotionSubtitle')}
                    icon={<Icon name="sliders-horizontal" size={29} color={theme.colors.text.secondary} />}
                    onPress={() => router.push(advancedRoute)}
                />
            </ItemGroup>

            <ItemGroup title={t('settingsSession.transcript.scrollTitle')} footer={t('settingsSession.transcript.scrollFooter')}>
                <Item
                    title={t('settingsSession.transcript.scrollPinTitle')}
                    subtitle={t('settingsSession.transcript.scrollPinSubtitle')}
                    icon={<Icon name="arrow-down" size={29} color={theme.colors.accent.blue} />}
                    rightElement={
                        <Switch
                            value={transcriptScrollPinEnabled === true}
                            onValueChange={(v) => setTranscriptScrollPinEnabled(Boolean(v) as any)}
                        />
                    }
                    showChevron={false}
                    onPress={() => setTranscriptScrollPinEnabled((transcriptScrollPinEnabled !== true) as any)}
                />

                <Item
                    title={t('settingsSession.transcript.jumpToBottomTitle')}
                    subtitle={t('settingsSession.transcript.jumpToBottomSubtitle')}
                    icon={<Icon name="caret-down" size={29} color={theme.colors.text.secondary} />}
                    rightElement={
                        <Switch
                            value={transcriptScrollJumpToBottomEnabled === true}
                            onValueChange={(v) => setTranscriptScrollJumpToBottomEnabled(Boolean(v) as any)}
                            disabled={transcriptScrollPinEnabled !== true}
                        />
                    }
                    showChevron={false}
                    onPress={() => {
                        if (transcriptScrollPinEnabled !== true) return;
                        setTranscriptScrollJumpToBottomEnabled((transcriptScrollJumpToBottomEnabled !== true) as any);
                    }}
                />

                <Item
                    title={t('settingsSession.transcript.advancedScrollTitle')}
                    subtitle={t('settingsSession.transcript.advancedScrollSubtitle')}
                    icon={<Icon name="sliders-horizontal" size={29} color={theme.colors.text.secondary} />}
                    onPress={() => router.push(advancedRoute)}
                />
            </ItemGroup>

            {/* Code & Diffs (moved from Appearance) */}
            <ItemGroup title={t('settingsSession.transcript.codeDiffs')} footer={t('settingsSession.transcript.codeDiffsFooter')}>
                <Item
                    title={t('settingsAppearance.showLineNumbersInDiffs')}
                    subtitle={t('settingsAppearance.showLineNumbersInDiffsDescription')}
                    icon={<Icon name="list" size={29} color={theme.colors.accent.blue} />}
                    rightElement={<Switch value={showLineNumbers} onValueChange={setShowLineNumbers} />}
                    showChevron={false}
                />
                <Item
                    title={t('settingsAppearance.showLineNumbersInToolViews')}
                    subtitle={t('settingsAppearance.showLineNumbersInToolViewsDescription')}
                    icon={<Icon name="code" size={29} color={theme.colors.accent.blue} />}
                    rightElement={<Switch value={showLineNumbersInToolViews} onValueChange={setShowLineNumbersInToolViews} />}
                    showChevron={false}
                />
                <Item
                    title={t('settingsAppearance.wrapLinesInDiffs')}
                    subtitle={t('settingsAppearance.wrapLinesInDiffsDescription')}
                    icon={<Icon name="arrow-elbow-down-right" size={29} color={theme.colors.accent.blue} />}
                    rightElement={<Switch value={wrapLinesInDiffs} onValueChange={setWrapLinesInDiffs} />}
                    showChevron={false}
                />
            </ItemGroup>

            <ItemGroup>
                <Item
                    title={t('settingsSession.transcript.advancedTitle')}
                    subtitle={t('settingsSession.transcript.advancedSubtitle')}
                    icon={<Icon name="speedometer" size={29} color={theme.colors.text.secondary} />}
                    onPress={() => router.push(advancedRoute)}
                />
            </ItemGroup>
        </ItemList>
    );
});

const styles = StyleSheet.create({
    templateFieldContainer: {
        paddingHorizontal: 16,
        paddingTop: 4,
        paddingBottom: 12,
    },
    templateFieldLabel: {
        ...Typography.default('semiBold'),
        fontSize: 13,
        marginBottom: 4,
    },
    templateFieldHint: {
        ...Typography.default('regular'),
        fontSize: 12,
        marginBottom: 8,
    },
    templateTextInput: {
        ...Typography.default('regular'),
        minHeight: 96,
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        textAlignVertical: 'top',
    },
});

export default TranscriptSettingsView;

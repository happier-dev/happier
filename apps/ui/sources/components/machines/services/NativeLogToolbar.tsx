import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { FindBar } from '@/components/ui/find/FindBar';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';
import { Icon } from '@/components/ui/icons/Icon';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { useNativeLogViewer } from './useMachineServiceLogViewer';

type NativeLogModel = ReturnType<typeof useNativeLogViewer>;
type ToolbarPart = 'find' | 'findbar' | 'unseen' | 'follow' | 'copy' | 'save'
  | 'context' | 'context-lines' | 'context-clear';
const DEFAULT_CONTEXT_LINES = '1';

/**
 * The one toolbar over a native log (a Machine service's log, a deploy step's log): Find, which opens in its own
 * place, an optional filter, then Follow, Copy and Save. Each log owns its reads; this draws only the controls.
 */
export function NativeLogToolbar(
  props: Readonly<{
    viewer: NativeLogModel['viewer'] | null;
    context?: NativeLogModel['context'];
    /** Whether Find is open here: the log decides (a hidden log keeps it closed). */
    findOpen: boolean;
    /** Each control's test id. */
    partTestID: (part: ToolbarPart) => string;
    testID?: string;
    /** Notes whether the Find field has focus, so the log's shortcuts stand aside while typing. */
    inputFocused: React.MutableRefObject<boolean>;
    /** A filter beside Find (all steps / failed only); hidden while Find is open. */
    filter?: React.ReactNode;
    /** Absent where the log cannot follow new lines. */
    follow?: Readonly<{ on: boolean; toggle: () => void }> | null;
    /** The viewer model's unseen-line count while the reader is above the tail, and its Jump to latest. */
    navigation?: Readonly<{ newLineCount: number; jumpToLatest: () => void }> | null;
    onCopy: () => void;
    copyDisabled?: boolean;
    onSave: () => void;
    saveDisabled?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const { viewer, partTestID } = props;
  const { findOpen } = props;
  const findStatus = viewer?.findSnapshot.status;
  const findLabel =
    viewer?.findSnapshot.query && findStatus?.kind === 'results'
      ? `${viewer.findSnapshot.query} · ${findStatus.total}`
      : t('machineServices.logs.findInLog');
  return (
    <View testID={props.testID}>
      <View style={styles.toolbar}>
        {findOpen && viewer ? (
          <View style={styles.find}>
            <FindBar
              query={viewer.find.query}
              options={viewer.find.options}
              status={viewer.find.status}
              capabilities={viewer.find.capabilities}
              surfaceLabel={t('machineServices.logs.findInLog')}
              presentation="inline"
              autoFocus
              onInputFocus={() => {
                props.inputFocused.current = true;
              }}
              onInputBlur={() => {
                props.inputFocused.current = false;
              }}
              onQueryChange={viewer.find.setQuery}
              onOptionsChange={viewer.find.setOptions}
              onStep={viewer.find.step}
              onStop={viewer.find.stop}
              onClose={viewer.find.close}
              testID={partTestID('findbar')}
            />
          </View>
        ) : (
          <ToolbarButton
            testID={partTestID('find')}
            label={findLabel}
            icon={
              <Icon
                name="magnifying-glass"
                size={14}
                color={theme.colors.text.secondary}
              />
            }
            disabled={!viewer?.available}
            onPress={() => viewer?.find.open()}
          />
        )}
        {findOpen ? null : props.filter}
        {findOpen ? null : <View style={styles.spacer} />}
        {props.navigation && props.navigation.newLineCount > 0 ? (
          <ToolbarButton
            testID={partTestID('unseen')}
            label={t('machineServices.logs.newLines', { count: props.navigation.newLineCount })}
            icon={<Icon name="arrow-down" size={14} color={theme.colors.text.secondary} />}
            onPress={props.navigation.jumpToLatest}
          />
        ) : null}
        {props.follow ? (
          <ToolbarButton
            testID={partTestID('follow')}
            label={
              props.follow.on
                ? t('machineServices.logs.following')
                : t('machineServices.logs.follow')
            }
            accessibilityLabel={
              props.follow.on
                ? t('machineServices.logs.stopFollowing')
                : t('machineServices.logs.follow')
            }
            active={props.follow.on}
            onPress={props.follow.toggle}
          />
        ) : null}
        <View style={styles.fileActions}>
          <IconButton
            testID={partTestID('copy')}
            variant="plain"
            size={30}
            iconSize={16}
            iconName="copy"
            accessibilityLabel={t('machineServices.logs.copyLog')}
            disabled={props.copyDisabled}
            onPress={props.onCopy}
          />
          <IconButton
            testID={partTestID('save')}
            variant="plain"
            size={30}
            iconSize={16}
            iconName="download"
            accessibilityLabel={t('machineServices.logs.saveLog')}
            disabled={props.saveDisabled}
            onPress={props.onSave}
          />
        </View>
      </View>
      {props.context ? (
        <NativeLogContextControls context={props.context} partTestID={partTestID} inputFocused={props.inputFocused} />
      ) : null}
    </View>
  );
}

function NativeLogContextControls({ context, partTestID, inputFocused }: Readonly<{
  context: NonNullable<NativeLogModel['context']>;
  partTestID: (part: ToolbarPart) => string;
  inputFocused: React.MutableRefObject<boolean>;
}>) {
  const [draft, setDraft] = React.useState(DEFAULT_CONTEXT_LINES);
  const focused = React.useRef(false);
  React.useLayoutEffect(() => () => {
    if (focused.current) inputFocused.current = false;
  }, [inputFocused]);
  const { apply, clear } = context;
  const lines = Number(draft);
  const valid = /^\d+$/.test(draft) && Number.isSafeInteger(lines);
  const submit = () => {
    if (valid) apply?.({ before: lines, after: lines });
  };
  const label = t('machineServices.logs.contextLines');
  return (
    <View style={styles.contextRow}>
      {apply ? (
        <>
          <View style={styles.contextField}>
            <Text variant="meta" style={styles.contextLabel}>{label}</Text>
            <TextInput
              testID={partTestID('context-lines')}
              accessibilityLabel={label}
              variant="meta"
              style={styles.contextInput}
              inputMode="numeric"
              selectTextOnFocus
              returnKeyType="done"
              value={draft}
              onChangeText={setDraft}
              onSubmitEditing={submit}
              onFocus={() => { focused.current = inputFocused.current = true; }}
              onBlur={() => { focused.current = inputFocused.current = false; }}
            />
          </View>
          <ToolbarButton testID={partTestID('context')}
            label={t(clear ? 'common.apply' : 'machineServices.logs.showContext')}
            disabled={!valid} onPress={submit} />
        </>
      ) : null}
      {clear ? (
        <ToolbarButton testID={partTestID('context-clear')} label={t('machineServices.logs.showFullLog')}
          onPress={() => {
            clear();
            setDraft(DEFAULT_CONTEXT_LINES);
          }} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
  fileActions: { flexDirection: 'row', gap: theme.space.s8, marginStart: 'auto' },
  contextRow: {
    marginTop: theme.space.s8, flexDirection: 'row', flexWrap: 'wrap',
    alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s8,
  },
  contextField: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  contextLabel: { color: theme.colors.text.secondary },
  contextInput: {
    width: theme.space.s48, minHeight: FIELD_BOX_METRICS.minHeightPx,
    borderRadius: FIELD_BOX_METRICS.radiusPx, borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.strong, backgroundColor: theme.colors.input.background,
    color: theme.colors.text.primary, textAlign: 'center', paddingHorizontal: theme.space.s4,
  },
  spacer: { flex: 1 },
  // The open field takes the toolbar's free span; the shared bar measures that span, sits at its end beside
  // Follow, and draws its compact capsule on a phone instead of clipping.
  find: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
}));

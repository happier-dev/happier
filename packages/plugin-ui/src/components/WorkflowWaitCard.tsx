import type { ReactElement, ReactNode } from 'react';
import { View } from 'react-native';
import type { PluginUiThemeV1 } from '@happier-dev/plugin-sdk/ui';
import type { PluginUiOpenResourceIntentV1 } from '@happier-dev/protocol/plugins/contributions/ui/resourceLinks';
import { WorkflowAuthoredInputV1Schema, type WorkflowInvocationDetailV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowWaitMetadataV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { HappierUiThemeProvider, useOptionalHappierUiTheme } from '../environment/context.js';
import { HAPPIER_SPACE_STEPS as space } from '../environment/spacing.js';
import { HappierRadioChoiceList } from '../presentation/form/RadioChoiceList.js';
import { OfferedChoiceFeedbackInput } from '../presentation/interaction/OfferedChoices.js';
import { HappierPressable } from '../presentation/interaction/Pressable.js';
import { HappierText } from '../presentation/text/Text.js';
import { useButtonFace } from './Button.js';

export type WorkflowWaitPresentation = Readonly<{
  invocationId: string;
  contentRevision: string;
  title: string;
  waitKind?: string;
  choices: NonNullable<WorkflowWaitMetadataV1['choices']>;
  links: NonNullable<WorkflowWaitMetadataV1['links']>;
  settlement?: Readonly<{
    kind: 'answered' | 'withdrawn';
    choiceLabel?: string;
    note?: string;
    finishedAt?: string;
    accountId?: string;
  }>;
}>;

/** Projects the exact opened invocation. Presence of an index row grants no authority to read or answer it. */
export function projectWorkflowWaitV1({ index, progress }: Readonly<{
  index: Pick<WorkflowInvocationDetailV1['index'], 'id' | 'contentRevision' | 'lifecycle'>;
  progress: WorkflowInvocationDetailV1['progress'];
}>): WorkflowWaitPresentation | null {
  if (progress.blockKind !== 'wait') return null;
  const authored = WorkflowAuthoredInputV1Schema.safeParse(progress.input);
  const choices = progress.wait?.choices ?? [];
  const decision = index.lifecycle === 'completed' ? progress.review?.decision : undefined;
  const source = progress.review?.resultSource;
  const choice = decision?.kind === 'use_result' ? choices.find(({ id }) => id === progress.result) : undefined;
  return {
    invocationId: index.id,
    contentRevision: index.contentRevision,
    title: authored.success && authored.data.document.text.trim() ? authored.data.document.text.trim() : progress.invocationPath.blockId,
    waitKind: progress.wait?.waitKind,
    choices,
    links: progress.wait?.links ?? [],
    ...((decision?.kind === 'use_result' || decision?.kind === 'withdraw') && { settlement: {
      kind: decision.kind === 'withdraw' ? 'withdrawn' : 'answered',
      choiceLabel: choice?.label,
      note: decision.kind === 'use_result' ? decision.note : undefined,
      finishedAt: progress.timing?.finishedAt,
      accountId: source?.kind === 'human' ? source.accountId : undefined,
    } }),
  };
}

export type WorkflowWaitSummaryProps = Readonly<{
  wait: WorkflowWaitPresentation;
  actionLabel: string;
  onOpen: () => void;
  theme?: PluginUiThemeV1;
}>;

/**
 * Compact navigation to the same invocation used by the full card. It is part of its Run's row: the host draws it
 * under the row's title (a list row's bottom content, past its state mark), so it owns no row inset or divider.
 */
export function WorkflowWaitSummary({ wait, actionLabel, onOpen, theme }: WorkflowWaitSummaryProps): ReactElement {
  const inherited = useOptionalHappierUiTheme();
  const resolvedTheme = theme ?? inherited;
  const colors = resolvedTheme?.colors;
  const summary = <HappierPressable onPress={onOpen} accessibilityLabel={`${actionLabel}. ${wait.title}`}
    style={({ focused }) => ({
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s12,
      paddingVertical: space.s4,
      borderRadius: space.s6,
      ...(focused && colors?.focus ? { outlineWidth: 2, outlineColor: colors.focus, outlineOffset: 2 } : null),
    })}>
    <View style={{ flex: 1, minWidth: 0, gap: space.s2 }}>
      {wait.waitKind ? <HappierText variant={resolvedTheme ? 'meta' : undefined} style={{ color: colors?.secondaryText }}>{wait.waitKind}</HappierText> : null}
      <HappierText variant={resolvedTheme ? 'body' : undefined} numberOfLines={2} style={{ color: colors?.text }}>{wait.title}</HappierText>
    </View>
    <HappierText variant={resolvedTheme ? 'meta' : undefined} emphasis={resolvedTheme ? 'medium' : undefined} style={{ color: colors?.accent }}>{actionLabel}</HappierText>
  </HappierPressable>;
  return resolvedTheme ? <HappierUiThemeProvider theme={resolvedTheme}>{summary}</HappierUiThemeProvider> : summary;
}

export type WorkflowWaitCardProps = Readonly<{
  wait: WorkflowWaitPresentation;
  theme: PluginUiThemeV1;
  disabled?: boolean;
  selectedId?: string;
  note: string;
  noteLabel: string;
  onSelect?: (choiceId: string) => void;
  /** The host's own drawing of the choices, also of the one that was given: it can load the pictures they carry. */
  choiceList?: ReactNode;
  onNoteChange: (note: string) => void;
  onOpenResource?: (intent: PluginUiOpenResourceIntentV1) => unknown;
  settlementLabel?: string;
  testIDPrefix: string;
}>;

/**
 * A resource to check before answering (the preview, the pull request, its checks): a small bordered button in the
 * shared Button face, so the links read as things to open rather than as sentence text.
 */
function WorkflowWaitLink(props: Readonly<{ label: string; testID: string; disabled: boolean; onPress: () => unknown }>): ReactElement {
  const face = useButtonFace('secondary', 'small', props.disabled);
  return <HappierPressable testID={props.testID} accessibilityRole="link" accessibilityLabel={props.label}
    disabled={props.disabled} onPress={props.onPress} style={face.style}>
    {(state) => face.renderContent(state, { children: props.label, singleLine: true })}
  </HappierPressable>;
}

/** The host owns the revision-pinned draft, authorization, settlement and resource opening. */
export function WorkflowWaitCard(props: WorkflowWaitCardProps): ReactElement {
  const { wait, theme, testIDPrefix: prefix } = props;
  const selected = wait.choices.find(({ id }) => id === props.selectedId);
  return <HappierUiThemeProvider theme={theme}><View style={{ gap: space.s10 }}>
    {wait.waitKind ? <HappierText variant="meta" style={{ color: theme.colors.secondaryText }}>{wait.waitKind}</HappierText> : null}
    {wait.links.length > 0 ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s8 }}>
      {wait.links.map((link, index) => <WorkflowWaitLink key={index} testID={`${prefix}-link-${index}`} label={link.label}
        disabled={!props.onOpenResource} onPress={() => props.onOpenResource?.(link.intent)} />)}
    </View> : null}
    {/* The answers are one radio group (the shared mark, one tab stop, arrows move and choose), each choice's
        meaning beneath its name; the host's decision button settles the chosen one. */}
    {props.choiceList ? props.choiceList : !wait.settlement && wait.choices.length > 0 ? <HappierRadioChoiceList theme={theme} accessibilityLabel={wait.title}
      value={props.selectedId ?? null} disabled={props.disabled || !props.onSelect}
      onChange={(choiceId) => props.onSelect?.(choiceId)}
      options={wait.choices.map((choice) => ({ id: choice.id, title: choice.label, testID: `${prefix}-choice-${choice.id}`,
        ...(choice.description ? { description: choice.description } : {}) }))} /> : null}
    {props.onSelect && selected?.requireNote ? <>
      <HappierText variant="meta" style={{ color: theme.colors.text }}>{props.noteLabel}</HappierText>
      <OfferedChoiceFeedbackInput theme={theme} testID={`${prefix}-note`} value={props.note} placeholder=""
        accessibilityLabel={props.noteLabel} editable={!props.disabled} onChangeText={props.onNoteChange} />
    </> : null}
    {wait.settlement ? <View style={{ gap: space.s4 }}>
      {wait.settlement.choiceLabel && !props.choiceList ? <HappierText variant="body" emphasis="semiBold" style={{ color: theme.colors.text }}>{wait.settlement.choiceLabel}</HappierText> : null}
      {wait.settlement.note ? <HappierText variant="body" selectable style={{ color: theme.colors.text }}>{wait.settlement.note}</HappierText> : null}
      {props.settlementLabel ? <HappierText variant="meta" style={{ color: theme.colors.secondaryText }}>{props.settlementLabel}</HappierText> : null}
    </View> : null}
  </View></HappierUiThemeProvider>;
}

import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  HappierPressable,
  HappierRadioChoiceList,
  type HappierRadioChoiceOption,
} from '@happier-dev/plugin-ui/presentation';
import type { SessionRollbackTarget } from '@happier-dev/protocol/sessions/rollback';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type {
  RewindScopeChoice,
  RewindScopeSelection,
} from '@/sync/domains/sessionRollback/rewindScopeChoices';
import { t } from '@/text';
import type { TranscriptRewindOutcome } from './transcriptRollbackActionRunner';

type ChoiceId = RewindScopeChoice['id'];
type Unsettled = Extract<
  TranscriptRewindOutcome,
  { kind: 'refused' | 'failed' | 'partial' }
>;

export type TranscriptRewindSheetProps = Readonly<{
  choices: readonly RewindScopeChoice[];
  targetKind: SessionRollbackTarget['type'];
  run: (selection: RewindScopeSelection) => Promise<TranscriptRewindOutcome>;
  /** Ends the sheet: after a rewind settles, or when the person leaves it. */
  onFinish: () => void;
}> &
  Partial<CustomModalInjectedProps>;

function choiceCopy(
  choice: RewindScopeChoice,
): Readonly<{ title: string; description: string }> {
  const { selection } = choice;
  if (selection.kind === 'native') {
    return {
      title: t(`session.rollback.rewind.choices.${selection.mode}.title`),
      description: t(
        `session.rollback.rewind.choices.${selection.mode}.description`,
      ),
    };
  }
  return {
    title: t(`session.rollback.checkpointCode.choices.${selection.mode}.title`),
    description: choice.enabled
      ? t(
          `session.rollback.checkpointCode.choices.${selection.mode}.description`,
        )
      : t('session.rollback.checkpointCode.conversationUnavailable'),
  };
}

/** What a settled rewind that did not fully succeed says, in the sheet, with the owner's own reason. */
function readUnsettledPresentation(
  outcome: Unsettled,
): Readonly<{ title: string; reason: string; code: string | null }> {
  if (outcome.kind === 'partial') {
    return {
      title: t('session.rollback.rewind.partialTitle'),
      reason: 'failure' in outcome
        ? presentActionExecutionFailure(outcome.failure).reason
        : outcome.message ?? t('session.rollback.rewind.partialFallback'),
      code: 'failure' in outcome ? outcome.failure.errorCode : null,
    };
  }
  if (outcome.kind === 'refused')
    return {
      title: t('session.rollback.rewind.refusedTitle'),
      reason: outcome.message,
      code: null,
    };
  return {
    title: t('session.rollback.rewind.refusedTitle'),
    reason: presentActionExecutionFailure(outcome.failure).reason,
    code: outcome.failure.errorCode,
  };
}

/**
 * The transcript's one rewind sheet: what goes back (the conversation, the files, or both, as the Session's runtime
 * offers them; or Happier's Git checkpoint), a confirmation when only files go back, and the run with its outcome.
 */
export function TranscriptRewindSheet(props: TranscriptRewindSheetProps) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const single = props.choices.length === 1;
  const [selectedId, setSelectedId] = React.useState<ChoiceId | null>(
    props.choices.find((choice) => choice.primary && choice.enabled)?.id ??
      null,
  );
  const [showAdvanced, setShowAdvanced] = React.useState(false);
  const [confirmed, setConfirmed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [unsettled, setUnsettled] = React.useState<Unsettled | null>(null);

  const visibleChoices = props.choices.filter(
    (choice) => choice.primary || showAdvanced,
  );
  const selected =
    visibleChoices.find(
      (choice) => choice.id === selectedId && choice.enabled,
    ) ?? null;
  const needsConfirmation = selected?.requiresAdvancedConfirmation === true;
  const hasHiddenAdvanced =
    !showAdvanced && props.choices.some((choice) => !choice.primary);
  const partial = unsettled?.kind === 'partial';
  const primaryDisabled =
    !partial && (!selected || (needsConfirmation && !confirmed));

  const { onFinish, run } = props;
  const press = useEventCallback(async () => {
    if (partial) return onFinish();
    if (!selected || busy || (needsConfirmation && !confirmed)) return;
    setBusy(true);
    setUnsettled(null);
    const outcome = await run(selected.selection);
    setBusy(false);
    if (outcome.kind === 'done' || outcome.kind === 'approval') onFinish();
    else setUnsettled(outcome);
  });
  const onPrimary = useEventCallback(() => {
    void press();
  });

  const filesOnly =
    single &&
    props.choices[0]?.selection.kind === 'native' &&
    props.choices[0].selection.mode === 'workspace_only';
  const latest = props.targetKind === 'latest_turn';
  const title = filesOnly
    ? t('session.rollback.rewind.filesOnlyTitle')
    : t('session.rollback.rewind.chooseTitle');
  const subtitle = filesOnly
    ? t(
        latest
          ? 'session.rollback.rewind.filesOnlySubtitleLatestTurn'
          : 'session.rollback.rewind.filesOnlySubtitleBeforeMessage',
      )
    : t(
        latest
          ? 'session.rollback.rewind.subtitleLatestTurn'
          : 'session.rollback.rewind.subtitleBeforeMessage',
      );
  const primaryTitle = partial
    ? t('common.done')
    : filesOnly
      ? t('session.rollback.rewind.filesOnlyPrimary')
      : t('session.rollback.rewind.primary');

  const footer = React.useMemo(
    () => (
      <ModalCardFooterActions
        cancel={
          partial
            ? undefined
            : {
                onPress: onFinish,
                testID: 'rewind-scope-cancel',
                disabled: busy,
              }
        }
      >
        <RoundButton
          testID="rewind-scope-confirm"
          title={primaryTitle}
          loading={busy}
          disabled={primaryDisabled}
          onPress={onPrimary}
        />
      </ModalCardFooterActions>
    ),
    [busy, onFinish, onPrimary, partial, primaryDisabled, primaryTitle],
  );
  const chrome = React.useMemo(
    () => ({
      kind: 'card' as const,
      header: 'question' as const,
      title,
      subtitle,
      phonePresentation: 'sheet' as const,
      bodyScroll: 'auto' as const,
      dimensions: { size: 'md' as const },
      testID: 'transcript-rewind-sheet',
      footer,
    }),
    [footer, subtitle, title],
  );
  useModalCardChrome(props.setChrome, chrome);

  const options = visibleChoices.map(
    (choice): HappierRadioChoiceOption<ChoiceId> => {
      const copy = choiceCopy(choice);
      return {
        id: choice.id,
        title: copy.title,
        description: copy.description,
        disabled: !choice.enabled || busy || partial,
        testID: `rewind-scope-choice:${choice.id}`,
        ...(choice.requiresAdvancedConfirmation && choice.id === selected?.id
          ? {
              detail: (
                <HappierPressable
                  testID="rewind-scope-code-only-confirmation"
                  accessibilityRole="checkbox"
                  checked={confirmed}
                  onPress={() => setConfirmed((value) => !value)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: theme.space.s8,
                    paddingTop: theme.space.s8,
                  }}
                >
                  <Icon
                    name={confirmed ? 'check-square' : 'square'}
                    size={16}
                    color={theme.colors.text.primary}
                  />
                  <Text
                    variant="meta"
                    style={{
                      color: theme.colors.text.secondary,
                      flexShrink: 1,
                    }}
                  >
                    {t('session.rollback.checkpointCode.codeOnlyConfirmation')}
                  </Text>
                </HappierPressable>
              ),
            }
          : {}),
      };
    },
  );
  const presentation = unsettled ? readUnsettledPresentation(unsettled) : null;

  return (
    <CorePluginUiPresentationScope>
      <View
        testID="transcript-rewind-sheet-body"
        style={{ paddingHorizontal: gutter, gap: theme.space.s16 }}
      >
        {single ? null : (
          <HappierRadioChoiceList<ChoiceId>
            presentation="rows"
            theme={pluginTheme}
            accessibilityLabel={title}
            value={selected?.id ?? null}
            onChange={(id) => {
              setSelectedId(id);
              setConfirmed(false);
            }}
            options={options}
          />
        )}
        {hasHiddenAdvanced ? (
          <View style={{ alignSelf: 'flex-start' }}>
            <TextLinkButton
              testID="rewind-scope-show-advanced"
              size="body"
              label={t('session.rollback.checkpointCode.showAdvanced')}
              onPress={() => setShowAdvanced(true)}
            />
          </View>
        ) : null}
        {presentation ? (
          <SurfaceStateCard
            testID="rewind-scope-outcome"
            accessibilitySemantics="alert"
            size="line"
            kind={partial ? 'warning' : 'error'}
            title={presentation.title}
            reason={presentation.reason}
            {...(presentation.code
              ? { diagnosticCode: presentation.code }
              : {})}
          />
        ) : null}
        {/* Without card chrome (an embedding host), the footer ends the body. */}
        {props.setChrome ? null : footer}
      </View>
    </CorePluginUiPresentationScope>
  );
}

/** Opens the rewind sheet; settles when it closes, after a rewind or when the person leaves it. */
export function showTranscriptRewindSheet(
  params: Readonly<{
    choices: readonly RewindScopeChoice[];
    targetKind: SessionRollbackTarget['type'];
    run: (selection: RewindScopeSelection) => Promise<TranscriptRewindOutcome>;
  }>,
): Promise<void> {
  return new Promise((resolve) => {
    let finished = false;
    let modalId = '';
    const finish = () => {
      if (finished) return;
      finished = true;
      if (modalId) Modal.hide(modalId);
      resolve();
    };
    modalId = Modal.show({
      component: TranscriptRewindSheet,
      chrome: {
        kind: 'card',
        header: 'question',
        phonePresentation: 'sheet',
        bodyScroll: 'auto',
        dimensions: { size: 'md' },
        testID: 'transcript-rewind-sheet',
      },
      props: { ...params, onFinish: finish },
      onRequestClose: finish,
    });
  });
}

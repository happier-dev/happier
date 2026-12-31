import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  HappierRadioChoiceList,
  type HappierRadioChoiceOption,
} from '@happier-dev/plugin-ui/presentation';
import type { SessionRollbackTarget } from '@happier-dev/protocol/sessions/rollback';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DisclosedCodeText } from '@/components/ui/lists/DisclosureCaret';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import {
  rewindSelectionRestoresConversation,
  type RewindScopeChoice,
  type RewindScopeSelection,
} from '@/sync/domains/sessionRollback/rewindScopeChoices';
import { t } from '@/text';
import {
  presentUnsettledTranscriptRewind,
  type TranscriptRewindOutcome,
} from './transcriptRewindOutcome';

type ChoiceId = RewindScopeChoice['id'];
type SheetOutcome = Exclude<TranscriptRewindOutcome, { kind: 'approval' }>;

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

/** How many files the question about other changes shows before "38 more" opens the rest. */
const SHOWN_OTHER_CHANGES = 5;

/** The files of the question about other changes, in the frame of the choices it takes the place of. */
function OtherChangedFiles(props: Readonly<{ paths: readonly string[] }>) {
  const { theme } = useUnistyles();
  const [showAll, setShowAll] = React.useState(false);
  // One file past the limit shows its name instead of "1 more".
  const hidden = !showAll && props.paths.length > SHOWN_OTHER_CHANGES + 1
    ? props.paths.length - SHOWN_OTHER_CHANGES : 0;
  const shown = hidden ? props.paths.slice(0, SHOWN_OTHER_CHANGES) : props.paths;
  return (
    <View
      testID="rewind-scope-other-changes"
      style={{
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s12,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: theme.borderRadius.md,
      }}
    >
      <DisclosedCodeText>{shown.join('\n')}</DisclosedCodeText>
      {hidden ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <TextLinkButton
            testID="rewind-scope-other-changes-more"
            size="meta"
            label={t('taskDeletion.andMore', { count: hidden })}
            onPress={() => setShowAll(true)}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The transcript's one rewind sheet: what goes back (the conversation, the files, or both, as the Session's runtime
 * offers them; or Happier's Git checkpoint), and the run with its outcome.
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
  const [busy, setBusy] = React.useState(false);
  const [outcome, setOutcome] = React.useState<SheetOutcome | null>(null);

  const visibleChoices = props.choices.filter(
    (choice) => choice.primary || showAdvanced,
  );
  const selected =
    visibleChoices.find(
      (choice) => choice.id === selectedId && choice.enabled,
    ) ?? null;
  const hasHiddenAdvanced =
    !showAdvanced && props.choices.some((choice) => !choice.primary);
  const unsettled = outcome?.kind === 'done' ? null : outcome;
  const partial = unsettled?.kind === 'partial';
  const otherChanges = unsettled?.kind === 'otherChangesInTurn' ? unsettled : null;
  const backupCheckpointRef = outcome && 'backupCheckpointRef' in outcome
    ? outcome.backupCheckpointRef : undefined;
  const finished = partial || !!backupCheckpointRef;
  const primaryDisabled = !finished && !selected;

  const { onFinish, run } = props;
  const press = useEventCallback(async () => {
    if (finished) return onFinish();
    if (!selected || busy) return;
    setBusy(true);
    // The question stays in view while its own answer runs.
    if (!otherChanges) setOutcome(null);
    const result = await (otherChanges ? otherChanges.confirm() : run(selected.selection));
    setBusy(false);
    if (result.kind === 'approval' || (result.kind === 'done' && !result.backupCheckpointRef)) onFinish();
    else setOutcome(result);
  });
  const onPrimary = useEventCallback(() => {
    void press();
  });

  const filesOnly =
    single &&
    props.choices[0]?.selection.kind === 'native' &&
    props.choices[0].selection.mode === 'workspace_only';
  const latest = props.targetKind === 'latest_turn';
  const title = otherChanges
    ? t('session.rollback.rewind.otherChangesTitle')
    : filesOnly
    ? t('session.rollback.rewind.filesOnlyTitle')
    : t('session.rollback.rewind.chooseTitle');
  const subtitle = otherChanges
    ? t(
        rewindSelectionRestoresConversation(selected?.selection)
          ? 'session.rollback.rewind.otherChangesSubtitleConversationBack'
          : 'session.rollback.rewind.otherChangesSubtitle',
      )
    : filesOnly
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
  const primaryTitle = finished
    ? t('common.done')
    : otherChanges
    ? t('session.rollback.rewind.otherChangesPrimary')
    : filesOnly
      ? t('session.rollback.rewind.filesOnlyPrimary')
      : t('session.rollback.rewind.primary');

  const footer = React.useMemo(
    () => (
      <ModalCardFooterActions
        cancel={
          finished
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
    [busy, onFinish, onPrimary, finished, primaryDisabled, primaryTitle],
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
        disabled: !choice.enabled || busy || finished,
        testID: `rewind-scope-choice:${choice.id}`,
      };
    },
  );
  const notices = unsettled ? presentUnsettledTranscriptRewind(unsettled) : [];

  return (
    <CorePluginUiPresentationScope>
      <View
        testID="transcript-rewind-sheet-body"
        style={{ paddingHorizontal: gutter, gap: theme.space.s16 }}
      >
        {otherChanges ? (
          <OtherChangedFiles paths={otherChanges.skippedPaths} />
        ) : single ? null : (
          <HappierRadioChoiceList<ChoiceId>
            presentation="rows"
            theme={pluginTheme}
            accessibilityLabel={title}
            value={selected?.id ?? null}
            onChange={setSelectedId}
            options={options}
          />
        )}
        {hasHiddenAdvanced && !finished && !otherChanges ? (
          <View style={{ alignSelf: 'flex-start' }}>
            <TextLinkButton
              testID="rewind-scope-show-advanced"
              size="body"
              label={t('session.rollback.checkpointCode.showAdvanced')}
              onPress={() => setShowAdvanced(true)}
            />
          </View>
        ) : null}
        {notices.map((notice) => (
          <SurfaceStateCard
            key={notice.id}
            testID={
              notice.id === 'range'
                ? 'rewind-scope-range-outcome'
                : 'rewind-scope-outcome'
            }
            accessibilitySemantics="alert"
            size="line"
            kind={partial || otherChanges ? 'warning' : 'error'}
            title={notice.title}
            reason={notice.reason}
            {...(notice.code ? { diagnosticCode: notice.code } : {})}
          />
        ))}
        {backupCheckpointRef ? (
          <SurfaceStateCard
            testID="rewind-scope-backup-outcome"
            accessibilitySemantics="status"
            size="line"
            kind="warning"
            title={t('session.rollback.rewind.backupKept')}
            diagnosticCode={backupCheckpointRef}
            diagnosticDetail={`git show ${backupCheckpointRef}:path/to/file`}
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
    let pending: Promise<TranscriptRewindOutcome> | undefined;
    const track = async (start: () => Promise<TranscriptRewindOutcome>): Promise<TranscriptRewindOutcome> => {
      pending = start();
      try {
        const outcome = await pending;
        return outcome.kind === 'otherChangesInTurn'
          ? { ...outcome, confirm: () => track(outcome.confirm) }
          : outcome;
      } finally {
        pending = undefined;
      }
    };
    const run = (selection: RewindScopeSelection) => track(() => params.run(selection));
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
      props: { ...params, run, onFinish: finish },
      onDismissRequest: () => !pending,
      onRequestClose: finish,
    });
  });
}

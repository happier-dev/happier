import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import {
  StepProgressList,
  type StepProgressItem,
} from '@/components/ui/feedback/StepProgressList';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { TranscriptExportFormat } from '@/sync/api/session/serializeTranscript';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getSessionStorageKind } from '@/sync/domains/session/sessionStorageKind';
import { useSessionSelector } from '@/sync/store/hooks';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { Message } from '@happier-dev/session-core/messages';

type ScopeKind = 'selection' | 'session' | 'sessions' | 'everything';

export type ExportSheetProps = CustomModalInjectedProps &
  Readonly<{
    /** Offers "This session" (and, with `selectedMessages`, the selection). */
    sessionId?: string | null;
    serverId?: string | null;
    expectedAccountId?: string;
    /** The transcript messages picked in the session, as loaded on screen; offers "Selected". */
    selectedMessages?: readonly Message[] | null;
    /** A batch the opener names (the sessions leaving Happier Cloud); the sheet exports exactly these. */
    sessionIds?: readonly string[] | null;
    initialScope: ScopeKind;
    /** Sessions on the cloud, when the opener already knows it; turns "everything" progress into a bar. */
    totalSessions?: number | null;
  }>;

/** What `session.export` returns (its spec's output). */
type ExportResult = Readonly<{
  saved: boolean;
  fileName?: string;
  byteCount?: number;
  failedSessionIds?: readonly string[];
  skippedExternalCount?: number;
}>;

type Running = Readonly<{
  kind: 'running';
  phase: 'reading' | 'saving';
  done: number;
  total: number | null;
}>;
type Phase =
  | Readonly<{ kind: 'choose' }>
  | Running
  | Readonly<{ kind: 'done'; result: ExportResult; exported: number }>
  | Readonly<{ kind: 'error'; message: string; retrySessionIds?: readonly string[] }>;

const CHOOSE: Phase = { kind: 'choose' };
const EMPTY_IDS: readonly string[] = Object.freeze([]);

/** Both write one zip with a file per session. */
const isArchive = (scope: ScopeKind) => scope === 'sessions' || scope === 'everything';

function scopeTitle(kind: ScopeKind, sessionCount: number): string {
  if (kind === 'sessions') return t('transcriptExport.sessions', { count: sessionCount });
  if (kind === 'selection') return t('transcriptExport.selection');
  if (kind === 'session') return t('transcriptExport.session');
  return t('transcriptExport.everything');
}

/**
 * The running export as the job's own two phases: reading (and decrypting) the transcripts, then
 * handing the file to the platform. Counts and the bar come only from what the Action reports.
 */
function exportSteps(
  scope: ScopeKind,
  run: Running,
): readonly StepProgressItem[] {
  const archive = isArchive(scope);
  const determinate =
    archive && run.total !== null && run.total > 0 && run.done <= run.total;
  const reading = run.phase === 'reading';
  return [
    {
      id: 'read',
      testID: 'export-step-read',
      label: archive
        ? t('transcriptExport.stepReadEverything')
        : t('transcriptExport.stepReadSession'),
      state: reading ? 'current' : 'done',
      detail:
        archive && reading
          ? determinate
            ? t('transcriptExport.progressOf', {
                done: run.done,
                total: run.total!,
              })
            : t('transcriptExport.progressCount', { count: run.done })
          : null,
      progress:
        determinate && reading
          ? {
              fraction: run.done / run.total!,
              testID: 'export-sheet-progress-bar',
            }
          : null,
    },
    {
      id: 'save',
      testID: 'export-step-save',
      label: archive
        ? t('transcriptExport.stepSaveArchive')
        : t('transcriptExport.stepSaveFile'),
      state: reading ? 'pending' : 'current',
    },
  ];
}

/**
 * The one export surface (plans program, lab round 3 "Export"): this session, the selected messages,
 * a named batch of sessions, or everything, as Markdown or JSON, with or without subagent transcripts. It runs the `session.export`
 * Action, the same owner an agent reaches, so a file is read, named and saved one way. Everything shows
 * live progress and ends with a retry of only the sessions that could not be read. Closing the sheet
 * cancels a run in flight.
 */
export function ExportSheet(props: ExportSheetProps) {
  const { theme } = useUnistyles();
  const selectedMessages = props.selectedMessages ?? null;
  const sessionIds = props.sessionIds ?? null;
  // The Home has no transcript of an External Session; what is loaded on screen can still be exported.
  const hosted = useSessionSelector(props.sessionId ?? '', props.serverId, getSessionStorageKind) === 'persisted';
  const scopes = React.useMemo<readonly ScopeKind[]>(() => {
    if (sessionIds) return ['sessions'];
    const available: ScopeKind[] = [];
    if (props.sessionId && selectedMessages && selectedMessages.length > 0)
      available.push('selection');
    if (props.sessionId && hosted) available.push('session');
    available.push('everything');
    return available;
  }, [hosted, props.sessionId, selectedMessages, sessionIds]);
  const [scope, setScope] = React.useState<ScopeKind>(
    scopes.includes(props.initialScope) ? props.initialScope : scopes[0]!,
  );
  const [format, setFormat] =
    React.useState<TranscriptExportFormat>('markdown');
  const [includeSubagents, setIncludeSubagents] = React.useState(true);
  const [phase, setPhase] = React.useState<Phase>(CHOOSE);
  const runRef = React.useRef<AbortController | null>(null);

  // Closing the sheet mid-run cancels the run; nothing is saved.
  React.useEffect(() => () => runRef.current?.abort(), []);

  const start = React.useCallback(
    (retrySessionIds?: readonly string[]) => {
      runRef.current?.abort();
      const controller = new AbortController();
      runRef.current = controller;
      const only = retrySessionIds ?? (scope === 'sessions' ? sessionIds : null);
      // The bar needs a known end: the named sessions, the opener's count otherwise.
      const total = isArchive(scope)
        ? (only?.length ?? props.totalSessions ?? null)
        : null;
      let done = 0;
      setPhase({ kind: 'running', phase: 'reading', done, total });
      const input =
        isArchive(scope)
          ? {
              all: true as const,
              format,
              includeSubagents,
              ...(only ? { retrySessionIds: [...only] } : {}),
            }
          : { sessionId: props.sessionId!, format, includeSubagents };
      const executor = createDefaultActionExecutor(scope === 'selection' && selectedMessages && props.sessionId
        ? { loadedTranscriptSelection: { sessionId: props.sessionId, messages: selectedMessages } }
        : undefined);
      const run = executor
        .execute('session.export', input, {
          surface: 'ui',
          serverId: props.serverId ?? getActiveServerSnapshot().serverId,
          expectedAccountId: props.expectedAccountId,
          signal: controller.signal,
          operationProgress: {
            update: (progress) => {
              if (controller.signal.aborted) return;
              if (typeof progress.current === 'number') done = progress.current;
              setPhase({
                kind: 'running',
                phase: progress.phase === 'saving' ? 'saving' : 'reading',
                done,
                total,
              });
            },
          },
        })
        .then((outcome) => {
          if (!outcome.ok) throw outcome;
          return outcome.result as ExportResult;
        });
      run.then(
          (result) => {
            if (controller.signal.aborted) return;
            if (!result.saved && result.skippedExternalCount) {
              setPhase({
                kind: 'error',
                message: t('transcriptExport.externalLeftOut', { count: result.skippedExternalCount }),
                retrySessionIds,
              });
              return;
            }
            // The person closed the save dialog: nothing was written, so they are back where they started.
            if (!result.saved && !result.fileName) {
              setPhase(CHOOSE);
              return;
            }
            setPhase({
              kind: 'done',
              result,
              exported: done - (result.failedSessionIds?.length ?? 0),
            });
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            setPhase({
              kind: 'error',
              retrySessionIds,
              message: resolveActionExecutionErrorMessage(
                error,
                t('errors.unknownError'),
                { closedCodesOnly: true, safeToRetry: true },
              ),
            });
          },
        );
    },
    [
      format,
      includeSubagents,
      props.sessionId,
      props.serverId,
      props.expectedAccountId,
      props.totalSessions,
      scope,
      selectedMessages,
      sessionIds,
    ],
  );

  const cancelRun = React.useCallback(() => {
    runRef.current?.abort();
    runRef.current = null;
    setPhase(CHOOSE);
  }, []);

  const title =
    phase.kind === 'done'
      ? t('transcriptExport.readyTitle')
      : scopeTitle(scope, sessionIds?.length ?? 0);
  const subtitle = t('transcriptExport.privacyLinePlain');
  const chrome = React.useMemo(
    () => ({
      kind: 'card' as const,
      title,
      subtitle,
      testID: 'export-sheet',
      bodyScroll: 'auto' as const,
      dimensions: { width: 540, maxHeightRatio: 0.9, size: 'dialog' as const },
    }),
    [subtitle, title],
  );
  useModalCardChrome(props.setChrome, chrome);

  if (phase.kind === 'running') {
    return (
      <View style={styles.body} testID="export-sheet-running">
        <StepProgressList
          testID="export-sheet-steps"
          steps={exportSteps(scope, phase)}
        />
        <View style={styles.actions}>
          <RoundButton
            size="normal"
            display="secondary"
            title={t('common.cancel')}
            onPress={cancelRun}
            testID="export-sheet-cancel-run"
          />
        </View>
      </View>
    );
  }

  if (phase.kind === 'done') {
    const failedIds = phase.result.failedSessionIds ?? EMPTY_IDS;
    return (
      <View style={styles.body} testID="export-sheet-done">
        {phase.result.fileName ? (
          <View style={styles.file}>
            <Icon name="file" size={18} color={theme.colors.text.secondary} />
            <Text style={styles.fileName} numberOfLines={1}>
              {phase.result.fileName}
            </Text>
            {phase.result.byteCount !== undefined ? (
              <Text variant="meta" style={[styles.caption, styles.tabular]}>
                {formatAppDataBytes(phase.result.byteCount, {
                  kind: 'storage',
                })}
              </Text>
            ) : null}
          </View>
        ) : null}
        {isArchive(scope) ? (
          <Text variant="meta" style={styles.caption}>
            {t('transcriptExport.progressCount', { count: phase.exported })}
          </Text>
        ) : null}
        {phase.result.skippedExternalCount ? (
          <Text variant="meta" style={styles.caption}>
            {t('transcriptExport.externalLeftOut', { count: phase.result.skippedExternalCount })}
          </Text>
        ) : null}
        {failedIds.length > 0 ? (
          <View style={styles.failed} testID="export-sheet-failed">
            <Text variant="body">
              {t('transcriptExport.failedSummary', { count: failedIds.length })}
            </Text>
            <RoundButton
              size="small"
              display="secondary"
              title={t('transcriptExport.retry')}
              onPress={() => start(failedIds)}
              testID="export-sheet-retry-failed"
            />
          </View>
        ) : null}
        <View style={styles.actions}>
          <RoundButton
            size="normal"

            title={t('common.done')}
            onPress={props.onClose}
            testID="export-sheet-done-button"
          />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.body} testID="export-sheet-choose">
      {scopes.length > 1 ? (
        <View style={styles.field}>
          <Text variant="meta" emphasis="semiBold" style={styles.caption}>
            {t('transcriptExport.scopeLabel')}
          </Text>
          <SegmentedTabBar
            testIDPrefix="export-scope"
            tabs={scopes.map((kind) => ({
              id: kind,
              label:
                kind === 'selection'
                  ? t('transcriptExport.scopeSelection', {
                      count: selectedMessages?.length ?? 0,
                    })
                  : kind === 'session'
                    ? t('transcriptExport.scopeSession')
                    : t('transcriptExport.scopeEverything'),
            }))}
            activeTabId={scope}
            onSelectTab={(nextScope) => {
              if (nextScope === scope) return;
              setScope(nextScope);
              if (phase.kind === 'error' && phase.retrySessionIds) setPhase(CHOOSE);
            }}
          />
        </View>
      ) : null}
      <View style={styles.field}>
        <Text variant="meta" emphasis="semiBold" style={styles.caption}>
          {t('transcriptExport.formatLabel')}
        </Text>
        <SegmentedTabBar
          testIDPrefix="export-format"
          tabs={[
            { id: 'markdown', label: t('transcriptExport.formatMarkdown') },
            { id: 'json', label: t('transcriptExport.formatJson') },
          ]}
          activeTabId={format}
          onSelectTab={setFormat}
        />
        <Text variant="meta" style={styles.caption}>
          {format === 'json'
            ? t('transcriptExport.formatJsonHint')
            : t('transcriptExport.formatMarkdownHint')}
          {isArchive(scope) ? ` ${t('transcriptExport.zippedHint')}` : ''}
        </Text>
      </View>
      {/* A plain row on the sheet's own inset: an ItemGroup brings its own page margin. */}
      <View style={styles.row} testID="export-subagents">
        <View style={styles.rowText}>
          <Text variant="reading" style={styles.label}>{t('transcriptExport.subagents')}</Text>
          <Text variant="meta" style={styles.caption}>
            {t('transcriptExport.subagentsHint')}
          </Text>
        </View>
        <Switch
          value={includeSubagents}
          onValueChange={setIncludeSubagents}
          accessibilityLabel={t('transcriptExport.subagents')}
        />
      </View>
      {phase.kind === 'error' ? (
        <Text variant="meta" style={styles.error} testID="export-sheet-error">
          {t('transcriptExport.errorLine', { message: phase.message })}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <RoundButton
          size="normal"
          display="inverted"
          title={t('common.cancel')}
          onPress={props.onClose}
        />
        <RoundButton
          size="normal"

          title={
            phase.kind === 'error'
              ? t('common.retry')
              : t('transcriptExport.export')
          }
          onPress={() => start(phase.kind === 'error' ? phase.retrySessionIds : undefined)}
          testID="export-sheet-start"
        />
      </View>
    </View>
  );
}

export type ShowExportSheetParams = Omit<
  ExportSheetProps,
  keyof CustomModalInjectedProps
>;

export function showExportSheet(params: ShowExportSheetParams): void {
  Modal.show({ component: ExportSheet, props: params });
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.space.s20,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s16,
  },
  field: {
    gap: theme.space.s8,
  },
  caption: {
    color: theme.colors.text.secondary,
  },
  // File sizes keep their width as they change.
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
  },
  rowText: {
    flex: 1,
    gap: theme.space.s2,
  },
  // Type roles carry metrics only; the label takes the sheet's primary ink so it reads in dark.
  label: {
    color: theme.colors.text.primary,
  },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.inset,
  },
  fileName: {
    ...Typography.mono('semiBold'),
    ...Typography.variant('meta'),
    fontFamily: Typography.mono('semiBold').fontFamily,
    flex: 1,
    color: theme.colors.text.primary,
  },
  failed: {
    gap: theme.space.s10,
    alignItems: 'flex-start',
  },
  error: {
    color: theme.colors.state.danger.foreground,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: theme.space.s10,
  },
}));

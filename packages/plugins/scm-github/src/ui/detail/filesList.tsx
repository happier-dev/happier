import * as React from 'react';
import type { ScmFileViewedSource } from '@happier-dev/plugin-sdk/scm';
import { DiffStat, DiffViewer, EmptyState, LoadingState, Stack, Text, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { TriageChangedFilesList, type TriageChangedFilesViewedV1 } from '@happier-dev/triage-sources/ui';
import type { TriageChangedFileV1 } from '@happier-dev/triage-sources/ui';
import { groupGithubChangedFiles, orderGithubChangedFiles, type GithubChangedFileBandV1 } from '../../triage/detail/files/orderChangedFiles.js';
import { useGithubChangedFileDiffLoader, type GithubChangedFileViewV1, type GithubChangedFileDiffV1 } from './panelReaders.js';
import type { GithubPagedStateV1 } from './panelState.js';
import { formatGithubNumber } from '../githubIntlCache.js';
import { GithubReadFailure } from './readFailure.js';
import { GITHUB_CHANGED_FILE_STATUS_LABELS_V1, githubChangedFileStatusKey } from './vocabulary.js';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';

/** Only the disclosed row loads a body; switching rows or hiding Files cancels that read. */
function FileBody({ row, input }: Readonly<{ row: GithubChangedFileViewV1; input: TriageDetailSurfaceInputV1 }>) {
  const read = useGithubChangedFileDiffLoader(input);
  const [result, setResult] = React.useState<Awaited<ReturnType<typeof read>> | null>(null);
  React.useEffect(() => {
    const abort = new AbortController();
    void read(row, abort.signal).then(value => { if (!abort.signal.aborted) setResult(value); });
    return () => abort.abort();
  }, [read, row]);
  if (result === null) return <LoadingState title="Reading file diff" titleKey="plugins.github.ui.fileDiffReading" />;
  if (result.kind === 'failed') return <GithubReadFailure title="File diff unavailable" titleKey="plugins.github.ui.fileDiffFailed" failures={[result.failure]} />;
  return <FileDiff row={row} diff={result.value} />;
}

function FileDiff({ row, diff }: Readonly<{ row: GithubChangedFileViewV1; diff: GithubChangedFileDiffV1 }>) {
  const text = usePluginTranslation();
  return <Stack gap="small">
    {diff.evidence.state === 'truncated' ? <Text value={text('plugins.github.ui.fileDiffTruncated', 'GitHub shortened this diff. The rest is on GitHub.')} /> : null}
    {diff.unifiedDiff === null
      ? <Text value={text('plugins.github.ui.fileDiffNone', 'GitHub has no diff for this file.')} />
      : <DiffViewer unifiedDiff={diff.unifiedDiff} filePath={row.path} label={row.path} />}
  </Stack>;
}

/**
 * The row's second line speaks only when it says something: a plain modification is one line, while an added,
 * deleted or renamed file, or one GitHub sent no diff for, says so (the shared row adds the Viewed mark).
 */
function fileNote(text: PluginTranslate, row: GithubChangedFileViewV1): string | undefined {
  const status = row.status === 'renamed' && row.previousPath !== undefined
    ? text('plugins.github.ui.fileRenamedFrom', 'Renamed from {previous}', { previous: row.previousPath })
    : GITHUB_CHANGED_FILE_STATUS_LABELS_V1[row.status] === undefined ? undefined
      : text(githubChangedFileStatusKey(row.status), GITHUB_CHANGED_FILE_STATUS_LABELS_V1[row.status]!);
  const noDiff = row.diffAvailable ? undefined : text('plugins.github.ui.fileDiffNone', 'GitHub has no diff for this file.');
  return [status, noDiff].filter(Boolean).join(' · ') || undefined;
}

/** A GitHub file as the shared Files frame reads it, keeping the GitHub row its diff read needs. */
type GithubFilesRowV1 = TriageChangedFileV1 & Readonly<{ github: GithubChangedFileViewV1 }>;

const BAND_LABELS = {
  source: ['plugins.github.ui.filesBand.source', 'Source'],
  test: ['plugins.github.ui.filesBand.test', 'Tests'],
  mock: ['plugins.github.ui.filesBand.mock', 'Mocks and fixtures'],
  generated: ['plugins.github.ui.filesBand.generated', 'Generated and lockfiles'],
} as const satisfies Record<GithubChangedFileBandV1, readonly [string, string]>;

function toFilesRow(text: PluginTranslate, row: GithubChangedFileViewV1): GithubFilesRowV1 {
  const note = fileNote(text, row);
  return {
    path: row.path,
    lines: { additions: row.additions, deletions: row.deletions },
    diffAvailable: row.diffAvailable,
    ...(note === undefined ? {} : { note }),
    ...(row.webUrl === undefined ? {} : { webUrl: row.webUrl }),
    github: row,
  };
}

/** GitHub supplies the bands, line totals, notes and Viewed marks to the shared Files frame. */
export function GithubFilesList(props: Readonly<{
  input: TriageDetailSurfaceInputV1;
  page: Pick<GithubPagedStateV1<GithubChangedFileViewV1>,
    'rows' | 'projectionTruncated' | 'omittedRowCount' | 'canLoadMore' | 'incomplete'>;
  focusPath: string | null;
  onFocusPath: (path: string | null) => void;
  active: boolean;
  viewed: ScmFileViewedSource | null;
  header: React.ReactNode;
  /** Trailing content that scrolls with the rows (the paging control), never a fixed band under the scroller. */
  endContent?: React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { locale } = useSurfaceContext();
  const { rows, projectionTruncated, omittedRowCount, canLoadMore, incomplete } = props.page;
  // One frame row per GitHub row, kept while that row is: a later page re-bands the files without re-keying the rows
  // already drawn.
  const framed = React.useMemo(() => new WeakMap<GithubChangedFileViewV1, GithubFilesRowV1>(), [text]);
  const ordered = React.useMemo(() => orderGithubChangedFiles(rows), [rows]);
  const grouped = React.useMemo(() => groupGithubChangedFiles(ordered, { projectionTruncated, omittedRowCount }),
    [ordered, projectionTruncated, omittedRowCount]);
  const sections = React.useMemo(() => grouped.sections.map(section => {
    const [titleKey, title] = BAND_LABELS[section.band];
    const { additions, deletions } = section.lines;
    const added = formatGithubNumber(locale, additions);
    const removed = formatGithubNumber(locale, deletions);
    return {
      key: section.band,
      title: text(titleKey, title),
      trailing: <Text accessibilityLabel={text('plugins.github.ui.filesBandLineCounts',
        'Lines added: {added}. Lines removed: {removed}.', { added, removed })}>
        {additions === 0 && deletions === 0 ? `+${added} −${removed}` : <DiffStat added={additions} removed={deletions} locale={locale} />}
      </Text>,
      data: section.rows.map(row => {
        const existing = framed.get(row);
        if (existing !== undefined) return existing;
        const next = toFilesRow(text, row);
        framed.set(row, next);
        return next;
      }),
    };
  }), [grouped.sections, framed, text, locale]);
  const viewed = React.useMemo<TriageChangedFilesViewedV1 | null>(() => props.viewed === null ? null : {
    source: props.viewed,
    labels: {
      viewed: text('plugins.github.ui.fileViewed', 'Viewed'),
      notSaved: text('plugins.github.ui.fileViewedNotSaved', 'Not saved to GitHub'),
    },
  }, [props.viewed, text]);
  const { input } = props;
  const renderBody = React.useCallback((row: GithubFilesRowV1) => <FileBody row={row.github} input={input} />, [input]);
  const hasUnloadedFiles = canLoadMore || incomplete !== null;
  if (rows.length === 0 && !grouped.partial && !hasUnloadedFiles) {
    return <EmptyState title="No changed files" titleKey="plugins.github.ui.noFiles"
      description="GitHub reports that this pull request changes no files." descriptionKey="plugins.github.ui.noFiles.description" />;
  }
  const count = formatGithubNumber(locale, rows.length);
  const scope =
    rows.length === 0 ? text('plugins.github.ui.filesTotalsUnavailable', 'Line totals are unavailable.')
      : grouped.partial ? text('plugins.github.ui.filesTotalsPartial', 'Partial totals for {count} loaded files', { count })
        : canLoadMore ? text('plugins.github.ui.filesTotalsFirst', 'Totals for the first {count} files', { count })
          : incomplete !== null ? text('plugins.github.ui.filesTotalsLoaded', 'Totals for {count} loaded files', { count })
            : null;
  return <TriageChangedFilesList accessibilityLabel="Files this pull request changes" accessibilityLabelKey="plugins.github.ui.filesLabel"
    sections={sections} focusPath={props.focusPath} onFocusPath={props.onFocusPath} active={props.active}
    viewed={viewed} renderBody={renderBody} header={<>
      {props.header}
      {scope === null ? null : <Text variant="micro" tone="secondary" value={scope} />}
    </>} endContent={props.endContent} />;
}

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { readSkillFrontmatterV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { SkillReadResultV1 } from '@happier-dev/protocol/prompts/library/skills/skillReadV1';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import type { TextEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';

import type { SkillChangeResult } from './useSkillDetail';

/** How long typing pauses before the edit saves (sd E "on pause"); blur and Done save at once. */
const AUTOSAVE_PAUSE_MS = 800;

export type SkillInstructionsSaveState =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'saving' }>
  | Readonly<{ kind: 'saved' }>
  | Readonly<{ kind: 'failed' }>
  | Readonly<{ kind: 'conflict' }>;

/** The frontmatter body without its block, for the rendered view (agents read the frontmatter; people read this). */
function stripFrontmatter(markdown: string): string {
  return markdown
    .replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/, '')
    .trimStart();
}

/** What the bundle validator would say about the frontmatter, as one quiet line. */
export function lintSkillMarkdown(
  markdown: string,
): Readonly<{ ok: boolean; message: string }> {
  if (!/^---\s*\r?\n[\s\S]*?\r?\n---/.test(markdown))
    return {
      ok: false,
      message: t('capabilities.skillDetail.instructions.lintNoFrontmatter'),
    };
  const frontmatter = readSkillFrontmatterV1(markdown);
  if (!frontmatter.name)
    return {
      ok: false,
      message: t('capabilities.skillDetail.instructions.lintMissingName'),
    };
  if (!frontmatter.description)
    return {
      ok: false,
      message: t(
        'capabilities.skillDetail.instructions.lintMissingDescription',
      ),
    };
  return {
    ok: true,
    message: t('capabilities.skillDetail.instructions.lintOk'),
  };
}

export type SkillTextEditorHandle = Readonly<{
  settle: () => Promise<boolean>;
  readDirty: () => boolean;
}>;

export type SkillTextConflict = Readonly<{
  text: string;
  read: SkillReadResultV1;
  adopt: () => void;
}>;

type SaveSkillText = (text: string, reviewed?: SkillReadResultV1) => Promise<SkillChangeResult>;

/** Pause saves changed text once. Explicit settlement also takes text still held by the editor. */
export function useSkillTextAutosave(
  input: Readonly<{
    saved: string;
    onSave: SaveSkillText;
    onDirtyChange?: (dirty: boolean) => void;
    editorRef?: React.RefObject<TextEditorHandle | null>;
  }>,
) {
  const { saved, editorRef } = input;
  const [text, setTextState] = React.useState(saved);
  const [saveState, setSaveState] = React.useState<SkillInstructionsSaveState>({ kind: 'idle' });
  const textRef = React.useRef(saved);
  const savedRef = React.useRef(saved);
  const inFlight = React.useRef<Promise<Readonly<{ text: string; ok: boolean }>> | null>(null);
  const settling = React.useRef<Promise<boolean> | null>(null);
  const conflict = React.useRef(false);
  const snapshotFailed = React.useRef(false);
  const lastRefused = React.useRef<string | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const callbacks = React.useRef(input);
  callbacks.current = input;

  const hasPendingSave = React.useCallback(() =>
    inFlight.current !== null || conflict.current || snapshotFailed.current || textRef.current !== savedRef.current, []);
  const readDirty = React.useCallback(() =>
    hasPendingSave() || (editorRef?.current?.getValue() ?? textRef.current) !== savedRef.current,
  [editorRef, hasPendingSave]);
  const publishDirty = React.useCallback(() => callbacks.current.onDirtyChange?.(hasPendingSave()), [hasPendingSave]);

  React.useEffect(() => {
    if (hasPendingSave() || saved === savedRef.current) return;
    savedRef.current = saved;
    textRef.current = saved;
    setTextState(saved);
  }, [hasPendingSave, saved]);

  const cancelPause = React.useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const save = React.useCallback((next: string, reviewed?: SkillReadResultV1) => {
    setSaveState({ kind: 'saving' });
    const run = Promise.resolve().then(async () => {
      let result: SkillChangeResult;
      try {
        result = reviewed
          ? await callbacks.current.onSave(next, reviewed)
          : await callbacks.current.onSave(next);
      } catch {
        result = { ok: false, code: 'save_failed' };
      }
      lastRefused.current = result.ok ? null : next;
      if (result.ok) {
        savedRef.current = next;
        setSaveState({ kind: 'saved' });
      } else {
        conflict.current = result.code === 'revision_conflict';
        setSaveState({ kind: conflict.current ? 'conflict' : 'failed' });
      }
      inFlight.current = null;
      publishDirty();
      return { text: next, ok: result.ok };
    });
    inFlight.current = run;
    return run;
  }, [publishDirty]);

  const saveAfterPause = React.useCallback(async () => {
    while (inFlight.current) await inFlight.current;
    const next = textRef.current;
    if (timer.current !== null || settling.current || conflict.current || snapshotFailed.current
      || next === savedRef.current || next === lastRefused.current) return;
    await save(next);
  }, [save]);

  const setText = React.useCallback((next: string) => {
    if (next === textRef.current) return;
    textRef.current = next;
    setTextState(next);
    publishDirty();
    cancelPause();
    if (settling.current || conflict.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void saveAfterPause();
    }, AUTOSAVE_PAUSE_MS);
  }, [cancelPause, publishDirty, saveAfterPause]);

  const settle = React.useCallback((reviewed?: SkillReadResultV1): Promise<boolean> => {
    if (settling.current) return settling.current;
    cancelPause();
    const run = Promise.resolve().then(async () => {
      let previous: Readonly<{ text: string; ok: boolean }> | undefined;
      let base = reviewed;
      for (;;) {
        const pending = inFlight.current;
        try {
          await editorRef?.current?.flushPendingChange();
          if (snapshotFailed.current && !conflict.current) setSaveState({ kind: 'idle' });
          snapshotFailed.current = false;
        } catch {
          await inFlight.current;
          snapshotFailed.current = true;
          if (!conflict.current) setSaveState({ kind: 'failed' });
          publishDirty();
          return false;
        }
        if (pending) {
          previous = await pending;
          continue;
        }
        if (conflict.current && !base) return false;
        const next = textRef.current;
        if (!base && next === savedRef.current) {
          publishDirty();
          return true;
        }
        if (previous?.text === next && !previous.ok) return false;
        conflict.current = false;
        previous = await save(next, base);
        base = undefined;
      }
    }).finally(() => { settling.current = null; });
    settling.current = run;
    return run;
  }, [cancelPause, editorRef, publishDirty, save]);

  const takeTheirs = React.useCallback((theirs: SkillTextConflict) => {
    theirs.adopt();
    conflict.current = false;
    snapshotFailed.current = false;
    savedRef.current = theirs.text;
    textRef.current = theirs.text;
    setTextState(theirs.text);
    setSaveState({ kind: 'idle' });
    publishDirty();
  }, [publishDirty]);

  React.useEffect(() => () => {
    cancelPause();
    // An editor that is gone holds nothing back.
    callbacks.current.onDirtyChange?.(false);
  }, [cancelPause]);

  return { text, setText, settle, readDirty, pending: hasPendingSave(), saveState, takeTheirs } as const;
}

export function SkillTextSaveStatus(
  props: Readonly<{
    autosave: ReturnType<typeof useSkillTextAutosave>;
    readTheirs?: () => Promise<SkillTextConflict | null>;
    filePath: string;
    testID: string;
    children?: React.ReactNode;
  }>,
) {
  const { autosave, readTheirs, testID } = props;
  const { theme } = useUnistyles();
  const [review, setReview] = React.useState<SkillTextConflict | null>(null);
  const readConflict = async () => {
    try {
      const theirs = await readTheirs?.();
      if (theirs) {
        setReview(theirs);
        return;
      }
    } catch {
      // The visible conflict and its review action remain available.
    }
    await Modal.alert(t('common.error'), t('errors.operationFailed'));
  };
  const keepMine = (reviewed: SkillTextConflict) => {
    setReview(null);
    void autosave.settle(reviewed.read);
  };
  const takeTheirs = async (reviewed: SkillTextConflict) => {
    setReview(null);
    try {
      const current = await readTheirs?.();
      if (current) {
        if (current.read.revision === reviewed.read.revision) autosave.takeTheirs(reviewed);
        else setReview(current);
        return;
      }
    } catch {
      // The draft stays available for another review.
    }
    await Modal.alert(t('common.error'), t('errors.operationFailed'));
  };
  const settled = autosave.saveState.kind === 'saved' || (autosave.saveState.kind === 'idle' && !props.children);
  const status = !settled ? autosave.saveState.kind : autosave.pending ? 'saving' : 'saved';
  const statusText = status === 'saving' ? t('capabilities.skillDetail.instructions.saving')
    : status === 'saved' ? t('capabilities.skillDetail.instructions.saved')
    : status === 'failed' ? t('capabilities.skillDetail.instructions.saveFailed')
    : null;

  return (
    <>
      <SectionContentRow showDivider testID={`${testID}:bar`}>
        <View style={styles.bar}>
          {props.children}
          <View style={styles.barEnd}>
            {status === 'conflict' ? (
              <View style={styles.conflict} testID={`${testID}:conflict`}>
                <Icon name="warning" size={14} color={theme.colors.state.warning.foreground} />
                <Text variant="meta" style={styles.conflictText}>
                  {t('capabilities.skillDetail.instructions.conflict')}
                </Text>
                <RoundButton testID={`${testID}:reviewBoth`} size="small" display="secondary"
                  title={t('capabilities.skillDetail.instructions.reviewBoth')} onPress={() => void readConflict()} />
              </View>
            ) : statusText ? (
              <View style={styles.saved} testID={`${testID}:saveState`}>
                {status === 'saved' ? <Icon name="check" size={13} color={theme.colors.text.tertiary} /> : null}
                <Text variant="meta" style={status === 'failed' ? styles.failed : styles.quiet}>{statusText}</Text>
                {status === 'failed' ? (
                  <RoundButton testID={`${testID}:retry`} size="small" display="secondary"
                    title={t('common.retry')} onPress={() => void autosave.settle()} />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      </SectionContentRow>
      {status === 'conflict' && review !== null ? (
        <SectionContentRow showDivider testID={`${testID}:review`}>
          <View style={styles.review}>
            <View style={styles.reviewLabels}>
              <Text variant="label" style={styles.quiet}>{t('capabilities.skillDetail.instructions.theirs')}</Text>
              <Text variant="label" style={styles.quiet}>{t('capabilities.skillDetail.instructions.yours')}</Text>
            </View>
            <DiffViewer mode="text" oldText={review.text} newText={autosave.text} filePath={props.filePath}
              wrapLines presentationStyleOverride="split" />
            <View style={styles.reviewActions}>
              <RoundButton testID={`${testID}:takeTheirs`} size="small" display="secondary"
                title={t('capabilities.skillDetail.instructions.takeTheirs')} onPress={() => void takeTheirs(review)} />
              <RoundButton testID={`${testID}:keepMine`} size="small" display="default"
                title={t('capabilities.skillDetail.instructions.keepMine')} onPress={() => keepMine(review)} />
            </View>
          </View>
        </SectionContentRow>
      ) : null}
    </>
  );
}

export function SkillInstructionsSection(
  props: Readonly<{
    skillId: string;
    skillMd: string;
    /** Host-owned (built in or from a plugin): never edited here; its note says whose it is. */
    readOnly: false | Readonly<{ note?: string }>;
    /** The draft page starts in the editor and never autosaves (the person adds it once). */
    draft?: Readonly<{
      text: string;
      onChange: (text: string) => void;
      editorRef: React.RefObject<TextEditorHandle | null>;
    }>;
    onSave: SaveSkillText;
    onDirtyChange: (dirty: boolean) => void;
    readTheirs?: () => Promise<SkillTextConflict | null>;
    settlementRef?: React.Ref<SkillTextEditorHandle>;
    openEditorRef?: React.Ref<() => void>;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const draftMode = props.draft !== undefined;
  const [editing, setEditing] = React.useState(draftMode);
  const [tab, setTab] = React.useState<'preview' | 'edit'>('edit');
  const openEditor = React.useCallback(() => {
    setEditing(true);
    setTab('edit');
  }, []);
  React.useImperativeHandle(props.openEditorRef, () => openEditor, [openEditor]);
  const [expanded, setExpanded] = React.useState(false);
  const [clipped, setClipped] = React.useState(false);
  const localEditorRef = React.useRef<TextEditorHandle | null>(null);
  const editorRef = props.draft?.editorRef ?? localEditorRef;
  const autosave = useSkillTextAutosave({
    saved: props.skillMd,
    onSave: props.onSave,
    onDirtyChange: props.onDirtyChange,
    editorRef,
  });
  const { settle, readDirty } = autosave;
  React.useImperativeHandle(editing && !draftMode && !props.readOnly ? props.settlementRef : undefined,
    () => ({ settle, readDirty }), [settle, readDirty]);
  const text = props.draft ? props.draft.text : autosave.text;
  const setText = props.draft ? props.draft.onChange : autosave.setText;
  const lint = React.useMemo(() => lintSkillMarkdown(text), [text]);
  const body = React.useMemo(
    () => stripFrontmatter(editing ? text : props.skillMd),
    [editing, props.skillMd, text],
  );
  const clipHeight = PAGE_LIST_METRICS.readingClipHeightPx;

  const done = async () => {
    if (await settle()) {
      setEditing(false);
      setTab('edit');
    }
  };

  return (
    <ItemGroup
      testID={props.testID}
      title={t('capabilities.skillDetail.instructions.title')}
      description={
        props.readOnly ? props.readOnly.note : undefined
      }
      action={
        props.readOnly || draftMode ? undefined : (
          <SectionActionButton
            testID={`${props.testID}:${editing ? 'done' : 'edit'}`}
            title={
              editing
                ? t('capabilities.skillDetail.instructions.done')
                : t('capabilities.skillDetail.instructions.edit')
            }
            icon={editing ? 'check' : 'pencil'}
            onPress={() => {
              if (editing) void done();
              else openEditor();
            }}
          />
        )
      }
    >
      {editing ? (
        <>
          <SkillTextSaveStatus autosave={autosave} readTheirs={props.readTheirs} filePath="SKILL.md" testID={props.testID}>
            <SegmentedTabBar
              tabs={[
                {
                  id: 'preview',
                  label: t('capabilities.skillDetail.instructions.preview'),
                },
                {
                  id: 'edit',
                  label: t('capabilities.skillDetail.instructions.edit'),
                },
              ]}
              activeTabId={tab}
              onSelectTab={async (next) => {
                try {
                  if (next === 'preview')
                    await editorRef.current?.flushPendingChange();
                  setTab(next);
                } catch {
                  await Modal.alert(t('common.error'), t('errors.operationFailed'));
                }
              }}
              compact
              segmentSizing="content"
              testIDPrefix={`${props.testID}:tab`}
            />
          </SkillTextSaveStatus>
          {tab === 'edit' ? (
            <View style={styles.editor} testID={`${props.testID}:editor`}>
              <MarkdownCodeEditorField
                resetKey={props.skillId}
                testID={`${props.testID}:field`}
                value={text}
                readOnly={Boolean(props.readOnly)}
                filePath="SKILL.md"
                onChange={setText}
                editorRef={editorRef}
                sourceOnly
                presentation="canvas"
              />
            </View>
          ) : (
            <SectionContentRow showDivider testID={`${props.testID}:preview`}>
              <MarkdownView markdown={body} selectable profile="document" />
            </SectionContentRow>
          )}
          <SectionContentRow
            showDivider={false}
            testID={`${props.testID}:lint`}
          >
            <View style={styles.lint}>
              <Icon
                name={lint.ok ? 'check' : 'warning'}
                size={13}
                color={
                  lint.ok
                    ? theme.colors.text.tertiary
                    : theme.colors.state.warning.foreground
                }
              />
              <Text
                variant="meta"
                style={lint.ok ? styles.quiet : styles.lintWarning}
              >
                {lint.message}
              </Text>
            </View>
          </SectionContentRow>
        </>
      ) : (
        <SectionContentRow showDivider={false} testID={`${props.testID}:view`}>
          <View
            style={[
              styles.clip,
              !expanded && clipped ? { maxHeight: clipHeight } : null,
            ]}
          >
            <View
              onLayout={(event) => {
                if (!expanded)
                  setClipped(event.nativeEvent.layout.height > clipHeight);
              }}
            >
              <MarkdownView markdown={body} selectable profile="document" />
            </View>
          </View>
          {clipped ? (
            <View style={styles.more}>
              <RoundButton
                testID={`${props.testID}:showAll`}
                size="small"
                display="inverted"
                title={
                  expanded
                    ? t('capabilities.skillDetail.instructions.showLess')
                    : t('capabilities.skillDetail.instructions.showAll')
                }
                onPress={() => setExpanded((value) => !value)}
              />
            </View>
          ) : null}
        </SectionContentRow>
      )}
    </ItemGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    flexWrap: 'wrap',
  },
  barEnd: { marginStart: 'auto', flexShrink: 1, alignItems: 'flex-end' },
  saved: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, flexWrap: 'wrap' },
  conflict: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
  },
  conflictText: { color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.tertiary },
  failed: { color: theme.colors.state.danger.textForeground },
  editor: {
    minHeight: 320,
    paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    paddingVertical: theme.space.s12,
  },
  lint: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  lintWarning: { color: theme.colors.text.secondary },
  clip: { overflow: 'hidden' },
  more: { marginTop: theme.space.s8, alignItems: 'flex-start' },
  review: { gap: theme.space.s10 },
  reviewLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  reviewActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: theme.space.s8,
  },
}));

import * as React from 'react';
import { Platform } from 'react-native';

import { useOptionalDetailsTabOpener, type AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { usePaneMainColumn } from '@/components/appShell/panes/mainColumn/usePaneMainColumn';
import { AskSelectionControls } from '@/components/ui/code/selection/AskSelectionControls';
import type { AskSelection } from '@/components/ui/code/selection/useAskSelection';
import { useOpenDiscussionSecondOpinion } from '@/components/discussions/useOpenDiscussionSecondOpinion';
import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { useWorkspaceScopeForSession } from '@/sync/domains/session/resolveWorkspaceScopeForSession';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { Modal } from '@/modal';
import { t } from '@/text';
import { readTranscriptPassageSelection, type TranscriptPassageSelection } from './transcriptPassageSelection';
import { annotateTranscriptPassage, captureTranscriptPassage, quoteTranscriptPassage, type CapturedTranscriptPassage } from './transcriptPassageActions';
import { TranscriptAnnotationPopover } from './TranscriptAnnotationPopover';

import { buildChatListNativeId } from '../chatListNativeId';

export function TranscriptCodeAskControls(
  props: Readonly<{
    sessionId: string;
    serverId: string | null;
    scopeId: string;
    active: boolean;
  }>,
): React.ReactElement | null {
  const workspaceScope = useWorkspaceScopeForSession(
    Platform.OS === 'web' ? props.sessionId : '',
    props.serverId,
  );
  if (Platform.OS !== 'web' || typeof document === 'undefined') return null;
  return (
    <TranscriptCodeAskControlsContent
      {...props}
      workspaceScope={workspaceScope}
    />
  );
}

const NOOP_OPEN_DETAILS_TAB: AppPaneScopeApi['openDetailsTab'] = () => {};

function TranscriptCodeAskControlsContent(
  props: Readonly<{
    sessionId: string;
    scopeId: string;
    active: boolean;
    workspaceScope: ReturnType<typeof useWorkspaceScopeForSession>;
  }>,
): React.ReactElement {
  const openDetailsTab = useOptionalDetailsTabOpener(props.scopeId) ?? NOOP_OPEN_DETAILS_TAB;
  const mainColumn = usePaneMainColumn();
  const accountLifetime = captureActiveServerAccountScopeLifetime();
  const [annotation, setAnnotation] = React.useState<Readonly<{ passage: CapturedTranscriptPassage;
    rect: AskSelection['rect'] }> | null>(null);
  // The transcript list's DOM id starts with this prefix (`buildChatListNativeId`).
  const listIdPrefix = buildChatListNativeId(props.sessionId, '').replace(
    /instance$/u,
    '',
  );
  const openDiscussion = useOpenDiscussionSecondOpinion(props.scopeId);
  const navigate = useOptionalSessionTranscriptSource()?.navigate;
  const hasWorkspace = props.workspaceScope !== null;
  const getSelection = React.useCallback(() => readTranscriptPassageSelection(
    typeof window === 'undefined' ? null : window.getSelection?.(), listIdPrefix, hasWorkspace,
  ), [listIdPrefix, hasWorkspace]);
  const subscribeSelection = React.useCallback((listener: () => void) => {
    document.addEventListener('selectionchange', listener);
    return () => document.removeEventListener('selectionchange', listener);
  }, []);
  const revealSessionColumn = React.useCallback(() => {
    if (mainColumn?.hidden) mainColumn.setHidden(false);
  }, [mainColumn]);
  const sessionTarget = React.useMemo(
    () => ({ sessionId: props.sessionId, revealSessionColumn }),
    [props.sessionId, revealSessionColumn],
  );
  const captured = React.useCallback((selection: AskSelection) => {
    const source = (selection as TranscriptPassageSelection).source;
    if (!source || !accountLifetime?.isCurrent()) return null;
    return captureTranscriptPassage(selection.text, source,
      { kind: 'session', sessionId: props.sessionId });
  }, [accountLifetime, props.sessionId]);
  const quote = React.useCallback(async (selection: AskSelection) => {
    const passage = captured(selection);
    const ok = passage ? await quoteTranscriptPassage(passage) : false;
    if (ok) revealSessionColumn();
    else Modal.alert(t('common.error'), t('transcriptPassage.quoteError'));
    return ok;
  }, [captured, revealSessionColumn]);
  const usesQuoteShortcut = React.useCallback((selection: AskSelection) => {
    const passage = selection as TranscriptPassageSelection;
    return !!passage.source && (!passage.codeBlock || !hasWorkspace);
  }, [hasWorkspace]);
  const actionsForSelection = React.useCallback((selection: AskSelection) => {
    const passageSelection = selection as TranscriptPassageSelection;
    if (!passageSelection.source) return null;
    return [
      { id: 'quote', label: t('transcriptPassage.quote'), icon: 'quotes' as const,
        primary: usesQuoteShortcut(selection), onPress: () => quote(selection) },
      { id: 'annotate', label: t('transcriptPassage.annotate'), icon: 'chat' as const, onPress: () => {
        const passage = captured(selection);
        if (passage) setAnnotation(current => current ?? { passage, rect: selection.rect });
        else Modal.alert(t('common.error'), t('transcriptPassage.quoteError'));
      } },
      ...(passageSelection.canDiscuss && navigate ? [{
        id: 'discuss', label: t('workflows.review.discuss'), icon: 'chats-circle' as const, onPress: () => {
          const passage = captured(selection);
          if (!passage) return;
          const discussionText = passageSelection.discussionText;
          openDiscussion({
            source: { kind: 'session', message: passage.source },
            sourceText: discussionText ?? passage.quote,
            selectionFormat: discussionText === undefined ? (passageSelection.codeBlock ? 'code' : 'rendered') : 'markdown',
            intent: 'discuss',
            onNavigate: navigate,
          });
        },
      }] : []),
    ];
  }, [captured, navigate, openDiscussion, quote, usesQuoteShortcut]);
  const onAskSelection = React.useCallback(
    (selection: AskSelection) => usesQuoteShortcut(selection) ? quote(selection) : null,
    [quote, usesQuoteShortcut],
  );
  return (
    <>
    <AskSelectionControls
      scopeId={props.scopeId}
      workspaceScope={props.workspaceScope}
      source="transcript"
      getSelection={getSelection}
      subscribeSelection={subscribeSelection}
      sessionTarget={sessionTarget}
      openDetailsTab={openDetailsTab}
      active={props.active}
      accountLifetime={accountLifetime}
      onAskSelection={onAskSelection}
      actionsForSelection={actionsForSelection}
      testID="transcript-code-selection-toolbar"
    />
    {annotation ? <TranscriptAnnotationPopover quote={annotation.passage.quote} anchor={annotation.rect}
      onSave={async (note) => {
        if (!props.active) return false;
        const ok = await annotateTranscriptPassage(annotation.passage, note);
        if (ok) revealSessionColumn();
        return ok;
      }} onCancel={() => setAnnotation(null)} /> : null}
    </>
  );
}

import * as React from 'react';
import { CommentWalk, useExecutePluginAction, usePluginHostApi, usePluginTranslation, type CommentWalkComment, type CommentWalkResult } from '@happier-dev/plugin-ui';
import type { PluginUiActionReference } from '@happier-dev/plugin-sdk/ui';
import { formatTriageTimestampV1, type TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';
import {
  describeUnsettledTriageSourceWriteV1,
  projectTriageSourceWriteSettlementV1,
  providerMarkdownDisplayText,
  useTriageCommentFix,
  type TriagePullRequestCommentFixV1,
  type TriageSourceWriteResultReaderV1,
} from '@happier-dev/triage-sources/ui';

import { buildGithubCommentCreateInputV1 } from './mutations.js';
import type { GithubFeedbackFindingV1 } from './feedback.js';

type GithubThreadV1 = Extract<GithubFeedbackFindingV1, { resource: 'thread' }>;
type OpenThread = GithubThreadV1 & Readonly<{ firstReply: NonNullable<GithubThreadV1['firstReply']> }>;

/** The change GitHub draws from the comment; the walk draws it as lines, so the words go without it. */
const SUGGESTION_BLOCK = /^ {0,3}(`{3,}|~{3,})[ \t]*suggestion[^\n]*\n[\s\S]*?^ {0,3}\1[`~]*[ \t]*$/gm;

const words = (body: string) => providerMarkdownDisplayText(body).trim();

function threadLines(thread: OpenThread): CommentWalkComment['lines'] {
  const suggestion = thread.firstReply.suggestions?.[0];
  if (suggestion === undefined) return thread.lines;
  const replacement = suggestion.replacement.replace(/\r?\n$/, '');
  return [
    ...suggestion.originalLines.map((text, index) => ({ kind: 'removed' as const, number: suggestion.startLine + index, text })),
    ...(replacement === '' ? [] : replacement.split(/\r?\n/).map((text, index) => ({ kind: 'added' as const, number: suggestion.startLine + index, text }))),
  ];
}

/** The answers under the comment, whichever of them this read carries. */
const answersOf = (thread: OpenThread) => thread.replies.filter((reply) => reply.id !== thread.firstReply.id);

/** One thread with everything said in it, for the agent that gets it. */
function threadForFix(thread: OpenThread, unknownAuthor: string): TriagePullRequestCommentFixV1['comments'][number] {
  const { firstReply } = thread;
  return {
    id: thread.id,
    ...(firstReply.author === null ? {} : { author: firstReply.author }),
    ...(firstReply.bot === true ? { authorIsBot: true } : {}),
    text: [firstReply.body, ...answersOf(thread).map((reply) => `${reply.author ?? unknownAuthor}:\n${reply.body}`)].join('\n\n'),
    ...(thread.path === null ? {} : { path: thread.path }),
    ...(thread.line === null ? {} : { line: thread.line }),
    ...(firstReply.url === null ? {} : { link: firstReply.url }),
  };
}

/** The pull request's open review conversations, one by one. GitHub keeps which of them are open. */
export function GithubCommentWalk({ input, threads, head, locale, nowMs, replyUnavailableReason, action, readResult, onReplied, keep, onOpenFile }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  threads: readonly GithubFeedbackFindingV1[];
  /** The commit the pull request ends at, absent until a read named it. */
  head: string | undefined;
  locale: string;
  nowMs: number;
  replyUnavailableReason: string | null;
  action: PluginUiActionReference;
  readResult: TriageSourceWriteResultReaderV1;
  onReplied: () => unknown;
  keep?: object;
  onOpenFile?: (path: string) => void;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const { execute } = useExecutePluginAction(action);
  const open = threads.filter((finding): finding is OpenThread => finding.resource === 'thread' && !finding.isResolved && finding.firstReply !== null);
  const fix = useTriageCommentFix(open.length > 0);
  if (open.length === 0) return null;

  const { collisionScope, entryId } = input.observation.entryRef;
  const repositoryLabel = input.observation.locator.displayPath?.split('#')[0];
  const unknownAuthor = text('plugins.github.ui.unknownAuthor', 'Unknown author');
  const comments = open.map((thread): CommentWalkComment => {
    const { firstReply, path } = thread;
    const lines = threadLines(thread);
    return {
      id: thread.id,
      author: firstReply.author ?? unknownAuthor,
      ...(firstReply.bot === true ? { authorIsBot: true } : {}),
      ...(firstReply.createdAtMs === null ? {} : { written: formatTriageTimestampV1(locale, firstReply.createdAtMs, 'relative', nowMs) }),
      body: words(firstReply.suggestions?.length ? firstReply.body.replace(SUGGESTION_BLOCK, '') : firstReply.body),
      ...(path === null ? {} : { path }),
      ...(thread.line === null ? {} : { line: thread.line }),
      ...(lines === undefined ? {} : { lines }),
      answers: answersOf(thread).map((reply) => ({ id: reply.id, author: reply.author ?? unknownAuthor, body: words(reply.body) })),
      ...(path === null || onOpenFile === undefined ? {} : { onOpenFile: () => onOpenFile(path) }),
      ...(firstReply.url === null ? {} : { onOpenSource: () => { void host.openExternalLink(firstReply.url!); } }),
    };
  });

  const reply = async (threadId: string, body: string): Promise<CommentWalkResult> => {
    const value = buildGithubCommentCreateInputV1(input, body, threadId);
    const settlement = value === null ? { kind: 'refused' as const }
      : projectTriageSourceWriteSettlementV1(await execute(value), readResult);
    if (settlement?.kind === 'applied') { void onReplied(); return { status: 'done' }; }
    // A press that was taken back wrote nothing and says nothing.
    if (settlement === null) return { status: 'failed', message: '' };
    const said = describeUnsettledTriageSourceWriteV1(settlement, 'GitHub', text);
    const message = [said.title, said.description].filter(Boolean).join(' ');
    // One that waits for somebody's yes will still be written, so it isn't offered a second time either.
    return { status: settlement.kind === 'uncertain' || settlement.kind === 'approval' ? 'uncertain' : 'failed', message };
  };
  const send = fix === null || head === undefined ? undefined : (ids: readonly string[], instruction: string) => fix.send({
    repository: collisionScope,
    ...(repositoryLabel === undefined ? {} : { repositoryLabel }),
    pullRequestNumber: Number(entryId),
    head,
    comments: open.filter((thread) => ids.includes(thread.id)).map((thread) => threadForFix(thread, unknownAuthor)),
    words: instruction,
  });

  return (
    <CommentWalk
      comments={comments}
      sourceName="GitHub"
      sourceKind="github"
      subject={`#${entryId}`}
      {...(fix?.recipient === undefined ? {} : { recipient: fix.recipient })}
      onReply={reply}
      {...(replyUnavailableReason === null ? {} : { replyUnavailableReason })}
      {...(send === undefined ? {} : { onFix: send })}
      {...(keep === undefined ? {} : { keep })}
      testID="github-comment-walk"
    />
  );
}

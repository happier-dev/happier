import * as React from 'react';

import { resolveTriageCrossCopyContext } from './crossCopyContext.js';

/** The pull request comments a person wants fixed, as their source reads them now. */
export type TriagePullRequestCommentFixV1 = Readonly<{
  repository: string;
  repositoryLabel?: string;
  pullRequestNumber: number;
  head: string;
  comments: readonly Readonly<{
    id: string;
    author?: string;
    authorIsBot?: boolean;
    /** The comment with everything answered to it, as Markdown. */
    text: string;
    path?: string;
    line?: number;
    link?: string;
  }>[];
  /** What the person tells the agent, which the message begins with. */
  words: string;
}>;

/** `message` says in the person's words why it isn't known to be with an agent. */
export type TriageCommentFixResultV1 =
  | Readonly<{ status: 'done' }>
  | Readonly<{ status: 'uncertain' | 'failed'; message: string }>;

/** The page's own Fix, for comments: the agent behind the pull request gets them, or the person chooses who does. */
export type TriageCommentFixHostV1 = Readonly<{
  /** Who gets them, absent while nobody is known. */
  recipient?: Readonly<{ label: string; agentId?: string }>;
  /** Finds out who gets them. Asked for only where there are comments to fix. */
  activate(): void;
  send(input: TriagePullRequestCommentFixV1): Promise<TriageCommentFixResultV1>;
}>;

/** The page installing this and the source detail reading it are separate plugin artifacts; see `crossCopyContext.ts`. */
const TriageCommentFixContext = resolveTriageCrossCopyContext<TriageCommentFixHostV1 | null>(
  Symbol.for('happier.triageSources.privateCommentFixContext.v1'), null);

export const TriageCommentFixProvider = TriageCommentFixContext.Provider;

/** Null where the page can't start a fix. `wanted` says that there is something to fix. */
export function useTriageCommentFix(wanted: boolean): TriageCommentFixHostV1 | null {
  const host = React.useContext(TriageCommentFixContext);
  const activate = host?.activate;
  React.useEffect(() => { if (wanted) activate?.(); }, [activate, wanted]);
  return host;
}

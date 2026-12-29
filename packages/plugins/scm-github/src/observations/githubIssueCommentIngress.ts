import type { ConversationNormalizedIngressV1, ConversationObservationV1 } from '@happier-dev/channels-protocol/v1';
import type { GithubChannelProviderConfigV1 } from './githubProviderContracts.js';

export type GithubIssueCommentRecordV1 = Readonly<{
  id: string;
  body: string | null;
  createdAtIso: string;
  updatedAtIso: string;
  issueNumber: number;
  actor: Readonly<{
    id: string | null;
    label?: string;
    kind: 'human' | 'bot' | 'unknown';
  }>;
}>;

export type GithubIssueRecordV1 = Readonly<{
  id: string;
  number: number;
  title?: string;
  kind: 'githubIssue' | 'githubPullRequest';
}>;

export function githubIssueEndpointId(repositoryId: string, issue: GithubIssueRecordV1): string {
  return `github:repository:${repositoryId}:issue:${issue.id}:number:${issue.number}`;
}

export function githubIssueCommentOccurrenceId(repositoryId: string, commentId: string): string {
  return `github:repository:${repositoryId}:issue-comment:${commentId}`;
}

export function projectGithubIssueCommentIngress({ config, issue, comment, transport, unsupportedEdit, authorEdit, repositoryWriteAccess }: Readonly<{
  config: GithubChannelProviderConfigV1;
  issue: GithubIssueRecordV1;
  comment: GithubIssueCommentRecordV1;
  transport: ConversationObservationV1['transport'] & { kind: 'poll' | 'webhook' };
  unsupportedEdit: boolean;
  /** Set when the author's own change of a pull request comment is feedback of its own. */
  authorEdit?: boolean;
  repositoryWriteAccess?: boolean | null;
}>): ConversationNormalizedIngressV1 {
  const updatedAtMs = Date.parse(comment.updatedAtIso);
  const shell = {
    v: 1 as const,
    occurrenceId: `${githubIssueCommentOccurrenceId(config.repository.repositoryId, comment.id)}${authorEdit ? `:edit:${updatedAtMs}` : ''}`,
    occurredAt: authorEdit ? updatedAtMs : Date.parse(comment.createdAtIso),
    transport,
    endpoint: {
      kind: issue.kind,
      audience: 'shared' as const,
      id: githubIssueEndpointId(config.repository.repositoryId, issue),
      label: issue.title === undefined ? `#${issue.number}` : `#${issue.number} ${issue.title}`,
      parentId: config.repository.repositoryId,
      parentLabel: config.repository.nameWithOwner,
    },
    actor: {
      principalId: comment.actor.id,
      ...(comment.actor.label === undefined ? {} : { label: comment.actor.label }),
      kind: comment.actor.kind,
      isIntegrationSelf: comment.actor.id === config.integrationPrincipal.id,
    },
    message: {
      id: comment.id,
      revision: comment.updatedAtIso,
      // GitHub comment text does not carry authenticated mention or reply addressing.
      addressingEvidence: 'none' as const,
      contentProvenance: 'original' as const,
      providerTimestamp: updatedAtMs,
    },
  };
  if (unsupportedEdit && issue.kind !== 'githubPullRequest') {
    return { kind: 'routableNonAdmission', shell, reason: 'unsupportedEdit' };
  }
  if (comment.body === null) return { kind: 'routableNonAdmission', shell, reason: 'unsupportedContent' };
  return {
    kind: 'fullText',
    observation: {
      ...shell,
      ...(issue.kind === 'githubPullRequest' ? { scopedTriggerKind: 'prComment' } : {}),
      actor: { ...shell.actor, ...(repositoryWriteAccess === undefined ? {} : { repositoryWriteAccess }) },
      message: { ...shell.message, text: comment.body },
    },
  };
}

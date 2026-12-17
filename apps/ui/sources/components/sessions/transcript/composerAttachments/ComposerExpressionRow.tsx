import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { PostedExpressionList } from '@/components/expressions/PostedExpressionList';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { resolveTranscriptMessageServerId } from '../source/resolveTranscriptMessageServerId';
import type { TranscriptComposerExpression } from './messageComposerAttachments';

export type ComposerExpressionRowProps = Readonly<{
  sessionId: string;
  serverId?: string | null;
  messageId: string;
  expressions: readonly TranscriptComposerExpression[];
}>;

/**
 * Posted expressions (`COMPOSER_EXPRESSION_ATTACHMENT_V1`) in a committed Session row, read under the Session
 * Home's Account. Generic plugin attachments never reach this row.
 */
export const ComposerExpressionRow = React.memo(
  (props: ComposerExpressionRowProps) => {
    if (props.expressions.length === 0) return null;
    return <ComposerExpressionList {...props} />;
  },
);

function ComposerExpressionList(props: ComposerExpressionRowProps) {
  const { theme } = useUnistyles();
  const homeServerId = props.expressions.some(({ expression }) => expression.kind === 'pack_asset')
    ? resolveTranscriptMessageServerId(
        props.sessionId,
        props.serverId,
        getAppliedActiveServerSnapshot().serverId,
      )
    : null;
  const { binding } = useServerCredentialAccountScopeBinding(homeServerId);
  const expressions = React.useMemo(
    () =>
      props.expressions.map(({ instanceId, expression }) => ({
        key: instanceId,
        testID: `transcript-composer-expression:${props.messageId}:${instanceId}`,
        expression,
      })),
    [props.expressions, props.messageId],
  );
  return (
    <PostedExpressionList
      expressions={expressions}
      accountLifetime={binding}
      style={{ marginTop: theme.space.s8 }}
    />
  );
}

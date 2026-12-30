import { buildShellCommand } from '@happier-dev/agents/process/shellCommand';

import type { PendingQueueV2DeliveryStatusEntry } from '@/api/session/pendingQueueV2Transport';

import type { SemanticTranscriptItem } from './semanticTranscriptItem';

export function describeUncertainInputChoices(params: Readonly<{
  sessionId: string;
  localId: string;
  canSendAsNew?: true;
}>): string {
  const identifierArgs = (flag: string, value: string) => {
    if (/[\u0000\r\n]/u.test(value)) return [flag + '-json', JSON.stringify(value)];
    if (value.startsWith('--')) return [flag + '=' + value];
    return [flag, value];
  };
  const identifiers = [
    ...identifierArgs('--session-id', params.sessionId),
    ...identifierArgs('--local-id', params.localId),
  ];
  const command = (name: string) => {
    const args = ['happier', 'session', 'pending', name, ...identifiers];
    return args.every(arg => /^[A-Za-z0-9._:-]+$/u.test(arg))
      ? args.join(' ')
      : buildShellCommand(args, process.platform === 'win32' ? 'powershell' : 'posix');
  };
  return [
    'A message may already have reached the agent. Later messages wait until you choose:',
    ...(params.canSendAsNew ? [`  Send as new: ${command('send-as-new')}`] : []),
    `  Mark handled: ${command('mark-handled')}`,
    `  Dismiss: ${command('dismiss')}`,
  ].join('\n');
}

/** Pending uncertainty follows the newest transcript message until the person resolves it. */
export function projectUncertainInputItems(params: Readonly<{
  sessionId: string;
  pending: readonly PendingQueueV2DeliveryStatusEntry[];
  includeRaw: boolean;
}>): readonly SemanticTranscriptItem[] {
  return params.pending.flatMap(({ localId, deliveryStatus, canSendAsNew, createdAt }) => {
    if (deliveryStatus.status !== 'blocked' || deliveryStatus.reason !== 'delivery_outcome_uncertain') return [];
    const text = describeUncertainInputChoices({ sessionId: params.sessionId, localId, canSendAsNew });
    return [{
      id: `uncertain-input:${localId}`,
      createdAt: createdAt ?? 0,
      semanticRole: 'event' as const,
      role: 'event' as const,
      kind: 'text',
      text,
      ...(params.includeRaw ? { raw: { role: 'event', content: { type: 'text', text }, meta: { source: 'runtime' } } } : {}),
    }];
  });
}

import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { hasUnsupportedParticipantTeamMessageContentV1, parseParticipantMessageV1, readParticipantRecipientRoutingIdentityV1, type ParticipantRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';

import { readCurrentAgentDefinition } from '@/agent/catalog/registry';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';

type TeamRecipient = Exclude<ParticipantRecipientRoutingIdentityV1, { kind: 'execution_run' }>;
type TeamMessage = { kind: 'team'; recipient: TeamRecipient; memberLabel?: string };
type TeamMessageSelection = TeamMessage | { kind: 'ordinary' } | { kind: 'unavailable' };

export function readParticipantTeamMessage(
  meta: Record<string, unknown> | undefined,
  explicit?: TeamRecipient,
): TeamMessageSelection {
  const envelope = meta?.happier;
  const envelopeKind = envelope && typeof envelope === 'object' && 'kind' in envelope ? envelope.kind : undefined;
  if (!explicit && envelopeKind !== 'participant_message.v1') return { kind: 'ordinary' };

  const stored = readParticipantRecipientRoutingIdentityV1(meta, 'stored');
  if (envelope !== undefined && (!stored || stored.kind === 'execution_run')) return { kind: 'unavailable' };
  const recipient = explicit ?? stored;
  if (!recipient || recipient.kind === 'execution_run') return { kind: 'unavailable' };
  if (explicit && stored && (stored.kind !== explicit.kind || stored.teamId !== explicit.teamId
    || (stored.kind === 'agent_team_member' && explicit.kind === 'agent_team_member' && stored.memberId !== explicit.memberId))) {
    return { kind: 'unavailable' };
  }
  if (hasUnsupportedParticipantTeamMessageContentV1(meta)) return { kind: 'unavailable' };
  const displayRecipient = recipient.kind === 'agent_team_member' && envelope && typeof envelope === 'object' && 'payload' in envelope
    ? parseParticipantMessageV1(envelope.payload)?.recipient
    : undefined;
  const memberLabel = displayRecipient?.kind === 'agent_team_member' ? displayRecipient.memberLabel : undefined;
  return { kind: 'team', recipient, ...(memberLabel === undefined ? {} : { memberLabel }) };
}

export function readParticipantTeamMessageTool(metadata: unknown): string | undefined {
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  return agentId ? readAgentSessionCapabilities(readCurrentAgentDefinition(agentId))?.agentTeamMessageTool : undefined;
}

export function formatParticipantTeamPrompt(tool: string, message: TeamMessage, text: string): string {
  const { recipient, memberLabel } = message;
  const team = JSON.stringify(recipient.teamId);
  let destination = `every teammate in team ${team}`;
  if (recipient.kind === 'agent_team_member') {
    const id = JSON.stringify(recipient.memberId);
    const teammate = memberLabel === undefined ? id : `${JSON.stringify(memberLabel)} (id ${id})`;
    destination = `teammate ${teammate} in team ${team}`;
  }
  // Keep the user's text separate from other prompts in the same queue batch.
  let fenceLength = 3;
  for (const run of text.matchAll(/~+/g)) fenceLength = Math.max(fenceLength, run[0].length + 1);
  const fence = '~'.repeat(fenceLength);
  return [
    'You are the lead agent coordinating an Agent Team.',
    `Use ${tool} to pass the user’s message to ${destination}, word for word.`,
    'Do not answer the user directly. Forward only the text inside the fence under “User message:”, including a leading slash.',
    '',
    'User message:',
    fence,
    text,
    fence,
  ].join('\n');
}

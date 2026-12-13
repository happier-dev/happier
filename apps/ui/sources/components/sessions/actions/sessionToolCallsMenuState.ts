import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { TranscriptToolCalls } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';

import { resolveTranscriptToolVisibility } from '@/components/sessions/transcript/resolveTranscriptToolVisibility';
import { t } from '@/text';

import type { SessionActionTarget } from './sessionActionTypes';
import { SESSION_TOOL_CALLS_MENU_CHOICES } from './sessionActionIds';

export function resolveSessionToolCallsMenuState(
  params: Readonly<{
    target: Pick<SessionActionTarget, 'session' | 'toolCallsOverride'>;
    accountToolCalls?: TranscriptToolCalls;
  }>,
) {
  const override = params.target.toolCallsOverride ?? null;
  const isBot = readSessionBotV1(params.target.session.metadata?.bot)?.kind === 'bot';
  const { toolCalls } = resolveTranscriptToolVisibility({
    sessionOverride: override ?? undefined,
    isBot,
    accountToolCalls: params.accountToolCalls,
  });
  return {
    subtitle: override !== null || isBot || params.accountToolCalls !== undefined
      ? t(`session.toolCallActions.${toolCalls}`)
      : t('session.toolCallActions.useDefault'),
    choices: SESSION_TOOL_CALLS_MENU_CHOICES.map((choice) => ({
      id: choice.id,
      checked: choice.toolCalls === override,
      title: choice.toolCalls === null
        ? t('session.toolCallActions.useDefault')
        : t(`session.toolCallActions.${choice.toolCalls}`),
    })),
  };
}

export function readSessionToolCallsMenuChoice(id: string) {
  return SESSION_TOOL_CALLS_MENU_CHOICES.find((choice) => choice.id === id);
}

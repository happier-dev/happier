import * as React from 'react';
import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { openSessionAuthoringAction, type SessionAuthoringOpenOutcome } from '@/sync/ops/actions/sessionAuthoringActions';
import { t } from '@/text';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { randomUUID } from '@/platform/randomUUID';

import { useBotTemplateTry, type BotTemplateTryTarget } from './templates/useBotTemplateTry';

/** A new Bot is an ordinary editable draft that is born a Bot; only the composer's Send creates it. */
export const NEW_BOT_SEED = {
  initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
} as const;

/** The one "New bot" entry for every surface (Bots roster, Bots menu, empty states). */
export async function openNewBotDraft(
  lifetime: ServerAccountScopeLifetime,
  executeAction?: ReturnType<typeof useMountedActionExecution>['execute'],
  /** A face the new Bot starts with (a pet from "Use as a Bot's face…", R12 §10; its seed is still the draft's unless it names one). */
  face?: SessionBotFaceV1,
  /** The person's description of the job starts the first message and the Bot's instructions. */
  firstMessage?: string,
  /** The name it starts with; the person can change it on the draft. */
  name?: string,
  /** The draft already previewed by Try, if this press comes from the own-words detail. */
  draftId?: string,
): Promise<SessionAuthoringOpenOutcome> {
  // Bot authoring needs its mounted approval custodian; the authoring owner shows a refusal or a waiting approval.
  if (!executeAction) return { kind: 'unavailable', reason: 'client_unavailable' };
  const seed = {
    ...(face ? { initialSessionFacts: { ...NEW_BOT_SEED.initialSessionFacts, botFace: face } } : NEW_BOT_SEED),
    ...(name ? { sessionName: name } : {}),
    ...(firstMessage ? { prompt: firstMessage } : {}),
  };
  return openSessionAuthoringAction({ seed }, lifetime, {
    executeAction: firstMessage ? (actionId, input, operation) => executeAction(actionId, input, {
      ...operation,
      executorOptions: { sessionAuthoringPresentation: {
        ...(draftId ? { createDraftId: () => draftId } : {}),
        instructionsDraft: {
          title: t('sessionInstructions.title'),
          markdown: buildOwnWordsBotInstructions(firstMessage),
        },
      } },
    }) : executeAction,
  });
}

/** The proposed setup is the same setup Make opens. Only ask may run it. */
export function useOwnWordsBotTry({ scope, words, target, getSignal }: Readonly<{
  scope: ServerAccountScope | null;
  words: string;
  target: BotTemplateTryTarget | undefined;
  getSignal?: () => AbortSignal;
}>) {
  const draftId = React.useMemo(() => scope && words ? randomUUID() : null, [words, scope]);
  const draft = React.useMemo(() => scope && draftId ? {
    scope, address: { kind: 'newSession' as const, draftId }, releaseKey: draftId,
  } : null, [scope, draftId]);
  const tryIt = useBotTemplateTry({
    templateKey: draft?.releaseKey ?? null,
    draft,
    instructions: buildOwnWordsBotInstructions(words),
    target,
    getSignal,
  });
  return { draftId, tryIt: scope && tryIt ? { ...tryIt, payerAccountId: scope.accountId } : undefined };
}

const BOT_FIRST_LOOK_INSTRUCTIONS = `On the first task, start by reading the sources that are relevant and available to you. Name a source as read only after you have successfully read its contents. Say what you couldn't read. Use only items, counts and examples you observed.

If you found items to sort, make a few useful groups, usually no more than six. Give each a name, a count, one example and a state: known (you know how to handle it), needsYou (it calls for the person's decision), or asks (you ask each time). Use session.board.item.upsert with a countedGroups visual in the transcript. Look up the Action's inputs with action_spec_get if needed. Follow the groups with two or three sentences about what you found. If the visual is unavailable, include the groups and their counts in the text.

Then ask at most one question about a decision or input you actually need. Use session.needs_you.raise with a single question. If you offer choices, allow an answer in the person's own words (allowCustom: true). Set lasting only for an answer that could become a standing instruction. Use wait if blocked, or continue with an explicit assumption if safe. If the question Action is unavailable, ask the question once in text.`;

export function buildOwnWordsBotInstructions(words: string, templateInstructions?: string): string {
  if (!templateInstructions) return `${words}\n\n${BOT_FIRST_LOOK_INSTRUCTIONS}`;
  if (templateInstructions.includes(BOT_FIRST_LOOK_INSTRUCTIONS)) return `${words}\n\n${templateInstructions}`;
  return `${words}\n\n${templateInstructions}\n\n${BOT_FIRST_LOOK_INSTRUCTIONS}`;
}

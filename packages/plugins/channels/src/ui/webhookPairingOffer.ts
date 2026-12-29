import * as React from 'react';
import { usePluginHostApi } from '@happier-dev/plugin-ui';
import type { ConversationPairingCreateResultV1, ConversationResolvedEndpointV1 } from '@happier-dev/channels-protocol/v1';
import { isPluginActionApprovalRequestCreated, type PluginActionInputById, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { readTelegramPairingLink } from '../pairingLink';

export type WebhookPairing = NonNullable<Extract<ConversationPairingCreateResultV1, { kind: 'created' }>['webhookPairing']>;
const UPDATE = 'plugin.webhook.endpoint.routingPolicy.update';
type PairingStep = Extract<PluginActionInputById[typeof UPDATE], { pairing: unknown }>['pairing'];

/**
 * What the Home does with a message that carries the current code. `chat` means an earlier message already chose the
 * one place it admits; the person can replace it until they confirmed it.
 */
export type WebhookPairingOfferState =
  | Readonly<{ kind: 'accepts' | 'offering' | 'failed' }>
  | Readonly<{ kind: 'chat'; chatId: string; confirmed: boolean }>;

const ACCEPTS: WebhookPairingOfferState = { kind: 'accepts' };

/**
 * A webhook connection's Home drops every message until the person at the App tells it which code to wait for. A step
 * counts only with the rule the Home answers, and repeating one after a lost answer changes nothing.
 */
export function useWebhookPairingOffer(signal: AbortSignal) {
  const hostApi = usePluginHostApi();
  const [state, setState] = React.useState<WebhookPairingOfferState>(ACCEPTS);
  const latest = React.useRef(0);

  const take = React.useCallback(async (webhookEndpointId: string, pairing: PairingStep) => {
    const answer = await hostApi.executeAction(UPDATE, { webhookEndpointId, pairing });
    if (!isPluginActionApprovalRequestCreated(answer)) return answer.routingPolicy;
    // Someone who wants to be asked first: the step is done when they approved it, not when the request exists.
    const { bytes } = await hostApi.readResource({
      hostRead: 'approval.result', input: { artifactId: answer.artifactId, actionId: UPDATE },
    }, { signal });
    const { result } = JSON.parse(new TextDecoder().decode(bytes)) as {
      result: Readonly<{ ok: true; result: PluginActionResultById[typeof UPDATE] }> | Readonly<{ ok: false; errorCode: string }>;
    };
    if (!result.ok) throw new Error(result.errorCode);
    return result.result.routingPolicy;
  }, [hostApi, signal]);

  const offer = React.useCallback(async (input: Readonly<{
    pairing: WebhookPairing | undefined;
    deepLinkUrl: string | null;
    expiresAt: number;
    /** The person's explicit "not this person". */
    replacePairedSender?: true;
  }>) => {
    const request = ++latest.current;
    const settle = (next: WebhookPairingOfferState) => { if (latest.current === request) setState(next); };
    if (input.pairing === undefined) return settle(ACCEPTS);
    const telegramLink = readTelegramPairingLink(input.deepLinkUrl);
    setState({ kind: 'offering' });
    try {
      const policy = await take(input.pairing.webhookEndpointId, {
        kind: 'offerCode', codeDigest: input.pairing.codeDigest, expiresAtMs: input.expiresAt,
        ...(telegramLink === null ? {} : { botUsername: telegramLink.botUsername }),
        ...(input.replacePairedSender === undefined ? {} : { replacePairedSender: input.replacePairedSender }),
      });
      settle(policy.kind === 'telegramSenderAllowListV1' ? { kind: 'chat', chatId: policy.chatId, confirmed: true }
        : 'pairedChatId' in policy ? { kind: 'chat', chatId: policy.pairedChatId, confirmed: false } : ACCEPTS);
    } catch {
      settle({ kind: 'failed' });
    }
  }, [take]);

  /** The person approved this chat: from here on only the allowed-sender list changes it. */
  const confirm = React.useCallback(async (pairing: WebhookPairing | undefined, endpoint: ConversationResolvedEndpointV1, senderId: string): Promise<boolean> => {
    if (pairing === undefined) return true;
    try {
      await take(pairing.webhookEndpointId, endpoint.audience === 'direct'
        ? { kind: 'confirm', chatId: endpoint.id }
        : { kind: 'confirm', endpointId: endpoint.id, senderId });
      return true;
    } catch {
      return false;
    }
  }, [take]);

  return { state, offer, confirm };
}

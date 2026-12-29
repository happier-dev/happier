import * as React from 'react';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  PluginWebhookEditableRoutingPolicyV1Schema,
  PluginWebhookEndpointReadResultV1Schema,
  PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import type { PluginWebhookAdministrationHttpClient } from '@/sync/api/plugins/webhooks/endpointActions';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

type EditablePolicy = ReturnType<
  typeof PluginWebhookEditableRoutingPolicyV1Schema.parse
>;
type EditableKind = EditablePolicy['kind'];

export type WebhookAllowedSendersState =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'error' }>
  /** The endpoint's webhook type has no sender check (signed by its provider). */
  | Readonly<{ kind: 'unchecked'; revision: number }>
  /** A sender list exists but is set by its channel's own setup (Telegram), not edited here. */
  | Readonly<{ kind: 'managed'; revision: number }>
  | Readonly<{
      kind: 'ready';
      policyKind: EditableKind;
      revision: number;
      senders: readonly string[];
    }>;

/** The read's sender facts, decided by the server: which list this endpoint accepts and what it holds now. */
export function projectWebhookAllowedSenders(
  read: ReturnType<typeof PluginWebhookEndpointReadResultV1Schema.parse>,
): Extract<WebhookAllowedSendersState, { revision: number }> {
  const policyKind = read.senderPolicyKind;
  if (!policyKind) return { kind: 'unchecked', revision: read.revision };
  // Editable kinds are the protocol's editable policy union; parsing an empty list asks it without a copied list.
  const editable = PluginWebhookEditableRoutingPolicyV1Schema.safeParse({
    kind: policyKind,
    allowedSenderIds: [],
  });
  if (!editable.success || (policyKind === 'telegramSenderAllowListV1'
    && (read.routingPolicy?.kind !== policyKind || !read.routingPolicy.chatId.startsWith('-')))) {
    return { kind: 'managed', revision: read.revision };
  }
  const stored =
    read.routingPolicy?.kind === editable.data.kind
      ? read.routingPolicy.allowedSenderIds
      : [];
  return {
    kind: 'ready',
    policyKind: editable.data.kind,
    revision: read.revision,
    senders: stored,
  };
}

export type WebhookSenderDraftProblem = 'wildcard' | 'invalid' | 'duplicate';

/** Checks one typed sender against the endpoint's list kind before anything is sent. */
export function checkWebhookSenderDraft(
  params: Readonly<{
    policyKind: EditableKind;
    senders: readonly string[];
    draft: string;
  }>,
):
  | Readonly<{ ok: true; sender: string }>
  | Readonly<{ ok: false; problem: WebhookSenderDraftProblem }> {
  const sender = params.draft.trim();
  if (sender.includes('*')) return { ok: false, problem: 'wildcard' };
  const parsed = PluginWebhookEditableRoutingPolicyV1Schema.safeParse({
    kind: params.policyKind,
    allowedSenderIds: [sender],
  });
  if (!parsed.success) return { ok: false, problem: 'invalid' };
  // Email addresses compare without case, as the server stores and matches them.
  const same =
    params.policyKind === 'emailSenderAllowListV1'
      ? (existing: string) => existing.toLowerCase() === sender.toLowerCase()
      : (existing: string) => existing === sender;
  if (params.senders.some(same)) return { ok: false, problem: 'duplicate' };
  return { ok: true, sender };
}

function placeholderFor(kind: EditableKind): string {
  switch (kind) {
    case 'telegramSenderAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.telegramPlaceholder',
      );
    case 'emailSenderAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.emailPlaceholder',
      );
    case 'slackSenderAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.slackPlaceholder',
      );
    case 'discordSenderAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.discordPlaceholder',
      );
    case 'linearActorAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.linearPlaceholder',
      );
  }
}

function problemText(
  kind: EditableKind,
  problem: WebhookSenderDraftProblem,
): string {
  if (problem === 'wildcard')
    return t('settingsPlugins.webhookAdministration.allowedSenders.wildcard');
  if (problem === 'duplicate')
    return t('settingsPlugins.webhookAdministration.allowedSenders.duplicate');
  switch (kind) {
    case 'telegramSenderAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.telegramInvalid',
      );
    case 'emailSenderAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.emailInvalid',
      );
    case 'slackSenderAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.slackInvalid',
      );
    case 'discordSenderAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.discordInvalid',
      );
    case 'linearActorAllowListV1':
      return t(
        'settingsPlugins.webhookAdministration.allowedSenders.linearInvalid',
      );
  }
}

/**
 * The open "Allowed senders" body of one endpoint. Mounted only while open, so the endpoint read runs when the
 * person asks for it, never on page load. Each change replaces the list under the read's revision; a refused
 * change re-reads, and a newer revision there means someone else changed the list first.
 */
export const WebhookAllowedSenders = React.memo(function WebhookAllowedSenders(
  props: Readonly<{
    webhookEndpointId: string;
    endpointRevision: number;
    client: PluginWebhookAdministrationHttpClient;
    disabled: boolean;
    onRevision: (revision: number) => void;
  }>,
) {
  const { client, webhookEndpointId, endpointRevision, onRevision } = props;
  const [state, setState] = React.useState<WebhookAllowedSendersState>({
    kind: 'loading',
  });
  const [draft, setDraft] = React.useState('');
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState<string | null>(null);
  const mounted = React.useRef(true);
  React.useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const read =
    React.useCallback(async (expectedRevision: number): Promise<WebhookAllowedSendersState> => {
      try {
        const next = projectWebhookAllowedSenders(
          PluginWebhookEndpointReadResultV1Schema.parse(
            await client.executeAction('plugin.webhook.endpoint.read', {
              webhookEndpointId,
            }),
          ),
        );
        if (mounted.current) {
          setState((current) =>
            'revision' in current && current.revision > next.revision ? current : next,
          );
        }
        return next;
      } catch {
        if (mounted.current) {
          setState((current) =>
            'revision' in current && current.revision > expectedRevision ? current : { kind: 'error' },
          );
        }
        return { kind: 'error' };
      }
    }, [client, webhookEndpointId]);

  const readIfStale = React.useEffectEvent(() => {
    if (!('revision' in state) || state.revision < endpointRevision) void read(endpointRevision);
  });

  React.useEffect(() => {
    readIfStale();
  }, [read, endpointRevision]);

  const write = React.useCallback(
    async (
      current: Extract<WebhookAllowedSendersState, { kind: 'ready' }>,
      senders: readonly string[],
      operation: string,
    ): Promise<boolean> => {
      setSaving(operation);
      setProblem(null);
      try {
        const result =
          PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema.parse(
            await client.executeAction(
              'plugin.webhook.endpoint.routingPolicy.update',
              {
                webhookEndpointId,
                expectedRevision: current.revision,
                routingPolicy: {
                  kind: current.policyKind,
                  allowedSenderIds: senders,
                },
              },
            ),
          );
        const { routingPolicy: saved } = result;
        if (saved.kind !== current.policyKind) throw new Error('Unexpected webhook sender policy');
        if (!mounted.current) return true;
        setState({
          kind: 'ready',
          policyKind: saved.kind,
          revision: result.revision,
          senders: saved.allowedSenderIds,
        });
        onRevision(result.revision);
        return true;
      } catch (error) {
        if (
          error instanceof HappyError &&
          isActionApprovalDeclinedErrorCode(error.code)
        )
          return false;
        const fresh = await read(current.revision);
        if (!mounted.current) return false;
        const changedElsewhere =
          fresh.kind === 'ready' && fresh.revision !== current.revision;
        if (changedElsewhere) onRevision(fresh.revision);
        setProblem(
          changedElsewhere
            ? t('settingsPlugins.webhookAdministration.allowedSenders.conflict')
            : t(
                'settingsPlugins.webhookAdministration.allowedSenders.saveFailed',
              ),
        );
        return false;
      } finally {
        if (mounted.current) setSaving(null);
      }
    },
    [client, onRevision, read, webhookEndpointId],
  );

  if (state.kind === 'loading') {
    return (
      <Item
        testID={`settings.plugins.webhooks.endpoint.${webhookEndpointId}.allowedSenders.loading`}
        title={t('common.loading')}
        loading
        mode="info"
        showChevron={false}
      />
    );
  }
  if (state.kind === 'error') {
    return (
      <Item
        testID={`settings.plugins.webhooks.endpoint.${webhookEndpointId}.allowedSenders.loadError`}
        title={t(
          'settingsPlugins.webhookAdministration.allowedSenders.loadError',
        )}
        detail={t('common.retry')}
        onPress={() => {
          setState({ kind: 'loading' });
          void read(endpointRevision);
        }}
        showChevron={false}
      />
    );
  }
  if (state.kind === 'unchecked' || state.kind === 'managed') {
    return (
      <Item
        testID={`settings.plugins.webhooks.endpoint.${webhookEndpointId}.allowedSenders.${state.kind}`}
        title={
          state.kind === 'unchecked'
            ? t(
                'settingsPlugins.webhookAdministration.allowedSenders.uncheckedTitle',
              )
            : t(
                'settingsPlugins.webhookAdministration.allowedSenders.managedTitle',
              )
        }
        subtitle={
          state.kind === 'unchecked'
            ? t(
                'settingsPlugins.webhookAdministration.allowedSenders.uncheckedSubtitle',
              )
            : t(
                'settingsPlugins.webhookAdministration.allowedSenders.managedSubtitle',
              )
        }
        subtitleLines={0}
        mode="info"
        showChevron={false}
      />
    );
  }

  const busy = props.disabled || saving !== null;
  const add = async () => {
    const checked = checkWebhookSenderDraft({
      policyKind: state.policyKind,
      senders: state.senders,
      draft,
    });
    if (!checked.ok) {
      setProblem(problemText(state.policyKind, checked.problem));
      return;
    }
    if (await write(state, [...state.senders, checked.sender], 'add'))
      setDraft('');
  };
  const addTitle = t(
    'settingsPlugins.webhookAdministration.allowedSenders.addTitle',
  );

  return (
    <>
      {state.senders.length === 0 ? (
        <Item
          testID={`settings.plugins.webhooks.endpoint.${webhookEndpointId}.allowedSenders.empty`}
          title={t(
            'settingsPlugins.webhookAdministration.allowedSenders.emptyTitle',
          )}
          subtitle={t(
            'settingsPlugins.webhookAdministration.allowedSenders.emptySubtitle',
          )}
          subtitleLines={0}
          mode="info"
          showChevron={false}
        />
      ) : (
        state.senders.map((sender) => (
          <Item
            key={sender}
            testID={`settings.plugins.webhooks.endpoint.${webhookEndpointId}.allowedSenders.sender.${sender}`}
            title={sender}
            mode="info"
            showChevron={false}
            rightElementOutsidePressable
            rightElement={
              <IconButton
                testID={`settings.plugins.webhooks.endpoint.${webhookEndpointId}.allowedSenders.sender.${sender}.remove`}
                iconName="x"
                variant="plain"
                accessibilityLabel={t(
                  'settingsPlugins.webhookAdministration.allowedSenders.remove',
                  { sender },
                )}
                disabled={busy}
                onPress={() => {
                  void write(
                    state,
                    state.senders.filter((existing) => existing !== sender),
                    `remove:${sender}`,
                  );
                }}
              />
            }
          />
        ))
      )}
      <Item
        title={addTitle}
        showChevron={false}
        accessoryLayout="stacked"
        rightElement={
          <FieldTextInput
            testID={`settings.plugins.webhooks.endpoint.${webhookEndpointId}.allowedSenders.draft`}
            accessibilityLabel={addTitle}
            value={draft}
            onChangeText={(next) => {
              setDraft(next);
              setProblem(null);
            }}
            placeholder={placeholderFor(state.policyKind)}
            error={problem}
            autoCapitalize="none"
            autoComplete="off"
            returnKeyType="done"
            onSubmitEditing={() => {
              if (!busy && draft.trim()) void add();
            }}
            editable={!busy}
            trailing={
              <IconButton
                testID={`settings.plugins.webhooks.endpoint.${webhookEndpointId}.allowedSenders.add`}
                iconName="plus"
                variant="plain"
                size={24}
                accessibilityLabel={t(
                  'settingsPlugins.webhookAdministration.allowedSenders.add',
                )}
                disabled={busy || draft.trim() === ''}
                onPress={() => {
                  void add();
                }}
              />
            }
          />
        }
      />
    </>
  );
});

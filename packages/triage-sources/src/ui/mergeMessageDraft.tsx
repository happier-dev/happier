import * as React from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { usePluginTranslation, type PluginTranslate } from '@happier-dev/plugin-ui';
import { useScmIncludeCoAuthoredBy } from '@happier-dev/plugin-ui/hostApi';
import { TriagePreparedMergeMessageResultV1Schema, TriageSourceFailureV1Schema,
  type TriagePreparedMergeMessageV1, type TriagePullRequestOperationOfferV1 } from '@happier-dev/triage-protocol/v1';
import { hasExplicitMergeMessage, MERGE_MESSAGE_STRIPPING_UNAVAILABLE, stripAgentCoAuthorTrailers } from '../mergeMessage.js';

/** Only source offers that include the optional operand advertise this choice. */
export function triageMergeMessageChoiceOfferedV1(input: JsonValue | undefined): input is Readonly<Record<string, JsonValue>> {
  return !!input && typeof input === 'object' && !Array.isArray(input) && 'stripAgentCoAuthorTrailers' in input
    && typeof input.stripAgentCoAuthorTrailers === 'boolean';
}

export function withTriageMergeMessageChoiceV1(
  input: JsonValue,
  strip: boolean | undefined,
  preparedMessage?: TriagePreparedMergeMessageV1,
): JsonValue {
  if (strip === undefined || !triageMergeMessageChoiceOfferedV1(input)) return input;
  if (preparedMessage === undefined) {
    const body = typeof input.commitMessage === 'string' ? input.commitMessage : '';
    return { ...input, stripAgentCoAuthorTrailers: strip,
      ...(strip && hasExplicitMergeMessage(input) ? { commitMessagePreview: stripAgentCoAuthorTrailers(body) } : {}) };
  }
  const { commitTitle: _title, commitMessage: _body, ...target } = input;
  return { ...target, stripAgentCoAuthorTrailers: strip, preparedMessage,
    commitMessagePreview: stripAgentCoAuthorTrailers(preparedMessage.commitMessage) };
}

/** Read the source's default only for a blank, opt-in draft. The write consumes the reviewed result. */
export function prepareTriageMergeMessageV1(
  host: Pick<PluginUiHostApi, 'executeAction'>,
  variant: TriagePullRequestOperationOfferV1['variants'][number],
  strip: boolean | undefined,
  signal: AbortSignal,
): Promise<TriagePreparedMergeMessageV1> | undefined {
  if (strip !== true || variant.mergeMessageActionRef === undefined || !triageMergeMessageChoiceOfferedV1(variant.input)
    || hasExplicitMergeMessage(variant.input)) return undefined;
  return host.executeAction(variant.mergeMessageActionRef, {
    ...variant.input, stripAgentCoAuthorTrailers: true, prepareMergeMessage: true,
  }, { signal }).then(response => {
    const result = TriagePreparedMergeMessageResultV1Schema.safeParse(response);
    if (result.success) return result.data.message;
    const failure = response && typeof response === 'object' && 'kind' in response && response.kind === 'unavailable'
      && 'failure' in response ? TriageSourceFailureV1Schema.safeParse(response.failure) : undefined;
    throw new PluginError({
      code: failure?.success ? failure.data.code : MERGE_MESSAGE_STRIPPING_UNAVAILABLE.code,
      ...(failure?.success ? { details: { ...failure.data } } : {}),
    });
  });
}

export function triageMergeMessageToggleLabelV1(text: PluginTranslate): string {
  return text('happier.triage.operation.removeAgentCoAuthors', 'Remove agent co-author credits');
}

/** The draft's one choice: a form draws it with `Form.Toggle`, a merge menu as a checkbox row. */
export type TriageMergeMessageChoiceV1 = Readonly<{
  label: string;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}>;

/** An override belongs to this draft only. It never writes the Account preference. */
export function useTriageMergeMessageDraftV1(scope: AbortSignal | string | undefined) {
  const text = usePluginTranslation();
  const include = useScmIncludeCoAuthoredBy();
  const [selected, setSelected] = React.useState<Readonly<{ scope: typeof scope; strip: boolean }>>();
  const strip = selected && selected.scope === scope ? selected.strip : !include;
  const choice = React.useCallback((disabled: boolean): TriageMergeMessageChoiceV1 => ({
    label: triageMergeMessageToggleLabelV1(text), value: strip, disabled,
    onChange: value => setSelected({ scope, strip: value }),
  }), [text, scope, strip]);
  return { strip, choice };
}

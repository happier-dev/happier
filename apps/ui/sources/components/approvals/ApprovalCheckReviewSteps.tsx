import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  walkWorkflowBlocks,
  workflowDefinitionInvocationBlocksV1,
  type WorkflowActionFieldBindingV1,
  type WorkflowActionValueReferenceV1,
  type WorkflowBlock,
  type WorkflowDefinitionV1,
} from '@happier-dev/protocol/workflows/workflowV1';
import { scanInlineReferenceTokensV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { readWorkflowStepInputIndexV1 } from '@happier-dev/protocol/workflows/workflowComposerDocumentV1';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { HappierApprovalFirstFactContext } from '@happier-dev/plugin-ui/presentation';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { useWorkflowReferenceDefinition } from '@/components/workflows/presentation/useWorkflowReferenceDefinition';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { formatWorkflowValueReference } from '@/components/workflows/presentation/workflowValuePresentation';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { t } from '@/text';
import { localizeBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';

import { ActionApprovalFieldsCard } from './ActionApprovalFieldsCard';
import type { ApprovalFieldsPresentation } from './approvalFieldRows';
import { describeApprovalActionFields } from './approvalFieldValues';

/** What one step does, in a line: an Agent step's own instructions, a wait's note, or the Action it runs. */
function readStepConsequence(
  block: WorkflowBlock,
): Readonly<{ text: string; agent: boolean }> | null {
  if (block.kind === 'step')
    return block.document.text.trim()
      ? { text: block.document.text.trim(), agent: true }
      : null;
  if (block.kind === 'wait')
    return block.document.text.trim()
      ? { text: block.document.text.trim(), agent: false }
      : null;
  if (block.kind === 'code') return { text: block.code, agent: false };
  // A named Action step says which Action it runs; an unnamed one is already titled by it.
  if (block.kind === 'action' && block.name?.trim())
    return {
      text: workflowBlockReferenceLabel({ ...block, name: undefined }),
      agent: false,
    };
  return null;
}

/** A binding with only fixed values keeps them exactly; one that reads the Run's own values says where they come from. */
function readBinding(
  definition: WorkflowDefinitionV1,
  binding: WorkflowActionFieldBindingV1,
): Readonly<{ fixed: JsonValue } | { words: string }> {
  const words = (value: WorkflowActionValueReferenceV1) =>
    formatWorkflowValueReference(definition, value);
  switch (binding.kind) {
    case 'literal':
      return { fixed: binding.value };
    case 'list': {
      const fixed = binding.items.flatMap((item) => item.kind === 'literal' ? [item.value] : []);
      return fixed.length === binding.items.length
        ? { fixed }
        : { words: binding.items.map(words).join(', ') };
    }
    case 'object': {
      const fields = Object.entries(binding.fields);
      const fixed = fields.flatMap(([name, value]) => value.kind === 'literal' ? [[name, value.value] as const] : []);
      return fixed.length === fields.length
        ? { fixed: Object.fromEntries(fixed) }
        : { words: fields.map(([name, value]) => `${name}: ${words(value)}`).join('; ') };
    }
    case 'text': {
      const { text } = binding.document;
      let read = '';
      let offset = 0;
      for (const token of scanInlineReferenceTokensV1(text)) {
        const index = readWorkflowStepInputIndexV1(token.ref);
        const bound = index === null ? undefined : binding.input[index];
        read += text.slice(offset, token.start) + (bound === undefined ? token.label : words(bound));
        offset = token.end;
      }
      return { words: read + text.slice(offset) };
    }
    default:
      return { words: words(binding) };
  }
}

/** What an Action step is given, as its own approval would show it: the command it runs, the address it calls. */
function readStepFields(
  definition: WorkflowDefinitionV1,
  block: Extract<WorkflowBlock, { kind: 'action' }>,
): ApprovalFieldsPresentation {
  const readings = new Map(Object.entries(block.input).map(([name, binding]) => [name, readBinding(definition, binding)]));
  const actionArgs = Object.fromEntries([...readings].map(([name, reading]) =>
    [name, 'fixed' in reading ? reading.fixed : reading.words]));
  let presentation = describeApprovalActionFields({ actionId: block.actionId, actionArgs });
  const symbolicRows: ApprovalFieldsPresentation['rows'][number][] = [];
  if (presentation.unrepresentable) {
    // A structured binding is a description of a future value, so it cannot pass a concrete input projection.
    const fields = findActionSpec(block.actionId)?.inputHints?.fields ?? [];
    for (const field of fields) {
      const reading = readings.get(field.path);
      if (field.widget !== 'json' || field.required || !reading || !('words' in reading)) continue;
      delete actionArgs[field.path];
      symbolicRows.push({ kind: 'value', path: field.path, title: localizeBuiltinInputFieldTitle(field.title),
        value: reading.words, lead: true });
    }
    if (symbolicRows.length > 0) {
      const fixedPresentation = describeApprovalActionFields({ actionId: block.actionId, actionArgs });
      if (!fixedPresentation.unrepresentable) presentation = fixedPresentation;
    }
  }
  return {
    unrepresentable: null,
    rows: [...presentation.rows.map((row): ApprovalFieldsPresentation['rows'][number] => {
      const reading = readings.get(row.path);
      return reading && 'words' in reading
        ? { kind: 'value', path: row.path, title: row.title, value: reading.words, lead: true }
        : { ...row, lead: true };
    }), ...(!presentation.unrepresentable ? symbolicRows : [])],
  };
}

/**
 * A shared check's steps, opened in place on its consent card (05 S8 Review steps): each top-level step numbered with
 * what it does; an Agent step shows its full instructions and an Action step the values it is given. Steps inside a
 * container stand under it, so nothing the check runs is hidden. When the check asks again because its steps changed,
 * the changed steps are outlined and tagged.
 */
export const ApprovalCheckReviewSteps = React.memo(
  function ApprovalCheckReviewSteps(
    props: Readonly<{
      review: Readonly<{
        definition: WorkflowDefinitionV1 | null;
        status: 'idle' | 'loading' | 'failed' | 'ready';
        retry: () => void;
      }>;
      title?: string | null;
      changedBlockIds: ReadonlySet<string>;
      /** The approval's Home: a value that is one of its Sessions or Machines reads by its name. */
      serverId: string | null;
      testID?: string;
    }>,
  ) {
    const styles = stylesheet;
    const { definition, status, retry } = props.review;
    if (status === 'failed' || (status === 'ready' && !definition)) {
      return (
        <View
          style={styles.line}
          testID={props.testID}
        >
          <Text variant="meta" style={styles.secondary}>
            {t('workflows.triggers.checks.reviewStepsFailed')}
          </Text>
          <TextLinkButton
            label={t('common.retry')}
            size="meta"
            onPress={retry}
          />
        </View>
      );
    }
    if (!definition) {
      return (
        <View style={styles.loading} testID={props.testID}>
          <ActivitySpinner size="small" />
        </View>
      );
    }
    return (
      <View style={styles.list} testID={props.testID}>
        {props.title ? <Text variant="body" emphasis="medium">{props.title}</Text> : null}
        {workflowDefinitionInvocationBlocksV1(definition).map((block, index) => {
          const [, ...inside] = walkWorkflowBlocks([block], 'execution');
          const isChanged = (id: string) => props.changedBlockIds.has(id);
          const changed = isChanged(block.id);
          const stepTestID = (id: string) => props.testID
            ? `${props.testID}:step:${id}${isChanged(id) ? ':changed' : ''}` : undefined;
          return (
            <View
              key={block.id}
              style={[styles.step, (changed || inside.some(({ id }) => isChanged(id))) && styles.changed]}
              testID={stepTestID(block.id)}
            >
              <Text variant="meta" style={[styles.secondary, styles.ordinal]}>
                {index + 1}
              </Text>
              <View style={styles.stepBody}>
                <ReviewStepTitle block={block} changed={changed} emphasis="medium" />
                <ReviewStepBody definition={definition} block={block} serverId={props.serverId} />
                {inside.map((inner) => (
                  <View key={inner.id} style={styles.inner} testID={stepTestID(inner.id)}>
                    <ReviewStepTitle block={inner} changed={isChanged(inner.id)} />
                    <ReviewStepBody definition={definition} block={inner} serverId={props.serverId} />
                  </View>
                ))}
              </View>
            </View>
          );
        })}
      </View>
    );
  },
);

export function ApprovalCheckChildReviewSteps(props: Readonly<{
  sourceKey: string;
  changedBlockIds: ReadonlySet<string>;
  accountLifetime: ServerAccountScopeLifetime | null;
  serverId: string | null;
  testID?: string;
}>) {
  const review = useWorkflowReferenceDefinition(props.sourceKey, true, props.accountLifetime);
  return <ApprovalCheckReviewSteps review={review} title={review.title} changedBlockIds={props.changedBlockIds}
    serverId={props.serverId} testID={props.testID} />;
}

function ReviewStepTitle(props: Readonly<{ block: WorkflowBlock; changed: boolean; emphasis?: 'medium' }>) {
  const styles = stylesheet;
  return (
    <View style={styles.titleLine}>
      <Text variant="body" emphasis={props.emphasis} style={styles.title}>
        {workflowBlockReferenceLabel(props.block)}
      </Text>
      {props.changed ? (
        <Text variant="micro" emphasis="medium" style={styles.tag}>
          {t('workflows.triggers.checks.stepChanged')}
        </Text>
      ) : null}
    </View>
  );
}

/** What one step does, under its name. */
function ReviewStepBody(props: Readonly<{ definition: WorkflowDefinitionV1; block: WorkflowBlock; serverId: string | null }>) {
  const { definition, block } = props;
  const styles = stylesheet;
  const consequence = readStepConsequence(block);
  const fields = React.useMemo(
    () => block.kind === 'action' ? readStepFields(definition, block) : null,
    [definition, block],
  );
  return (
    <>
      {consequence ? (
        <Text
          variant={consequence.agent ? 'body' : 'meta'}
          style={consequence.agent ? styles.primary : styles.secondary}
        >
          {consequence.text}
        </Text>
      ) : null}
      {consequence?.agent ? (
        <Text variant="meta" style={styles.secondary}>
          {t('workflows.triggers.checks.agentStepNote')}
        </Text>
      ) : null}
      {fields && fields.rows.length > 0 ? (
        // These facts are the check's, not the prompt's deciding fact its phone tray keeps in view.
        <HappierApprovalFirstFactContext.Provider value={null}>
          <ActionApprovalFieldsCard presentation={fields} serverId={props.serverId} technical="diagnostics" collapsed />
        </HappierApprovalFirstFactContext.Provider>
      ) : null}
    </>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  list: { gap: theme.space.s6 },
  loading: { alignItems: 'flex-start', paddingVertical: theme.space.s4 },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: theme.space.s8,
  },
  secondary: { color: theme.colors.text.secondary },
  step: {
    flexDirection: 'row',
    gap: theme.space.s10,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s8,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface.base,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.subtle,
  },
  // The step that changed since it was allowed: the stronger ink edge, never a status colour (it asks, it is not failing).
  changed: { borderColor: theme.colors.border.strong },
  ordinal: { fontVariant: ['tabular-nums'] },
  stepBody: { flex: 1, gap: theme.space.s2 },
  inner: { gap: theme.space.s2, paddingTop: theme.space.s6 },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: theme.space.s8,
  },
  title: { flexShrink: 1, color: theme.colors.text.primary },
  primary: { color: theme.colors.text.primary },
  tag: {
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s6,
    borderRadius: theme.borderRadius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.strong,
  },
}));

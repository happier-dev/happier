import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { referenceChipFill } from '@/components/ui/referenceChip/referenceChipFill';
import { useComposerFieldTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { Typography } from '@/constants/Typography';
import { AGENT_INPUT_NATIVE_FIELD_PADDING_Y } from './agentInputChromeStyles';

import {
  splitAgentInputDocumentPreviewText,
  type AgentInputDocumentPreviewReference,
  type AgentInputDocumentPreviewTextProps,
} from './agentInputDocumentPreviewTypes';

const styles = StyleSheet.create((theme) => ({
  text: {
    ...Typography.default(),
    color: theme.colors.input.text,
    paddingVertical: AGENT_INPUT_NATIVE_FIELD_PADDING_Y,
  },
  outsideField: {
    paddingVertical: 0,
  },
  budget: {
    overflow: 'hidden',
  },
  placeholder: {
    color: theme.colors.composer.chipTint,
  },
  chip: {
    ...Typography.default('medium'),
  },
  unavailable: {
    color: theme.colors.text.tertiary,
  },
}));

/** One placed reference drawn as the native field's inline chip label, wherever a composer text is read. */
export function AgentInputInlineReferenceChip(
  props: Readonly<{ reference: AgentInputDocumentPreviewReference; token: string }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  return (
    <Text
      style={[
        styles.chip,
        { backgroundColor: referenceChipFill(theme.colors.input.text) },
        props.reference.unavailable || props.reference.state === 'unavailable' || props.reference.state === 'removed'
          ? styles.unavailable : null,
      ]}
    >
      {` ${props.reference.label} `}
    </Text>
  );
}

/**
 * A composer document's text as the native field draws it, without the native editor: the written
 * text with each placed reference as its inline chip label on the quiet-ink fill.
 */
export function AgentInputDocumentPreviewText(
  props: AgentInputDocumentPreviewTextProps,
): React.ReactElement {
  const fieldTextStyle = useComposerFieldTextStyle();
  if (props.value.length === 0) {
    return (
      <Text testID="agent-input-document-preview-text" numberOfLines={props.singleLine ? 1 : undefined}
        style={[styles.text, fieldTextStyle, styles.placeholder, props.fieldInset === false ? styles.outsideField : null]}>{props.placeholder}</Text>
    );
  }
  const { onContentHeightChange } = props;
  const text = (
    <Text testID="agent-input-document-preview-text" numberOfLines={props.singleLine ? 1 : undefined}
      {...(onContentHeightChange === undefined ? {} : {
        onLayout: (event: LayoutChangeEvent) => onContentHeightChange(event.nativeEvent.layout.height),
      })}
      style={[styles.text, fieldTextStyle, props.fieldInset === false ? styles.outsideField : null]}>
      {splitAgentInputDocumentPreviewText(props.value, props.references).map(
        (segment) =>
          segment.kind === 'text' ? (
            segment.text
          ) : (
            <AgentInputInlineReferenceChip
              key={`r${segment.reference.start}`}
              reference={segment.reference}
              token={props.value.slice(
                segment.reference.start,
                segment.reference.end,
              )}
            />
          ),
      )}
    </Text>
  );
  return props.maxHeight === undefined ? text
    : <View style={[styles.budget, { maxHeight: props.maxHeight }]}>{text}</View>;
}

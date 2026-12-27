import * as React from 'react';
import { captureSummaryFailed } from '@happier-dev/plugin-sdk/database';
import type { DatabaseCaptureCostMetadataV1, DatabaseCaptureSummaryV1 } from '@happier-dev/database-protocol';
import { usePluginTranslation } from '@happier-dev/plugin-ui';
import {
  CaptureList, CaptureTimeMeta, formatHappierDataValue, requestLabelOf,
  type CapturePageMore, type CollectionAnatomy,
} from '@happier-dev/plugin-ui/components';

const summaryKey = (item: DatabaseCaptureSummaryV1) => item.id;
const MAX_CAPTURE_TIME_FORMATTERS = 32;
let lastCaptureTimeCtor: typeof Intl.DateTimeFormat | undefined;
const captureTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function formatCaptureTime(locale: string, atMs: number): string {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.DateTimeFormat : undefined;
  if (typeof Ctor !== 'function') return new Date(atMs).toISOString();
  if (lastCaptureTimeCtor !== Ctor) {
    captureTimeFormatters.clear();
    lastCaptureTimeCtor = Ctor;
  }
  let formatter = captureTimeFormatters.get(locale);
  if (formatter === undefined) {
    if (captureTimeFormatters.size >= MAX_CAPTURE_TIME_FORMATTERS) {
      const oldest = captureTimeFormatters.keys().next().value;
      if (oldest !== undefined) captureTimeFormatters.delete(oldest);
    }
    formatter = new Ctor(locale, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    captureTimeFormatters.set(locale, formatter);
  }
  return formatter.format(atMs);
}

/** A retained App LLM call (J4): the span its app reported, with the model and token fields the collector kept. */
export type CaptureAppLlmCallV1 = DatabaseCaptureSummaryV1 & Readonly<{
  serviceVersion?: string;
  genAi?: DatabaseCaptureCostMetadataV1;
}>;

/**
 * LLM calls: each model call the app made, newest first — the model in identifier type, its service, provider and
 * tokens on the second line, its time at the row's end. A row opens the call's own trace, as a trace row does.
 */
export function CaptureAppLlmCalls(
  props: Readonly<{
    items: readonly CaptureAppLlmCallV1[];
    loading: boolean;
    locale: string;
    onOpen: (call: CaptureAppLlmCallV1) => void;
    more?: CapturePageMore | null;
    modelLabel?: (id: string) => string;
    providerLabel?: (id: string) => string;
    formatCost: (amount: number, currency: string) => string;
  }>,
) {
  const text = usePluginTranslation();
  const { locale, modelLabel, providerLabel, formatCost } = props;
  const anatomy = React.useMemo<CollectionAnatomy<CaptureAppLlmCallV1>>(() => {
    const model = (item: CaptureAppLlmCallV1) => {
      const id = item.genAi?.modelId ?? item.genAi?.requestedModel;
      return id ? modelLabel?.(id) ?? id : requestLabelOf(item);
    };
    // Line 2 says which request made the call and when, so two calls to one model read as two calls.
    const facts = (item: CaptureAppLlmCallV1) => {
      const tokens = item.genAi?.tokens;
      const provider = item.genAi?.provider;
      const cost = item.genAi?.reportedCost;
      const route = item.endpointMethod && item.endpointRoute ? `${item.endpointMethod} ${item.endpointRoute}` : null;
      return [
        route,
        formatCaptureTime(locale, item.at),
        item.serviceName || null,
        item.serviceVersion ?? null,
        provider ? providerLabel?.(provider) ?? provider : null,
        tokens?.input == null
          ? null
          : text('plugins.telemetry.capture.inputTokens', '{count} input tokens', {
              count: formatHappierDataValue(tokens.input, locale),
            }),
        tokens?.output == null
          ? null
          : text('plugins.telemetry.capture.outputTokens', '{count} output tokens', {
              count: formatHappierDataValue(tokens.output, locale),
            }),
        cost ? formatCost(cost.amount, cost.currency)
          : text('plugins.telemetry.capture.costNotReported', 'Cost not reported'),
      ]
        .filter((part): part is string => part !== null && part.length > 0)
        .join(' · ');
    };
    return {
      glyph: () => null,
      loadingGlyph: false,
      title: model,
      titleIdentifier: true,
      byline: facts,
      titleMeta: (item) => (
        <CaptureTimeMeta ms={item.durationMs} locale={locale} failed={captureSummaryFailed(item)} />
      ),
      titleMetaAlign: 'row',
      accessibilityLabel: (item) => `${model(item)}, ${facts(item)}`,
      testID: (item) => `telemetry.capture.llmCall.${item.id}`,
      columnTitles: {
        title: text('plugins.telemetry.capture.model', 'Model'),
      },
    };
  }, [formatCost, locale, modelLabel, providerLabel, text]);
  return (
    <CaptureList
      testID="telemetry.capture.llmCalls"
      label={text('plugins.telemetry.capture.llmCalls', 'LLM calls')}
      items={props.items}
      loading={props.loading}
      keyOf={summaryKey}
      anatomy={anatomy}
      empty={text('plugins.telemetry.capture.noLlmCalls', 'No model calls in this window')}
      onOpen={props.onOpen}
      more={props.more ?? null}
    />
  );
}

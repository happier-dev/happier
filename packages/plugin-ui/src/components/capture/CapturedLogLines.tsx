import * as React from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import type { DatabaseCaptureSummaryV1 } from '@happier-dev/plugin-sdk/database';

import { projectPluginActionRejectionV1 } from '../../hostApi/executeAction.js';
import { HappierDisclosureChevron } from '../../presentation/collection/DisclosureChevron.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { HappierPressable } from '../../presentation/interaction/Pressable.js';
import { HappierTextLinkButton } from '../../presentation/interaction/TextLinkButton.js';
import { HAPPIER_PAGE_METRICS } from '../../presentation/layout/pageMetrics.js';
import { resolveHappierViewportClass } from '../../presentation/layout/viewportClass.js';
import type { HappierPortableStyle } from '../../presentation/portableTypes.js';
import { HappierStateDetails } from '../../presentation/state/InfoState.js';
import { HappierText } from '../../presentation/text/Text.js';
import { Row, Stack } from '../Layout.js';
import { LogLine } from '../LogLine.js';
import { usePluginTheme, usePluginTranslation } from '../PluginUiProvider.js';
import { Text } from '../Text.js';
import { captureClockOf, captureSeverityTone, captureSeverityWord } from './capturePresentation.js';

export type CapturedLogBody = Readonly<{ text: string; secretMaskingIncomplete: boolean }>;

/** Reads the whole body of one cut log line; resolves null for a line with no message, rejects when unavailable. */
export type CapturedLogBodyReader = (logId: string) => Promise<CapturedLogBody | null>;

type BodyState =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; body: CapturedLogBody | null }>
  | Readonly<{ kind: 'unavailable'; error: unknown }>;

const CAPTURE_LOG_DISCLOSURE_OVERLAY = { ...StyleSheet.absoluteFill, zIndex: 1 };

/** The trace control beside a line: the line keeps the room it needs, and the control wraps under it where the row is short. */
const CAPTURE_LOG_LINE_GROW = Object.freeze({ flexBasis: '75%', minWidth: 0 });
/**
 * One step of air before the control, the row's own step; wrapped under its line it stays against that line. Above and
 * below it the control keeps the lines' own rhythm: that free space is all its hit area may take, so a finger on one
 * line's trace never lands on the next line's.
 */
const CAPTURE_LOG_TRACE_LINK = Object.freeze({ paddingLeft: HAPPIER_SPACE_STEPS.s12, paddingVertical: HAPPIER_SPACE_STEPS.s2 });

function TraceLinkText(props: Readonly<{ children: React.ReactNode; style: HappierPortableStyle }>): React.ReactElement {
  return <HappierText variant="code" tone="secondary" style={props.style}>{props.children}</HappierText>;
}

/**
 * Where the viewport is wide, level and service are columns: each holds the room of its longest usual word (the level
 * words are at most five characters) so every message starts at one x. On a compact viewport the lead wraps over the
 * message instead, so the columns give way and each record takes a larger step above and below, which keeps a
 * record's own two lines nearer each other than the next record's.
 */
const CAPTURE_LOG_CHAR_PX = HAPPIER_SPACE_STEPS.s8;
const CAPTURE_LOG_LEVEL_COLUMN = Object.freeze({ minWidth: 5 * CAPTURE_LOG_CHAR_PX });
const CAPTURE_LOG_SERVICE_COLUMN = Object.freeze({ minWidth: 12 * CAPTURE_LOG_CHAR_PX });
const CAPTURE_LOG_COMPACT_RHYTHM = Object.freeze({ paddingVertical: HAPPIER_SPACE_STEPS.s6 });

/** The log card keeps the sheet's row insets; its lines stack at the code line height, as the lab's log block. */
const CAPTURE_LOG_LINES_INSET = Object.freeze({
  paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
  paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx,
});

/**
 * Log lines as one card: one mono line each, time · level (error rose, warn amber) · service · the start of its
 * message, with no rules between lines. A cut line ends in "…" and opens its whole message through `readBody`; a
 * whole line has nothing more to open. A line that belongs to a trace can open it through `onOpenTrace`. The request's
 * logs and the Environment's Logs tab draw these same lines.
 */
export function CapturedLogLines({
  logs,
  locale,
  readBody,
  showService = false,
  onOpenTrace,
  testIDPrefix,
}: Readonly<{
  logs: readonly DatabaseCaptureSummaryV1[];
  locale: string;
  readBody: CapturedLogBodyReader;
  /** The Logs tab names each line's service; a request's own lines share one. */
  showService?: boolean;
  /** Where a line that carries a trace ID can go to that trace; a request's own lines already are in it. */
  onOpenTrace?: (log: DatabaseCaptureSummaryV1) => void;
  testIDPrefix: string;
}>): React.ReactElement {
  const [bodies, setBodies] = React.useState<Readonly<Record<string, BodyState>>>({});
  const bodiesRef = React.useRef(bodies);
  const settle = (id: string, next: BodyState) => {
    bodiesRef.current = { ...bodiesRef.current, [id]: next };
    setBodies(bodiesRef.current);
  };
  // Which cut lines are open now. A second press closes a line; its body stays read for the next open.
  const [openIds, setOpenIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const open = (id: string) => {
    const wasOpen = openIds.has(id);
    setOpenIds((current) => {
      const next = new Set(current);
      if (wasOpen) next.delete(id);
      else next.add(id);
      return next;
    });
    if (wasOpen) return;
    const known = bodiesRef.current[id];
    if (known !== undefined && known.kind !== 'unavailable') return;
    settle(id, { kind: 'loading' });
    readBody(id).then(
      (body) => settle(id, { kind: 'ready', body }),
      (error: unknown) => settle(id, { kind: 'unavailable', error }),
    );
  };
  return (
    <Stack gap="none" testID={`${testIDPrefix}.logs`} style={CAPTURE_LOG_LINES_INSET}>
      {logs.map((log) => (
        <CapturedLogLine
          key={log.id}
          log={log}
          locale={locale}
          showService={showService}
          body={log.bodyPrefixTruncated === true && openIds.has(log.id) ? bodies[log.id] : undefined}
          onOpen={log.bodyPrefixTruncated === true ? () => open(log.id) : undefined}
          onOpenTrace={onOpenTrace && log.traceId ? () => onOpenTrace(log) : undefined}
          testID={`${testIDPrefix}.log.${log.id}`}
        />
      ))}
    </Stack>
  );
}

/** One captured log line. */
function CapturedLogLine({
  log,
  locale,
  showService,
  body,
  onOpen,
  onOpenTrace,
  testID,
}: Readonly<{
  log: DatabaseCaptureSummaryV1;
  locale: string;
  showService: boolean;
  body?: BodyState;
  onOpen?: () => void;
  onOpenTrace?: () => void;
  testID?: string;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const compact = resolveHappierViewportClass(useWindowDimensions()) === 'compact';
  const severity = captureSeverityWord(log.severityNumber);
  const tone = captureSeverityTone(log.severityNumber);
  const failing = tone === 'danger';
  const prefix = log.bodyPrefix ?? null;
  const truncated = log.bodyPrefixTruncated === true;
  const clock = captureClockOf(locale, log.at);
  const service = showService && log.serviceName ? log.serviceName : null;
  const failure = React.useMemo(() => body?.kind === 'unavailable'
    && typeof (body.error as { code?: unknown } | null)?.code === 'string'
    ? projectPluginActionRejectionV1(body.error, text) : null, [body, text]);
  const diagnostic = failure?.status === 'error' || failure?.status === 'outcomeUnknown' ? failure : null;
  // Keep the captured prefix while the full body is reading or refused.
  const message =
    body?.kind !== 'ready'
      ? prefix === null
        ? null
        : `${prefix}${truncated ? '…' : ''}`
      : (body.body?.text ?? text('plugins.telemetry.exceptions.logEmpty', 'This line has no message.'));
  // Lines wrap rather than cut: on a phone the clock leaves the message room, so no line is a dead end.
  // The clock, level and service are the line's fixed lead; the message is its own column, so a long one wraps
  // under its own first word rather than back under the clock.
  const line = (
    <LogLine
      gutter={{ value: clock }}
      prefix={
        <>
          <Stack gap="none" {...(compact ? {} : { style: CAPTURE_LOG_LEVEL_COLUMN })}>
            <Text variant="code" tone={tone} value={severity} selectable={!truncated} />
          </Stack>
          {service === null ? null : (
            <Stack gap="none" {...(compact ? {} : { style: CAPTURE_LOG_SERVICE_COLUMN })}>
              <Text variant="code" tone="secondary" value={service} selectable={!truncated} />
            </Stack>
          )}
        </>
      }
      prefixTestID={testID ? `${testID}.prefix` : undefined}
      {...(compact ? { style: CAPTURE_LOG_COMPACT_RHYTHM } : {})}
      message={message === null ? undefined : {
        selectable: !truncated,
        tone: body?.kind === 'unavailable' ? 'secondary' : failing ? 'danger' : 'neutral',
        plainText: message,
      }}
      messageTestID={testID ? `${testID}.message` : undefined}
    />
  );
  const bodyReady = body?.kind === 'ready';
  const lineControl = onOpen ? (
    <View>
      <HappierPressable
        testID={testID ? `${testID}.open` : undefined}
        accessibilityRole="button"
        accessibilityLabel={`${clock} ${severity} ${prefix ?? ''}…`}
        expanded={body !== undefined}
        busy={body?.kind === 'loading'}
        onPress={onOpen}
        style={bodyReady ? CAPTURE_LOG_DISCLOSURE_OVERLAY : undefined}
      >
        {bodyReady ? null : line}
      </HappierPressable>
      {/* The same disclosure retains focus and its hit area; the loaded text can be read separately. */}
      {bodyReady ? line : null}
    </View>
  ) : line;
  // The trace is a sibling of the line's own press, so a cut line keeps opening its body and never nests a control.
  const traceId = onOpenTrace ? log.traceId ?? null : null;
  const traceLabel = traceId === null ? null : text('plugins.telemetry.capture.openTrace', 'trace {id}…', { id: traceId.slice(0, 4) });
  return (
    <Stack gap="none" testID={testID}>
      {onOpenTrace && traceLabel !== null ? (
        <Row align="flex-start" gap="none" wrap>
          <Stack grow style={CAPTURE_LOG_LINE_GROW}>{lineControl}</Stack>
          <Stack gap="none" style={CAPTURE_LOG_TRACE_LINK}>
            <HappierTextLinkButton
              testID={testID ? `${testID}.trace` : undefined}
              presentation="inline"
              label={traceLabel}
              accessibilityLabel={text('plugins.telemetry.capture.openTraceA11y', 'Open the trace of this line')}
              onPress={onOpenTrace}
              Text={TraceLinkText}
              labelStyle={{ lineHeight: theme.typography.code.lineHeight }}
              verticalReach={HAPPIER_SPACE_STEPS.s2}
              hoverColor={theme.colors.text}
              focusColor={theme.colors.focus}
            />
          </Stack>
        </Row>
      ) : lineControl}
      {body?.kind === 'unavailable' ? (
        <>
          <Text variant="meta" tone="secondary" value={
            diagnostic?.message ?? text('plugins.telemetry.exceptions.logUnavailable', 'The collector didn’t return this line.')
          } />
          {diagnostic ? (
            <HappierStateDetails
              label={text('plugins.telemetry.request.failureDetails', 'Details')}
              details={[diagnostic.code, diagnostic.failureCause?.phase,
                diagnostic.failureCause?.errorCode ?? diagnostic.failureCause?.errorClass, diagnostic.requestId].filter(Boolean).join('\n')}
              align="start"
              renderCaret={(expanded) => <HappierDisclosureChevron expanded={expanded} color={theme.colors.secondaryText} />}
            />
          ) : null}
        </>
      ) : null}
      {body?.kind === 'ready' && body.body?.secretMaskingIncomplete ? (
        <Text variant="meta" tone="secondary" value={text('plugins.telemetry.capture.logMaskingIncomplete', 'Log text may contain secrets.')} />
      ) : null}
    </Stack>
  );
}

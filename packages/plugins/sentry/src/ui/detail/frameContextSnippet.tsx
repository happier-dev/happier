import * as React from 'react';
import {
  Card,
  Row,
  Stack,
  Text,
  usePluginTheme,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';

import type { SentryFrameV1 } from '../../privacy/sentryEventProjection.js';

const LINE_NUMBER_CELL_STYLE = Object.freeze({
  minWidth: 36,
  alignItems: 'flex-end' as const,
});

const CODE_CELL_STYLE = Object.freeze({
  flex: 1,
  minWidth: 0,
});

const ORDINARY_LINE_ROW_STYLE = Object.freeze({
  paddingVertical: 2,
  paddingHorizontal: 6,
  borderLeftWidth: 2,
  borderLeftColor: 'transparent',
});

/**
 * Quiet, theme-matched monospace code-context snippet for one in-app stack frame.
 *
 * Highlights the crashing line (`entry.lineNo === frame.lineNo`) with the theme's
 * danger accent border and a subtle wash so the failure point stands out without
 * visual noise.
 */
export function FrameContextSnippet({
  frame,
}: Readonly<{
  frame: SentryFrameV1;
}>): React.ReactElement | null {
  const theme = usePluginTheme();
  const text = usePluginTranslation();
  const lines = frame.context;
  if (lines === undefined || lines.length === 0) return null;

  const crashRowStyle = React.useMemo(() => ({
    paddingVertical: 2,
    paddingHorizontal: 6,
    borderLeftWidth: 2,
    borderLeftColor: theme.colors.danger,
    backgroundColor: theme.colors.elevatedSurface,
  }), [theme.colors.danger, theme.colors.elevatedSurface]);

  const label = text(
    'plugins.sentry.ui.frameContextLabel',
    'Source context for {file}',
    { file: frame.filename ?? 'frame' },
  );

  return (
    <Card padding="small" testID="sentry-frame-context">
      <Stack gap="none">
        <Text variant="micro" tone="neutral" value={label} />
        {lines.map((entry) => {
          const isCrashLine = frame.lineNo !== null && entry.lineNo === frame.lineNo;
          return (
            <Row
              key={entry.lineNo}
              gap="small"
              align="center"
              style={isCrashLine ? crashRowStyle : ORDINARY_LINE_ROW_STYLE}
              testID={isCrashLine ? 'sentry-frame-crash-line' : undefined}
            >
              <Stack style={LINE_NUMBER_CELL_STYLE}>
                <Text
                  variant="code"
                  tone={isCrashLine ? 'danger' : 'neutral'}
                  value={String(entry.lineNo)}
                />
              </Stack>
              <Stack style={CODE_CELL_STYLE}>
                <Text
                  variant="code"
                  {...(isCrashLine ? {} : { tone: 'secondary' as const })}
                  value={entry.line}
                />
              </Stack>
            </Row>
          );
        })}
      </Stack>
    </Card>
  );
}

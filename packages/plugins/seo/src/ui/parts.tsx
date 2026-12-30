/** The small marks every SEO page shares, each drawn through its shared owner. */
import {
  Avatar,
  CollectionToolbar,
  ContentInset,
  HappierBrandMark,
  HappierStatusDot,
  Stack,
  Text,
  usePluginTheme,
  usePluginTranslation,
  type CollectionFilter,
  type CollectionProps,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import type { SeoSeverity, SeoStateWord } from './model.js';

/** Content that isn't a row stands off its section's rule and off the rows around it, as a row does by itself. */
export const SECTION_AIR = { paddingVertical: 12 } as const;

/** The same content lined up with its section's title. */
export const SECTION_INSET = { paddingHorizontal: 16, ...SECTION_AIR } as const;

/** A list's filters open from its search field; a condition the list itself fixes is not counted as chosen. */
export function filterHeader(filter: CollectionFilter): NonNullable<CollectionProps<unknown>['header']> {
  return (slots) => (
    <ContentInset>
      <CollectionToolbar
        slots={slots}
        refine={{
          label: filter.labels.title,
          activeCount: filter.model.rows.filter((row) => !filter.lockedFieldIds?.has(row.fieldId)).length,
          conditions: filter,
        }}
      />
    </ContentInset>
  );
}

export const severityWord = (severity: SeoSeverity, text: PluginTranslate) =>
  severity === 'Critical' ? text('plugins.seo.ui.critical2', 'Critical') : severity === 'Warning' ? text('plugins.seo.ui.warning', 'Warning') : text('plugins.seo.ui.info', 'Info');

/** Rose for critical, amber for warnings, quiet ink for info: colour means state, never decoration. */
export function SeverityDot(props: Readonly<{ severity: SeoSeverity }>) {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const color =
    props.severity === 'Critical'
      ? theme.colors.danger
      : props.severity === 'Warning'
        ? theme.colors.warning
        : theme.colors.mutedText;
  return <HappierStatusDot color={color} accessibilityLabel={severityWord(props.severity, text)} />;
}

/**
 * A severity dot as a row's leading glyph: centred on the row title's first line, so the dot reads beside the
 * title rather than above it when the glyph slot is a line tall (lab R3 audit list).
 */
export function SeverityGlyph(props: Readonly<{ severity: SeoSeverity }>) {
  const theme = usePluginTheme();
  return (
    <Stack justify="center" align="center" style={{ height: theme.typography.body.lineHeight }}>
      <SeverityDot severity={props.severity} />
    </Stack>
  );
}

/** The one good state worth saying (a page that sends its card). */
export function SuccessDot() {
  const theme = usePluginTheme();
  return <HappierStatusDot color={theme.colors.success} />;
}

export function SeoStateText(props: Readonly<{ state: SeoStateWord }>) {
  return (
    <Text
      variant="meta"
      tone={props.state.tone}
      value={props.state.text}
      numberOfLines={1}
    />
  );
}

/** A crawler vendor's mark beside a row that already names it. */
export function VendorMark(props: Readonly<{ vendor: string }>) {
  const theme = usePluginTheme();
  return (
    <HappierBrandMark
      displayName={props.vendor}
      size="small"
      theme={theme}
      externallyLabelled
    />
  );
}

/** A site's mark: its monogram until a site icon is read. */
export function SiteMark(
  props: Readonly<{ name: string; size?: 'small' | 'medium' }>,
) {
  return <Avatar name={props.name} size={props.size ?? 'medium'} />;
}

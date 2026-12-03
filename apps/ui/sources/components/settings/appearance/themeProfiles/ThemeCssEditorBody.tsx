import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  Collection,
  type CollectionAnatomy,
  useHappierCollection,
} from '@happier-dev/plugin-ui';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CodeEditor } from '@/components/ui/code/editor/CodeEditor';
import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

export type ThemeCssEditorBodyProps = Readonly<{
  value: string;
  resetKey: string;
  onChange: (value: string) => void;
  editorRef?: React.Ref<CodeEditorHandle>;
  onReady?: () => void;
  readOnly?: boolean;
  /** The CSS owner's counts (`ThemeCssCoverage`): rules in all, rules phones apply, web-only rules. */
  coverage?: Readonly<{ total: number; native: number; webOnly: number }>;
  /** The rules phones skip (web and desktop only), each with its line, for "Which N?". */
  webOnlyRules?: readonly Readonly<{ line: number; selector: string }>[];
  /** Moves the code field to a rule's line. */
  onRevealLine?: (line: number) => void;
  /** The code field's id; the coverage line, "Which N?" and its list derive theirs from it. */
  testID: string;
}>;

const passThroughScroller = (children: React.ReactNode) => children;

/**
 * The one CSS editing body: what phones apply ("N of M rules work on phones too · Which K?"), the
 * rules they skip, and the code field. The theme editor's CSS view and personal Custom CSS both use it.
 */
export function ThemeCssEditorBody(props: ThemeCssEditorBodyProps) {
  const [whichOpen, setWhichOpen] = React.useState(false);
  const { coverage } = props;
  return (
    <>
      {coverage && coverage.total > 0 ? (
        <SectionContentRow showDivider={false}>
        <View testID={`${props.testID}-coverage`} style={stylesheet.coverage}>
          <Text variant="meta" style={stylesheet.quiet}>
            {t('settingsAppearance.themeProfiles.cssCoverage', {
              native: coverage.native,
              total: coverage.total,
            })}
          </Text>
          {coverage.webOnly > 0 && props.webOnlyRules?.length ? (
            <TextLinkButton
              testID={`${props.testID}-which`}
              size="meta"
              tone="strong"
              expanded={whichOpen}
              label={t('settingsAppearance.themeProfiles.cssWhich', {
                count: coverage.webOnly,
              })}
              onPress={() => setWhichOpen((open) => !open)}
            />
          ) : null}
        </View>
        </SectionContentRow>
      ) : null}
      {whichOpen && props.webOnlyRules?.length ? (
        <WebOnlyRules
          rules={props.webOnlyRules}
          onRevealLine={props.onRevealLine}
          testID={`${props.testID}-web-only`}
        />
      ) : null}
      <SectionContentRow continuesRow={Boolean(coverage && coverage.total > 0) && !whichOpen}>
        <View style={stylesheet.code}>
          <CodeEditor
            ref={props.editorRef}
            resetKey={props.resetKey}
            value={props.value}
            language="css"
            showLineNumbers
            readOnly={props.readOnly}
            testID={props.testID}
            onChange={props.onChange}
            onReady={props.onReady}
          />
        </View>
      </SectionContentRow>
    </>
  );
}

type WebOnlyRule = NonNullable<
  ThemeCssEditorBodyProps['webOnlyRules']
>[number] &
  Readonly<{ key: string }>;
const webOnlyRuleKey = (rule: WebOnlyRule) => rule.key;
function WebOnlyRules(
  props: Readonly<{
    rules: NonNullable<ThemeCssEditorBodyProps['webOnlyRules']>;
    onRevealLine: ThemeCssEditorBodyProps['onRevealLine'];
    testID: string;
  }>,
) {
  const rows = React.useMemo(
    () => props.rules.map((rule, index) => ({ ...rule, key: String(index) })),
    [props.rules],
  );
  const onOpenChange = React.useCallback(
    (key: string | null) => {
      const rule = rows.find((row) => row.key === key);
      if (rule) props.onRevealLine?.(rule.line);
    },
    [rows, props.onRevealLine],
  );
  const model = useHappierCollection({
    items: rows,
    keyOf: webOnlyRuleKey,
    openKey: null,
    onOpenChange,
  });
  const anatomy = React.useMemo<CollectionAnatomy<WebOnlyRule>>(
    () => ({
      glyph: () => null,
      title: (rule) =>
        t('settingsAppearance.themeProfiles.cssWebOnlyRule', {
          line: rule.line,
          selector: rule.selector,
        }),
      accessibilityLabel: (rule) =>
        t('settingsAppearance.themeProfiles.cssWebOnlyRule', {
          line: rule.line,
          selector: rule.selector,
        }),
      columnTitles: { title: t('settingsAppearance.themeProfiles.cssTitle') },
    }),
    [],
  );
  return (
    <CoreCollectionScope renderPageScroller={passThroughScroller}>
      <Collection
        model={model}
        anatomy={anatomy}
        presentation="list"
        detail="none"
        scroll="page"
        minListWidth={280}
        minDetailWidth={280}
        preferredListRatio={1}
        selection={{ isItemActivatable: () => Boolean(props.onRevealLine) }}
        testID={props.testID}
        accessibilityLabel={t('settingsAppearance.themeProfiles.cssTitle')}
      />
    </CoreCollectionScope>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  quiet: {
    color: theme.colors.text.secondary,
  },
  coverage: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s8,
  },
  code: {
    minHeight: 320,
    flex: 1,
  },
}));

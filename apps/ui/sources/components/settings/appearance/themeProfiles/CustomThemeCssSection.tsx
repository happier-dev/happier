import * as React from 'react';
import {
  isActionApprovalDeclinedErrorCode,
  readActionErrorCodeV1,
} from '@happier-dev/protocol/actions/actionExecutionResult';

import { APPEARANCE_SETTINGS } from '@/components/settings/appearance/appearanceSettings';
import {
  SettingAnchor,
  SettingSection,
} from '@/components/settings/shell/SettingRow';
import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { InlineFormActions } from '@/components/ui/forms/InlineAddExpander';
import { Switch } from '@/components/ui/forms/Switch';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { ThemeCssEditorBody } from './ThemeCssEditorBody';
import { useCustomThemeCss } from './useCustomThemeCss';
import { useThemeCssCoverageFacts } from './useThemeCssCoverageFacts';
import { useThemeSurfaceReference } from './ThemeSurfaceReference';

const setting = APPEARANCE_SETTINGS.settings.customThemeCss;

function lineCount(css: string): number {
  const trimmed = css.trimEnd();
  return trimmed.length === 0 ? 0 : trimmed.split('\n').length;
}

/**
 * Appearance › Custom CSS: one switch that layers the person's own CSS over any theme, and the shared
 * CSS editor one press away (it opens itself when search or the palette asks for this setting).
 */
export function CustomThemeCssSection() {
  const [expanded, setExpanded] = React.useState(false);
  const [draft, setDraft] = React.useState<string | undefined>(undefined);
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<unknown>(null);
  const editorRef = React.useRef<CodeEditorHandle | null>(null);
  const custom = useCustomThemeCss(draft, expanded);
  const onChange = React.useCallback((value: string) => {
    setDraft(value);
    setSaveError(null);
  }, []);
  const { onReady, reveal, facts } = useThemeCssCoverageFacts({
    coverage: custom.coverage,
    source: custom.editorProps.value,
    editorRef,
  });
  const { surfaces, onInsertSelector } = useThemeSurfaceReference({
    active: expanded,
    readonly: saving,
    source: custom.editorProps.value,
    editorRef,
    onChange,
    reveal,
  });
  const dirty = draft !== undefined && draft !== custom.css;
  const hasCss = custom.css.trim().length > 0;

  const save = async () => {
    const editor = editorRef.current;
    await editor?.flushPendingChange();
    const value = editor?.getValue() ?? draft ?? custom.css;
    setSaving(true);
    setSaveError(null);
    try {
      await custom.save(value);
      setDraft(undefined);
    } catch (error) {
      if (!isActionApprovalDeclinedErrorCode(readActionErrorCodeV1(error)))
        setSaveError(error);
    } finally {
      setSaving(false);
    }
  };
  const discard = () => {
    setDraft(undefined);
    setSaveError(null);
  };
  const toggle = (enabled: boolean) => {
    void custom.toggle(enabled).catch((error: unknown) => {
      const code = readActionErrorCodeV1(error);
      if (isActionApprovalDeclinedErrorCode(code)) return;
      alertActionFailure({ code, reason: resolveActionExecutionErrorMessage(error, t('common.unavailable')) });
    });
  };

  // The switch shows the account setting; a recovery launch pauses it here only (see the line below).
  const applySubtitle = custom.enabled
      ? t('customThemeCss.applyOn')
      : hasCss
        ? t('customThemeCss.applyOff')
        : t('customThemeCss.applyOffEmpty');
  const lines = lineCount(custom.css);
  const editDetail = dirty
    ? t('customThemeCss.unsaved')
    : lines > 0
      ? t('customThemeCss.lines', { count: lines })
      : t('customThemeCss.empty');

  return (
    <SettingSection section={APPEARANCE_SETTINGS.sectionRefs.customCss}>
      <ItemGroup
        title={t('customThemeCss.title')}
        description={t('customThemeCss.description')}
      >
        <SettingAnchor setting={setting}>
          <>
            <Item
              testID="settings-appearance-customCss"
              title={t(setting.titleKey)}
              subtitle={applySubtitle}
              subtitleLines={0}
              onPress={() => toggle(!custom.enabled)}
              showChevron={false}
              rightElement={
                <Switch
                  testID="settings-appearance-customCss.switch"
                  accessibilityLabel={t(setting.titleKey)}
                  value={custom.enabled}
                  onValueChange={toggle}
                />
              }
            />
            {custom.recovering && custom.enabled ? (
              <SectionContentRow showDivider={false}>
                <SurfaceStateCard
                  kind="unavailable"
                  size="line"
                  lineLayout="after"
                  testID="settings-appearance-customCss-paused"
                  title={t('customThemeCss.recovering')}
                  action={{ label: t('customThemeCss.reloadWithCss'), onPress: custom.reloadWithCss }}
                />
              </SectionContentRow>
            ) : null}
            <ExpandableItem
              expanded={expanded}
              onExpandedChange={setExpanded}
              header={({ headerProps }) => (
                <Item
                  {...headerProps}
                  testID="settings-appearance-customCss-edit"
                  title={t('customThemeCss.editTitle')}
                  detail={editDetail}
                />
              )}
            >
              {custom.error ? (
                <SectionContentRow showDivider={false}>
                <SurfaceStateCard
                  kind="warning"
                  size="line"
                  testID="settings-appearance-customCss-check-failed"
                  title={resolveActionExecutionErrorMessage(
                    custom.error,
                    t('customThemeCss.checkFailed'),
                    { safeToRetry: true },
                  )}
                  action={{ label: t('common.retry'), onPress: custom.retry }}
                />
                </SectionContentRow>
              ) : null}
              <ThemeCssEditorBody
                value={custom.editorProps.value}
                resetKey="customThemeCss"
                onChange={onChange}
                editorRef={editorRef}
                onReady={onReady}
                readOnly={saving}
                coverage={facts?.coverage}
                webOnlyRules={facts?.webOnlyRules}
                onRevealLine={facts?.onRevealLine}
                surfaces={surfaces}
                onInsertSelector={onInsertSelector}
                testID="settings-appearance-customCss-editor"
              />
              {dirty || saving ? (
                <SectionContentRow showDivider={false}>
                  <InlineFormActions
                    saveLabel={t('common.save')}
                    cancelLabel={t('common.discard')}
                    saveTestID="settings-appearance-customCss-save"
                    cancelTestID="settings-appearance-customCss-discard"
                    saving={saving}
                    saveDisabled={saving}
                    onSave={() => {
                      void save();
                    }}
                    onCancel={discard}
                    footnote={saveError ? resolveActionExecutionErrorMessage(saveError, t('customThemeCss.saveFailed')) : null}
                    footnoteTestID="settings-appearance-customCss-save-failed"
                  />
                </SectionContentRow>
              ) : null}
            </ExpandableItem>
          </>
        </SettingAnchor>
      </ItemGroup>
    </SettingSection>
  );
}

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_CHOICE_ROW_METRICS, HappierField, HappierRadioChoiceList, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import type { ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { extractFrontMatter } from '@/components/ui/markdown/editor/core/eligibility/markdownFrontmatter';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import { HowToTryError, openHowToTryFile, type HowToTryCheckout, type HowToTryFile, type HowToTryPlaceKind, type HowToTrySaved } from './howToTryRepository';
import { proposeHowToTry } from './howToTrySkill';

export type HowToTrySheetProps = Readonly<{
  /** What each tester of the round reported. */
  reports: readonly ReviewTryItReportV1[];
  /** Where the Review's code is checked out. */
  checkout: HowToTryCheckout;
  lifetime: ServerAccountScopeLifetime;
}>;
type SheetProps = HowToTrySheetProps & Partial<CustomModalInjectedProps> & Readonly<{
  onClose: () => void;
  onSaving?: (saving: boolean) => void;
  /** Reads the repository; a specimen brings its own. */
  openFile?: typeof openHowToTryFile;
}>;

const messageOf = (error: unknown) => error instanceof Error && error.message ? error.message : t('common.requestFailed');

/** Lab `after`: the skill file proposed from the round, read and edited here, and kept with one press. */
export function HowToTrySheet(props: SheetProps) {
  const { checkout, lifetime, onClose, onSaving, openFile = openHowToTryFile, reports } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const [file, setFile] = React.useState<HowToTryFile | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const [chosen, setChosen] = React.useState<HowToTryPlaceKind | null>(null);
  /** The person's own version; null while the proposal stands. */
  const [edited, setEdited] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [problem, setProblem] = React.useState<Readonly<{ title: string; reread: boolean }> | null>(null);
  const [saved, setSaved] = React.useState<HowToTrySaved | null>(null);
  const operation = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    const retirement = lifetime.onRetire(() => { operation.current?.abort(); onClose(); });
    return () => { retirement.dispose(); operation.current?.abort(); };
  }, [lifetime, onClose]);
  React.useEffect(() => {
    const controller = new AbortController();
    setFile(null);
    setProblem(null);
    openFile(checkout, lifetime, controller.signal).then(next => { if (!controller.signal.aborted) setFile(next); },
      error => { if (!controller.signal.aborted) setProblem({ title: messageOf(error), reread: true }); });
    return () => controller.abort();
  }, [attempt, checkout, lifetime, openFile]);

  const place = file ? file.places.find(item => item.kind === chosen) ?? file.places[0]! : null;
  const proposal = React.useMemo(() => file && place ? proposeHowToTry({ repository: file.repository, reports, existing: place.text }) : '', [file, place, reports]);
  const text = edited ?? proposal;
  const same = place !== null && text === place.text;
  const ready = place !== null && place.problem === null && !same && text.trim() !== '' && !problem?.reread;

  const save = useEventCallback(async () => {
    if (!ready || !place || operation.current || !lifetime.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller;
    setSaving(true);
    onSaving?.(true);
    setProblem(null);
    setEditing(false);
    try {
      const result = await place.save(text, controller.signal);
      if (!controller.signal.aborted) setSaved(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      const reason = error instanceof HowToTryError ? error.reason : 'failed';
      if (reason !== 'notRun') setProblem(reason === 'changed' ? { title: t('reviewTests.howToTry.changed'), reread: true } : { title: messageOf(error), reread: false });
    } finally {
      operation.current = null;
      onSaving?.(false);
      if (!controller.signal.aborted) setSaving(false);
    }
  });
  const onSave = useEventCallback(() => { void save(); });
  const reread = useEventCallback(() => setAttempt(value => value + 1));
  const openPullRequest = useEventCallback(() => {
    if (saved?.kind === 'pullRequest') void requestOpenExternalUrl(saved.url, { serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId });
  });

  const pullRequest = place?.kind === 'pullRequest';
  const unread = place === null && problem !== null;
  const footer = React.useMemo(() => saved
    ? <ModalCardFooterActions cancel={{ onPress: onClose, title: t('common.done'), testID: 'how-to-try:done' }}>
      {saved.kind === 'pullRequest' ? <RoundButton testID="how-to-try:open-pull-request" title={t('reviewTests.howToTry.showPullRequest')} onPress={openPullRequest} /> : null}
    </ModalCardFooterActions>
    : <ModalCardFooterActions cancel={{ onPress: onClose, display: 'secondary', title: t(unread ? 'common.close' : 'reviewTests.howToTry.notNow'), testID: 'how-to-try:cancel', disabled: saving }}
      status={same ? t('reviewTests.howToTry.same') : null} statusTestID="how-to-try:status" note={unread ? null : t('reviewTests.howToTry.note')}>
      {unread ? null : <RoundButton testID="how-to-try:save" title={t(pullRequest ? 'reviewTests.howToTry.openPullRequest' : 'reviewTests.howToTry.commit')} loading={saving} disabled={!ready} onPress={onSave} />}
    </ModalCardFooterActions>, [onClose, onSave, openPullRequest, pullRequest, ready, same, saved, saving, unread]);
  const chrome = React.useMemo(() => sheetChrome(saved ? 'saved' : 'draft', footer), [footer, saved]);
  useModalCardChrome(props.setChrome, chrome);

  let content: React.ReactNode;
  if (saved) {
    content = <View style={[styles.box, styles.saved]} testID="how-to-try:saved">
      <Icon name={saved.kind === 'commit' ? 'git-commit' : 'git-pull-request'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
      <View style={styles.words}>
        <Text variant="body" emphasis="semiBold" style={styles.primary}>{saved.kind === 'commit' ? t('reviewTests.howToTry.committed', { branch: saved.branch })
          : saved.toFinish ? t('reviewTests.howToTry.toFinish') : t('reviewTests.howToTry.opened', { number: saved.number })}</Text>
        <Text variant="meta" selectable style={styles.path}>{saved.kind === 'commit' ? `${saved.commitSha.slice(0, 7)} · ${file?.path}` : file?.path}</Text>
        {saved.kind === 'commit' && saved.warning ? <Text variant="meta" testID="how-to-try:warning" style={styles.quiet}>{saved.warning}</Text> : null}
        {saved.kind === 'pullRequest' && saved.leftover ? <Text variant="meta" testID="how-to-try:leftover" style={styles.quiet}>{t('reviewTests.howToTry.leftover', { folder: saved.leftover })}</Text> : null}
      </View>
    </View>;
  } else if (!file || !place) {
    content = problem ? <SurfaceStateCard testID="how-to-try:read-problem" kind="error" title={problem.title} action={{ label: t('common.retry'), onPress: reread }} />
      : <SurfaceStateCard testID="how-to-try:loading" size="line" kind="loading" title={t('reviewTests.howToTry.loading')} />;
  } else {
    const { body, frontmatter } = extractFrontMatter(text);
    const options: readonly HappierRadioChoiceOption<HowToTryPlaceKind>[] = file.places.map(item => ({ id: item.kind, testID: `how-to-try:place:${item.kind}`,
      title: item.kind === 'commit' ? t('reviewTests.howToTry.commitTo', { branch: item.branch }) : t('reviewTests.howToTry.openPullRequestLong'),
      description: item.problem ?? (item.kind === 'commit' ? t('reviewTests.howToTry.commitLine') : t('reviewTests.howToTry.pullRequestLine', { branch: item.branch })) }));
    content = <>
      <View style={[styles.box, styles.file]}>
        <View style={styles.head}>
          <Icon name="file" size={ICON_SIZE.xxs} color={theme.colors.text.tertiary} />
          <Text variant="meta" numberOfLines={1} ellipsizeMode="middle" style={[styles.path, styles.words]}>{file.path}</Text>
          <Text variant="meta" testID="how-to-try:state" style={styles.path}>{`${t(place.text === null ? 'reviewTests.howToTry.newFile' : 'reviewTests.howToTry.existingFile')} ·`}</Text>
          <TextLinkButton testID="how-to-try:edit" size="meta" disabled={saving} label={t(editing ? 'common.done' : 'common.edit')} accessibilityLabel={`${t(editing ? 'common.done' : 'common.edit')}: ${file.path}`}
            onPress={() => setEditing(value => !value)} />
        </View>
        {editing ? <View style={styles.body}><FieldTextInput testID="how-to-try:text" accessibilityLabel={file.path} multiline monospace growWithText minLines={12} autoCapitalize="none"
          value={text} editable={!saving} onChangeText={setEdited} /></View>
          // A file that is there is read as what would change in it.
          : place.text !== null && !same ? <View testID="how-to-try:changes"><DiffViewer mode="text" oldText={place.text} newText={text} filePath={file.path} contextLines={3} wrapLines showPrefix showLineNumbers={false} /></View>
            : <View style={styles.body} testID="how-to-try:proposal">
              {frontmatter ? <Text variant="meta" selectable style={styles.frontmatter}>{frontmatter.trimEnd()}</Text> : null}
              <MarkdownView markdown={body} selectable profile="widget" />
            </View>}
      </View>
      <HappierField label={t('reviewTests.howToTry.then')} theme={pluginTheme}>
        <HappierRadioChoiceList<HowToTryPlaceKind> presentation="rows" theme={pluginTheme} accessibilityLabel={t('reviewTests.howToTry.then')} value={place.kind}
          options={options} disabled={saving} onChange={kind => { setChosen(kind); if (!problem?.reread) setProblem(null); }} />
      </HappierField>
      {problem ? <SurfaceStateCard testID="how-to-try:problem" size="line" kind="error" accessibilitySemantics="alert" title={problem.title}
        action={problem.reread ? { label: t('reviewTests.howToTry.readAgain'), testID: 'how-to-try:read-again', onPress: reread } : undefined} /> : null}
    </>;
  }
  return <CorePluginUiPresentationScope>
    <View testID="how-to-try:body" style={[styles.content, { paddingHorizontal: gutter }]}>
      {content}
      {/* Without card chrome (an embedding host), the footer ends the body. */}
      {props.setChrome ? null : footer}
    </View>
  </CorePluginUiPresentationScope>;
}

/** The sheet keeps a part it isn't given, so the line that no longer holds is taken away with `null`. */
const sheetChrome = (screenKey: 'draft' | 'saved', footer?: React.ReactNode): CustomModalChromeCardConfig => ({ kind: 'card', header: 'question',
  title: t(screenKey === 'saved' ? 'reviewTests.howToTry.savedTitle' : 'reviewTests.howToTry.title'), subtitle: screenKey === 'saved' ? null : t('reviewTests.howToTry.subtitle'),
  screenKey, phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md', width: 640 }, testID: 'how-to-try-sheet', ...(footer ? { footer } : {}) });

/** Opens "Save how to try this repo" for one round. */
export function showHowToTrySheet(props: HowToTrySheetProps): void {
  if (!props.lifetime.isCurrent()) return;
  let saving = false;
  Modal.show({ component: HowToTrySheet, webPlacement: 'top', chrome: sheetChrome('draft'), props: { ...props, onSaving: (next: boolean) => { saving = next; } }, onDismissRequest: () => !saving });
}

const styles = StyleSheet.create(theme => ({
  content: { gap: theme.space.s16 },
  box: { borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default, borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx, overflow: 'hidden' },
  file: { backgroundColor: theme.colors.surface.base },
  head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s6,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
  body: { paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10 },
  saved: { flexDirection: 'row', gap: theme.space.s12, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s12 },
  words: { flex: 1, minWidth: 0 },
  primary: { color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary },
  path: { ...Typography.mono(), color: theme.colors.text.secondary },
  frontmatter: { ...Typography.mono(), color: theme.colors.text.tertiary },
}));

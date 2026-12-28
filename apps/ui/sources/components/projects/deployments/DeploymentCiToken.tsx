import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { renderDeploymentGithubActionsStep } from '@happier-dev/deployments';
import { API_TOKEN_CI_DEPLOY_ACTION_IDS_V1, API_TOKEN_FULL_GRANT_V1, isApiTokenDeploymentGrantV1,
  resolveApiTokenDeploymentGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ApiTokenCreateModal } from '@/components/settings/apiTokens/ApiTokenCreateModal';
import { ApiTokenRow } from '@/components/settings/apiTokens/ApiTokenRow';
import { apiTokenRowHref } from '@/components/settings/apiTokens/collection/apiTokensCollection';
import { createApiTokenSettingsController, isEncryptedAccountAvailability, type ApiTokenSettingsController, type ApiTokenSettingsToken } from '@/components/settings/apiTokens/apiTokenSettingsController';
import { resolveApiTokenOperationErrorMessageKey } from '@/components/settings/apiTokens/apiTokenSettingsPresentation';
import { createApiTokenModalLifecycle } from '@/components/settings/apiTokens/showApiTokenCreateModal';
import { useApiTokenGrantNames } from '@/components/settings/apiTokens/grant/useApiTokenGrantCatalogs';
import { useApiTokenSettingsClock } from '@/components/settings/apiTokens/useApiTokenSettingsClock';
import { useApiTokenSettingsControllerState } from '@/components/settings/apiTokens/useApiTokenSettingsControllerState';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

export type DeploymentCiInput = Readonly<{
  environmentId: string; name: string;
  serverIdentityId: string; serverApiUrl: string; scope: ServerAccountScope; lifetime: ServerAccountScopeLifetime;
}>;

const styles = StyleSheet.create(theme => ({
  body: { paddingHorizontal: theme.space.s20, paddingBottom: theme.space.s24 },
  step: { gap: theme.space.s12 },
  hint: { ...Typography.variant('body'), color: theme.colors.text.secondary },
  code: { ...Typography.mono(), color: theme.colors.text.primary },
}));

/** The token owner mints, reveals once, lists and revokes; this entry supplies only its exact preset. */
export async function showDeploymentCiTokenSheet(input: DeploymentCiInput): Promise<void> {
  if (!input.lifetime.isCurrent()) return;
  await openAccountSettingsRoute(input.scope.serverId, () => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime?.isCurrent() || !areServerAccountScopesEqual(lifetime.scope, input.scope)) {
      Modal.alert(t('common.error'), t('common.unavailable'));
      return;
    }
    const controller = createApiTokenSettingsController(undefined, lifetime);
    controller.setCreateDraft({ ...controller.getState().createDraft, label: `${input.name} CI`, access: 'limited',
      grant: resolveApiTokenDeploymentGrantV1({ ...API_TOKEN_FULL_GRANT_V1,
        actions: { families: [], ids: [...API_TOKEN_CI_DEPLOY_ACTION_IDS_V1] },
        targets: { sessions: [], machines: [], environments: [input.environmentId] },
      }, { environmentId: input.environmentId, deployApproval: 'automatic' }) });
    Modal.show({ component: DeploymentCiSheet, props: { input, controller }, closeOnBackdrop: true,
      ...createApiTokenModalLifecycle(controller, Modal, controller.retire) });
  });
}

export function DeploymentCiSheet(props: Readonly<{ input: DeploymentCiInput; controller: ApiTokenSettingsController }> & CustomModalInjectedProps) {
  const state = useApiTokenSettingsControllerState(props.controller);
  const [creating, setCreating] = React.useState(false);
  React.useEffect(() => { void props.controller.refresh(); }, [props.controller]);
  const tokens = React.useMemo(() => state.tokens.filter(token => isApiTokenDeploymentGrantV1(token.grant)
    && token.grant.targets?.environments?.[0] === props.input.environmentId), [props.input.environmentId, state.tokens]);
  const encrypted = isEncryptedAccountAvailability(state.encryptionAvailability);
  return <View testID="project-deployments.environment.ci.sheet">
    {!encrypted && (creating || state.reveal || state.phase === 'ready' && tokens.length === 0) ? (
      <ApiTokenCreateModal controller={props.controller} deploymentTitle={props.input.name}
        onClose={props.onClose} setChrome={props.setChrome} revealAccessory={<DeploymentCiStep input={props.input} controller={props.controller} />} />
    ) : <DeploymentCiSummary {...props} tokens={tokens} onCreate={() => setCreating(true)} />}
  </View>;
}

function DeploymentCiStep(props: Readonly<{ input: DeploymentCiInput; controller: ApiTokenSettingsController }>) {
  const state = useApiTokenSettingsControllerState(props.controller);
  const copy = useClipboardWrite(props.input.scope);
  const step = React.useMemo(() => renderDeploymentGithubActionsStep(props.input), [props.input]);
  if (isEncryptedAccountAvailability(state.encryptionAvailability)) return <SurfaceStateCard size="line" kind="unavailable"
    testID="project-deployments.environment.ci.encrypted-account" title={t('projects.deployments.overviewStatus.ciClientRequired')} />;
  const unreadable = state.encryptionAvailability === 'unreadable';
  if (state.encryptionAvailability !== 'plain') return <SurfaceStateCard size="line"
    kind={unreadable ? 'error' : 'loading'}
    title={unreadable ? t(resolveApiTokenOperationErrorMessageKey('unavailable')) : t('common.loading')}
    action={{ label: t('common.retry'), onPress: () => { void props.controller.refreshEncryptionAvailability(); } }} />;
  return <View style={styles.step}>
    <Text style={styles.hint}>{t('projects.deployments.overviewStatus.ciStepHint')}</Text>
    <Text selectable style={styles.code} testID="project-deployments.environment.ci.step">{step}</Text>
    <RoundButton size="normal" display="inverted" title={t('projects.deployments.overviewStatus.ciCopyStep')}
      action={async () => { await copy(step); }} />
  </View>;
}

function DeploymentCiSummary(props: Readonly<{ input: DeploymentCiInput; controller: ApiTokenSettingsController;
  tokens: readonly ApiTokenSettingsToken[]; onCreate(): void }> & CustomModalInjectedProps) {
  const state = useApiTokenSettingsControllerState(props.controller);
  const names = useApiTokenGrantNames(props.tokens.some(token => token.grant.automationIds?.length === 1));
  const nowMs = useApiTokenSettingsClock(props.tokens, true);
  const router = useRouter();
  const onOpen = React.useCallback((token: ApiTokenSettingsToken) => {
    props.onClose(); router.push(apiTokenRowHref(token));
  }, [props.onClose, router]);
  // One sheet footer owner: Cancel, then the sheet's one action (PAGE-ACCEPT-176 code shape).
  const encrypted = isEncryptedAccountAvailability(state.encryptionAvailability);
  const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ onPress: props.onClose }}>
    {encrypted ? null : <RoundButton size="normal" title={t('settingsApiTokens.create.submit')} disabled={state.phase !== 'ready'} onPress={props.onCreate} />}
  </ModalCardFooterActions>, [encrypted, props.onClose, props.onCreate, state.phase]);
  useModalCardChrome(props.setChrome, React.useMemo(() => ({ kind: 'card' as const,
    title: t('projects.deployments.overviewStatus.ciTitle'), subtitle: props.input.name,
    testID: 'project-deployments.environment.ci.modal', phonePresentation: 'sheet' as const,
    scrollHost: 'body' as const, dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.9, size: 'md' as const }, footer,
  }), [footer, props.input.name]));
  return <ScrollView contentContainerStyle={styles.body}>
    <ListPresentationProvider value="page" pageInsets="contained">
      <ItemGroup description={encrypted ? undefined : t('projects.deployments.overviewStatus.ciAuthority')}>
        {props.tokens.map(token => <ApiTokenRow key={token.tokenId} token={token} names={names} nowMs={nowMs} variant="page" onPress={onOpen} />)}
        {state.phase === 'idle' || state.phase === 'loading' ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} /> : null}
        {state.listError ? <SurfaceStateCard size="line" kind="error" title={t(resolveApiTokenOperationErrorMessageKey(state.listError))}
          action={{ label: t('common.retry'), onPress: () => { void props.controller.refresh(); } }} /> : null}
      </ItemGroup>
      {state.phase === 'ready' ? <DeploymentCiStep input={props.input} controller={props.controller} /> : null}
    </ListPresentationProvider>
  </ScrollView>;
}

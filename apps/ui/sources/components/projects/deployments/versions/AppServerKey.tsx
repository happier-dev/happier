import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { isApiTokenDeploymentVersionAnswerGrantV1, buildApiTokenDeploymentVersionAnswerGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { ApiTokenCreateModal } from '@/components/settings/apiTokens/ApiTokenCreateModal';
import { resolveReachableHomeUrl } from '@/components/sessions/sharing/publicShareApplicationUrl';
import { createApiTokenSettingsController, type ApiTokenSettingsController, type ApiTokenSettingsToken } from '@/components/settings/apiTokens/apiTokenSettingsController';
import { apiTokenDisplayName, buildApiTokenAccessSummaryParts, formatApiTokenAccessSummary, resolveApiTokenOperationErrorMessageKey } from '@/components/settings/apiTokens/apiTokenSettingsPresentation';
import { useApiTokenGrantNames } from '@/components/settings/apiTokens/grant/useApiTokenGrantCatalogs';
import { createApiTokenModalLifecycle } from '@/components/settings/apiTokens/showApiTokenCreateModal';
import { useApiTokenSettingsClock } from '@/components/settings/apiTokens/useApiTokenSettingsClock';
import { useApiTokenSettingsControllerState } from '@/components/settings/apiTokens/useApiTokenSettingsControllerState';
import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

type AppServer = Readonly<{ environmentId: string; environmentName: string; homeUrl: string; scope: ServerAccountScope }>;
type SheetProps = Readonly<{ app: AppServer; controller: ApiTokenSettingsController }> & CustomModalInjectedProps;

/** What the app's own server runs. The key stays in its environment; the page only ever gets the answer. */
export function renderAppServerCode({ environmentId, homeUrl }: AppServer): string {
    const endpoint = `${homeUrl.replace(/\/+$/, '')}${DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1.replace(':environmentId', encodeURIComponent(environmentId))}`;
    return `import { createServerDeploymentVersions } from '@happier-dev/analytics';

const versions = createServerDeploymentVersions({
  endpoint: '${endpoint}',
  authorization: \`Bearer \${process.env.HAPPIER_APP_KEY}\`,
});

const answer = await versions.load(
  { path, consent, visitorId },
  { personId: user.id, groups: [{ id: 'beta', name: 'Beta testers' }] },
);`;
}

/** Makes, shows once, lists and removes the key a person's own app asks with. The token owner does all of it. */
export async function openAppServerKey(lifetime: ServerAccountScopeLifetime, environment: Readonly<{ id: string; name: string }>): Promise<void> {
    if (!lifetime.isCurrent()) return;
    const { scope } = lifetime;
    await openAccountSettingsRoute(scope.serverId, () => {
        const current = captureActiveServerAccountScopeLifetime();
        const home = getServerProfileById(scope.serverId);
        if (!home || !current?.isCurrent() || !areServerAccountScopesEqual(current.scope, scope)) {
            Modal.alert(t('common.error'), t('common.unavailable'));
            return;
        }
        const controller = createApiTokenSettingsController(undefined, current);
        controller.setCreateDraft({ ...controller.getState().createDraft, label: t('visitorVersions.appKeyName', { environment: environment.name }),
            access: 'limited', grant: buildApiTokenDeploymentVersionAnswerGrantV1(environment.id) });
        Modal.show({ component: AppServerKeySheet, closeOnBackdrop: true, ...createApiTokenModalLifecycle(controller, Modal, controller.retire),
            props: { controller, app: { scope, environmentId: environment.id, environmentName: environment.name, homeUrl: resolveReachableHomeUrl(home) } } });
    });
}

export function AppServerKeySheet(props: SheetProps) {
    const { app, controller } = props;
    const state = useApiTokenSettingsControllerState(controller);
    const [creating, setCreating] = React.useState(false);
    React.useEffect(() => { void controller.refresh(); }, [controller]);
    const keys = React.useMemo(() => state.tokens.filter((token) => isApiTokenDeploymentVersionAnswerGrantV1(token.grant)
        && token.grant.targets?.environments?.[0] === app.environmentId), [app.environmentId, state.tokens]);
    if (creating || state.reveal || state.recoveryTokenId || (state.phase === 'ready' && keys.length === 0)) {
        return <ApiTokenCreateModal controller={controller} onClose={props.onClose} setChrome={props.setChrome}
            preset={{ title: t('visitorVersions.appKey'), subtitle: t('visitorVersions.appKeyPurpose'), body: t('visitorVersions.appKeyStays', { environment: app.environmentName }), submit: t('visitorVersions.appKeyMake') }}
            revealCopy={{ title: t('visitorVersions.appKeyReady'), shownOnce: t('visitorVersions.appKeyOnce'), copy: t('visitorVersions.appKeyCopy') }}
            revealSteps={<AppServerCode app={app} />} />;
    }
    return <AppServerKeys {...props} keys={keys} onCreate={() => setCreating(true)} />;
}

function AppServerCode({ app }: Pick<SheetProps, 'app'>) {
    const copy = useClipboardWrite(app.scope);
    const code = React.useMemo(() => renderAppServerCode(app), [app]);
    return (
        <View style={styles.code}>
            <Text variant="body" style={styles.quiet}>{t('visitorVersions.appKeyStep')}</Text>
            <ScrollView horizontal style={styles.codeBox} contentContainerStyle={styles.codeInner}>
                <Text selectable testID="visitor-app-key.code" style={styles.codeText}>{code}</Text>
            </ScrollView>
            <RoundButton testID="visitor-app-key.copy-code" size="small" display="secondary" style={styles.copy} title={t('visitorVersions.appKeyCopyCode')} action={async () => { await copy(code); }} />
        </View>
    );
}

function AppServerKeys(props: SheetProps & Readonly<{ keys: readonly ApiTokenSettingsToken[]; onCreate: () => void }>) {
    const { app, controller, keys, onClose, onCreate, setChrome } = props;
    const { theme } = useUnistyles();
    const state = useApiTokenSettingsControllerState(controller);
    const names = useApiTokenGrantNames();
    const nowMs = useApiTokenSettingsClock(keys, true);
    const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ title: t('common.close'), onPress: onClose }}>
        <RoundButton testID="visitor-app-key.new" size="normal" title={t('visitorVersions.appKeyNew')} disabled={state.phase !== 'ready'} onPress={onCreate} />
    </ModalCardFooterActions>, [onClose, onCreate, state.phase]);
    useModalCardChrome(setChrome, React.useMemo(() => ({ kind: 'card' as const, title: t('visitorVersions.appKey'), subtitle: t('visitorVersions.appKeyPurpose'),
        testID: 'visitor-app-key', phonePresentation: 'sheet' as const, scrollHost: 'bounded' as const, screenKey: 'keys',
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.9, size: 'md' as const }, footer }), [footer]));
    const error = state.listError ?? state.operationError;
    return (
        <ScrollView contentContainerStyle={styles.body}>
            <ListPresentationProvider value="page" pageInsets="contained">
                <ItemGroup description={t('visitorVersions.appKeyStays', { environment: app.environmentName })}>
                    {keys.map((token) => (
                        <Item key={token.tokenId} testID={`visitor-app-key.row:${token.tokenId}`} mode="info" showChevron={false} title={apiTokenDisplayName(token)}
                            subtitle={formatApiTokenAccessSummary(buildApiTokenAccessSummaryParts({ token, nowMs, names }).filter((part) => part.kind === 'expiry'))}
                            leftElement={<Icon name="key" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                            rightElement={<RoundButton testID={`visitor-app-key.remove:${token.tokenId}`} size="small" display="secondary" title={t('common.remove')}
                                loading={state.operation === 'revoke' && state.operationTokenId === token.tokenId} onPress={() => void controller.revokeToken(token.tokenId)} />} />
                    ))}
                    {keys.length === 0 && !state.listError ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} /> : null}
                    {error ? <SurfaceStateCard size="line" kind="error" title={t(resolveApiTokenOperationErrorMessageKey(error))}
                        action={{ label: t('common.retry'), onPress: () => { void controller.refresh(); } }} /> : null}
                </ItemGroup>
                {state.phase === 'ready' ? <AppServerCode app={app} /> : null}
            </ListPresentationProvider>
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    body: { paddingHorizontal: theme.space.s20, paddingBottom: theme.space.s24, gap: theme.space.s20 },
    code: { gap: theme.space.s10 },
    codeBox: { borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    copy: { alignSelf: 'flex-start' },
    codeInner: { padding: theme.space.s12 },
    codeText: { ...Typography.mono(), color: theme.colors.text.primary, fontSize: 12, lineHeight: 18 },
    quiet: { color: theme.colors.text.secondary },
}));

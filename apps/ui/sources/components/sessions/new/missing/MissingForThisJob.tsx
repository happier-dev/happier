import * as React from 'react';
import { ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildProjectRouteHref } from '@/components/projects/detail/projectRouteState';
import { createProjectManifestActionClient } from '@/components/projects/projectSetup/projectManifestActionClient';
import { useProjectEnvironmentBindings } from '@/components/projects/projectSetup/useProjectEnvironmentBindings';
import { SetupNeedMark, accountServiceIdentity } from '@/components/sessions/bots/templates/SetupNeedMark';
import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { ServiceAccountSettled } from '@/components/settings/connectedServices/setup/ServiceAccountSettled';
import { showCrewNeedSetupSheet } from '@/components/settings/crews/CrewNeedSetupSheet';
import { CrewSoftwareInstallRow, type CrewSoftwareInstall } from '@/components/settings/crews/CrewSetupNeeds';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { MissingCrewNeed, NewSessionMissing } from './useNewSessionMissing';

type Need = Readonly<{
    id: string;
    /** Its mark, small in the line and full size among the others. */
    mark: (size: 'inline' | 'column') => React.ReactNode;
    /** The line's first words, and what follows from it. */
    title: string;
    consequence: string;
    name: string;
    state: string;
    /** Given, and only waiting to be read again. */
    ready?: boolean;
    fix?: Readonly<{ label: string; accessibilityLabel: string; onPress: () => void; loading?: boolean; disabled?: boolean }>;
    install?: CrewSoftwareInstall;
}>;

const CHECKED_MS = 2200;
const CIRCLE_PX = 44;
/** The widest a name may stand beside its neighbours: five stand in a composer's column (lab), four on a phone. */
const SPOT_MIN_PX = 124;
const SPOT_MIN_PHONE_PX = 76;
/** Many names scroll here, so the message and Send stay on the screen. */
const SPOTS_MAX_PX = 272;
const LINE_MARKS = 3;

const wrapsAtUnderscore = (name: string) => name.replace(/_/g, '_\u200b');
const glyph = (name: IconName) => (size: 'inline' | 'column') => <NeedGlyph name={name} size={size} />;

function NeedGlyph({ name, size }: Readonly<{ name: IconName; size: 'inline' | 'column' }>) {
    const { theme } = useUnistyles();
    return <Icon name={name} size={size === 'inline' ? ICON_SIZE.sm : ICON_SIZE.md} color={theme.colors.text.secondary} />;
}

/** One line on top of the message field; pressed, it shows who can start, what waits, and the one step that gives it. */
export const MissingForThisJob = React.memo(function MissingForThisJob({ missing }: Readonly<{ missing: NewSessionMissing }>) {
    const { theme } = useUnistyles();
    const phone = useIsMobileLayoutWidth();
    const [open, setOpen] = React.useState(false);
    const [width, setWidth] = React.useState(0);
    const measure = React.useCallback((event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width), []);
    const { folder, crew, agent } = missing;
    const folderNeeds = useFolderNeeds(missing);
    const crewNeeds = useCrewNeeds(crew);
    const needs = [...crewNeeds, ...folderNeeds];
    const check = useCheckAgain(missing);

    const settled = crew?.settled ? (
        <View style={styles.settled}>
            <ServiceAccountSettled account={crew.settled.account} completion={crew.settled}
                agentIds={agent ? [agent.agentId] : undefined} onDismiss={() => crew.setSettled(null)} />
        </View>
    ) : null;
    const first = needs[0];
    if (!first) {
        return (
            <View testID="new-session-missing" style={styles.strip}>
                {missing.checkFailed ? (
                    <View testID="new-session-missing.failed" style={styles.line} accessibilityLiveRegion="polite">
                        <Icon name="warning" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                        <Text variant="body" style={styles.failed}>{t('newSession.missingForJob.checkFailed')}</Text>
                        {check.action}
                    </View>
                ) : null}
                {settled}
            </View>
        );
    }
    const toggle = (
        <IconButton testID="new-session-missing.toggle" iconName={open ? 'caret-up' : 'caret-down'} variant="plain" size={30}
            accessibilityLabel={t(open ? 'common.hide' : 'newSession.missingForJob.seeWhatWaits')} expanded={open} onPress={() => setOpen(!open)} />
    );
    if (!open) {
        const rest = needs.length - 1;
        const after = rest === 0 ? t('newSession.missingForJob.restStarts')
            : rest === 1 ? t('newSession.missingForJob.oneMore') : t('newSession.missingForJob.more', { count: rest });
        return (
            <View testID="new-session-missing" style={styles.strip} onLayout={measure}>
                <View style={styles.line}>
                    <HappierPressable testID="new-session-missing.line" accessibilityRole="button" accessibilityState={{ expanded: false }}
                        onPress={() => setOpen(true)}
                        style={(state) => [styles.lineWords, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                        <View style={styles.marks}>
                            {needs.slice(0, LINE_MARKS).map((need, index) => (
                                <View key={need.id} style={[styles.lineMark, index ? styles.lineMarkNext : null]}>{need.mark('inline')}</View>
                            ))}
                        </View>
                        <View style={[styles.words, phone ? null : styles.wordsBeside]}>
                            <Text variant="body" emphasis="semiBold" style={styles.title}>{first.title}</Text>
                            <Text variant={phone ? 'meta' : 'body'} style={styles.quiet}>{`${first.consequence} ${after}`}</Text>
                        </View>
                    </HappierPressable>
                    {rest === 0 ? <NeedFix need={first} /> : null}
                    {toggle}
                </View>
                {settled}
            </View>
        );
    }
    const spots = agent ? needs.length + 1 : needs.length;
    const columns = Math.max(1, Math.min(spots, Math.max(2, Math.floor((width || (phone ? 342 : 680)) / (phone ? SPOT_MIN_PHONE_PX : SPOT_MIN_PX)))));
    const place = folder ? t('newSession.missingForJob.folderOn', {
        folder: resolveWorkspacePathBasenameV1(folder.workspace.rootPath) ?? folder.workspace.rootPath, machine: folder.machineName ?? '',
    }) : null;
    return (
        <View testID="new-session-missing" style={[styles.strip, styles.open]} onLayout={measure}>
            <View style={styles.head}>
                <View style={styles.headWords}>
                    <Text variant="label" emphasis="semiBold" style={styles.title}>{t('newSession.missingForJob.title')}</Text>
                    {place && folder?.machineName ? <Text testID="new-session-missing.place" variant="meta" numberOfLines={1} style={styles.quiet}>{place}</Text> : null}
                </View>
                {check.action}
                {toggle}
            </View>
            <ScrollView style={styles.scroll} contentContainerStyle={styles.spots} keyboardShouldPersistTaps="handled">
                {agent ? (
                    <Spot testID="new-session-missing.agent" columns={columns} first ready name={agent.name}
                        state={t('newSession.missingForJob.canStart')} mark={<AgentIcon agentId={agent.agentId} size={ICON_SIZE.md} />} />
                ) : null}
                {needs.map((need, index) => {
                    const position = agent ? index + 1 : index;
                    const spot = (installing: boolean) => (
                        <Spot key={need.id} testID={`new-session-missing.${need.id}`} columns={columns} first={position % columns === 0}
                            ready={need.ready} name={need.name} mark={need.mark('column')}
                            state={installing ? t('machineAgents.installing') : need.state}>
                            {installing ? null : <NeedFix need={need} />}
                        </Spot>
                    );
                    return need.install ? <CrewSoftwareInstallRow key={need.id} receipt={need.install} renderRow={spot} /> : spot(false);
                })}
            </ScrollView>
            {settled}
            <Text variant="body" style={styles.quiet}>{t(missing.line && needs.length === 1 ? 'newSession.missingForJob.youCanSend' : 'newSession.missingForJob.sendNow')}</Text>
        </View>
    );
});

function NeedFix({ need }: Readonly<{ need: Need }>) {
    if (!need.fix || need.ready) return null;
    return <RoundButton testID={`new-session-missing.${need.id}.fix`} size="small" display="secondary" title={need.fix.label}
        accessibilityLabel={need.fix.accessibilityLabel} loading={need.fix.loading} disabled={need.fix.disabled} onPress={need.fix.onPress} />;
}

/** One of those who start or wait, joined to the one before it: a solid line to what can start, a dashed one to what waits. */
function Spot(props: Readonly<{
    testID: string; columns: number; first: boolean; ready?: boolean; name: string; state: string; mark: React.ReactNode; children?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    return (
        <View testID={props.testID} style={[styles.spot, { width: `${100 / props.columns}%` }]}>
            {props.first ? null : <View style={[styles.join, props.ready ? null : styles.joinWaits]} />}
            <View style={[styles.circle, props.ready ? styles.circleReady : styles.circleWaits]}>
                <View style={props.ready ? null : styles.markWaits}>{props.mark}</View>
                {props.ready ? <View style={styles.tick}><Icon name="check" size={10} color={theme.colors.background.canvas} /></View> : null}
            </View>
            <Text variant="body" emphasis="medium" numberOfLines={3} accessibilityLabel={props.name} style={styles.spotName}>{wrapsAtUnderscore(props.name)}</Text>
            <Text variant="meta" numberOfLines={3} style={styles.spotState}>{props.state}</Text>
            {props.children ? <View style={styles.spotFix}>{props.children}</View> : null}
        </View>
    );
}

/** The folder's missing names. A key is chosen through the Project's own picker and read again once it is saved. */
function useFolderNeeds({ folder, names, line }: NewSessionMissing): Need[] {
    const router = useRouter();
    const workspace = folder?.workspace ?? null;
    const binding = folder?.binding ?? null;
    const [lifetime, setLifetime] = React.useState<AbortController | null>(null);
    React.useEffect(() => {
        if (!workspace) return;
        const next = new AbortController();
        setLifetime(next);
        return () => next.abort();
    }, [binding, workspace]);
    const signal = lifetime?.signal ?? null;
    const client = React.useMemo(() => workspace && binding && signal
        ? createProjectManifestActionClient({ workspace, expectedAccountId: binding.accountId, signal }) : null, [binding, signal, workspace]);
    const requirements = folder?.manifest?.environmentVariables;
    const isSecret = (name: string) => requirements?.find(requirement => requirement.name === name)?.kind === 'secret';
    const bindings = useProjectEnvironmentBindings(workspace, binding, client, signal ?? NEVER_ABORTED, names.some(isSecret));
    if (!folder) return [];
    const openScripts = () => router.push(buildProjectRouteHref({
        workspaceRefId: folder.workspace.workspaceId, serverId: folder.workspace.serverId, segment: 'scripts',
        activeRootPath: folder.workspace.rootPath, defaultRootPath: folder.workspace.rootPath,
    }));
    const scripts = (name: string) => ({ label: t('newSession.missingForJob.openScripts'),
        accessibilityLabel: `${t('newSession.missingForJob.openScripts')}: ${name}`, onPress: openScripts });
    if (line) {
        const name = t('newSession.missingForJob.setup');
        return [{ id: 'setup', mark: glyph('terminal'), title: line, consequence: t('newSession.missingForJob.youCanSend'), name, state: line, fix: scripts(name) }];
    }
    const reading = Boolean(folder.read && 'refreshing' in folder.read && folder.read.refreshing);
    return names.map((name): Need => {
        const secret = isSecret(name);
        const added = secret && bindings.bindings?.[name] !== undefined && reading;
        const failed = bindings.error?.name === name;
        return {
            id: name, name, ready: added,
            mark: glyph(secret ? 'key' : 'sliders-horizontal'),
            title: t('newSession.missingForJob.isMissing', { name }),
            consequence: t('newSession.missingForJob.waits'),
            state: added ? t('newSession.missingForJob.added')
                : failed ? t('projects.scripts.environment.saveFailed')
                    : t(secret ? 'newSession.missingForJob.noKey' : 'newSession.missingForJob.goesInEnv'),
            fix: secret ? {
                label: t('newSession.missingForJob.addKey'),
                accessibilityLabel: t('projects.scripts.environment.chooseNamed', { name }),
                loading: bindings.pendingName === name,
                disabled: !bindings.available || bindings.pendingName !== null,
                onPress: () => { void bindings.choose(name).then(saved => { if (saved) folder.checkAgain(); }); },
            } : scripts(name),
        };
    });
}
const NEVER_ABORTED = new AbortController().signal;

/** The Crew's needs, each with the setup its own page has. */
function useCrewNeeds(crew: NewSessionMissing['crew']): Need[] {
    const [installs, setInstalls] = React.useState<ReadonlyMap<string, CrewSoftwareInstall>>(new Map());
    if (!crew) return [];
    const { crewId, scope, machineId, lifetime } = crew;
    return crew.needs.map((entry: MissingCrewNeed): Need => {
        const { kind, need } = entry;
        const id = `${kind}.${need.key}`;
        const account = 'serviceId' in need ? need : null;
        const label = t(account ? 'botTemplateRecipient.connect' : 'machineAgents.setUp');
        return {
            id, name: need.name,
            mark: size => <SetupNeedMark size={size} kind={account ? 'account' : kind === 'software' ? 'software' : 'mcp'}
                {...(account ? { serviceId: account.serviceId } : {})} />,
            title: t(account ? 'newSession.missingForJob.notConnected' : 'newSession.missingForJob.isMissing', { name: need.name }),
            consequence: need.skipConsequence || t('newSession.missingForJob.waits'),
            state: account ? t('crews.notConnected') : t('newSession.missingForJob.notSetUp'),
            install: installs.get(`${crewId}.${machineId}.${need.key}`),
            fix: {
                label, accessibilityLabel: `${label}: ${need.name}`,
                onPress: () => {
                    const service = account ? accountServiceIdentity(account.serviceId) : null;
                    if (account) {
                        if (service) void presentConnectSheet({ scope, service, intent: 'link' }).then(result => {
                            if (result.kind === 'dismissed') return;
                            crew.setSettled(result);
                            crew.retry();
                        });
                        return;
                    }
                    showCrewNeedSetupSheet({ crewId, scope, machineId,
                        needs: { connectedAccounts: [], software: [], mcpServers: [], [kind]: [need] },
                        onInstalling: operationId => {
                            if (!machineId || !lifetime?.isCurrent()) return;
                            setInstalls(current => new Map(current).set(`${crewId}.${machineId}.${need.key}`, {
                                address: { serverId: scope.serverId, operationId }, machineId, lifetime,
                            }));
                        } });
                },
            },
        };
    });
}

/** Check again, and for a moment what it did. */
function useCheckAgain({ folder, crew }: NewSessionMissing) {
    const read = folder?.read ?? null;
    const [asked, setAsked] = React.useState<Readonly<{ read: typeof read }> | null>(null);
    const [checked, setChecked] = React.useState(false);
    const reading = Boolean(read && 'refreshing' in read && read.refreshing);
    const busy = asked !== null && (reading || asked.read === read);
    React.useEffect(() => {
        if (!asked || busy) return;
        setAsked(null);
        setChecked(true);
    }, [asked, busy]);
    React.useEffect(() => {
        if (!checked) return;
        const timer = setTimeout(() => setChecked(false), CHECKED_MS);
        return () => clearTimeout(timer);
    }, [checked]);
    return {
        action: busy ? <Checking /> : (
            <View>
                <TextLinkButton testID="new-session-missing.check" size="meta"
                    label={t(checked ? 'newSession.missingForJob.checkedNow' : 'newSession.missingForJob.checkAgain')}
                    onPress={() => {
                        if (folder) {
                            setAsked({ read });
                            folder.checkAgain();
                        }
                        crew?.retry();
                    }} />
            </View>
        ),
    };
}

function Checking() {
    const { theme } = useUnistyles();
    return (
        <View style={styles.checking} accessibilityLiveRegion="polite">
            <ActivitySpinner size="small" color={theme.colors.text.secondary} />
            <Text variant="meta" style={styles.quiet}>{t('newSession.missingForJob.checking')}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    strip: {
        backgroundColor: theme.colors.surface.tray,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border.subtle,
    },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 52, paddingVertical: theme.space.s8, paddingLeft: theme.space.s12, paddingRight: theme.space.s8 },
    lineWords: { flex: 1, minWidth: 0, minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, borderRadius: theme.borderRadius.md },
    marks: { flexDirection: 'row' },
    lineMark: {
        width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
        borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.colors.text.tertiary, backgroundColor: theme.colors.surface.tray,
    },
    lineMarkNext: { marginLeft: -theme.space.s6 },
    words: { flex: 1, minWidth: 0 },
    wordsBeside: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s8 },
    title: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    failed: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
    open: { paddingTop: theme.space.s10, paddingBottom: theme.space.s14, paddingLeft: theme.space.s16, paddingRight: theme.space.s12 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 30 },
    headWords: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8 },
    checking: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s8 },
    scroll: { flexGrow: 0, maxHeight: SPOTS_MAX_PX, marginTop: theme.space.s14, marginBottom: theme.space.s12 },
    spots: { flexDirection: 'row', flexWrap: 'wrap', rowGap: theme.space.s16 },
    spot: { alignItems: 'center', paddingHorizontal: theme.space.s4 },
    join: { position: 'absolute', top: CIRCLE_PX / 2, left: '-50%', right: '50%', marginHorizontal: CIRCLE_PX / 2 + theme.space.s8, borderTopWidth: 1.5, borderColor: theme.colors.border.default },
    joinWaits: { borderStyle: 'dashed' },
    circle: { width: CIRCLE_PX, height: CIRCLE_PX, borderRadius: CIRCLE_PX / 2, alignItems: 'center', justifyContent: 'center' },
    circleReady: { backgroundColor: theme.colors.surface.base, borderWidth: 1, borderColor: theme.colors.border.default },
    circleWaits: { borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.colors.text.tertiary },
    markWaits: { opacity: 0.6 },
    tick: {
        position: 'absolute', right: -5, bottom: -5, width: 21, height: 21, borderRadius: 11, alignItems: 'center', justifyContent: 'center',
        borderWidth: 2, borderColor: theme.colors.surface.tray, backgroundColor: theme.colors.text.primary,
    },
    spotName: { marginTop: theme.space.s8, textAlign: 'center', color: theme.colors.text.primary },
    spotState: { textAlign: 'center', color: theme.colors.text.secondary },
    spotFix: { marginTop: theme.space.s8 },
    settled: { paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s8 },
}));

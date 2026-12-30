import {
    Action as PluginAction,
    ApprovalPrompt as PluginApprovalPrompt,
    CollectionSavedViewsStrip as PluginCollectionSavedViewsStrip,
    PageHeader as PluginPageHeader,
    type CollectionSavedViewStripItem,
    ActionPanel as PluginActionPanel,
    Button as PluginButton,
    Badge as PluginBadge,
    Banner as PluginBanner,
    BrandMark as PluginBrandMark,
    Card as PluginCard,
    CodeBlock as PluginCodeBlock,
    Chart as PluginChart,
    DataRows as PluginDataRows,
    DataTable as PluginDataTable,
    ContextMenu as PluginContextMenu,
    Divider as PluginDivider,
    Dropdown as PluginDropdown,
    defineUiSurface,
    EmptyState as PluginEmptyState,
    ErrorState as PluginErrorState,
    LoadingState as PluginLoadingState,
    Form as PluginForm,
    Heading as PluginHeading,
    Icon as PluginIcon,
    IconButton as PluginIconButton,
    Image as PluginImage,
    Label as PluginLabel,
    Link as PluginLink,
    List as PluginList,
    Item as PluginItem,
    ItemGroup as PluginItemGroup,
    Markdown as PluginMarkdown,
    Menu as PluginMenu,
    Metadata as PluginMetadata,
    Metric as PluginMetric,
    Popover as PluginPopover,
    Progress as PluginProgress,
    Row as PluginRow,
    Screen as PluginScreen,
    ScrollArea as PluginScrollArea,
    Stack as PluginStack,
    Spinner as PluginSpinner,
    State as PluginState,
    Status as PluginStatus,
    ReviewSeverity as PluginReviewSeverity,
    Surface as PluginSurface,
    Text as PluginText,
    Tabs as PluginTabs,
} from '@happier-dev/plugin-ui';
import { CountedDisclosureItem as PluginCountedDisclosureItem } from '@happier-dev/plugin-ui/components';
import { PluginCheckboxSpecimen } from '@/components/dev/pluginUi/CheckboxSpecimen';
import { ReviewPublicationSheetSpecimen } from '@/components/dev/pluginUi/ReviewPublicationSheetSpecimen';
import { FlowSheetSpecimen } from '@/components/dev/pluginUi/FlowSheetSpecimen';
import {
    HappierBadge,
    HappierBanner,
    HappierDivider,
    HappierHeading,
    HappierLink,
    HappierMetadata,
    HappierProgress,
    HappierTabs,
} from '@happier-dev/plugin-ui/presentation';
import {
    HappierUiEnvironmentProvider,
    type HappierUiEnvironment,
} from '@happier-dev/plugin-ui/environment';
import type { PluginUiHostApi, RenderContext, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { PLUGIN_UI_HOST_API_VERSION_V1 } from '@happier-dev/protocol/plugins/ui';
import { Ionicons } from '@expo/vector-icons';
import { CollectionPreviewSample, CollectionSingleLineSample } from '@/components/dev/pluginUi/CollectionPreviewSample';
import { FindBarSpecimen } from '@/components/dev/pluginUi/FindBarSpecimen';
import { PluginPullRequestPreviewSample } from '@/components/dev/pluginUi/PullRequestPreviewSample';
import { SavedSkillCardSpecimen } from '@/components/dev/pluginUi/SavedSkillCardSpecimen';
import { CorePageAnatomySample, PluginPageAnatomySample } from '@/components/dev/pluginUi/PageAnatomySample';
import { CoreNavigationColumnSample, PluginNavigationColumnSample } from '@/components/dev/pluginUi/NavigationColumnSample';
import { appShellColumnSurface } from '@/components/navigation/shell/appRail/appShellColumnSurface';
import { DetailsPaneSlotHost, useDetailsPaneSlotBinding } from '@/components/appShell/panes/details/DetailsPaneSlot';
import { projectPluginUiHostPalette } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Text } from '@/components/ui/text/Text';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { t } from '@/text';
import { createMountedPluginUiPresentationHost } from '@/components/plugins/surfaces/mountedPluginUiPresentationHost';
import {
    createPluginSurfaceContext,
    usePluginSurfaceAccountEncryptionMode,
    usePluginSurfaceEnvironment,
    type PluginSurfaceEnvironment,
} from '@/components/plugins/surfaces/pluginSurfaceContext';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { sync } from '@/sync/sync';

/**
 * The deterministic in-app mount for each graduated shared-presentation family
 * (§8.2).
 *
 * It renders every family through BOTH adapters side by side — Happier core's
 * and the plugin surface's — so the §7 layer-6 browser and device lanes have one
 * stable place to prove that "shared" really means shared, and so a visual
 * divergence between the two is visible to a human at a glance.
 *
 * Not a catalog or an authoring system: it is one more screen under the existing
 * `dev/**` demo-surface owner, exactly like `typography`, `list-demo` and the
 * other 24.
 */
const PLUGIN_UI_DEMO_TRANSLATIONS: Readonly<Record<string, string>> = {
    'dev.pluginUi.translated': 'Resolved from the plugin translation bundle',
};

type DemoSurfaceContext = Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    context: SurfaceContext | null;
    environment: PluginSurfaceEnvironment;
}>;

function useDemoSurfaceContext(): DemoSurfaceContext {
    const environment = usePluginSurfaceEnvironment(resolveLocalServicePreviewPlatform());
    // This route is still an executable public SDK mount. It therefore uses
    // the same Account lifetime and canonical cache reader as a production
    // surface rather than fabricating a public Account-mode disclosure.
    const [, refreshAfterAccountRetirement] = React.useReducer((revision: number) => revision + 1, 0);
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    React.useEffect(() => {
        const retirement = accountLifetime?.onRetire(refreshAfterAccountRetirement);
        return () => retirement?.dispose();
    }, [accountLifetime]);
    const credentials = sync.getCredentials();
    const credentialScope = credentials ? resolveAuthCredentialsScopeKey(credentials) : null;
    const isAccountEncryptionModeCurrent = React.useCallback((): boolean => {
        const currentCredentials = sync.getCredentials();
        return Boolean(
            credentialScope
            && currentCredentials
            && accountLifetime?.isCurrent() === true
            && resolveAuthCredentialsScopeKey(currentCredentials) === credentialScope,
        );
    }, [accountLifetime, credentialScope]);
    const accountEncryptionModeReadiness = usePluginSurfaceAccountEncryptionMode({
        accountLifetime,
        credentials,
    });
    // The hook reports readiness; only a ready disclosure carries the Account mode.
    const accountEncryptionMode = accountEncryptionModeReadiness.status === 'ready'
        ? accountEncryptionModeReadiness.mode
        : null;
    const context = React.useMemo(() => {
        if (!accountLifetime || !accountEncryptionMode || !isAccountEncryptionModeCurrent()) {
            return null;
        }
        return createPluginSurfaceContext({
            // This in-app authoring demo is not a Registry destination. Model it as
            // the closed embedded arm instead of inventing a destination binding.
            mount: {
                kind: 'embedded',
                role: 'dev-plugin-ui-shared-presentation',
                presentation: 'content',
            },
            target: { kind: 'app' },
            accountEncryptionMode,
            environment,
            translations: PLUGIN_UI_DEMO_TRANSLATIONS,
            targetedContributions: {
                target: {
                    pluginId: 'happier.dev',
                    occurrenceId: 'dev-plugin-ui-shared-presentation',
                    sourceCustody: {
                        kind: 'development',
                        registeredRootId: 'dev-plugin-ui-shared-presentation',
                    },
                },
                points: [],
            },
        });
    }, [accountEncryptionMode, accountLifetime, environment, isAccountEncryptionModeCurrent]);
    return React.useMemo(
        () => ({ accountLifetime, context, environment }),
        [accountLifetime, context, environment],
    );
}

type DemoSurfaceHost = Readonly<{
    renderContext: RenderContext;
    presentationHost: ReturnType<typeof createMountedPluginUiPresentationHost>;
    push: (context: SurfaceContext) => void;
}>;

/**
 * A bound surface controller shaped like the real one (§3.1): ONE `hostApi`
 * instance for the mounted surface, whose `watchContext` is a real producer.
 *
 * The render context is built once, from the FIRST snapshot, and every later
 * theme / text-scale change reaches the surface only through `watchContext`.
 * That is deliberate: it makes this screen falsify "the surface is pinned to the
 * facts the host held at mount" — a provider that re-read its `context` prop
 * would still look correct here if the prop were also refreshed.
 */
function createDemoSurfaceHost(initial: SurfaceContext): DemoSurfaceHost {
    let current = initial;
    const listeners = new Set<(context: SurfaceContext) => void>();
    const hostApi = {
        version: () => ({
            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
            wireVersion: 1,
            methods: ['context', 'watchContext', 'openDeployment'],
        }),
        context: async () => current,
        widgetArea: async () => {
            throw new Error('dev surface has no Widget area');
        },
        actionControl: async () => {
            throw Object.assign(new Error('Host Action controls are unavailable in this gallery'), { code: 'unsupported_method' });
        },
        watchContext: async (listener: (context: SurfaceContext) => void) => {
            listeners.add(listener);
            return {
                dispose() {
                    listeners.delete(listener);
                },
            };
        },
        // Slow on purpose: the action family's pending state is only observable
        // — live, or in the layer-6 lanes — while a dispatch is unresolved.
        executeAction: (async () => {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            return null;
        }) as PluginUiHostApi['executeAction'],
        selectActionInput: async () => {
            throw new Error('dev surface has no Action input selector');
        },
        admitAction: async () => {
            throw new Error('dev surface has no Account Action admission');
        },
        openNewSession: async () => {
            throw new Error('dev surface cannot open New Session');
        },
        openSideChat: async () => {
            throw new Error('dev surface cannot open Side Chat');
        },
        openManagedMachineConfiguration: async () => {
            throw new Error('dev surface cannot open Machine configuration');
        },
        openDeployment: async () => {
            throw new Error('dev surface cannot open a deployment');
        },
        openAutomationEvent: async () => {
            throw new Error('dev surface cannot open Automation Event authoring');
        },
        revealSessionInput: async () => {
            throw new Error('dev surface cannot reveal Session input');
        },
        pickWorkspaceFile: async () => ({ kind: 'unavailable', reason: 'checkout_unavailable' }),
        openConnectedAccounts: async () => {
            throw new Error('dev surface cannot open Connected Accounts');
        },
        settleEphemeralInput: async () => {
            throw new Error('dev surface has no ephemeral input');
        },
        readResource: async () => {
            throw new Error('dev surface has no resources');
        },
        statOpenableContent: async () => ({ status: 'unsupported' as const }),
        watchOpenableContent: async () => ({ dispose: () => undefined }),
        readOpenableContent: async () => ({ status: 'unsupported' as const }),
        watchResource: async () => {
            throw new Error('dev surface has no resources');
        },
        activeComposer: async () => {
            throw new Error('dev surface has no Composer');
        },
        readComposer: async () => {
            throw new Error('dev surface has no Composer');
        },
        readDiscussionComposer: async () => {
            throw new Error('dev surface has no Composer');
        },
        watchComposer: async () => {
            throw new Error('dev surface has no Composer');
        },
        applyComposer: async () => {
            throw new Error('dev surface has no Composer');
        },
        focusComposer: async () => {
            throw new Error('dev surface has no Composer');
        },
        setComposerDecorations: async () => {
            throw new Error('dev surface has no Composer');
        },
        acquireComposerInputLock: async () => {
            throw new Error('dev surface has no Composer');
        },
        pickComposerMedia: async () => {
            throw new Error('dev surface has no Composer');
        },
        inspectComposerContent: async () => {
            throw new Error('dev surface has no Composer');
        },
        releaseComposerContent: async () => {
            throw new Error('dev surface has no Composer');
        },
        readSession: async () => null,
        readMachineDisplayName: async () => ({ status: 'unavailable' }),
        readEntityDragItem: async () => { throw new Error('dev surface has no mounted entity runtime'); },
        updateEntityDragDrop: async () => { throw new Error('dev surface has no mounted entity runtime'); },
        watchEntityDragDrop: async () => { throw new Error('dev surface has no mounted entity runtime'); },
        readStoredImage: async () => { throw new Error('dev surface has no stored images'); },
        downloadFile: async () => { throw new Error('dev surface has no download destination'); },
        watchLiveStream: async () => { throw new Error('dev surface has no live streams'); },
        watchPresence: async () => { throw new Error('dev surface has no Artifact presence'); },
        watchSession: async () => {
            throw new Error('dev surface has no Session store');
        },
        respondToSessionPermission: async () => ({ status: 'refused', reason: 'sessionUnavailable' }),
        publishCurrentUiContext: () => undefined,
        openSurface: async () => undefined,
        openResource: async () => {
            throw new Error('dev surface has no openable resources');
        },
        replacePageLocation: async () => {
            throw new Error('dev surface has no page location');
        },
        setUnsavedChanges: async () => {
            throw new Error('dev surface has no page guard');
        },
        deviceState: async () => {
            throw new Error('dev surface has no device draft storage');
        },
        setPageNavigation: async () => {
            throw new Error('dev surface has no page navigation');
        },
        notify: async () => undefined,
        confirm: async () => false,
        diagnostic: () => undefined,
        readClipboard: async () => '',
        writeClipboard: async () => undefined,
        openExternalLink: async () => undefined,
    } satisfies PluginUiHostApi;

    const renderContext = {
        plugin: Object.freeze({ id: 'happier.dev', version: '1.0.0' }),
        surface: initial,
        hostApi,
        signal: new AbortController().signal,
    } satisfies RenderContext;
    return {
        renderContext: Object.freeze(renderContext),
        presentationHost: createMountedPluginUiPresentationHost({ displayName: 'Happier Dev' }, { pluginId: 'dev.happier.gallery' }),
        push(next: SurfaceContext) {
            current = next;
            for (const listener of listeners) listener(next);
        },
    };
}

/**
 * The artifact installs this environment inside `PluginUiProvider`. These core
 * samples intentionally remain a sibling so the demo can show both adapters;
 * adapt the page's existing environment facts instead of creating another
 * theme, accessibility, or localization owner.
 */
function createDemoCorePresentationEnvironment(environment: PluginSurfaceEnvironment): HappierUiEnvironment {
    return {
        theme: environment.theme,
        localization: {
            locale: environment.locale,
            direction: environment.direction,
            translate: (key, fallback) => PLUGIN_UI_DEMO_TRANSLATIONS[key] ?? fallback ?? '',
        },
        accessibility: {
            textScale: environment.textScale,
            reducedMotion: environment.reducedMotion,
            screenReaderEnabled: environment.screenReaderEnabled,
            contrast: environment.contrast,
        },
        platform: {
            platform: environment.platform,
            colorScheme: environment.colorScheme,
        },
        insets: {
            safeArea: environment.safeAreaInsets,
        },
    };
}

function Sample({ title, children }: Readonly<{ title: string; children: React.ReactNode }>) {
    return (
        <View style={styles.sample} testID={`plugin-ui-sample-${title.replace(/\s+/gu, '-').toLowerCase()}`}>
            <Text style={styles.sampleTitle}>{title}</Text>
            {children}
        </View>
    );
}

/**
 * The resolvable states of a resource, rendered through the plugin adapters.
 *
 * `State` is mounted with a real snapshot per status rather than the individual
 * views alone: the thing that regressed before was the DISCRIMINATION — an
 * unresolved resource rendered an inert element instead of a loading state.
 */
function PluginStateSamples() {
    return (
        <View>
            <Sample title="Saved skill card — four states">
                <SavedSkillCardSpecimen />
            </Sample>
            <Sample title="Plugin Collection — table, peek, table → split">
                <CollectionPreviewSample />
            </Sample>
            <Sample title="Plugin Collection — single-line list rows">
                <CollectionSingleLineSample />
            </Sample>
            <Sample title="Plugin State — loading">
                <PluginState resource={{ freshness: 'unknown', pending: 'initial', subscription: 'unsupported' }} />
            </Sample>
            <Sample title="Plugin State — empty">
                <PluginState
                    resource={{ freshness: 'fresh', pending: 'idle', subscription: 'unsupported' }}
                    empty={<PluginEmptyState title="No findings" description="This project is clean." testID="plugin-empty-state" />}
                />
            </Sample>
            <Sample title="Plugin State — error">
                <PluginState resource={{ freshness: 'unknown', pending: 'idle', subscription: 'unsupported', error: { message: 'The review service did not answer.' } }} />
            </Sample>
            <Sample title="Plugin State — ready">
                <PluginState resource={{ freshness: 'fresh', pending: 'idle', subscription: 'unsupported',
                    value: { contentType: 'text/plain', digest: 'sample-ready', bytes: new TextEncoder().encode('4 findings') } }}>
                    {(value) => <PluginText value={new TextDecoder().decode(value.bytes)} testID="plugin-state-ready" />}
                </PluginState>
            </Sample>
            <Sample title="Plugin LoadingState with copy">
                <PluginLoadingState title="Checking the workspace" description="This usually takes a moment." testID="plugin-loading-state" />
            </Sample>
            <Sample title="Plugin ErrorState">
                <PluginErrorState title="Could not reach the server" description="Retry once the daemon is back." details="unavailable · host_api_method_unavailable:executeAction" testID="plugin-error-state" />
            </Sample>
            <Sample title="Plugin Spinner tones">
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <PluginSpinner accessibilityLabel="Loading" testID="plugin-spinner-default" />
                    <PluginSpinner size="large" tone="accent" accessibilityLabel="Loading accent" />
                </View>
            </Sample>
            <Sample title="Plugin Status">
                <PluginStatus tone="success" label="Connected" testID="plugin-status-success" />
                <PluginStatus tone="warning" label="Degraded" pulsing />
                <PluginStatus tone="danger" label="Disconnected" />
                <PluginStatus
                    tone="warning"
                    label="Some sources could not be read"
                    value="acme/ledger — Not installed or enabled on this machine."
                    action={<PluginButton title="Manage sources" variant="secondary" size="small" onPress={() => {}} />}
                    testID="plugin-status-notice-reason"
                />
            </Sample>
            <Sample title="Plugin ReviewSeverity">
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
                    {(['blocker', 'high', 'medium', 'low', 'nit'] as const).map((severity) => (
                        <PluginReviewSeverity key={severity} severity={severity} label={severity[0]!.toUpperCase() + severity.slice(1)} />
                    ))}
                    <PluginReviewSeverity severity="high" presentation="badge" label="High" />
                    <PluginReviewSeverity severity="low" presentation="badge" label="Low" />
                </View>
            </Sample>
            <PluginButtonSamples />
            <PluginBuiltInParitySamples />
            <Sample title="Plugin Checkbox — Viewed in a Files row">
                <PluginCheckboxSpecimen />
            </Sample>
            <Sample title="Plugin ReviewPublicationSheet">
                <ReviewPublicationSheetSpecimen />
            </Sample>
            <Sample title="Plugin and core flow sheets">
                <FlowSheetSpecimen />
            </Sample>
            <PluginActionSamples />
            <PluginExpandedSamples />
        </View>
    );
}

function PluginExpandedSamples() {
    const [formValue, setFormValue] = React.useState<Record<string, unknown>>({ name: 'Preview', enabled: true });
    const [popoverOpen, setPopoverOpen] = React.useState(false);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [dropdownOpen, setDropdownOpen] = React.useState(false);
    const [contextMenuOpen, setContextMenuOpen] = React.useState(false);
    const [scope, setScope] = React.useState<'project' | 'workspace'>('project');
    const [lastOverlayAction, setLastOverlayAction] = React.useState<string | null>(null);
    const [tab, setTab] = React.useState('summary');
    return (
        <PluginScreen>
            <PluginScrollArea>
                <PluginStack gap="small">
                    <PluginHeading value="Presentation families" level={2} />
                    <PluginLabel value="Shared owner" />
                    <PluginRow gap="small">
                        <PluginIcon name="check" accessibilityLabel="Ready" />
                        <PluginBadge value="Preview" />
                    </PluginRow>
                    <PluginDivider />
                    <PluginMetadata entries={[{ label: 'Owner', value: 'plugin-ui' }]} />
                    <PluginMetric label="Signups this week" value={1284}
                        comparison={{ value: '+18%', label: 'vs the week before', meaning: 'good' }} />
                    <PluginChart label="Signups per day" style="bar" points={[{ x: 'Thu', y: 142 }, { x: 'Fri', y: 168 },
                        { x: 'Sat', y: 151 }, { x: 'Sun', y: 190 }, { x: 'Mon', y: 214 }, { x: 'Tue', y: 236 }, { x: 'Wed', y: 183 }]} />
                    <PluginDataRows label="Onboarding funnel" columns={[{ label: 'Step' }, { label: 'People', proportion: true }]}
                        rows={[['Signed up', 1284], ['Paired a machine', 812], ['Started a session', 655]]} />
                    <PluginDataTable label="Newest people" columns={[{ label: 'Person' }, { label: 'Plan', priority: 'secondary' },
                        { label: 'Got to' }, { label: 'Joined' }]} rows={[['Mira Kovač', 'Team', 'Paired 2 machines', '10:38'],
                        ['Jonas Weber', 'Free', 'Started a session', '10:21']]} />
                    <PluginLink title="Documentation" url="https://example.test" />
                    <PluginProgress value={0.5} label="Half complete" />
                    <PluginBanner title="Portable" description="One shared presentation seam." tone="info" />
                    <PluginMarkdown value="**Markdown** through the incumbent renderer." />
                    <PluginCodeBlock code="const shared = true;" language="ts" copyLabel="Copy code" />
                    <PluginBrandMark showName />
                    <PluginImage
                        resource={{ pluginId: 'happier.dev', localId: 'missing-preview-image' }}
                        accessibilityLabel="Missing preview image"
                        fallback="P"
                    />
                    <PluginList accessibilityLabel="Example list">
                        <PluginList.Section title="Section">
                            <PluginList.Item
                                secondaryActions={[{ id: 'inspect-preview', label: 'Inspect preview' }]}
                                secondaryActionAccessibilityLabel="Preview actions"
                                onSecondaryAction={(id) => setLastOverlayAction(`List action: ${id}`)}
                            ><PluginText value="Item" /></PluginList.Item>
                        </PluginList.Section>
                    </PluginList>
                    <PluginItemGroup accessibilityLabel="Standalone item group">
                        <PluginItem title="Standalone item" subtitle="Shared row and group semantics" />
                        <PluginIconButton
                            accessibilityLabel="Refresh preview"
                            icon={<PluginIcon name="refresh" />}
                            onPress={() => undefined}
                        />
                    </PluginItemGroup>
                    <PluginItemGroup>
                        <CountedDisclosureItem title={t('systemStatus.machine.offline')} count={3} testID="core-counted-demo">
                            <Text testID="core-counted-demo.details">Laptop · Desktop · Build server</Text>
                        </CountedDisclosureItem>
                        <PluginCountedDisclosureItem title={t('systemStatus.machine.offline')} count={3} testID="plugin-counted-demo">
                            <PluginText testID="plugin-counted-demo.details" value="Laptop · Desktop · Build server" />
                        </PluginCountedDisclosureItem>
                    </PluginItemGroup>
                    <PluginForm
                        hints={{ fields: [
                            { path: 'name', title: 'Name', widget: 'text', required: true },
                            { path: 'enabled', title: 'Enabled', widget: 'boolean' },
                        ] }}
                        value={formValue}
                        onChange={setFormValue}
                        onSubmit={() => undefined}
                    />
                    <PluginPopover
                        open={popoverOpen}
                        onOpenChange={setPopoverOpen}
                        trigger="Popover"
                        triggerAccessibilityLabel="Open popover"
                    ><PluginText value="Popover content" /></PluginPopover>
                    <PluginMenu
                        open={menuOpen}
                        onOpenChange={setMenuOpen}
                        trigger="Menu"
                        triggerAccessibilityLabel="Open menu"
                        items={[{ id: 'refresh', label: 'Refresh' }]}
                        onSelect={(id) => setLastOverlayAction(`Menu action: ${id}`)}
                    />
                    <PluginDropdown
                        open={dropdownOpen}
                        onOpenChange={setDropdownOpen}
                        trigger="Dropdown"
                        triggerAccessibilityLabel="Open dropdown"
                        radioGroups={[{ id: 'scope', accessibilityLabel: 'Preview scope', selectedId: scope }]}
                        items={[
                            { id: 'project', label: 'Project', kind: 'radio', radioGroupId: 'scope' },
                            { id: 'workspace', label: 'Workspace', kind: 'radio', radioGroupId: 'scope' },
                        ]}
                        onSelect={(id) => {
                            if (id === 'project' || id === 'workspace') setScope(id);
                        }}
                    />
                    <PluginContextMenu
                        open={contextMenuOpen}
                        onOpenChange={setContextMenuOpen}
                        trigger="Context menu"
                        triggerAccessibilityLabel="Open context menu"
                        items={[{ id: 'inspect', label: 'Inspect' }]}
                        onSelect={(id) => setLastOverlayAction(`Context action: ${id}`)}
                    />
                    <PluginText
                        value={lastOverlayAction ?? `Preview scope: ${scope}`}
                        testID="plugin-overlay-last-action"
                    />
                    <PluginTabs
                        value={tab}
                        onValueChange={setTab}
                        ariaLabel="Presentation sections"
                    >
                        <PluginTabs.Item value="summary" title="Summary" />
                        <PluginTabs.Item value="details" title="Details" />
                    </PluginTabs>
                </PluginStack>
            </PluginScrollArea>
        </PluginScreen>
    );
}

/**
 * The action family through the plugin adapters.
 *
 * This is the family every deciding author journey ends in: until it graduated,
 * an author could render a surface but nothing on it could be pressed. The
 * dispatching sample is the one that matters — the demo host's `executeAction`
 * takes 1.5s, so the pending announcement and the refusal of a second dispatch
 * are both observable in a real renderer.
 */
function PluginActionSamples() {
    const [refreshCount, setRefreshCount] = React.useState(0);
    const onRefresh = React.useCallback(() => { setRefreshCount((count) => count + 1); }, []);

    return (
        <View>
            <Sample title="Plugin ActionPanel — grouped actions">
                <PluginActionPanel title="Review actions" testID="plugin-action-panel">
                    <PluginActionPanel.Section title="Findings" testID="plugin-action-section">
                        <PluginAction.Execute
                            action={{ pluginId: 'happier.dev', localId: 'review.refresh' }}
                            input={{ scope: 'workspace' }}
                            title="Run review"
                            variant="primary"
                            testID="plugin-action-execute"
                        />
                        <PluginAction.Copy value="sha256:abcd" title="Copy digest" testID="plugin-action-copy" />
                    </PluginActionPanel.Section>
                    <PluginActionPanel.Section title="Elsewhere">
                        <PluginAction.OpenExternal url="https://happier.dev/docs" title="Open docs" testID="plugin-action-external" />
                        <PluginAction.OpenSurface view="detail" input={{ id: '7' }} title="Open detail" testID="plugin-action-surface" />
                        <PluginAction.Refresh onRefresh={onRefresh} testID="plugin-action-refresh" />
                    </PluginActionPanel.Section>
                </PluginActionPanel>
            </Sample>
            <Sample title="Plugin Action — refresh count">
                <PluginText value={`Refreshed ${refreshCount} time(s)`} testID="plugin-action-refresh-count" />
            </Sample>
        </View>
    );
}

/**
 * The pressable family through the plugin adapter.
 *
 * The async sample is the one that matters: the shared owner puts the control in
 * a real pending state until the promise settles, which is what a marker element
 * could never do and what both Happier core buttons used to implement twice.
 */
function PluginButtonSamples() {
    const runSlowAction = React.useCallback(
        () => new Promise<void>((resolve) => { setTimeout(resolve, 1500); }),
        [],
    );

    return (
        <View>
            <Sample title="Plugin Button — variants">
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <PluginButton title="Run review" onPress={() => {}} testID="plugin-button-primary" />
                    <PluginButton title="Cancel" variant="secondary" onPress={() => {}} testID="plugin-button-secondary" />
                    <PluginButton title="Learn more" variant="plain" onPress={() => {}} testID="plugin-button-plain" />
                </View>
            </Sample>
            <Sample title="Plugin Button — async pending">
                <PluginButton title="Refresh findings" onPress={runSlowAction} testID="plugin-button-async" />
            </Sample>
            <Sample title="Plugin Button — disabled">
                <PluginButton title="Unavailable" disabled onPress={() => {}} testID="plugin-button-disabled" />
            </Sample>
        </View>
    );
}

/**
 * The plugin-side author surface: it installs no provider and threads no host
 * wiring, exactly like an external author's component (§3.9). Everything it
 * reads arrives through the environment the artifact entry wrapper installs.
 */
const PARITY_VIEWS: readonly CollectionSavedViewStripItem[] = [
    { id: 'mine', label: 'Assigned to me', icon: 'issue' },
    { id: 'team', label: 'My team', icon: 'pin' },
    { id: 'open', label: 'Everything open', icon: 'search' },
];

/** The built-in page pieces through the public components, for side-by-side checks against a core page. */
function PluginBuiltInParitySamples() {
    const [viewId, setViewId] = React.useState('mine');
    const [views, setViews] = React.useState(PARITY_VIEWS);
    return (
        <>
            <Sample title="PageHeader: hanging controls, copyable id">
                <PluginPageHeader title="Release reviews" description="Everything waiting before the next release." actionsLayout="hang"
                    leading={<PluginBrandMark externallyLabelled />}
                    meta={[{ key: 'repo', text: 'acme/payments' }, { key: 'path', text: '/srv/repositories/acme/payments/reviews/2026', mono: true }]}
                    actions={<PluginButton title="Refresh" variant="plain" onPress={() => undefined} />} testID="parity-header" />
            </Sample>
            <Sample title="CollectionSavedViewsStrip">
                <PluginCollectionSavedViewsStrip scope="dev-gallery" testID="parity-strip" items={views} selectedId={viewId}
                    labels={{ title: 'Views', add: 'New view' }} onSelect={(id) => { if (id !== null) setViewId(id); }} onAdd={() => undefined}
                    onReorder={async (id, beforeId) => {
                        setViews((current) => {
                            const moved = current.find((view) => view.id === id);
                            if (moved === undefined) return current;
                            const rest = current.filter((view) => view.id !== id);
                            const at = beforeId === null ? rest.length : rest.findIndex((view) => view.id === beforeId);
                            return [...rest.slice(0, at), moved, ...rest.slice(at)];
                        });
                        return true;
                    }} shortcuts />
            </Sample>
            <Sample title="ApprovalPrompt: compact">
                <View style={{ maxWidth: 360 }}>
                    <PluginApprovalPrompt chrome="compact" tone="attention" eyebrow="Bash" title="Publish the release notes" testID="parity-compact"
                        footer={<PluginButton title="Allow" variant="primary" onPress={() => undefined} />} />
                </View>
            </Sample>
        </>
    );
}

/** The App's own notice, to look at beside a plugin's: the two are one card. */
const showAppNotice = () => publishPresentationNotice({ key: 'plugin-ui-specimen', message: 'Try is deleted', severity: 'info', sticky: true,
    undo: { label: 'Undo', run: () => undefined } });

function PluginSurfaceSamples() {
    return (
        <View>
            <Sample title="Plugin title tone accent">
                <PluginText variant="heading" tone="accent" value="Review summary" testID="plugin-text-title" />
            </Sample>
            <Sample title="Plugin body tone neutral">
                <PluginText value="The quick brown fox jumps over the lazy dog" testID="plugin-text-body" />
            </Sample>
            <Sample title="Plugin caption tone muted">
                <PluginText variant="micro" tone="muted" value="Last checked a moment ago" testID="plugin-text-caption" />
            </Sample>
            <Sample title="Plugin danger tone">
                <PluginText variant="label" tone="danger" value="3 findings need attention" testID="plugin-text-danger" />
            </Sample>
            <Sample title="Plugin translated key">
                <PluginText
                    valueKey="dev.pluginUi.translated"
                    fallback="Untranslated fallback"
                    testID="plugin-text-translated"
                />
            </Sample>
            <Sample title="Plugin undeclared key falls back">
                <PluginText
                    valueKey="dev.pluginUi.absent"
                    fallback="Falls back to author text, never the raw key"
                    testID="plugin-text-fallback"
                />
            </Sample>
            <Sample title="Plugin Surface">
                <PluginSurface testID="plugin-surface">
                    <PluginText value="A bounded semantic surface" />
                </PluginSurface>
            </Sample>
            <Sample title="Plugin notice over its page, and the App's own">
                <PluginSurface announce="status" materialRole="floating" floatingRole="panel" padding="small" testID="plugin-notice">
                    <PluginRow gap="medium" align="center">
                        <PluginStack grow gap="none">
                            <PluginText variant="label" value="Try is deleted" />
                            <PluginText variant="meta" tone="secondary" value="Its 30 Tasks stand directly in the job." />
                        </PluginStack>
                        <PluginButton size="small" variant="secondary" title="Undo" onPress={showAppNotice} testID="plugin-notice-app" />
                    </PluginRow>
                </PluginSurface>
            </Sample>
            <Sample title="Plugin Card">
                <PluginCard testID="plugin-card">
                    <PluginText value="A card with standard inset" />
                </PluginCard>
            </Sample>
            <PluginStateSamples />
        </View>
    );
}

/**
 * The artifact's bundle-contract export, produced exactly as a real plugin
 * produces it. The host calls it with the render context and mounts the result.
 */
// Defined when the demo first renders: native evaluates every route module at app start.
let demoSurfaces: Readonly<Record<'demo' | 'pageAnatomy' | 'navigationColumn' | 'collectionPane' | 'pullRequestPreview', ReturnType<typeof defineUiSurface>>> | undefined;
const readDemoSurfaces = () => (demoSurfaces ??= {
    demo: defineUiSurface(PluginSurfaceSamples),
    pageAnatomy: defineUiSurface(PluginPageAnatomySample),
    navigationColumn: defineUiSurface(PluginNavigationColumnSample),
    collectionPane: defineUiSurface(CollectionPreviewSample),
    pullRequestPreview: defineUiSurface(PluginPullRequestPreviewSample),
});

/**
 * The Collection preview mounted as a page that has the app details pane (as a plugin page does): its items
 * open beside it in the same pane every page uses. The binding comes from the surrounding `DetailsPaneSlotHost`.
 */
function CollectionBesideDetailsPaneSample(props: Readonly<{ host: DemoSurfaceHost }>) {
    const { theme } = useUnistyles();
    const columnMaxWidthPx = useLayoutMaxWidth();
    const detailsPane = useDetailsPaneSlotBinding();
    const presentationHost = React.useMemo(() => createMountedPluginUiPresentationHost(
        { displayName: 'Happier Dev' },
        {
            palette: projectPluginUiHostPalette(theme),
            pageChrome: { showsTitle: false, columnMaxWidthPx },
            ...(detailsPane === null ? {} : { detailsPane }),
        },
    ), [columnMaxWidthPx, detailsPane, theme]);
    return React.useMemo(() => {
        const entry = readDemoSurfaces().collectionPane(props.host.renderContext) as React.ReactElement | null;
        return entry
            ? React.cloneElement(entry as React.ReactElement<Record<string, unknown>>, { presentationHost })
            : null;
    }, [presentationHost, props.host]);
}

export default function PluginUiSharedPresentationScreen() {
    const { theme } = useUnistyles();
    const demoSurface = useDemoSurfaceContext();
    const context = demoSurface.context;
    const host = React.useMemo(
        () => context ? createDemoSurfaceHost(context) : null,
        [demoSurface.accountLifetime, context?.accountEncryptionMode],
    );
    // The host is the context producer (UI-D03): a theme or text-scale change
    // reaches the mounted surface through the established subscription.
    React.useEffect(() => {
        if (!host || !context) return;
        host.push(context);
    }, [host, context]);
    const surface = React.useMemo(() => {
        if (!host) return null;
        const entry = readDemoSurfaces().demo(host.renderContext) as React.ReactElement | null;
        return entry
            ? React.cloneElement(
                entry as React.ReactElement<Record<string, unknown>>,
                { presentationHost: host.presentationHost },
            )
            : null;
    }, [host]);
    // The configuration-page side-by-side mounts its plugin half with the same same-realm facts a
    // production mount installs (`PluginSurfaceHost`): the host palette and page chrome.
    const columnMaxWidthPx = useLayoutMaxWidth();
    const anatomyPresentationHost = React.useMemo(() => createMountedPluginUiPresentationHost(
        { displayName: 'Happier Dev' },
        {
            palette: projectPluginUiHostPalette(theme),
            pageChrome: { showsTitle: false, columnMaxWidthPx },
        },
    ), [columnMaxWidthPx, theme]);
    const anatomySurface = React.useMemo(() => {
        if (!host) return null;
        const entry = readDemoSurfaces().pageAnatomy(host.renderContext) as React.ReactElement | null;
        return entry
            ? React.cloneElement(
                entry as React.ReactElement<Record<string, unknown>>,
                { presentationHost: anatomyPresentationHost },
            )
            : null;
    }, [anatomyPresentationHost, host]);
    const pullRequestPreviewSurface = React.useMemo(() => {
        if (!host) return null;
        const entry = readDemoSurfaces().pullRequestPreview(host.renderContext) as React.ReactElement | null;
        return entry
            ? React.cloneElement(entry as React.ReactElement<Record<string, unknown>>, { presentationHost: anatomyPresentationHost })
            : null;
    }, [anatomyPresentationHost, host]);
    const navigationColumnSurface = React.useMemo(() => {
        if (!host) return null;
        const entry = readDemoSurfaces().navigationColumn(host.renderContext) as React.ReactElement | null;
        return entry
            ? React.cloneElement(
                entry as React.ReactElement<Record<string, unknown>>,
                { presentationHost: anatomyPresentationHost },
            )
            : null;
    }, [anatomyPresentationHost, host]);
    const corePresentationEnvironment = React.useMemo(
        () => createDemoCorePresentationEnvironment(demoSurface.environment),
        [demoSurface.environment],
    );
    const presentationTheme = demoSurface.environment.theme;
    const [coreTab, setCoreTab] = React.useState('summary');

    return (
        <ScrollView style={styles.container} testID="dev-plugin-ui-shared-presentation">
            <View style={styles.content}>
                <View style={styles.section} testID="dev-plugin-ui-pr-preview">
                    <Text style={styles.sectionTitle}>Pull request preview — GitHub Overview step and Triage badge</Text>
                    <View style={styles.pluginPaper}>{pullRequestPreviewSurface}</View>
                </View>

                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Find bar — every state (Find lab fx / ffind)</Text>
                    <FindBarSpecimen />
                </View>

                <View style={styles.section} testID="dev-plugin-ui-page-anatomy">
                    <Text style={styles.sectionTitle}>Configuration page anatomy — Happier core | plugin</Text>
                    <View style={styles.sideBySide}>
                        <View style={styles.sideColumn}>
                            <Text style={styles.sampleTitle}>Happier core owners</Text>
                            <CorePageAnatomySample />
                        </View>
                        <View style={styles.sideColumn}>
                            <Text style={styles.sampleTitle}>Public plugin components</Text>
                            <View style={styles.pluginPaper}>{anatomySurface}</View>
                        </View>
                    </View>
                </View>

                <View style={styles.section} testID="dev-plugin-ui-navigation-column">
                    <Text style={styles.sectionTitle}>Navigation column — Happier core | plugin NavigationList</Text>
                    <View style={styles.columnPair}>
                        <View testID="dev-navigation-column-core-plane" style={[appShellColumnSurface.column, styles.navigationColumn]}>
                            <CoreNavigationColumnSample />
                        </View>
                        <View testID="dev-navigation-column-plugin-plane" style={[appShellColumnSurface.column, styles.navigationColumn]}>
                            {navigationColumnSurface}
                        </View>
                    </View>
                </View>

                <View style={styles.section} testID="dev-plugin-ui-collection-pane">
                    <Text style={styles.sectionTitle}>Collection beside the app details pane</Text>
                    <View style={styles.collectionPaneFrame}>
                        {host ? (
                            <DetailsPaneSlotHost testID="dev-collection-details">
                                <CollectionBesideDetailsPaneSample host={host} />
                            </DetailsPaneSlotHost>
                        ) : null}
                    </View>
                </View>

                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Text — Happier core adapter</Text>
                    <Sample title="Core default">
                        <Text testID="core-text-default">The quick brown fox jumps over the lazy dog</Text>
                    </Sample>
                    <Sample title="Core selectable scope">
                        <Text selectable testID="core-text-selectable">Selectable through the shared scope</Text>
                    </Sample>
                </View>

                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Spinner / Status / EmptyState — Happier core adapters</Text>
                    <Sample title="Core spinner">
                        <ActivitySpinner testID="core-spinner" />
                    </Sample>
                    <Sample title="Core spinner large">
                        <ActivitySpinner size="large" testID="core-spinner-large" />
                    </Sample>
                    <Sample title="Core status dot pulsing">
                        <StatusDot color={theme.colors.status.connected} isPulsing accessibilityLabel="Connected" testID="core-status-dot" />
                    </Sample>
                    <Sample title="Core round button">
                        <RoundButton title="Run review" size="small" testID="core-round-button" action={async () => { await new Promise((resolve) => setTimeout(resolve, 1500)); }} />
                    </Sample>
                    <Sample title="Core icon button">
                        <IconButton
                            testID="core-icon-button"
                            iconName="arrow-clockwise"
                            accessibilityLabel="Refresh findings"
                            tooltip="Refresh findings"
                            onPress={async () => { await new Promise((resolve) => setTimeout(resolve, 1500)); }}
                        />
                    </Sample>
                    <Sample title="Core empty state">
                        <EmptyState
                            testID="core-empty-state"
                            icon={<Ionicons name="search-outline" size={32} color={theme.colors.text.secondary} />}
                            title="No findings"
                            subtitle="This project is clean."
                        />
                    </Sample>
                    <Sample title="Core surface card">
                        <SurfaceCard testID="core-surface-card">
                            <Text>A core card through the shared surface owner</Text>
                        </SurfaceCard>
                    </Sample>
                    <Sample title="Core foundation presentation">
                        <HappierUiEnvironmentProvider environment={corePresentationEnvironment}>
                            <View style={{ gap: theme.space.s8 }}>
                                <HappierHeading level={2} theme={presentationTheme}>Presentation status</HappierHeading>
                                <HappierHeading level={6} theme={presentationTheme}>Shared with plugin adapters</HappierHeading>
                                <HappierDivider color={presentationTheme.colors.divider} />
                                <HappierBadge
                                    color={presentationTheme.colors.success}
                                    backgroundColor={presentationTheme.colors.elevatedSurface}
                                    borderColor={presentationTheme.colors.success}
                                    radius={presentationTheme.radii.pill}
                                    horizontalPadding={presentationTheme.spacing.small}
                                    verticalPadding={presentationTheme.spacing.xsmall}
                                >Ready</HappierBadge>
                                <HappierMetadata
                                    title="Runtime"
                                    entries={[{ label: 'Owner', value: 'plugin-ui' }]}
                                    theme={presentationTheme}
                                />
                                <HappierLink
                                    label="Open documentation"
                                    onPress={() => undefined}
                                    theme={presentationTheme}
                                />
                                <HappierProgress value={0.5} label="Half complete" theme={presentationTheme} />
                                <HappierBanner
                                    title="Portable"
                                    description="One shared presentation seam."
                                    tone="info"
                                    theme={presentationTheme}
                                />
                                <HappierTabs
                                    value={coreTab}
                                    onValueChange={setCoreTab}
                                    ariaLabel="Core presentation sections"
                                    theme={presentationTheme}
                                >
                                    <CoreTab value="summary" title="Summary"><Text>Summary content</Text></CoreTab>
                                    <CoreTab value="details" title="Details"><Text>Details content</Text></CoreTab>
                                </HappierTabs>
                            </View>
                        </HappierUiEnvironmentProvider>
                    </Sample>
                </View>

                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Text, state and feedback — plugin surface adapters</Text>
                    {surface}
                </View>
            </View>
        </ScrollView>
    );
}

function CoreTab(_props: Readonly<{ value: string; title: string; children: React.ReactNode }>): null {
    return null;
}

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        backgroundColor: theme.colors.background.canvas,
    },
    content: {
        padding: theme.space.s16,
        gap: theme.space.s24,
    },
    section: {
        gap: theme.space.s12,
    },
    sectionTitle: {
        fontSize: 18,
        fontWeight: '600',
        color: theme.colors.text.primary,
    },
    sample: {
        gap: theme.space.s4,
    },
    sideBySide: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s16,
    },
    sideColumn: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 380,
        minWidth: 0,
        gap: theme.space.s6,
    },
    // The plugin half sits on the same paper a core page does.
    pluginPaper: {
        backgroundColor: theme.colors.surface.base,
        paddingBottom: theme.space.s24,
        // The public Stack root keeps its natural content height. A column
        // stretches it to this pane's width rather than its intrinsic row width.
        flexDirection: 'column',
    },
    // A page-sized frame, so the pane has a page to sit beside.
    collectionPaneFrame: {
        height: 820,
        backgroundColor: theme.colors.surface.base,
    },
    columnPair: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s16,
    },
    // A column of the shell's width and a short list's height, on the column's own plane.
    navigationColumn: {
        width: 300,
        height: 260,
    },
    sampleTitle: {
        fontSize: 12,
        color: theme.colors.text.secondary,
    },
}));

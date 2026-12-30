import '@/unistyles';
import '@/sync/syncEngine';
import { createRoot } from 'react-dom/client';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { storage } from '@/sync/domains/state/storage';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { WorkspaceBrowserPresentation } from '@/dev/testkit/render/WorkspaceBrowserPresentation';
import * as React from 'react';
import { View } from 'react-native';
import { WidgetAddSurface } from './WidgetAddSurface';
import { BaseModal } from '@/modal/components/BaseModal';
import { ModalCardFrame } from '@/modal/components/card/ModalCardFrame';

const scope = { serverId: 'home-a', accountId: 'alice' };
type Sheet = 'plain-sheet' | 'widget-sheet';

function SheetDragBrowser({ widget }: { widget: boolean }) {
    const [open, setOpen] = React.useState(true);
    const anchorRef = React.useRef<unknown>(null);
    const close = () => setOpen(false);
    if (!open) return <output data-testid="closed" />;
    return widget ? <WidgetAddSurface open anchorRef={anchorRef} title="Add widget"
        searchPlaceholder="Search widgets" addLabel="Add" sections={[]} onRequestClose={close} testID="widgets" />
        : <BaseModal visible placement="bottom" showBackdrop accessibilityLabel="Sheet" onClose={close}>
            <ModalCardFrame header="none" presentation="sheet" bodyScroll="auto" title="Sheet" testID="sheet">
                <View style={{ height: Math.floor(window.innerHeight * 0.8) }} />
            </ModalCardFrame>
        </BaseModal>;
}


function mount(sheet: Sheet) {
    publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: location.origin, generation: 0 });
    storage.setState({
        profileScope: scope, isDataReady: true, isSessionDraftsReady: true,
        settings: settingsDefaults, authoringMemory: authoringMemoryDefaults,
    });
    createRoot(document.getElementById('root')!).render(
        <WorkspaceBrowserPresentation>
            <SafeAreaProvider initialMetrics={{
                frame: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
                insets: { top: 0, right: 0, bottom: 0, left: 0 },
            }}>
                <InjectedAuthProvider credentials={null}>
                    <AppPaneProvider>
                        <SheetDragBrowser widget={sheet === 'widget-sheet'} />
                    </AppPaneProvider>
                </InjectedAuthProvider>
            </SafeAreaProvider>
        </WorkspaceBrowserPresentation>,
    );
}

Object.assign(globalThis, { sheetDragHarness: { mount } });

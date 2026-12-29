import { PluginPaletteActionDeclarationDemand } from '@/components/appShell/commandPalette/useCommandPalettePluginActionPresentation';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { KeyboardShortcutsSettingsView } from '@/components/settings/keyboard/KeyboardShortcutsSettingsView';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

export function WorkspaceRouteBody() {
    const presented = useLayoutPresentationActive();
    return <>
        {presented ? <PluginPaletteActionDeclarationDemand scope="all" /> : null}
        <KeyboardShortcutsSettingsView />
    </>;
}

export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }

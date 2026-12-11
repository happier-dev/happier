import { DesktopDestinationWindow } from '@/desktop/window/DesktopDestinationWindow';
import { DesktopPresenterRoute } from '@/desktop/window/DesktopPresenterRoute';

export default function DesktopWindowRoute() {
    return <DesktopPresenterRoute><DesktopDestinationWindow /></DesktopPresenterRoute>;
}

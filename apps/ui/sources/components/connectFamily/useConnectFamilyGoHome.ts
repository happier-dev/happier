import { useAuth } from '@/auth/context/AuthContext';
import { useDestinationRouter, useOpenAppSection } from '@/components/appShell/workspace/DestinationInstanceHost';
import { PHONE_HOME_ROUTE } from '@/components/navigation/shell/PhoneHomeLogoButton';
import { getDeviceType } from '@/utils/platform/responsive';

/**
 * Go to Home from a connect-family question or problem: the root section, or a signed-in phone's Home tab. Terminal
 * links and device approval leave the same way.
 */
export function useConnectFamilyGoHome(): () => void {
    const { isAuthenticated } = useAuth();
    const openSection = useOpenAppSection();
    return () => openSection(isAuthenticated && getDeviceType() === 'phone' ? PHONE_HOME_ROUTE : '/', true);
}

/**
 * Decline a link: back to the Home under it. Expo opens a link with the link's own token on that Home's params, so a
 * plain Back would carry the token into Home's address.
 */
export function useLeaveConnectLink(): () => void {
    const router = useDestinationRouter();
    return () => router.dismissTo('/');
}

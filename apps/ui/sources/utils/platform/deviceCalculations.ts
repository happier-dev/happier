// Pure calculation functions for viewport sizing: no platform APIs are read here; callers pass the facts.

import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX } from './viewportClass';

export function calculateDeviceDimensions(params: {
    widthPoints: number;
    heightPoints: number;
}): {
    minEdgePoints: number;
    maxEdgePoints: number;
    diagonalPoints: number;
} {
    const width = Number.isFinite(params.widthPoints) ? Math.max(0, Math.abs(params.widthPoints)) : 0;
    const height = Number.isFinite(params.heightPoints) ? Math.max(0, Math.abs(params.heightPoints)) : 0;
    const minEdgePoints = Math.min(width, height);
    const maxEdgePoints = Math.max(width, height);
    const diagonalPoints = Math.sqrt(width * width + height * height);
    return { minEdgePoints, maxEdgePoints, diagonalPoints };
}

export function determineDeviceType(params: {
    platform: string;
    widthPoints: number;
    heightPoints: number;
    isPad?: boolean;
    isWebMobileHost?: boolean;
    isMacCatalyst?: boolean;
    tabletMinEdgePoints?: number; // Default aligns with viewport-class `tabletMin`
}): 'phone' | 'tablet' {
    const { tabletMinEdgePoints = VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX.tabletMin } = params;

    const metrics = calculateDeviceDimensions({ widthPoints: params.widthPoints, heightPoints: params.heightPoints });
    if (!Number.isFinite(metrics.minEdgePoints) || metrics.minEdgePoints <= 0) return 'phone';
    // Desktop windows recompose by width; a short window is not a landscape
    // phone. Mobile hardware retains the minimum-edge rule, including with a pointer.
    const desktop = (params.platform === 'web' && params.isWebMobileHost === false)
        || params.isMacCatalyst === true
        || params.platform === 'macos'
        || params.platform === 'windows';
    if (desktop) return Math.abs(params.widthPoints) >= tabletMinEdgePoints ? 'tablet' : 'phone';
    return metrics.minEdgePoints >= tabletMinEdgePoints ? 'tablet' : 'phone';
}

// Calculate header height based on platform, device info, and orientation
export function calculateHeaderHeight(params: {
    platform: string;
    isLandscape: boolean;
    isPad?: boolean; // For iOS, use Platform.isPad
    deviceType?: 'phone' | 'tablet'; // For Android, use our device type detection
    isMacCatalyst?: boolean; // For Mac Catalyst apps
}): number {
    const { platform, isLandscape, isPad, deviceType, isMacCatalyst } = params;
    
    // Mac Catalyst: Use dedicated height for desktop environment
    // A desktop window (web, Mac Catalyst): the page metrics' pane band.
    if (isMacCatalyst || platform === 'web') {
        return HAPPIER_PAGE_METRICS.paneHeaderHeightPx;
    }
    
    if (platform === 'android') {
        // For Android, use our custom device type detection
        if (deviceType === 'phone') {
            return isLandscape ? 48 : 56; // Material Design: 48dp landscape, 56dp portrait
        }
        return 64; // Tablet: 64dp
    }
    
    // iOS: Use Platform.isPad for accurate native header height
    if (isPad) {
        return 50; // iPad (iOS 12+): 50 points
    }
    return HAPPIER_PAGE_METRICS.paneHeaderUnderNativeChromeHeightPx; // iPhone: the navigation bar's 44 points
}

import { Platform } from 'react-native';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { useIsTablet } from '@/utils/platform/responsive';
import type { SessionRowDensity } from './row/resolveSessionRowPresentation';

const SESSION_LIST_ROW_HEIGHT = {
    default: 84,
    compact: 58,
    minimal: 34,
    minimalNativePhone: 42,
} as const;

export const SESSION_LIST_ROW_CORNER_RADIUS = 12;

export const SESSION_LIST_ROW_TITLE_TEXT_METRICS = {
    default: { fontSize: 14, lineHeight: 18 },
    compact: { fontSize: 14, lineHeight: 18 },
    minimal: { fontSize: 12, lineHeight: 16 },
    minimalNativePhone: { fontSize: 14, lineHeight: 18 },
} as const;

export const SESSION_LIST_ROW_STATUS_TEXT_METRICS = {
    default: { fontSize: 12, lineHeight: 16 },
    compact: { fontSize: 11, lineHeight: 11 },
    minimal: { fontSize: 10, lineHeight: 12 },
} as const;

export const SESSION_LIST_ROW_IDENTITY_METRICS = {
    default: { slotSize: 48, agentLogoSize: 37 },
    compact: { slotSize: 30, agentLogoSize: 23 },
    minimal: { slotSize: 18, agentLogoSize: 14 },
    minimalNativePhone: { slotSize: 20, agentLogoSize: 16 },
} as const;

export function resolveSessionListRowTitleTextMetrics(params: Readonly<{
    density: SessionRowDensity;
    readableNativePhoneMinimal: boolean;
}>): Readonly<{ fontSize: number; lineHeight: number }> {
    if (params.density === 'minimal' && params.readableNativePhoneMinimal) {
        return SESSION_LIST_ROW_TITLE_TEXT_METRICS.minimalNativePhone;
    }
    return SESSION_LIST_ROW_TITLE_TEXT_METRICS[params.density];
}

export function resolveSessionListRowIdentityMetrics(params: Readonly<{
    density: SessionRowDensity;
    readableNativePhoneMinimal: boolean;
}>): Readonly<{ slotSize: number; agentLogoSize: number }> {
    if (params.density === 'minimal' && params.readableNativePhoneMinimal) {
        return SESSION_LIST_ROW_IDENTITY_METRICS.minimalNativePhone;
    }
    return SESSION_LIST_ROW_IDENTITY_METRICS[params.density];
}

export function useSessionListRowLayout(density: SessionRowDensity) {
    const isTablet = useIsTablet();
    const uiFontScale = useLocalSetting('uiFontScale');
    const readableNativePhoneMinimal = density === 'minimal'
        && !isTablet
        && (Platform.OS === 'ios' || Platform.OS === 'android');
    const baseHeight = SESSION_LIST_ROW_HEIGHT[readableNativePhoneMinimal ? 'minimalNativePhone' : density];
    // Keep a fixed height within each density and text-size combination so
    // rows with extra lines fit and can share a FlashList recycling pool.
    const rowHeight = Math.ceil(baseHeight * Math.max(1, uiFontScale ?? 1));
    return { rowHeight, readableNativePhoneMinimal };
}

import { getDeviceLocales, type DeviceLocale } from './deviceLocales';

/** The device's region for region-scoped offers, or `ZZ` (unknown) when no locale names one. */
export function readDeviceRegionCode(locales: Iterable<DeviceLocale> = getDeviceLocales()): string {
    for (const locale of locales) {
        const region = locale.regionCode?.toUpperCase();
        if (region && /^[A-Z]{2}$/.test(region)) return region;
    }
    return 'ZZ';
}

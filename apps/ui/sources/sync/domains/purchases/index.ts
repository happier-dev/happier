// Main export that selects the correct implementation based on platform
// Metro selects the web module on browser and desktop builds.

export type {
    RevenueCatInterface,
    CustomerInfo,
    Product,
    Offerings,
    PurchaseResult,
    RevenueCatConfig,
    Offering,
    Package
} from './types';

// Export enums as values since they are used as runtime values
export { LogLevel } from './types';

export { default as RevenueCat } from './revenueCat';

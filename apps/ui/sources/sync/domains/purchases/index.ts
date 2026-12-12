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

export { default as RevenueCat } from './revenueCat';

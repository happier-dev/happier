declare const require: (id: string) => unknown;

if (process.env.EXPO_PUBLIC_HAPPIER_DEMO_BUILD === '1') {
    const { installDemoBrowserStorage } = require('../demoMode/runtime/demoStorage') as typeof import('../demoMode/runtime/demoStorage');
    installDemoBrowserStorage();
}

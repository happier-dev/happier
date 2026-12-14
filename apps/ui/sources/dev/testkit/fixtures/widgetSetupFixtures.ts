import type { WidgetSetup, WidgetSetupStepModel } from '@/components/widgets/add/widgetSetupModel';

/** The Add flow's local-binder setup, which resolves its own draft; a readAdmission setup has no `resolve`. */
export function requireLocalWidgetSetup(setup: WidgetSetupStepModel): WidgetSetup {
    if (!setup.resolve) throw new Error('Expected a local-binder widget setup, got a readAdmission setup');
    return setup;
}

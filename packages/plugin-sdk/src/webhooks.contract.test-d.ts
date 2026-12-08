import type { DefinePluginInput } from './definePlugin.js';

type Assert<Condition extends true> = Condition;
type Authoring = NonNullable<DefinePluginInput['webhooks']>[string];

export type WebhookAuthoringKeepsBothVariants = [
    Assert<Extract<Authoring, { delivery: 'recordReceiptOnly' }> extends never ? false : true>,
    Assert<Extract<Authoring, { handlerAction: unknown }> extends never ? false : true>,
    Assert<Pick<Authoring, 'title' | 'verifier'> extends Authoring ? false : true>,
];

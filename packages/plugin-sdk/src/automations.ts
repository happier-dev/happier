/** @moduleRealm any */
import type { ProtocolComposableSchema } from './protocol/protocolFacade.js';

/** The Protocol subject owner supplies the same identity to core and external resource pages. */
export type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';

/** Plugin kinds retain their contribution qualification when selecting a resource kind. */
type SubjectKindReference<TSubject extends AutomationSubjectV1> = TSubject extends { kind: 'plugin' }
    ? Pick<TSubject, 'kind' | 'pluginId' | 'subjectKindId'>
    : Pick<TSubject, 'kind'>;
export type AutomationSubjectKind = SubjectKindReference<AutomationSubjectV1>;

import {
    PluginSubjectKindListInputV1ProtocolSchema,
    PluginSubjectKindListResultV1ProtocolSchema,
    type PluginSubjectKindListInputV1,
    type PluginSubjectKindListResultV1,
} from '@happier-dev/protocol/plugins/contributions/subjectKinds';
export type { PluginSubjectKindContributionV1, PluginSubjectKindListInputV1, PluginSubjectKindListResultV1 }
    from '@happier-dev/protocol/plugins/contributions/subjectKinds';
export type { PluginSubjectProjectionV1 } from '@happier-dev/protocol/plugins/actions/v2';

/** Ordinary read Actions and the core subject picker consume these same page contracts. */
export const PluginSubjectKindListInputV1Schema: ProtocolComposableSchema<PluginSubjectKindListInputV1> =
    PluginSubjectKindListInputV1ProtocolSchema;
export const PluginSubjectKindListResultV1Schema: ProtocolComposableSchema<PluginSubjectKindListResultV1> =
    PluginSubjectKindListResultV1ProtocolSchema;

import { AutomationConversationAdmitInputV1Schema as canonicalAutomationConversationAdmitInputV1Schema, AutomationConversationAdmitResultV1Schema as canonicalAutomationConversationAdmitResultV1Schema, AutomationConversationResultDeliveryV1Schema as canonicalAutomationConversationResultDeliveryV1Schema, AutomationResultDeliveryInputV1JsonSchema as canonicalAutomationResultDeliveryInputV1JsonSchema, AutomationResultDeliveryInputV1Schema as canonicalAutomationResultDeliveryInputV1Schema, AutomationResultDeliveryResultV1JsonSchema as canonicalAutomationResultDeliveryResultV1JsonSchema, AutomationResultDeliveryResultV1Schema as canonicalAutomationResultDeliveryResultV1Schema, AutomationResultDeliverySourceV1JsonSchema as canonicalAutomationResultDeliverySourceV1JsonSchema, AutomationResultDeliverySourceV1Schema as canonicalAutomationResultDeliverySourceV1Schema } from '@happier-dev/protocol/automations/result-delivery';
import type {
    AutomationIdV1,
    AutomationConversationAdmitInputV1,
    AutomationConversationAdmitResultV1,
    AutomationConversationResultDeliveryV1,
    AutomationResultDeliveryInputV1,
    AutomationResultDeliveryResultV1,
    AutomationResultDeliverySourceV1,
} from '@happier-dev/protocol/automations/result-delivery';
import type { PluginJsonSchema } from './identity.js';
import { AutomationConversationEventActorsV1Schema as canonicalAutomationConversationEventActorsV1Schema } from '@happier-dev/protocol/automations/result-delivery';
import {
    AutomationConversationTargetsListInputV1ProtocolSchema,
    AutomationConversationTargetsListResultV1ProtocolSchema,
    type AutomationConversationTargetsListInputV1,
    type AutomationConversationTargetsListResultV1,
} from '@happier-dev/protocol/automations/automationConversationTargetsV1';
import {
    AutomationConversationTargetNotVerifiedV1ProtocolSchema,
    type AutomationConversationTargetVerifyResultV1,
} from '@happier-dev/protocol/automations/automationActionSpecsV1';

export type {
    AutomationConversationTargetsListInputV1,
    AutomationConversationTargetsListResultV1,
    AutomationConversationTargetsListItemV1,
    AutomationConversationTargetExecutionV1,
} from '@happier-dev/protocol/automations/automationConversationTargetsV1';

export const AutomationConversationTargetNotVerifiedV1Schema: ProtocolComposableSchema<
    Extract<AutomationConversationTargetVerifyResultV1, { kind: 'notVerified' }>
> = AutomationConversationTargetNotVerifiedV1ProtocolSchema;

/** Canonical paged target selection, including nonsecret execution consequences. */
export const AutomationConversationTargetsListInputV1Schema: Readonly<{
    jsonSchema: PluginJsonSchema;
    parse(value: unknown): AutomationConversationTargetsListInputV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: AutomationConversationTargetsListInputV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = AutomationConversationTargetsListInputV1ProtocolSchema;

export const AutomationConversationTargetsListResultV1Schema: Readonly<{
    jsonSchema: PluginJsonSchema;
    parse(value: unknown): AutomationConversationTargetsListResultV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: AutomationConversationTargetsListResultV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = AutomationConversationTargetsListResultV1ProtocolSchema;

type AutomationConversationEventActorsV1 = NonNullable<NonNullable<AutomationConversationAdmitInputV1['hostEvidence']>['eventActors']>;
/** Identity-only native evidence; shared by the input and its private recovery owner. */
export const AutomationConversationEventActorsV1Schema: Readonly<{
    jsonSchema: PluginJsonSchema;
    parse(value: unknown): AutomationConversationEventActorsV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: AutomationConversationEventActorsV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = canonicalAutomationConversationEventActorsV1Schema;

/**
 * Declaration-neutral projection of the canonical immutable automation
 * provenance. Protocol owns parsing, persistence, and the one brand-free
 * spelling of the union; this alias only gives it the author-facing SDK name,
 * so the two can never drift.
 */
export type { AutomationRunCauseDeclarationV1 as PluginAutomationRunCause }
    from '@happier-dev/protocol/automations/run-cause';

export { AutomationIdV1Schema } from '@happier-dev/protocol/automations/automationIdV1';
export type {
    AutomationIdV1,
    AutomationConversationAdmitInputV1,
    AutomationConversationAdmitResultV1,
    AutomationConversationResultDeliveryV1,
    AutomationResultDeliveryInputV1,
    AutomationResultDeliveryResultV1,
    AutomationResultDeliverySourceV1,
} from '@happier-dev/protocol/automations/result-delivery';

export const AutomationConversationAdmitInputV1Schema: Readonly<{
    parse(value: unknown): AutomationConversationAdmitInputV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: AutomationConversationAdmitInputV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = canonicalAutomationConversationAdmitInputV1Schema;

export const AutomationConversationAdmitResultV1Schema: Readonly<{
    parse(value: unknown): AutomationConversationAdmitResultV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: AutomationConversationAdmitResultV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = canonicalAutomationConversationAdmitResultV1Schema;

export const AutomationConversationResultDeliveryV1Schema: Readonly<{
    parse(value: unknown): AutomationConversationResultDeliveryV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: AutomationConversationResultDeliveryV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = canonicalAutomationConversationResultDeliveryV1Schema;

export const AutomationResultDeliveryInputV1JsonSchema: PluginJsonSchema =
    canonicalAutomationResultDeliveryInputV1JsonSchema;

export const AutomationResultDeliveryInputV1Schema: Readonly<{
    parse(value: unknown): AutomationResultDeliveryInputV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: AutomationResultDeliveryInputV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = canonicalAutomationResultDeliveryInputV1Schema;

export const AutomationResultDeliveryResultV1Schema: Readonly<{
    parse(value: unknown): AutomationResultDeliveryResultV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: AutomationResultDeliveryResultV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = canonicalAutomationResultDeliveryResultV1Schema;

export const AutomationResultDeliveryResultV1JsonSchema: PluginJsonSchema =
    canonicalAutomationResultDeliveryResultV1JsonSchema;

export const AutomationResultDeliverySourceV1JsonSchema: PluginJsonSchema =
    canonicalAutomationResultDeliverySourceV1JsonSchema;

export const AutomationResultDeliverySourceV1Schema: Readonly<{
    parse(value: unknown): AutomationResultDeliverySourceV1;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: AutomationResultDeliverySourceV1 }>
        | Readonly<{ success: false; error: unknown }>;
}> = canonicalAutomationResultDeliverySourceV1Schema;

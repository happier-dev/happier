import { describe, expect, it } from 'vitest';

import {
  CapabilitiesSchema,
  SessionStateCapabilitiesV1Schema,
  SESSION_STATE_FIELD_IDS,
} from '../../index.js';

describe('SessionStateCapabilitiesV1Schema', () => {
  it('rejects unknown session state field ids', () => {
    const parsed = SessionStateCapabilitiesV1Schema.safeParse({
      display: {
        title: { supported: true },
        subtitle: { supported: true },
      },
    });

    expect(parsed.success).toBe(false);
  });

  it('rejects unknown session state field families', () => {
    const parsed = SessionStateCapabilitiesV1Schema.safeParse({
      arbitrary: {
        field: { supported: true },
      },
    });

    expect(parsed.success).toBe(false);
  });

  it('defaults missing provider directions to unsupported', () => {
    const parsed = SessionStateCapabilitiesV1Schema.parse({
      display: {
        title: { supported: true },
      },
    });

    expect(parsed.display?.title?.happierToProvider).toEqual({ supported: false });
    expect(parsed.display?.title?.providerToHappier).toEqual({ supported: false });
  });

  it('publishes the closed V1 field id catalog', () => {
    expect(SESSION_STATE_FIELD_IDS).toEqual([
      'identity.runtimeDescriptor',
      'identity.providerSessionId',
      'intent.model',
      'intent.role',
      'intent.sessionRoles',
      'intent.memoryEnabled',
      'intent.workCapacityLimit',
      'intent.approvalProfileId',
      'intent.voicePreference',
      'intent.templateDraftRef',
      'intent.templateInstance',
      'intent.context',
      'intent.permissionMode',
      'intent.acpSessionMode',
      'intent.acpConfigOption',
      'display.title',
      'display.statusReason',
      'display.statusProgress',
      'display.bot',
      'display.botFace',
      'runtime.workState',
      'runtime.turnProgress',
      'runtime.activity',
      'runtime.externalAgent',
      'runtime.externalSessionOperation',
      'runtime.usageLimitRecovery',
      'runtime.sessionRunner',
      'view.readState',
      'view.attention',
      'view.transcriptToolCalls',
    ]);
    const capability = { supported: true };
    const admitted = {
      ...capability, happierToProvider: { supported: false }, providerToHappier: { supported: false },
    };
    expect(SessionStateCapabilitiesV1Schema.parse({
      intent: { memoryEnabled: capability, workCapacityLimit: capability, voicePreference: capability, context: capability },
      display: { bot: capability, botFace: capability }, view: { transcriptToolCalls: capability },
    })).toEqual({
      intent: { memoryEnabled: admitted, workCapacityLimit: admitted, voicePreference: admitted, context: admitted },
      display: { bot: admitted, botFace: admitted }, view: { transcriptToolCalls: admitted },
    });
  });

  it('accepts usage-limit recovery capabilities in the closed schema', () => {
    const parsed = SessionStateCapabilitiesV1Schema.parse({
      runtime: {
        usageLimitRecovery: {
          supported: true,
          providerToHappier: { supported: true, source: 'event' },
        },
      },
    });

    expect(parsed.runtime?.usageLimitRecovery?.providerToHappier).toEqual({
      supported: true,
      source: 'event',
    });
  });

  it('accepts runtime activity capabilities in the closed schema', () => {
    const parsed = SessionStateCapabilitiesV1Schema.parse({
      runtime: {
        activity: {
          supported: true,
          providerToHappier: { supported: true, source: 'event' },
        },
      },
    });

    expect(parsed.runtime?.activity?.providerToHappier).toEqual({
      supported: true,
      source: 'event',
    });
  });

  it('accepts external-Agent observation capabilities in the closed schema', () => {
    const parsed = SessionStateCapabilitiesV1Schema.parse({
      runtime: {
        externalAgent: {
          supported: true,
        },
      },
    });

    expect(parsed.runtime?.externalAgent).toEqual({
      supported: true,
      happierToProvider: { supported: false },
      providerToHappier: { supported: false },
    });
  });

  it('embeds the schema at capabilities.session.state', () => {
    const parsed = CapabilitiesSchema.parse({
      session: {
        state: {
          display: {
            title: { supported: true },
          },
        },
      },
    });

    expect(parsed.session.state.display?.title?.happierToProvider).toEqual({ supported: false });
  });
});

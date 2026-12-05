import { describe, expect, it } from 'vitest';

import {
  VERCEL_AI_GATEWAY_PROVIDER_CONTRIBUTION,
  VERCEL_GATEWAY_PROVIDER_IDENTITY,
} from '../../../../../packages/plugins/vercel-ai-gateway/src/provider/contribution.js';
import { ProviderContributionV1Schema } from '@happier-dev/protocol/providers/contributions';
import { projectAgentProviderBrokerApplications } from '@happier-dev/protocol/providers/catalog/brokerApplicationProjectionV1';
import { OPENAI_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/openai-models/src/provider/contribution.js';

describe('Team credential Provider application demand', () => {
  it('offers the compatible endpoint for the declared request-auth purpose', () => {
    const definition = ProviderContributionV1Schema.parse(VERCEL_AI_GATEWAY_PROVIDER_CONTRIBUTION);
    const input = {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      acceptedProtocols: ['openai-responses'] as const,
      providers: [{ identity: VERCEL_GATEWAY_PROVIDER_IDENTITY, definition }],
    };

    expect(projectAgentProviderBrokerApplications(input)).toEqual([{
      agentTargetKey: input.agentTargetKey,
      implementationIdentity: VERCEL_GATEWAY_PROVIDER_IDENTITY,
      endpointTemplateId: 'vercel-responses',
      protocol: 'openai-responses',
    }]);
    const { credential: _credential, ...withoutApiKey } = definition;
    expect(projectAgentProviderBrokerApplications({
      ...input, providers: [{ identity: VERCEL_GATEWAY_PROVIDER_IDENTITY, definition: { ...withoutApiKey, requestAuthUses: [] } }],
    })).toEqual([]);
  });

  it('includes the OpenAI application in OpenCode’s Direct model demand', () => {
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    const implementationIdentity = { pluginId: 'happier.provider.openai', localId: 'openai' };
    expect(projectAgentProviderBrokerApplications({ agentTargetKey, acceptedProtocols: ['openai-chat'],
      providers: [{ identity: implementationIdentity, definition: ProviderContributionV1Schema.parse(OPENAI_PROVIDER_CONTRIBUTION) }],
    })).toEqual([{ agentTargetKey, implementationIdentity, endpointTemplateId: 'openai-chat', protocol: 'openai-chat' }]);
  });
});

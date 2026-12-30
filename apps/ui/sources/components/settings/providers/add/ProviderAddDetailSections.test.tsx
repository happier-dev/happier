import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AccountProviderDeclarationV1 } from '@happier-dev/protocol/providers/catalog/accountModelProjectionV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { readAccountProviderDeclaration } from '@/providers/catalog/accountProviderDeclarations';
import { projectProviderDeclarationDetail } from '@/providers/catalog/providerDeclarationDetail';
import { ANTHROPIC_PROVIDER_CONTRIBUTION } from '../../../../../../../packages/plugins/claude/src/provider/contribution';
import { OPENAI_PROVIDER_CONTRIBUTION } from '../../../../../../../packages/plugins/openai-models/src/provider/contribution';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';
import { ProviderAddDetailSections } from './ProviderAddDetailSections';

installSettingsViewCommonModuleMocks({ storage: 'real' });

async function renderNeeds(declaration: AccountProviderDeclarationV1) {
    const screen = await renderScreen(<ProviderAddDetailSections name={declaration.definition.name}
        detail={projectProviderDeclarationDetail(declaration, [])} testID="provider-detail" />);
    const section = screen.findByTestId('provider-detail:needs');
    expect(section).not.toBeNull();
    return screen.getTextContent(section!);
}

describe('ProviderAddDetailSections Connect needs', () => {
    afterEach(standardCleanup);

    it.each([
        ['happier.provider.openai/openai', OPENAI_PROVIDER_CONTRIBUTION],
        ['happier.agent.claude/anthropic', ANTHROPIC_PROVIDER_CONTRIBUTION],
    ] as const)('shows only the API key needed to connect %s', async (contributionKey, definition) => {
        const { t } = await import('@/text');
        const needs = await renderNeeds({ contributionKey, definition, provenance: 'first_party' });
        const host = new URL(definition.credential!.keyUrl!).host;
        expect(needs).toBe([
            t('settingsProvidersCollection.addDetail.needsTitle'),
            t('settingsProvidersCollection.addDetail.needsApiKey'),
            t('settingsProvidersCollection.addDetail.needsKeyFrom', { host }),
        ].join(' '));
    });

    it('shows the connected account choice for a managed gateway', async () => {
        const { t } = await import('@/text');
        const declaration = readAccountProviderDeclaration('happier.provider.cliproxyapi/cliproxyapi', { kind: 'account' });
        expect(declaration).not.toBeNull();
        expect(await renderNeeds(declaration!)).toContain(t('settingsProvidersCollection.addDetail.needsAccount'));
    });
});

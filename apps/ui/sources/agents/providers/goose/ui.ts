import type { AgentUiConfig } from '@/agents/registry/registryUi';
import { PROVIDER_LOGO_SVG_XML } from '@/agents/registry/providerLogoSvgXml';

export const GOOSE_UI: AgentUiConfig = {
    id: 'goose',
    icon: null,
    svgIconXml: PROVIDER_LOGO_SVG_XML.goose ?? null,
    tintColor: null,
    avatarOverlay: { circleScale: 0.42, iconScale: ({ size }) => Math.round(size * 0.3) },
    cliGlyph: 'G',
};

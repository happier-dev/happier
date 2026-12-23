import type { ComponentProps } from 'react';
import type { PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import type { ScmBackendId } from '@happier-dev/protocol/scm';
import type { TranslationKeyNoParams } from '@/text';
import type { IconName } from '@/components/ui/icons/Icon';

export type ScmBackendSettingsIconName = IconName;

export type ScmBackendSettingsInfoItem = Readonly<{
    id: string;
    titleKey: TranslationKeyNoParams;
    subtitleKey: TranslationKeyNoParams;
    iconName: ScmBackendSettingsIconName;
}>;

export type ScmBackendSettingsPlugin = Readonly<{
    backendId: ScmBackendId;
    title: string;
    /** The App's own words for a built-in backend; an external one brings its `description`. */
    descriptionKey?: TranslationKeyNoParams;
    description?: string;
    infoItems: readonly ScmBackendSettingsInfoItem[];
}>;

export type ScmHostingProviderSettingsPlugin = Readonly<{
    providerId: string;
    serviceId: string | null;
    title: string;
    description: string;
    kind: string | null;
    authService: PluginContributionIdentityV1 | null;
}>;

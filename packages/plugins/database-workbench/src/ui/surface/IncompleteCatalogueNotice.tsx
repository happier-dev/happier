import { SurfaceState, usePluginTranslation } from '@happier-dev/plugin-ui';

export function IncompleteCatalogueNotice({ openCatalogue }: Readonly<{ openCatalogue: () => void }>) {
  const t = usePluginTranslation();
  return <SurfaceState kind="warning" size="line"
    title={t('plugins.database.catalogue.discoveryUnavailable', 'Some database connections could not be read.')}
    action={{ label: t('plugins.database.catalogue.title', 'Databases'), onPress: openCatalogue }} />;
}

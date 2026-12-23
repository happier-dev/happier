/** Shared App copy for browse, filters and Installed; native deployment owners retain effects. */
import { REGISTRY_KIND_WORDS_EN } from '@happier-dev/protocol/registries/registryKindCopy';
export const storeAppTranslations = {
    en: {"title":"Apps","description":"Apps you can deploy to your Machines or a platform.","search":"Search apps","word":REGISTRY_KIND_WORDS_EN.app},
    ca: {"title":"Aplicacions","description":"Aplicacions que pots desplegar a les teves màquines o en una plataforma.","search":"Cerca aplicacions","word":"Aplicació"},
    de: {"title":"Apps","description":"Apps für deine Maschinen oder eine Plattform.","search":"Apps suchen","word":"App"},
    es: {"title":"Aplicaciones","description":"Aplicaciones para desplegar en tus máquinas o en una plataforma.","search":"Buscar aplicaciones","word":"Aplicación"},
    fr: {"title":"Applications","description":"Des applications à déployer sur vos machines ou une plateforme.","search":"Rechercher des applications","word":"Application"},
    it: {"title":"App","description":"App da distribuire sulle tue macchine o su una piattaforma.","search":"Cerca app","word":"App"},
    ja: {"title":"アプリ","description":"マシンやプラットフォームにデプロイできるアプリ。","search":"アプリを検索","word":"アプリ"},
    pl: {"title":"Aplikacje","description":"Aplikacje do wdrożenia na Twoich maszynach lub na platformie.","search":"Szukaj aplikacji","word":"Aplikacja"},
    pt: {"title":"Aplicativos","description":"Aplicativos para implantar nas suas máquinas ou em uma plataforma.","search":"Buscar aplicativos","word":"Aplicativo"},
    ru: {"title":"Приложения","description":"Приложения для развёртывания на ваших машинах или платформе.","search":"Поиск приложений","word":"Приложение"},
    zhHans: {"title":"应用","description":"可部署到你的机器或平台上的应用。","search":"搜索应用","word":"应用"},
    zhHant: {"title":"應用程式","description":"可部署至你的機器或平台上的應用程式。","search":"搜尋應用程式","word":"應用程式"},
} satisfies Record<string, Readonly<{ title: string; description: string; search: string; word: string }>>;

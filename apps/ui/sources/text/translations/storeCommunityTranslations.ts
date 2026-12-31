// Store → Community: Publish to Store, My listings and a listing's report and restriction states (Plan B UB4).
// Mounted under `capabilities.store.community`.

import { REGISTRY_KIND_WORDS_EN } from '@happier-dev/protocol/registries/registryKindCopy';

type Name = Readonly<{ name: string }>;
type Count = Readonly<{ count: number }>;
/** A count and its compact display form ("1.2k"). */
type Shown = Readonly<{ count: number; shown: string }>;
type Reason = Readonly<{ reason: string }>;
type Quota = Readonly<{ used: string; limit: string }>;
type RowFacts = Readonly<{ kind: string; version: string; licence: string }>;
type Choice = Readonly<{ title: string; description: string }>;

export type StoreCommunityTranslation = Readonly<{
  publish: Readonly<{
    /** The share sheet's hand-off row. */
    entry: string;
    connectCloud: string;
    title: string;
    subtitle: (params: Name) => string;
    titleLabel: string;
    summaryLabel: string;
    summaryHint: string;
    descriptionLabel: string;
    descriptionHint: string;
    tagsLabel: string;
    tagsHint: string;
    destinationLabel: string;
    destinationHint: string;
    destinationAccountService: string;
    /** The listing as a file for the person's own static catalog. */
    destinationFile: string;
    destinationFileHint: string;
    saveFile: string;
    /** The words of the same fields when the destination is a catalog file, which is not a listing. */
    file: Readonly<{
      summaryHint: string;
      categoryHint: string;
      licenceHint: string;
      bylineHint: string;
      previewHint: string;
      contentTitle: string;
      removedNothing: string;
    }>;
    categoryLabel: string;
    categoryHint: string;
    coverLabel: string;
    galleryLabel: string;
    addImages: string;
    addImagesHint: string;
    galleryImageTitle: (params: Readonly<{ index: number }>) => string;
    makeCover: string;
    moveImageEarlier: string;
    imagePickFailed: string;
    imageCaptureFailed: string;
    imageCaptureUnavailable: string;
    licenceLabel: string;
    licenceHint: string;
    licences: Readonly<{
      ccBy: Choice;
      cc0: Choice;
      mit: Choice;
      custom: Choice;
    }>;
    customLicenceLabel: string;
    bylineLabel: string;
    bylineHint: string;
    previewTitle: string;
    previewHint: string;
    contentTitle: string;
    alsoPublished: (params: Readonly<{ titles: string }>) => string;
    contentHint: string;
    visibility: string;
    visibilityValue: string;
    byline: string;
    licence: string;
    listedOn: string;
    listedOnValue: string;
    link: string;
    version: string;
    removedTitle: string;
    removedHint: string;
    removedNothing: string;
    bylineMissing: string;
    publicNotice: string;
    /** The confirmation names the byline it is bound to. */
    publicNoticeAs: (params: Name) => string;
    listingLabel: string;
    /** Publishing something already published adds a version to its listing. */
    newVersion: string;
    newVersionNotice: (params: Name) => string;
    restrictedVersionNotice: string;
    primary: string;
    primaryTo: (params: Name) => string;
    newListing: string;
    liveTitle: (params: Name) => string;
    liveSubtitle: string;
    openListing: string;
    openMyListings: string;
    sourceLinkFailed: string;
    signInToPublish: (params: Name) => string;
    errors: Readonly<{
      slug_taken: string;
      version_exists: string;
      byline_changed: string;
      invalid_payload: string;
      unknown_gallery_key: string;
      gallery_changed: string;
      listing_unavailable: string;
      not_found: string;
      too_large: string;
      home_not_linked: string;
      failed: string;
      quota_exceeded: (params: Quota) => string;
    }>;
  }>;
  mine: Readonly<{
    title: string;
    subtitle: string;
    empty: string;
    emptyHint: string;
    loadFailed: string;
    status: Readonly<{ live: string; restricted: string; withdrawn: string }>;
    row: (params: RowFacts) => string;
    reports: (params: Count) => string;
    /** The wide list's column heads. */
    columns: Readonly<{ listing: string; status: string; reports: string; updated: string }>;
    /** The page's own action: it opens the person's things, where Share leads to Publish to Store. */
    publishListing: string;
    restrictedTitle: (params: Name) => string;
    restrictedBody: (params: Reason) => string;
    appeal: string;
    appealTitle: string;
    appealHint: string;
    appealLabel: string;
    appealSend: string;
    appealSent: string;
    detailsTitle: string;
    detailsHint: string;
    save: string;
    saved: string;
    kindLabel: string;
    kindLocked: string;
    versionsTitle: string;
    versionsHint: string;
    publishFromRepository: string;
    current: string;
    withdraw: string;
    withdrawTitle: (params: Name) => string;
    withdrawBody: string;
    withdrawn: string;
    /** A version's short name in a facts line or the versions list. */
    versionLabel: (params: Readonly<{ version: string }>) => string;
    /** Kinds only the Community Index lists; the Store's own kinds take their word from `storeKindWord`. */
    kinds: Readonly<{ designTemplate: string; workflow: string }>;
  }>;
  report: Readonly<{
    /** The flag button beside a Community listing's identity. */
    entry: string;
    title: (params: Name) => string;
    subtitle: string;
    kinds: Readonly<{
      abuse: Choice;
      malware: Choice;
      impersonation: Choice;
      copyright_dmca: Choice;
    }>;
    detailsLabel: string;
    detailsHint: string;
    copyrightConsent: string;
    send: string;
    sent: string;
    failed: string;
  }>;
  listing: Readonly<{
    restrictedTitle: string;
    restrictedFallback: string;
    uses: (params: Shown) => string;
    followers: (params: Shown) => string;
    likes: (params: Shown) => string;
    /** Beside a creator's name when the index verified them. */
    verified: string;
    previewUnavailable: string;
    /** Discloses the exact copy, before publishing it and on a listing that already is public. */
    exactContent: string;
    publicContent: string;
    /** What Use does, beside it: a private copy, or a pack in the picker. */
    useCopies: string;
    /** The person holds an earlier version; Use brings that copy to this one. */
    updatesCopy: (params: { version: string }) => string;
    addSeparateCopy: string;
    copiesTitle: string;
    useAddsPack: string;
    /** Under Use on a Workflow listing: the one caution line (lab store:detail). */
    useWorkflowCaution: string;
    useWorkflowFillIn: string;
    workflowNeedsMoreThanCopy: string;
    /** The Like toggle beside Use, when the index sent no count to show on it. */
    like: string;
  }>;
}>;

const en: StoreCommunityTranslation = {
  publish: {
    entry: 'Publish to Store',
    connectCloud: 'Connect Happier Cloud to publish',
    title: 'Publish to the Store',
    subtitle: ({ name }) =>
      `A public copy anyone can find, use and remix. “${name}” stays private.`,
    titleLabel: 'Title',
    summaryLabel: 'Summary',
    summaryHint: 'One or two sentences. Shown in the Store and in search.',
    descriptionLabel: 'Description',
    descriptionHint:
      'The listing’s page. Format it as you write, or switch to Raw Markdown.',
    tagsLabel: 'Tags',
    tagsHint: 'Separate tags with commas.',
    destinationLabel: 'Destination',
    destinationHint: 'Where this public listing is published.',
    destinationAccountService: 'Happier Community',
    destinationFile: 'Catalog file',
    destinationFileHint: 'Saves a file for a catalog you host yourself. Images, tags and the long description are left out.',
    saveFile: 'Save file',
    file: {
      summaryHint: 'One or two sentences.',
      categoryHint: 'Optional category.',
      licenceHint: 'What people may do with their copy.',
      bylineHint: 'How your name appears in the catalog.',
      previewHint: 'How it appears in the catalog',
      contentTitle: 'What the file contains',
      removedNothing: 'Nothing to remove.',
    },
    categoryLabel: 'Category',
    categoryHint: 'Optional category shown in the Store.',
    coverLabel: "Cover",
    galleryLabel: "Gallery",
    addImages: "Add images",
    addImagesHint: "PNG, JPEG, WebP, SVG or GIF",
    galleryImageTitle: ({ index }) => `Image ${index}`,
    makeCover: "Use as cover",
    moveImageEarlier: "Move earlier",
    imagePickFailed: "Some images couldn’t be opened.",
    imageCaptureFailed: "Couldn’t create images from the Work. You can add images manually.",
    imageCaptureUnavailable: "This device can’t capture images from the Work. You can add images manually.",
    licenceLabel: 'Licence',
    licenceHint:
      'What people may do with their copy. You can change it later in My listings.',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'Anyone can use and adapt it, with credit to you.',
      },
      cc0: {
        title: 'CC0',
        description: 'No rights reserved. Anyone can use it for anything.',
      },
      mit: {
        title: 'MIT',
        description:
          'Permissive. The usual choice for code, tokens and workflows.',
      },
      custom: {
        title: 'Custom terms',
        description: 'Name the licence you want to use.',
      },
    },
    customLicenceLabel: 'Licence name',
    bylineLabel: 'Public byline',
    bylineHint:
      'How your name appears on the listing. With a published public profile, use the name it shows.',
    previewTitle: 'Preview',
    previewHint: 'How it appears in the Store',
    contentTitle: 'What gets published',
    alsoPublished: ({ titles }) => `Also published: ${titles}`,
    contentHint: 'The exact copy people will open.',
    visibility: 'Visibility',
    visibilityValue: 'Public · not encrypted',
    byline: 'Byline',
    licence: 'Licence',
    listedOn: 'Listed on',
    listedOnValue: 'This Home’s Store',
    link: 'Link',
    version: 'Version',
    removedTitle: 'Removed first',
    removedHint: 'Never leaves your Home',
    removedNothing: 'Nothing to remove. All of it is meant to be public.',
    bylineMissing: 'Add a public byline to publish.',
    publicNotice: 'This copy is public and not encrypted',
    publicNoticeAs: ({ name }) => `This copy is public and not encrypted, listed as “${name}”`,
    listingLabel: 'Listing',
    newVersion: 'Publish new version',
    newVersionNotice: ({ name }) => `This becomes a new version of “${name}”. It is public and not encrypted.`,
    restrictedVersionNotice: 'This new version is not encrypted. It stays restricted during review and can become public if the listing is restored.',
    primary: 'Publish',
    primaryTo: ({ name }) => `Publish to ${name}`,
    newListing: 'New',
    liveTitle: ({ name }) => `“${name}” is live`,
    liveSubtitle:
      'Anyone can find, use and remix it. Change its details any time in My listings; changing the content publishes a new version.',
    openListing: 'Open listing',
    openMyListings: 'Edit in My listings',
    sourceLinkFailed: 'The listing is live. The source item could not be linked to it.',
    signInToPublish: ({ name }) => `Sign in to ${name} to publish there.`,
    errors: {
      slug_taken:
        'Another listing already uses this title’s link. Change the title.',
      version_exists: 'This version is already published.',
      byline_changed:
        'Your public profile shows a different name. Use that name as the byline.',
      invalid_payload: 'The Store couldn’t accept this content.',
      unknown_gallery_key: "An image no longer belongs to this listing.",
      gallery_changed:
        'The pictures were changed somewhere else. Your changes are still here. Save again to apply them.',
      listing_unavailable: 'This listing can’t take changes right now.',
      not_found: 'Publishing to the Store is off on this Home.',
      too_large: 'This is too large to publish.',
      home_not_linked:
        'This Home isn’t linked to the account you publish with. Link it in Settings, under Account, then try again.',
      failed: 'Publishing didn’t finish. Try again.',
      quota_exceeded: ({ used, limit }) =>
        `Publishing needs more storage than you have left (${used} of ${limit} used).`,
    },
  },
  mine: {
    title: 'My listings',
    subtitle:
      'What you publish, where it’s listed, and what people do with it.',
    empty: 'Nothing published yet',
    emptyHint:
      'Open something you made, such as a design, prompt or workflow, choose Share, then Publish to Store.',
    loadFailed: 'Your listings couldn’t be loaded.',
    status: { live: 'Live', restricted: 'Restricted', withdrawn: 'Withdrawn' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: 'Listing', status: 'Status', reports: 'Reports', updated: 'Updated' },
    publishListing: 'Publish a listing',
    reports: ({ count }) => (count === 1 ? '1 report' : `${count} reports`),
    restrictedTitle: ({ name }) => `${name} is restricted`,
    restrictedBody: ({ reason }) =>
      `${reason}\nFollowers keep their copies. You can ask an operator to look again.`,
    appeal: 'Submit appeal or counter-notice',
    appealTitle: 'Appeal this restriction',
    appealHint:
      'Tell the operator why the listing should be restored. For a copyright notice, this is your counter-notice.',
    appealLabel: 'Your statement',
    appealSend: 'Send',
    appealSent: 'Sent. An operator will look again.',
    detailsTitle: 'Listing details',
    detailsHint: 'These save to the live listing without a new version; followers aren’t asked to update.',
    save: 'Save details',
    saved: 'Details saved',
    kindLabel: 'Kind',
    kindLocked:
      'Set when you first published. To publish another kind, publish a new listing.',
    versionsTitle: 'Content and versions',
    publishFromRepository: "Open the Design in its repository and publish it from Share.",
    versionsHint:
      'Publishing changed content from the original adds a version. Each version is frozen; followers see what changed and choose whether to apply it.',
    current: 'Current',
    withdraw: 'Withdraw listing…',
    withdrawTitle: ({ name }) => `Withdraw “${name}”?`,
    withdrawBody:
      'It leaves the Store. People who already use it keep their copies.',
    withdrawn: 'Withdrawn from the Store',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: REGISTRY_KIND_WORDS_EN.designTemplate, workflow: REGISTRY_KIND_WORDS_EN.workflow },
  },
  report: {
    entry: 'Report',
    title: ({ name }) => `Report “${name}”?`,
    subtitle: 'Goes to the Store moderators. The creator isn’t told who reported it.',
    kinds: {
      abuse: { title: 'Spam or abuse', description: 'Misleading, posted to promote something else, or harassing.' },
      malware: { title: 'Harmful or unsafe', description: 'Malware, steps that steal secrets, or anything unsafe to use.' },
      impersonation: { title: 'Impersonation', description: 'Pretends to be another person, Team or project.' },
      copyright_dmca: { title: 'Copyright', description: 'It copies your work without permission.' },
    },
    detailsLabel: 'What’s wrong',
    detailsHint: 'Moderators read this. For copyright, include your full legal name and a link to your original work.',
    copyrightConsent: 'I believe in good faith this use isn’t authorised, and the details are accurate.',
    send: 'Send report',
    sent: 'Report sent to the Store moderators',
    failed: 'The report couldn’t be sent. Try again.',
  },
  listing: {
    restrictedTitle: 'Restricted by the Store moderators',
    restrictedFallback: 'This listing is under review.',
    likes: ({ count, shown }) => (count === 1 ? `${shown} like` : `${shown} likes`),
    verified: 'Verified',
    uses: ({ count, shown }) => (count === 1 ? `${shown} use` : `${shown} uses`),
    followers: ({ count, shown }) => (count === 1 ? `${shown} follower` : `${shown} followers`),
    previewUnavailable: 'A visual preview isn’t available here.',
    exactContent: 'What becomes public',
    publicContent: 'What is public',
    useCopies: 'Saves your own copy. The listing doesn’t change.',
    updatesCopy: ({ version }) => `Updates your copy from version ${version}. The listing doesn’t change.`,
    addSeparateCopy: 'Add as a separate copy',
    copiesTitle: 'Copied from the Store',
    useAddsPack: 'Adds the pack to your emoji and sticker picker.',
    useWorkflowCaution: 'Saves your own copy. It runs with your own connections and Machines, so read each step first.',
    useWorkflowFillIn: 'Something only its author has, such as their own Agent, isn’t included. Fill in yours in the editor, then save your copy.',
    workflowNeedsMoreThanCopy: 'This Workflow comes with others, and one of them needs something only its author has, such as their own Agent. It can’t be added.',
    like: 'Like',
  },
};

const ca: StoreCommunityTranslation = {
  publish: {
    entry: 'Publica a la Store',
    connectCloud: 'Connecta Happier Cloud per publicar',
    title: 'Publica a la Store',
    subtitle: ({ name }) =>
      `Una còpia pública que tothom pot trobar, fer servir i remesclar. «${name}» continua sent privat.`,
    titleLabel: 'Títol',
    summaryLabel: 'Resum',
    summaryHint: 'Una o dues frases. Es mostra a la Store i a la cerca.',
    descriptionLabel: 'Descripció',
    descriptionHint:
      'La pàgina de l’anunci. Dona-li format mentre escrius o canvia a Markdown en brut.',
    tagsLabel: 'Etiquetes',
    tagsHint: 'Separa les etiquetes amb comes.',
    destinationLabel: 'Destinació',
    destinationHint: 'On es publica aquesta fitxa pública.',
    destinationAccountService: 'Happier Community',
    destinationFile: 'Fitxer de catàleg',
    destinationFileHint: 'Desa un fitxer per a un catàleg que allotges tu. No inclou les imatges, les etiquetes ni la descripció llarga.',
    saveFile: 'Desa el fitxer',
    file: {
      summaryHint: 'Una o dues frases.',
      categoryHint: 'Categoria opcional.',
      licenceHint: 'Què pot fer la gent amb la seva còpia.',
      bylineHint: 'Com apareix el teu nom al catàleg.',
      previewHint: 'Com es veu al catàleg',
      contentTitle: 'Què conté el fitxer',
      removedNothing: 'No cal eliminar res.',
    },
    categoryLabel: 'Categoria',
    categoryHint: 'Categoria opcional mostrada a la Store.',
    coverLabel: "Portada",
    galleryLabel: "Galeria",
    addImages: "Afegeix imatges",
    addImagesHint: "PNG, JPEG, WebP, SVG o GIF",
    galleryImageTitle: ({ index }) => `Imatge ${index}`,
    makeCover: "Utilitza com a portada",
    moveImageEarlier: "Mou endavant",
    imagePickFailed: "No s’han pogut obrir algunes imatges.",
    imageCaptureFailed: "No s’han pogut crear imatges del treball. Pots afegir-ne manualment.",
    imageCaptureUnavailable: "Aquest dispositiu no pot capturar imatges del treball. Pots afegir-ne manualment.",
    licenceLabel: 'Llicència',
    licenceHint:
      'Què pot fer la gent amb la seva còpia. Ho pots canviar més tard a Els meus anuncis.',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'Tothom ho pot fer servir i adaptar, amb el teu crèdit.',
      },
      cc0: {
        title: 'CC0',
        description: 'Sense drets reservats. Tothom ho pot fer servir per a qualsevol cosa.',
      },
      mit: {
        title: 'MIT',
        description:
          'Permissiva. L’opció habitual per a codi, tokens i fluxos de treball.',
      },
      custom: {
        title: 'Condicions pròpies',
        description: 'Indica la llicència que vols fer servir.',
      },
    },
    customLicenceLabel: 'Nom de la llicència',
    bylineLabel: 'Signatura pública',
    bylineHint:
      'Com apareix el teu nom a l’anunci. Si tens un perfil públic publicat, fes servir el nom que mostra.',
    previewTitle: 'Previsualització',
    previewHint: 'Com es veu a la Store',
    contentTitle: 'Què es publica',
    alsoPublished: ({ titles }) => `També es publica: ${titles}`,
    contentHint: 'La còpia exacta que obrirà la gent.',
    visibility: 'Visibilitat',
    visibilityValue: 'Públic · sense xifrar',
    byline: 'Signatura',
    licence: 'Llicència',
    listedOn: 'Publicat a',
    listedOnValue: 'La Store d’aquest Home',
    link: 'Enllaç',
    version: 'Versió',
    removedTitle: 'S’ha tret primer',
    removedHint: 'Mai surt del teu Home',
    removedNothing: 'No hi ha res per treure. Tot està pensat per ser públic.',
    bylineMissing: 'Afegeix una signatura pública per publicar.',
    publicNotice: 'Aquesta còpia és pública i no està xifrada',
    publicNoticeAs: ({ name }) => `Aquesta còpia és pública i no està xifrada, publicada com a “${name}”`,
    listingLabel: 'Anunci',
    newVersion: 'Publica una versió nova',
    newVersionNotice: ({ name }) => `Això serà una versió nova de “${name}”. És pública i no està xifrada.`,
    restrictedVersionNotice: 'Aquesta versió nova no està xifrada. Continua restringida durant la revisió i es pot fer pública si es restaura la fitxa.',
    primary: 'Publica',
    primaryTo: ({ name }) => `Publica a ${name}`,
    newListing: 'Nou',
    liveTitle: ({ name }) => `«${name}» ja és en línia`,
    liveSubtitle:
      'Tothom el pot trobar, fer servir i remesclar. Canvia’n els detalls quan vulguis a Els meus anuncis; si en canvies el contingut, es publica una versió nova.',
    openListing: 'Obre l’anunci',
    openMyListings: 'Edita a Els meus anuncis',
    sourceLinkFailed: 'La publicació és activa. No s’ha pogut enllaçar l’element d’origen.',
    signInToPublish: ({ name }) => `Inicia la sessió a ${name} per publicar-hi.`,
    errors: {
      slug_taken:
        'Un altre anunci ja fa servir l’enllaç d’aquest títol. Canvia el títol.',
      version_exists: 'Aquesta versió ja està publicada.',
      byline_changed:
        'El teu perfil públic mostra un altre nom. Fes servir aquest nom com a signatura.',
      invalid_payload: 'La Store no ha pogut acceptar aquest contingut.',
      unknown_gallery_key: "Una imatge ja no pertany a aquest anunci.",
      gallery_changed:
        'Les imatges s’han canviat en un altre lloc. Els teus canvis encara són aquí. Desa de nou per aplicar-los.',
      listing_unavailable: 'Aquest anunci no pot rebre canvis ara mateix.',
      not_found: 'La publicació a la Store està desactivada en aquest Home.',
      too_large: 'És massa gran per publicar-lo.',
      home_not_linked:
        'Aquest Home no està enllaçat amb el compte amb què publiques. Enllaça’l a Configuració, a Compte, i torna-ho a provar.',
      failed: 'La publicació no s’ha completat. Torna-ho a provar.',
      quota_exceeded: ({ used, limit }) =>
        `Publicar necessita més espai del que et queda (${used} de ${limit} en ús).`,
    },
  },
  mine: {
    title: 'Els meus anuncis',
    subtitle: 'El que publiques, on apareix i què en fa la gent.',
    empty: 'Encara no has publicat res',
    emptyHint:
      'Obre una cosa que hagis fet, com ara un disseny, un prompt o un flux de treball, tria Comparteix i després Publica a la Store.',
    loadFailed: 'No s’han pogut carregar els teus anuncis.',
    status: { live: 'En línia', restricted: 'Restringit', withdrawn: 'Retirat' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: 'Anunci', status: 'Estat', reports: 'Informes', updated: 'Actualitzat' },
    publishListing: 'Publica un anunci',
    reports: ({ count }) => (count === 1 ? '1 informe' : `${count} informes`),
    restrictedTitle: ({ name }) => `${name} està restringit`,
    restrictedBody: ({ reason }) =>
      `${reason}\nEls seguidors conserven les seves còpies. Pots demanar a un operador que ho revisi de nou.`,
    appeal: 'Envia una apel·lació o contranotificació',
    appealTitle: 'Apel·la aquesta restricció',
    appealHint:
      'Explica a l’operador per què s’hauria de restaurar l’anunci. Si és un avís de drets d’autor, aquesta és la teva contranotificació.',
    appealLabel: 'La teva declaració',
    appealSend: 'Envia',
    appealSent: 'Enviat. Un operador ho revisarà de nou.',
    detailsTitle: 'Detalls',
    detailsHint: 'Desar els detalls no publica una versió nova.',
    save: 'Desa els detalls',
    saved: 'Detalls desats',
    kindLabel: 'Tipus',
    kindLocked:
      'Es fixa quan publiques per primer cop. Per publicar un altre tipus, publica un anunci nou.',
    versionsTitle: 'Versions',
    publishFromRepository: "Obre el disseny al seu repositori i publica’l des de Comparteix.",
    versionsHint:
      'Si publiques contingut diferent de l’original, aquí s’hi afegeix una versió.',
    current: 'Actual',
    withdraw: 'Retira l’anunci…',
    withdrawTitle: ({ name }) => `Vols retirar «${name}»?`,
    withdrawBody:
      'Deixa de ser a la Store. Qui ja el fa servir conserva la seva còpia.',
    withdrawn: 'Retirat de la Store',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: 'Plantilla de disseny', workflow: 'Flux de treball' },
  },
  report: {
    entry: 'Denuncia',
    title: ({ name }) => `Vols denunciar «${name}»?`,
    subtitle: 'Arriba als moderadors de la Store. El creador no sap qui l’ha denunciat.',
    kinds: {
      abuse: { title: 'Correu brossa o abús', description: 'Enganyós, publicat per promocionar una altra cosa o assetjador.' },
      malware: { title: 'Perillós o insegur', description: 'Programari maliciós, passos que roben secrets o qualsevol cosa insegura.' },
      impersonation: { title: 'Suplantació', description: 'Es fa passar per una altra persona, Team o projecte.' },
      copyright_dmca: { title: 'Drets d’autor', description: 'Copia la teva obra sense permís.' },
    },
    detailsLabel: 'Què passa',
    detailsHint: 'Ho llegeixen els moderadors. Per als drets d’autor, inclou el teu nom legal complet i un enllaç a l’obra original.',
    copyrightConsent: 'Crec de bona fe que aquest ús no està autoritzat i que les dades són exactes.',
    send: 'Envia la denúncia',
    sent: 'Denúncia enviada als moderadors de la Store',
    failed: 'No s’ha pogut enviar la denúncia. Torna-ho a provar.',
  },
  listing: {
    restrictedTitle: 'Restringit pels moderadors de la Store',
    restrictedFallback: 'Aquesta fitxa està en revisió.',
    likes: ({ count, shown }) => (count === 1 ? `${shown} m’agrada` : `${shown} m’agrades`),
    verified: 'Verificat',
    uses: ({ count, shown }) => (count === 1 ? `${shown} ús` : `${shown} usos`),
    followers: ({ count, shown }) => (count === 1 ? `${shown} seguidor` : `${shown} seguidors`),
    previewUnavailable: 'Aquí no hi ha vista prèvia visual.',
    exactContent: 'Què es farà públic',
    publicContent: 'Què és públic',
    useCopies: 'Desa la teva pròpia còpia. La publicació no canvia.',
    updatesCopy: ({ version }) => `Actualitza la teva còpia des de la versió ${version}. La publicació no canvia.`,
    addSeparateCopy: 'Afegeix com a còpia separada',
    copiesTitle: 'Copiat de la botiga',
    useAddsPack: 'Afegeix el paquet al teu selector d’emojis i adhesius.',
    useWorkflowCaution: 'Desa la teva pròpia còpia. S’executa amb les teves connexions i Machines, així que llegeix cada pas abans.',
    useWorkflowFillIn: 'No s’hi inclou allò que només té l’autor, com ara el seu propi Agent. Completa-ho a l’editor i desa la teva còpia.',
    workflowNeedsMoreThanCopy: 'Aquest Workflow en porta d’altres, i algun necessita una cosa que només té l’autor, com ara el seu propi Agent. No es pot afegir.',
    like: 'M’agrada',
  },
};

const de: StoreCommunityTranslation = {
  publish: {
    entry: 'Im Store veröffentlichen',
    connectCloud: 'Happier Cloud verbinden, um zu veröffentlichen',
    title: 'Im Store veröffentlichen',
    subtitle: ({ name }) =>
      `Eine öffentliche Kopie, die jeder finden, nutzen und remixen kann. „${name}“ bleibt privat.`,
    titleLabel: 'Titel',
    summaryLabel: 'Zusammenfassung',
    summaryHint: 'Ein bis zwei Sätze. Wird im Store und in der Suche angezeigt.',
    descriptionLabel: 'Beschreibung',
    descriptionHint:
      'Die Seite des Eintrags. Formatiere sie beim Schreiben oder wechsle zu Roh-Markdown.',
    tagsLabel: 'Tags',
    tagsHint: 'Trenne Tags mit Kommas.',
    destinationLabel: 'Ziel',
    destinationHint: 'Wo dieser öffentliche Eintrag veröffentlicht wird.',
    destinationAccountService: 'Happier Community',
    destinationFile: 'Katalogdatei',
    destinationFileHint: 'Speichert eine Datei für einen Katalog, den du selbst hostest. Bilder, Tags und die lange Beschreibung fehlen darin.',
    saveFile: 'Datei speichern',
    file: {
      summaryHint: 'Ein bis zwei Sätze.',
      categoryHint: 'Optionale Kategorie.',
      licenceHint: 'Was andere mit ihrer Kopie tun dürfen.',
      bylineHint: 'So erscheint dein Name im Katalog.',
      previewHint: 'So erscheint es im Katalog',
      contentTitle: 'Was die Datei enthält',
      removedNothing: 'Nichts zu entfernen.',
    },
    categoryLabel: 'Kategorie',
    categoryHint: 'Optionale Kategorie im Store.',
    coverLabel: "Titelbild",
    galleryLabel: "Galerie",
    addImages: "Bilder hinzufügen",
    addImagesHint: "PNG, JPEG, WebP, SVG oder GIF",
    galleryImageTitle: ({ index }) => `Bild ${index}`,
    makeCover: "Als Titelbild verwenden",
    moveImageEarlier: "Nach vorne verschieben",
    imagePickFailed: "Einige Bilder konnten nicht geöffnet werden.",
    imageCaptureFailed: "Bilder aus der Arbeit konnten nicht erstellt werden. Du kannst Bilder manuell hinzufügen.",
    imageCaptureUnavailable: "Dieses Gerät kann keine Bilder aus der Arbeit aufnehmen. Du kannst Bilder manuell hinzufügen.",
    licenceLabel: 'Lizenz',
    licenceHint:
      'Was andere mit ihrer Kopie tun dürfen. Du kannst sie später unter Meine Einträge ändern.',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'Jeder darf es nutzen und anpassen, mit Namensnennung.',
      },
      cc0: {
        title: 'CC0',
        description: 'Keine Rechte vorbehalten. Jeder darf es für alles nutzen.',
      },
      mit: {
        title: 'MIT',
        description:
          'Freizügig. Die übliche Wahl für Code, Tokens und Workflows.',
      },
      custom: {
        title: 'Eigene Bedingungen',
        description: 'Gib die Lizenz an, die du verwenden möchtest.',
      },
    },
    customLicenceLabel: 'Name der Lizenz',
    bylineLabel: 'Öffentlicher Autorenname',
    bylineHint:
      'So erscheint dein Name im Eintrag. Mit einem veröffentlichten öffentlichen Profil nimmst du den dort angezeigten Namen.',
    previewTitle: 'Vorschau',
    previewHint: 'So erscheint es im Store',
    contentTitle: 'Was veröffentlicht wird',
    alsoPublished: ({ titles }) => `Wird ebenfalls veröffentlicht: ${titles}`,
    contentHint: 'Die genaue Kopie, die andere öffnen.',
    visibility: 'Sichtbarkeit',
    visibilityValue: 'Öffentlich · nicht verschlüsselt',
    byline: 'Autorenname',
    licence: 'Lizenz',
    listedOn: 'Gelistet auf',
    listedOnValue: 'Store dieses Home',
    link: 'Link',
    version: 'Version',
    removedTitle: 'Zuerst entfernt',
    removedHint: 'Verlässt dein Home nie',
    removedNothing: 'Nichts zu entfernen. Alles davon ist für die Öffentlichkeit gedacht.',
    bylineMissing: 'Gib zum Veröffentlichen einen öffentlichen Autorennamen an.',
    publicNotice: 'Diese Kopie ist öffentlich und nicht verschlüsselt',
    publicNoticeAs: ({ name }) => `Diese Kopie ist öffentlich und nicht verschlüsselt, veröffentlicht als „${name}“`,
    listingLabel: 'Eintrag',
    newVersion: 'Neue Version veröffentlichen',
    newVersionNotice: ({ name }) => `Dies wird eine neue Version von „${name}“. Sie ist öffentlich und nicht verschlüsselt.`,
    restrictedVersionNotice: 'Diese neue Version ist nicht verschlüsselt. Sie bleibt während der Prüfung eingeschränkt und kann öffentlich werden, wenn der Eintrag wiederhergestellt wird.',
    primary: 'Veröffentlichen',
    primaryTo: ({ name }) => `In ${name} veröffentlichen`,
    newListing: 'Neu',
    liveTitle: ({ name }) => `„${name}“ ist online`,
    liveSubtitle:
      'Jeder kann es finden, nutzen und remixen. Ändere die Details jederzeit unter Meine Einträge; ändert sich der Inhalt, wird eine neue Version veröffentlicht.',
    openListing: 'Eintrag öffnen',
    openMyListings: 'Unter Meine Einträge bearbeiten',
    sourceLinkFailed: 'Der Eintrag ist online. Das Quellelement konnte nicht verknüpft werden.',
    signInToPublish: ({ name }) => `Melde dich bei ${name} an, um dort zu veröffentlichen.`,
    errors: {
      slug_taken:
        'Ein anderer Eintrag nutzt bereits den Link dieses Titels. Ändere den Titel.',
      version_exists: 'Diese Version ist bereits veröffentlicht.',
      byline_changed:
        'Dein öffentliches Profil zeigt einen anderen Namen. Verwende diesen Namen als Autorennamen.',
      invalid_payload: 'Der Store konnte diesen Inhalt nicht annehmen.',
      unknown_gallery_key: "Ein Bild gehört nicht mehr zu diesem Eintrag.",
      gallery_changed:
        'Die Bilder wurden woanders geändert. Deine Änderungen sind noch da. Speichere noch einmal, um sie zu übernehmen.',
      listing_unavailable: 'Dieser Eintrag kann gerade nicht geändert werden.',
      not_found: 'Das Veröffentlichen im Store ist in diesem Home deaktiviert.',
      too_large: 'Das ist zu groß zum Veröffentlichen.',
      home_not_linked:
        'Dieses Home ist nicht mit dem Konto verknüpft, mit dem du veröffentlichst. Verknüpfe es in den Einstellungen unter „Konto“ und versuche es erneut.',
      failed: 'Das Veröffentlichen wurde nicht abgeschlossen. Versuche es noch einmal.',
      quota_exceeded: ({ used, limit }) =>
        `Zum Veröffentlichen brauchst du mehr Speicher, als dir bleibt (${used} von ${limit} belegt).`,
    },
  },
  mine: {
    title: 'Meine Einträge',
    subtitle: 'Was du veröffentlichst, wo es gelistet ist und was andere damit tun.',
    empty: 'Noch nichts veröffentlicht',
    emptyHint:
      'Öffne etwas, das du gemacht hast, etwa ein Design, einen Prompt oder einen Workflow, wähle Teilen und dann Im Store veröffentlichen.',
    loadFailed: 'Deine Einträge konnten nicht geladen werden.',
    status: { live: 'Online', restricted: 'Eingeschränkt', withdrawn: 'Zurückgezogen' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: 'Eintrag', status: 'Status', reports: 'Meldungen', updated: 'Aktualisiert' },
    publishListing: 'Eintrag veröffentlichen',
    reports: ({ count }) => (count === 1 ? '1 Meldung' : `${count} Meldungen`),
    restrictedTitle: ({ name }) => `${name} ist eingeschränkt`,
    restrictedBody: ({ reason }) =>
      `${reason}\nFollower behalten ihre Kopien. Du kannst einen Operator bitten, noch einmal hinzusehen.`,
    appeal: 'Einspruch oder Gegendarstellung einreichen',
    appealTitle: 'Einspruch gegen diese Einschränkung',
    appealHint:
      'Erkläre dem Operator, warum der Eintrag wiederhergestellt werden sollte. Bei einer Urheberrechtsmeldung ist das deine Gegendarstellung.',
    appealLabel: 'Deine Stellungnahme',
    appealSend: 'Senden',
    appealSent: 'Gesendet. Ein Operator sieht noch einmal hin.',
    detailsTitle: 'Details',
    detailsHint: 'Das Speichern der Details veröffentlicht keine neue Version.',
    save: 'Details speichern',
    saved: 'Details gespeichert',
    kindLabel: 'Art',
    kindLocked:
      'Wird bei der ersten Veröffentlichung festgelegt. Für eine andere Art veröffentliche einen neuen Eintrag.',
    versionsTitle: 'Versionen',
    publishFromRepository: "Öffne das Design in seinem Repository und veröffentliche es über Teilen.",
    versionsHint:
      'Wenn du geänderten Inhalt veröffentlichst, kommt hier eine Version hinzu.',
    current: 'Aktuell',
    withdraw: 'Eintrag zurückziehen…',
    withdrawTitle: ({ name }) => `„${name}“ zurückziehen?`,
    withdrawBody:
      'Er verschwindet aus dem Store. Wer ihn schon nutzt, behält seine Kopie.',
    withdrawn: 'Aus dem Store zurückgezogen',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: 'Designvorlage', workflow: 'Workflow' },
  },
  report: {
    entry: 'Melden',
    title: ({ name }) => `„${name}“ melden?`,
    subtitle: 'Geht an die Store-Moderation. Wer gemeldet hat, erfährt die Person nicht.',
    kinds: {
      abuse: { title: 'Spam oder Missbrauch', description: 'Irreführend, zur Werbung für etwas anderes veröffentlicht oder belästigend.' },
      malware: { title: 'Schädlich oder unsicher', description: 'Malware, Schritte, die Secrets stehlen, oder etwas Unsicheres.' },
      impersonation: { title: 'Identitätsmissbrauch', description: 'Gibt sich als andere Person, anderes Team oder Projekt aus.' },
      copyright_dmca: { title: 'Urheberrecht', description: 'Es kopiert dein Werk ohne Erlaubnis.' },
    },
    detailsLabel: 'Was ist das Problem',
    detailsHint: 'Die Moderation liest das. Gib bei Urheberrecht deinen vollständigen Namen und einen Link zum Original an.',
    copyrightConsent: 'Ich glaube in gutem Glauben, dass diese Nutzung nicht erlaubt ist, und die Angaben stimmen.',
    send: 'Meldung senden',
    sent: 'Meldung an die Store-Moderation gesendet',
    failed: 'Die Meldung konnte nicht gesendet werden. Versuch es noch einmal.',
  },
  listing: {
    restrictedTitle: 'Von der Store-Moderation eingeschränkt',
    restrictedFallback: 'Dieser Eintrag wird geprüft.',
    likes: ({ count, shown }) => (count === 1 ? `${shown} Like` : `${shown} Likes`),
    verified: 'Verifiziert',
    uses: ({ count, shown }) => (count === 1 ? `${shown} Nutzung` : `${shown} Nutzungen`),
    followers: ({ count, shown }) => (count === 1 ? `${shown} Follower` : `${shown} Follower`),
    previewUnavailable: 'Hier ist keine visuelle Vorschau verfügbar.',
    exactContent: 'Was öffentlich wird',
    publicContent: 'Was öffentlich ist',
    useCopies: 'Speichert deine eigene Kopie. Der Eintrag ändert sich nicht.',
    updatesCopy: ({ version }) => `Aktualisiert deine Kopie von Version ${version}. Der Eintrag ändert sich nicht.`,
    addSeparateCopy: 'Als eigene Kopie hinzufügen',
    copiesTitle: 'Aus dem Store kopiert',
    useAddsPack: 'Fügt das Paket deiner Emoji- und Sticker-Auswahl hinzu.',
    useWorkflowCaution: 'Speichert deine eigene Kopie. Sie läuft mit deinen eigenen Verbindungen und Rechnern, lies also zuerst jeden Schritt.',
    useWorkflowFillIn: 'Was nur der Autor hat, etwa sein eigener Agent, ist nicht enthalten. Ergänze es im Editor und speichere dann deine Kopie.',
    workflowNeedsMoreThanCopy: 'Zu diesem Workflow gehören weitere, und einer davon braucht etwas, das nur der Autor hat, etwa seinen eigenen Agent. Er kann nicht hinzugefügt werden.',
    like: 'Gefällt mir',
  },
};

const es: StoreCommunityTranslation = {
  publish: {
    entry: 'Publicar en la Store',
    connectCloud: 'Conecta Happier Cloud para publicar',
    title: 'Publicar en la Store',
    subtitle: ({ name }) =>
      `Una copia pública que cualquiera puede encontrar, usar y remezclar. «${name}» sigue siendo privado.`,
    titleLabel: 'Título',
    summaryLabel: 'Resumen',
    summaryHint: 'Una o dos frases. Se muestra en la Store y en la búsqueda.',
    descriptionLabel: 'Descripción',
    descriptionHint:
      'La página de la publicación. Dale formato mientras escribes o cambia a Markdown sin formato.',
    tagsLabel: 'Etiquetas',
    tagsHint: 'Separa las etiquetas con comas.',
    destinationLabel: 'Destino',
    destinationHint: 'Dónde se publica esta ficha pública.',
    destinationAccountService: 'Happier Community',
    destinationFile: 'Archivo de catálogo',
    destinationFileHint: 'Guarda un archivo para un catálogo que alojas tú. No incluye las imágenes, las etiquetas ni la descripción larga.',
    saveFile: 'Guardar archivo',
    file: {
      summaryHint: 'Una o dos frases.',
      categoryHint: 'Categoría opcional.',
      licenceHint: 'Lo que otras personas pueden hacer con su copia.',
      bylineHint: 'Cómo aparece tu nombre en el catálogo.',
      previewHint: 'Cómo se ve en el catálogo',
      contentTitle: 'Qué contiene el archivo',
      removedNothing: 'No hay nada que quitar.',
    },
    categoryLabel: 'Categoría',
    categoryHint: 'Categoría opcional mostrada en la Store.',
    coverLabel: "Portada",
    galleryLabel: "Galería",
    addImages: "Añadir imágenes",
    addImagesHint: "PNG, JPEG, WebP, SVG o GIF",
    galleryImageTitle: ({ index }) => `Imagen ${index}`,
    makeCover: "Usar como portada",
    moveImageEarlier: "Mover antes",
    imagePickFailed: "No se pudieron abrir algunas imágenes.",
    imageCaptureFailed: "No se pudieron crear imágenes del trabajo. Puedes añadirlas manualmente.",
    imageCaptureUnavailable: "Este dispositivo no puede capturar imágenes del trabajo. Puedes añadirlas manualmente.",
    licenceLabel: 'Licencia',
    licenceHint:
      'Lo que otras personas pueden hacer con su copia. Puedes cambiarla después en Mis publicaciones.',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'Cualquiera puede usarlo y adaptarlo, dándote crédito.',
      },
      cc0: {
        title: 'CC0',
        description: 'Sin derechos reservados. Cualquiera puede usarlo para lo que quiera.',
      },
      mit: {
        title: 'MIT',
        description:
          'Permisiva. La opción habitual para código, tokens y flujos de trabajo.',
      },
      custom: {
        title: 'Términos propios',
        description: 'Indica la licencia que quieres usar.',
      },
    },
    customLicenceLabel: 'Nombre de la licencia',
    bylineLabel: 'Firma pública',
    bylineHint:
      'Cómo aparece tu nombre en la publicación. Si tienes un perfil público publicado, usa el nombre que muestra.',
    previewTitle: 'Vista previa',
    previewHint: 'Cómo se ve en la Store',
    contentTitle: 'Qué se publica',
    alsoPublished: ({ titles }) => `También se publica: ${titles}`,
    contentHint: 'La copia exacta que abrirá la gente.',
    visibility: 'Visibilidad',
    visibilityValue: 'Pública · sin cifrar',
    byline: 'Firma',
    licence: 'Licencia',
    listedOn: 'Publicado en',
    listedOnValue: 'La Store de este Home',
    link: 'Enlace',
    version: 'Versión',
    removedTitle: 'Se quita primero',
    removedHint: 'Nunca sale de tu Home',
    removedNothing: 'No hay nada que quitar. Todo está pensado para ser público.',
    bylineMissing: 'Añade una firma pública para publicar.',
    publicNotice: 'Esta copia es pública y no está cifrada',
    publicNoticeAs: ({ name }) => `Esta copia es pública y no está cifrada, publicada como “${name}”`,
    listingLabel: 'Publicación',
    newVersion: 'Publicar nueva versión',
    newVersionNotice: ({ name }) => `Esto será una nueva versión de “${name}”. Es pública y no está cifrada.`,
    restrictedVersionNotice: 'Esta nueva versión no está cifrada. Sigue restringida durante la revisión y puede hacerse pública si se restaura la ficha.',
    primary: 'Publicar',
    primaryTo: ({ name }) => `Publicar en ${name}`,
    newListing: 'Nuevo',
    liveTitle: ({ name }) => `«${name}» ya está publicado`,
    liveSubtitle:
      'Cualquiera puede encontrarlo, usarlo y remezclarlo. Cambia sus detalles cuando quieras en Mis publicaciones; si cambias el contenido, se publica una versión nueva.',
    openListing: 'Abrir publicación',
    openMyListings: 'Editar en Mis publicaciones',
    sourceLinkFailed: 'La publicación está activa. No se pudo vincular el elemento de origen.',
    signInToPublish: ({ name }) => `Inicia sesión en ${name} para publicar allí.`,
    errors: {
      slug_taken:
        'Otra publicación ya usa el enlace de este título. Cambia el título.',
      version_exists: 'Esta versión ya está publicada.',
      byline_changed:
        'Tu perfil público muestra otro nombre. Usa ese nombre como firma.',
      invalid_payload: 'La Store no ha podido aceptar este contenido.',
      unknown_gallery_key: "Una imagen ya no pertenece a esta publicación.",
      gallery_changed:
        'Las imágenes se han cambiado en otro lugar. Tus cambios siguen aquí. Guarda de nuevo para aplicarlos.',
      listing_unavailable: 'Esta publicación no admite cambios ahora mismo.',
      not_found: 'Publicar en la Store está desactivado en este Home.',
      too_large: 'Es demasiado grande para publicarlo.',
      home_not_linked:
        'Este Home no está vinculado a la cuenta con la que publicas. Vincúlalo en Configuración, en Cuenta, y vuelve a intentarlo.',
      failed: 'La publicación no se completó. Inténtalo de nuevo.',
      quota_exceeded: ({ used, limit }) =>
        `Publicar necesita más espacio del que te queda (${used} de ${limit} en uso).`,
    },
  },
  mine: {
    title: 'Mis publicaciones',
    subtitle: 'Lo que publicas, dónde aparece y qué hace la gente con ello.',
    empty: 'Todavía no has publicado nada',
    emptyHint:
      'Abre algo que hayas hecho, como un diseño, un prompt o un flujo de trabajo, elige Compartir y luego Publicar en la Store.',
    loadFailed: 'No se han podido cargar tus publicaciones.',
    status: { live: 'Publicado', restricted: 'Restringido', withdrawn: 'Retirado' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: 'Publicación', status: 'Estado', reports: 'Denuncias', updated: 'Actualizado' },
    publishListing: 'Publicar algo',
    reports: ({ count }) => (count === 1 ? '1 denuncia' : `${count} denuncias`),
    restrictedTitle: ({ name }) => `${name} está restringido`,
    restrictedBody: ({ reason }) =>
      `${reason}\nQuienes lo siguen conservan sus copias. Puedes pedir a un operador que lo revise de nuevo.`,
    appeal: 'Enviar apelación o contranotificación',
    appealTitle: 'Apelar esta restricción',
    appealHint:
      'Cuéntale al operador por qué debería restaurarse la publicación. Si es un aviso de derechos de autor, esta es tu contranotificación.',
    appealLabel: 'Tu declaración',
    appealSend: 'Enviar',
    appealSent: 'Enviado. Un operador lo revisará de nuevo.',
    detailsTitle: 'Detalles',
    detailsHint: 'Guardar los detalles no publica una versión nueva.',
    save: 'Guardar detalles',
    saved: 'Detalles guardados',
    kindLabel: 'Tipo',
    kindLocked:
      'Se fija cuando publicas por primera vez. Para publicar otro tipo, crea una publicación nueva.',
    versionsTitle: 'Versiones',
    publishFromRepository: "Abre el diseño en su repositorio y publícalo desde Compartir.",
    versionsHint:
      'Si publicas contenido distinto del original, aquí se añade una versión.',
    current: 'Actual',
    withdraw: 'Retirar publicación…',
    withdrawTitle: ({ name }) => `¿Retirar «${name}»?`,
    withdrawBody:
      'Sale de la Store. Quienes ya lo usan conservan su copia.',
    withdrawn: 'Retirado de la Store',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: 'Plantilla de diseño', workflow: 'Flujo de trabajo' },
  },
  report: {
    entry: 'Denunciar',
    title: ({ name }) => `¿Denunciar «${name}»?`,
    subtitle: 'Llega a los moderadores de la Store. El creador no sabe quién lo denunció.',
    kinds: {
      abuse: { title: 'Spam o abuso', description: 'Engañoso, publicado para promocionar otra cosa o acosador.' },
      malware: { title: 'Dañino o inseguro', description: 'Malware, pasos que roban secretos o cualquier cosa insegura.' },
      impersonation: { title: 'Suplantación', description: 'Se hace pasar por otra persona, Team o proyecto.' },
      copyright_dmca: { title: 'Derechos de autor', description: 'Copia tu obra sin permiso.' },
    },
    detailsLabel: 'Qué pasa',
    detailsHint: 'Lo leen los moderadores. Para derechos de autor, incluye tu nombre legal completo y un enlace a tu obra original.',
    copyrightConsent: 'Creo de buena fe que este uso no está autorizado y que los datos son exactos.',
    send: 'Enviar denuncia',
    sent: 'Denuncia enviada a los moderadores de la Store',
    failed: 'No se pudo enviar la denuncia. Inténtalo de nuevo.',
  },
  listing: {
    restrictedTitle: 'Restringido por los moderadores de la Store',
    restrictedFallback: 'Esta ficha está en revisión.',
    likes: ({ count, shown }) => (count === 1 ? `${shown} me gusta` : `${shown} me gusta`),
    verified: 'Verificado',
    uses: ({ count, shown }) => (count === 1 ? `${shown} uso` : `${shown} usos`),
    followers: ({ count, shown }) => (count === 1 ? `${shown} seguidor` : `${shown} seguidores`),
    previewUnavailable: 'Aquí no hay vista previa visual.',
    exactContent: 'Qué se hará público',
    publicContent: 'Qué es público',
    useCopies: 'Guarda tu propia copia. La publicación no cambia.',
    updatesCopy: ({ version }) => `Actualiza tu copia desde la versión ${version}. La publicación no cambia.`,
    addSeparateCopy: 'Añadir como copia aparte',
    copiesTitle: 'Copiado de la tienda',
    useAddsPack: 'Añade el paquete a tu selector de emojis y stickers.',
    useWorkflowCaution: 'Guarda tu propia copia. Se ejecuta con tus propias conexiones y Machines, así que lee cada paso antes.',
    useWorkflowFillIn: 'No incluye lo que solo tiene su autor, como su propio Agent. Complétalo en el editor y guarda tu copia.',
    workflowNeedsMoreThanCopy: 'Este Workflow incluye otros, y alguno necesita algo que solo tiene su autor, como su propio Agent. No se puede añadir.',
    like: 'Me gusta',
  },
};

const fr: StoreCommunityTranslation = {
  publish: {
    entry: 'Publier dans le Store',
    connectCloud: 'Connecter Happier Cloud pour publier',
    title: 'Publier dans le Store',
    subtitle: ({ name }) =>
      `Une copie publique que tout le monde peut trouver, utiliser et remixer. « ${name} » reste privé.`,
    titleLabel: 'Titre',
    summaryLabel: 'Résumé',
    summaryHint: 'Une ou deux phrases. Affiché dans le Store et dans la recherche.',
    descriptionLabel: 'Description',
    descriptionHint:
      'La page de la fiche. Mettez en forme au fil de l’écriture, ou passez en Markdown brut.',
    tagsLabel: 'Tags',
    tagsHint: 'Séparez les tags par des virgules.',
    destinationLabel: 'Destination',
    destinationHint: 'Où cette fiche publique est publiée.',
    destinationAccountService: 'Happier Community',
    destinationFile: 'Fichier de catalogue',
    destinationFileHint: 'Enregistre un fichier pour un catalogue que tu héberges toi-même. Les images, les tags et la description longue n’y sont pas.',
    saveFile: 'Enregistrer le fichier',
    file: {
      summaryHint: 'Une ou deux phrases.',
      categoryHint: 'Catégorie facultative.',
      licenceHint: 'Ce que les gens peuvent faire de leur copie.',
      bylineHint: 'La façon dont ton nom apparaît dans le catalogue.',
      previewHint: 'Tel qu’il apparaît dans le catalogue',
      contentTitle: 'Ce que contient le fichier',
      removedNothing: 'Rien à retirer.',
    },
    categoryLabel: 'Catégorie',
    categoryHint: 'Catégorie facultative affichée dans le Store.',
    coverLabel: "Couverture",
    galleryLabel: "Galerie",
    addImages: "Ajouter des images",
    addImagesHint: "PNG, JPEG, WebP, SVG ou GIF",
    galleryImageTitle: ({ index }) => `Image ${index}`,
    makeCover: "Utiliser en couverture",
    moveImageEarlier: "Avancer",
    imagePickFailed: "Certaines images n’ont pas pu être ouvertes.",
    imageCaptureFailed: "Impossible de créer des images du travail. Vous pouvez en ajouter manuellement.",
    imageCaptureUnavailable: "Cet appareil ne peut pas capturer les images du travail. Vous pouvez en ajouter manuellement.",
    licenceLabel: 'Licence',
    licenceHint:
      'Ce que les gens peuvent faire de leur copie. Vous pourrez la modifier plus tard dans Mes fiches.',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'Chacun peut l’utiliser et l’adapter, en vous citant.',
      },
      cc0: {
        title: 'CC0',
        description: 'Aucun droit réservé. Chacun peut s’en servir pour tout.',
      },
      mit: {
        title: 'MIT',
        description:
          'Permissive. Le choix habituel pour le code, les tokens et les workflows.',
      },
      custom: {
        title: 'Conditions personnalisées',
        description: 'Indiquez la licence que vous voulez utiliser.',
      },
    },
    customLicenceLabel: 'Nom de la licence',
    bylineLabel: 'Signature publique',
    bylineHint:
      'La façon dont votre nom apparaît sur la fiche. Avec un profil public publié, utilisez le nom qu’il affiche.',
    previewTitle: 'Aperçu',
    previewHint: 'Tel qu’il apparaît dans le Store',
    contentTitle: 'Ce qui est publié',
    alsoPublished: ({ titles }) => `Tu publies aussi : ${titles}`,
    contentHint: 'La copie exacte que les gens ouvriront.',
    visibility: 'Visibilité',
    visibilityValue: 'Public · non chiffré',
    byline: 'Signature',
    licence: 'Licence',
    listedOn: 'Listé sur',
    listedOnValue: 'Le Store de ce Home',
    link: 'Lien',
    version: 'Version',
    removedTitle: 'Retiré d’abord',
    removedHint: 'Ne quitte jamais votre Home',
    removedNothing: 'Rien à retirer. Tout est fait pour être public.',
    bylineMissing: 'Ajoutez une signature publique pour publier.',
    publicNotice: 'Cette copie est publique et non chiffrée',
    publicNoticeAs: ({ name }) => `Cette copie est publique et non chiffrée, publiée sous “${name}”`,
    listingLabel: 'Fiche',
    newVersion: 'Publier une nouvelle version',
    newVersionNotice: ({ name }) => `Ceci devient une nouvelle version de “${name}”. Elle est publique et non chiffrée.`,
    restrictedVersionNotice: 'Cette nouvelle version n’est pas chiffrée. Elle reste restreinte pendant l’examen et peut devenir publique si la fiche est rétablie.',
    primary: 'Publier',
    primaryTo: ({ name }) => `Publier dans ${name}`,
    newListing: 'Nouveau',
    liveTitle: ({ name }) => `« ${name} » est en ligne`,
    liveSubtitle:
      'Tout le monde peut le trouver, l’utiliser et le remixer. Modifiez ses détails à tout moment dans Mes fiches ; changer le contenu publie une nouvelle version.',
    openListing: 'Ouvrir la fiche',
    openMyListings: 'Modifier dans Mes fiches',
    sourceLinkFailed: 'La fiche est en ligne. L’élément source n’a pas pu y être associé.',
    signInToPublish: ({ name }) => `Connectez-vous à ${name} pour y publier.`,
    errors: {
      slug_taken:
        'Une autre fiche utilise déjà le lien de ce titre. Changez le titre.',
      version_exists: 'Cette version est déjà publiée.',
      byline_changed:
        'Votre profil public affiche un autre nom. Utilisez ce nom comme signature.',
      invalid_payload: 'Le Store n’a pas pu accepter ce contenu.',
      unknown_gallery_key: "Une image ne fait plus partie de cette fiche.",
      gallery_changed:
        'Les images ont été modifiées ailleurs. Vos modifications sont toujours là. Enregistrez à nouveau pour les appliquer.',
      listing_unavailable: 'Cette fiche ne peut pas être modifiée pour le moment.',
      not_found: 'La publication dans le Store est désactivée sur ce Home.',
      too_large: 'C’est trop volumineux pour être publié.',
      home_not_linked:
        'Ce Home n’est pas lié au compte avec lequel tu publies. Lie-le dans Réglages, sous Compte, puis réessaie.',
      failed: 'La publication ne s’est pas terminée. Réessayez.',
      quota_exceeded: ({ used, limit }) =>
        `La publication demande plus d’espace qu’il ne vous en reste (${used} utilisés sur ${limit}).`,
    },
  },
  mine: {
    title: 'Mes fiches',
    subtitle: 'Ce que vous publiez, où c’est listé et ce que les gens en font.',
    empty: 'Rien de publié pour l’instant',
    emptyHint:
      'Ouvrez quelque chose que vous avez créé, comme un design, un prompt ou un workflow, choisissez Partager, puis Publier dans le Store.',
    loadFailed: 'Impossible de charger vos fiches.',
    status: { live: 'En ligne', restricted: 'Restreinte', withdrawn: 'Retirée' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: 'Fiche', status: 'État', reports: 'Signalements', updated: 'Mise à jour' },
    publishListing: 'Publier une fiche',
    reports: ({ count }) => (count === 1 ? '1 signalement' : `${count} signalements`),
    restrictedTitle: ({ name }) => `${name} est restreint`,
    restrictedBody: ({ reason }) =>
      `${reason}\nLes abonnés gardent leurs copies. Vous pouvez demander à un opérateur de réexaminer la fiche.`,
    appeal: 'Envoyer un recours ou une contre-notification',
    appealTitle: 'Contester cette restriction',
    appealHint:
      'Expliquez à l’opérateur pourquoi la fiche devrait être rétablie. Pour un avis de droit d’auteur, c’est votre contre-notification.',
    appealLabel: 'Votre déclaration',
    appealSend: 'Envoyer',
    appealSent: 'Envoyé. Un opérateur va réexaminer la fiche.',
    detailsTitle: 'Détails',
    detailsHint: 'Enregistrer les détails ne publie pas de nouvelle version.',
    save: 'Enregistrer les détails',
    saved: 'Détails enregistrés',
    kindLabel: 'Type',
    kindLocked:
      'Défini à la première publication. Pour publier un autre type, créez une nouvelle fiche.',
    versionsTitle: 'Versions',
    publishFromRepository: "Ouvre le design dans son dépôt et publie-le depuis Partager.",
    versionsHint:
      'Publier un contenu modifié par rapport à l’original ajoute une version ici.',
    current: 'Actuelle',
    withdraw: 'Retirer la fiche…',
    withdrawTitle: ({ name }) => `Retirer « ${name} » ?`,
    withdrawBody:
      'Elle quitte le Store. Les personnes qui l’utilisent déjà gardent leurs copies.',
    withdrawn: 'Retirée du Store',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: 'Modèle de design', workflow: 'Workflow' },
  },
  report: {
    entry: 'Signaler',
    title: ({ name }) => `Signaler « ${name} » ?`,
    subtitle: 'Envoyé aux modérateurs du Store. Le créateur ne sait pas qui l’a signalé.',
    kinds: {
      abuse: { title: 'Spam ou abus', description: 'Trompeur, publié pour promouvoir autre chose ou harcelant.' },
      malware: { title: 'Dangereux', description: 'Logiciel malveillant, étapes qui volent des secrets ou tout usage risqué.' },
      impersonation: { title: 'Usurpation d’identité', description: 'Se fait passer pour une autre personne, Team ou projet.' },
      copyright_dmca: { title: 'Droit d’auteur', description: 'Copie votre œuvre sans autorisation.' },
    },
    detailsLabel: 'Le problème',
    detailsHint: 'Les modérateurs le lisent. Pour le droit d’auteur, indiquez votre nom légal complet et un lien vers l’œuvre originale.',
    copyrightConsent: 'Je crois de bonne foi que cet usage n’est pas autorisé et que ces informations sont exactes.',
    send: 'Envoyer le signalement',
    sent: 'Signalement envoyé aux modérateurs du Store',
    failed: 'Le signalement n’a pas pu être envoyé. Réessayez.',
  },
  listing: {
    restrictedTitle: 'Restreint par les modérateurs du Store',
    restrictedFallback: 'Cette fiche est en cours d’examen.',
    likes: ({ count, shown }) => (count === 1 ? `${shown} j’aime` : `${shown} j’aime`),
    verified: 'Vérifié',
    uses: ({ count, shown }) => (count === 1 ? `${shown} utilisation` : `${shown} utilisations`),
    followers: ({ count, shown }) => (count === 1 ? `${shown} abonné` : `${shown} abonnés`),
    previewUnavailable: 'Aucun aperçu visuel ici.',
    exactContent: 'Ce qui devient public',
    publicContent: 'Ce qui est public',
    useCopies: 'Enregistre votre propre copie. La fiche ne change pas.',
    updatesCopy: ({ version }) => `Met à jour votre copie depuis la version ${version}. La fiche ne change pas.`,
    addSeparateCopy: 'Ajouter comme copie séparée',
    copiesTitle: 'Copié depuis le Store',
    useAddsPack: 'Ajoute le pack à votre sélecteur d’emojis et d’autocollants.',
    useWorkflowCaution: 'Enregistre votre propre copie. Elle s’exécute avec vos propres connexions et Machines : lisez d’abord chaque étape.',
    useWorkflowFillIn: 'Ce que seul l’auteur possède, comme son propre Agent, n’est pas inclus. Complétez-le dans l’éditeur, puis enregistrez votre copie.',
    workflowNeedsMoreThanCopy: 'Ce Workflow en contient d’autres, et l’un d’eux a besoin de quelque chose que seul l’auteur possède, comme son propre Agent. Impossible de l’ajouter.',
    like: 'J’aime',
  },
};

const it: StoreCommunityTranslation = {
  publish: {
    entry: 'Pubblica nello Store',
    connectCloud: 'Collega Happier Cloud per pubblicare',
    title: 'Pubblica nello Store',
    subtitle: ({ name }) =>
      `Una copia pubblica che chiunque può trovare, usare e remixare. «${name}» resta privato.`,
    titleLabel: 'Titolo',
    summaryLabel: 'Riepilogo',
    summaryHint: 'Una o due frasi. Compare nello Store e nella ricerca.',
    descriptionLabel: 'Descrizione',
    descriptionHint:
      'La pagina della scheda. Formattala mentre scrivi, oppure passa a Markdown grezzo.',
    tagsLabel: 'Tag',
    tagsHint: 'Separa i tag con virgole.',
    destinationLabel: 'Destinazione',
    destinationHint: 'Dove viene pubblicata questa scheda pubblica.',
    destinationAccountService: 'Happier Community',
    destinationFile: 'File di catalogo',
    destinationFileHint: 'Salva un file per un catalogo che ospiti tu. Immagini, tag e descrizione lunga non sono inclusi.',
    saveFile: 'Salva file',
    file: {
      summaryHint: 'Una o due frasi.',
      categoryHint: 'Categoria facoltativa.',
      licenceHint: 'Cosa possono fare le persone con la loro copia.',
      bylineHint: 'Come appare il tuo nome nel catalogo.',
      previewHint: 'Come appare nel catalogo',
      contentTitle: 'Cosa contiene il file',
      removedNothing: 'Niente da rimuovere.',
    },
    categoryLabel: 'Categoria',
    categoryHint: 'Categoria facoltativa mostrata nello Store.',
    coverLabel: "Copertina",
    galleryLabel: "Galleria",
    addImages: "Aggiungi immagini",
    addImagesHint: "PNG, JPEG, WebP, SVG o GIF",
    galleryImageTitle: ({ index }) => `Immagine ${index}`,
    makeCover: "Usa come copertina",
    moveImageEarlier: "Sposta prima",
    imagePickFailed: "Impossibile aprire alcune immagini.",
    imageCaptureFailed: "Impossibile creare immagini dal lavoro. Puoi aggiungerle manualmente.",
    imageCaptureUnavailable: "Questo dispositivo non può acquisire immagini del lavoro. Puoi aggiungerle manualmente.",
    licenceLabel: 'Licenza',
    licenceHint:
      'Cosa possono fare le persone con la loro copia. Puoi cambiarla più tardi in Le mie schede.',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'Chiunque può usarlo e adattarlo, citandoti.',
      },
      cc0: {
        title: 'CC0',
        description: 'Nessun diritto riservato. Chiunque può usarlo per qualsiasi cosa.',
      },
      mit: {
        title: 'MIT',
        description:
          'Permissiva. La scelta abituale per codice, token e workflow.',
      },
      custom: {
        title: 'Condizioni personalizzate',
        description: 'Indica la licenza che vuoi usare.',
      },
    },
    customLicenceLabel: 'Nome della licenza',
    bylineLabel: 'Firma pubblica',
    bylineHint:
      'Come appare il tuo nome sulla scheda. Con un profilo pubblico pubblicato, usa il nome che mostra.',
    previewTitle: 'Anteprima',
    previewHint: 'Come appare nello Store',
    contentTitle: 'Cosa viene pubblicato',
    alsoPublished: ({ titles }) => `Anche questi contenuti saranno pubblicati: ${titles}`,
    contentHint: 'La copia esatta che le persone apriranno.',
    visibility: 'Visibilità',
    visibilityValue: 'Pubblico · non cifrato',
    byline: 'Firma',
    licence: 'Licenza',
    listedOn: 'Elencato su',
    listedOnValue: 'Lo Store di questo Home',
    link: 'Link',
    version: 'Versione',
    removedTitle: 'Rimosso prima',
    removedHint: 'Non lascia mai il tuo Home',
    removedNothing: 'Niente da rimuovere. Tutto è pensato per essere pubblico.',
    bylineMissing: 'Aggiungi una firma pubblica per pubblicare.',
    publicNotice: 'Questa copia è pubblica e non cifrata',
    publicNoticeAs: ({ name }) => `Questa copia è pubblica e non cifrata, pubblicata come “${name}”`,
    listingLabel: 'Scheda',
    newVersion: 'Pubblica nuova versione',
    newVersionNotice: ({ name }) => `Questa diventa una nuova versione di “${name}”. È pubblica e non cifrata.`,
    restrictedVersionNotice: 'Questa nuova versione non è cifrata. Rimane soggetta a restrizioni durante la verifica e può diventare pubblica se la scheda viene ripristinata.',
    primary: 'Pubblica',
    primaryTo: ({ name }) => `Pubblica in ${name}`,
    newListing: 'Nuovo',
    liveTitle: ({ name }) => `«${name}» è online`,
    liveSubtitle:
      'Chiunque può trovarlo, usarlo e remixarlo. Cambia i dettagli quando vuoi in Le mie schede; modificare il contenuto pubblica una nuova versione.',
    openListing: 'Apri la scheda',
    openMyListings: 'Modifica in Le mie schede',
    sourceLinkFailed: 'La scheda è pubblicata. Impossibile collegare l’elemento di origine.',
    signInToPublish: ({ name }) => `Accedi a ${name} per pubblicare lì.`,
    errors: {
      slug_taken:
        'Un’altra scheda usa già il link di questo titolo. Cambia il titolo.',
      version_exists: 'Questa versione è già pubblicata.',
      byline_changed:
        'Il tuo profilo pubblico mostra un altro nome. Usa quel nome come firma.',
      invalid_payload: 'Lo Store non ha potuto accettare questo contenuto.',
      unknown_gallery_key: "Un’immagine non appartiene più a questa scheda.",
      gallery_changed:
        'Le immagini sono state modificate altrove. Le tue modifiche sono ancora qui. Salva di nuovo per applicarle.',
      listing_unavailable: 'Questa scheda non può essere modificata in questo momento.',
      not_found: 'La pubblicazione nello Store è disattivata su questo Home.',
      too_large: 'È troppo grande per essere pubblicato.',
      home_not_linked:
        'Questo Home non è collegato all’account con cui pubblichi. Collegalo in Impostazioni, alla voce Account utente, poi riprova.',
      failed: 'La pubblicazione non è stata completata. Riprova.',
      quota_exceeded: ({ used, limit }) =>
        `Pubblicare richiede più spazio di quello che ti resta (${used} usati su ${limit}).`,
    },
  },
  mine: {
    title: 'Le mie schede',
    subtitle: 'Cosa pubblichi, dove è elencato e cosa ne fanno le persone.',
    empty: 'Ancora nulla di pubblicato',
    emptyHint:
      'Apri qualcosa che hai creato, come un design, un prompt o un workflow, scegli Condividi, poi Pubblica nello Store.',
    loadFailed: 'Non è stato possibile caricare le tue schede.',
    status: { live: 'Online', restricted: 'Limitata', withdrawn: 'Ritirata' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: 'Scheda', status: 'Stato', reports: 'Segnalazioni', updated: 'Aggiornata' },
    publishListing: 'Pubblica una scheda',
    reports: ({ count }) => (count === 1 ? '1 segnalazione' : `${count} segnalazioni`),
    restrictedTitle: ({ name }) => `${name} è limitato`,
    restrictedBody: ({ reason }) =>
      `${reason}\nChi lo segue conserva le proprie copie. Puoi chiedere a un operatore di riesaminarlo.`,
    appeal: 'Invia ricorso o contronotifica',
    appealTitle: 'Contesta questa limitazione',
    appealHint:
      'Spiega all’operatore perché la scheda dovrebbe essere ripristinata. Per un avviso di copyright, questa è la tua contronotifica.',
    appealLabel: 'La tua dichiarazione',
    appealSend: 'Invia',
    appealSent: 'Inviato. Un operatore riesaminerà la scheda.',
    detailsTitle: 'Dettagli',
    detailsHint: 'Salvare i dettagli non pubblica una nuova versione.',
    save: 'Salva i dettagli',
    saved: 'Dettagli salvati',
    kindLabel: 'Tipo',
    kindLocked:
      'Fissato alla prima pubblicazione. Per pubblicare un altro tipo, crea una nuova scheda.',
    versionsTitle: 'Versioni',
    publishFromRepository: "Apri il design nel suo repository e pubblicalo da Condividi.",
    versionsHint:
      'Pubblicare contenuto diverso dall’originale aggiunge qui una versione.',
    current: 'Attuale',
    withdraw: 'Ritira la scheda…',
    withdrawTitle: ({ name }) => `Ritirare «${name}»?`,
    withdrawBody:
      'Esce dallo Store. Chi lo usa già conserva la propria copia.',
    withdrawn: 'Ritirato dallo Store',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: 'Modello di design', workflow: 'Flusso di lavoro' },
  },
  report: {
    entry: 'Segnala',
    title: ({ name }) => `Segnalare «${name}»?`,
    subtitle: 'Va ai moderatori dello Store. Chi l’ha creato non sa chi l’ha segnalato.',
    kinds: {
      abuse: { title: 'Spam o abuso', description: 'Ingannevole, pubblicato per promuovere altro o molesto.' },
      malware: { title: 'Dannoso o pericoloso', description: 'Malware, passaggi che rubano segreti o qualcosa di pericoloso.' },
      impersonation: { title: 'Furto d’identità', description: 'Si spaccia per un’altra persona, Team o progetto.' },
      copyright_dmca: { title: 'Copyright', description: 'Copia il tuo lavoro senza permesso.' },
    },
    detailsLabel: 'Qual è il problema',
    detailsHint: 'I moderatori lo leggono. Per il copyright, indica il tuo nome legale completo e un link all’opera originale.',
    copyrightConsent: 'Ritengo in buona fede che questo uso non sia autorizzato e che i dati siano corretti.',
    send: 'Invia segnalazione',
    sent: 'Segnalazione inviata ai moderatori dello Store',
    failed: 'Impossibile inviare la segnalazione. Riprova.',
  },
  listing: {
    restrictedTitle: 'Limitato dai moderatori dello Store',
    restrictedFallback: 'Questa scheda è in revisione.',
    likes: ({ count, shown }) => (count === 1 ? `${shown} mi piace` : `${shown} mi piace`),
    verified: 'Verificato',
    uses: ({ count, shown }) => (count === 1 ? `${shown} uso` : `${shown} usi`),
    followers: ({ count,shown }) => `${shown} follower`,
    previewUnavailable: 'Qui non è disponibile un’anteprima visiva.',
    exactContent: 'Cosa diventa pubblico',
    publicContent: 'Cosa è pubblico',
    useCopies: 'Salva una tua copia. La pagina pubblicata non cambia.',
    updatesCopy: ({ version }) => `Aggiorna la tua copia dalla versione ${version}. La pagina pubblicata non cambia.`,
    addSeparateCopy: 'Aggiungi come copia separata',
    copiesTitle: 'Copiati dallo Store',
    useAddsPack: 'Aggiunge il pacchetto al tuo selettore di emoji e adesivi.',
    useWorkflowCaution: 'Salva una tua copia. Viene eseguita con le tue connessioni e Machines, quindi leggi prima ogni passaggio.',
    useWorkflowFillIn: 'Ciò che ha solo l’autore, come il suo Agent, non è incluso. Completalo nell’editor, poi salva la tua copia.',
    workflowNeedsMoreThanCopy: 'Questo Workflow ne include altri, e uno richiede qualcosa che ha solo l’autore, come il suo Agent. Non si può aggiungere.',
    like: 'Mi piace',
  },
};

const ja: StoreCommunityTranslation = {
  publish: {
    entry: 'Store に公開',
    connectCloud: 'Happier Cloud を接続して公開',
    title: 'Store に公開',
    subtitle: ({ name }) =>
      `誰でも見つけて、使って、リミックスできる公開コピーです。「${name}」は非公開のままです。`,
    titleLabel: 'タイトル',
    summaryLabel: '概要',
    summaryHint: '1〜2 文で。Store と検索に表示されます。',
    descriptionLabel: '説明',
    descriptionHint:
      '掲載ページの内容です。書きながら書式を整えるか、Raw Markdown に切り替えてください。',
    tagsLabel: 'タグ',
    tagsHint: 'タグはカンマで区切ります。',
    destinationLabel: '公開先',
    destinationHint: 'この公開リスティングの公開先。',
    destinationAccountService: 'Happier Community',
    destinationFile: 'カタログファイル',
    destinationFileHint: '自分でホストするカタログ用のファイルを保存します。画像、タグ、詳しい説明は含まれません。',
    saveFile: 'ファイルを保存',
    file: {
      summaryHint: '1〜2 文で。',
      categoryHint: '任意のカテゴリ。',
      licenceHint: 'コピーを受け取った人にできることです。',
      bylineHint: 'カタログに表示されるあなたの名前です。',
      previewHint: 'カタログでの見え方',
      contentTitle: 'ファイルの内容',
      removedNothing: '取り除くものはありません。',
    },
    categoryLabel: 'カテゴリ',
    categoryHint: 'Store に表示される任意のカテゴリ。',
    coverLabel: "カバー",
    galleryLabel: "ギャラリー",
    addImages: "画像を追加",
    addImagesHint: "PNG、JPEG、WebP、SVG、GIF",
    galleryImageTitle: ({ index }) => `画像${index}`,
    makeCover: "カバーに設定",
    moveImageEarlier: "前へ移動",
    imagePickFailed: "一部の画像を開けませんでした。",
    imageCaptureFailed: "作品から画像を作成できませんでした。画像を手動で追加できます。",
    imageCaptureUnavailable: "このデバイスでは作品の画像をキャプチャできません。画像を手動で追加できます。",
    licenceLabel: 'ライセンス',
    licenceHint:
      'コピーを受け取った人にできることです。あとから「自分の掲載」で変更できます。',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'あなたのクレジットを表示すれば、誰でも使って改変できます。',
      },
      cc0: {
        title: 'CC0',
        description: '権利を主張しません。誰でも自由に使えます。',
      },
      mit: {
        title: 'MIT',
        description:
          '制約の少ないライセンス。コード、トークン、ワークフローでよく選ばれます。',
      },
      custom: {
        title: '独自の条件',
        description: '使いたいライセンスの名前を入力します。',
      },
    },
    customLicenceLabel: 'ライセンス名',
    bylineLabel: '公開する表記名',
    bylineHint:
      '掲載に表示されるあなたの名前です。公開プロフィールを公開している場合は、そこに表示される名前を使ってください。',
    previewTitle: 'プレビュー',
    previewHint: 'Store での見え方',
    contentTitle: '公開される内容',
    alsoPublished: ({ titles }) => `一緒に公開されるもの：${titles}`,
    contentHint: 'ほかの人が開くそのままのコピーです。',
    visibility: '公開範囲',
    visibilityValue: '公開 · 暗号化なし',
    byline: '表記名',
    licence: 'ライセンス',
    listedOn: '掲載先',
    listedOnValue: 'この Home の Store',
    link: 'リンク',
    version: 'バージョン',
    removedTitle: '先に削除されるもの',
    removedHint: 'Home の外には出ません',
    removedNothing: '削除するものはありません。すべて公開される前提です。',
    bylineMissing: '公開するには、公開する表記名を入力してください。',
    publicNotice: 'このコピーは公開され、暗号化されません',
    publicNoticeAs: ({ name }) => `このコピーは公開され、暗号化されません（公開名「${name}」）`,
    listingLabel: '掲載',
    newVersion: '新しいバージョンを公開',
    newVersionNotice: ({ name }) => `「${name}」の新しいバージョンになります。公開され、暗号化されません。`,
    restrictedVersionNotice: 'この新しいバージョンは暗号化されません。審査中は公開が制限され、掲載が復元されると公開されることがあります。',
    primary: '公開',
    primaryTo: ({ name }) => `${name}に公開`,
    newListing: '新着',
    liveTitle: ({ name }) => `「${name}」を公開しました`,
    liveSubtitle:
      '誰でも見つけて、使って、リミックスできます。詳細は「自分の掲載」からいつでも変更できます。内容を変更すると新しいバージョンが公開されます。',
    openListing: '掲載を開く',
    openMyListings: '「自分の掲載」で編集',
    sourceLinkFailed: '掲載は公開済みです。元の項目に掲載先を記録できませんでした。',
    signInToPublish: ({ name }) => `${name} にサインインすると、そこに公開できます。`,
    errors: {
      slug_taken:
        'このタイトルのリンクはすでに別の掲載で使われています。タイトルを変えてください。',
      version_exists: 'このバージョンはすでに公開されています。',
      byline_changed:
        '公開プロフィールに別の名前が表示されています。その名前を表記名にしてください。',
      invalid_payload: 'Store がこの内容を受け付けられませんでした。',
      unknown_gallery_key: "この掲載に含まれなくなった画像があります。",
      gallery_changed:
        '画像が別の場所で変更されました。あなたの変更は残っています。もう一度保存すると反映されます。',
      listing_unavailable: 'この掲載は現在変更できません。',
      not_found: 'この Home では Store への公開がオフになっています。',
      too_large: 'サイズが大きすぎて公開できません。',
      home_not_linked:
        'このHomeは、公開に使うアカウントとリンクされていません。「設定」の「アカウント」でリンクしてから、もう一度お試しください。',
      failed: '公開が完了しませんでした。もう一度お試しください。',
      quota_exceeded: ({ used, limit }) =>
        `公開には残りの容量より多くのストレージが必要です（${limit} 中 ${used} 使用中）。`,
    },
  },
  mine: {
    title: '自分の掲載',
    subtitle: '公開したもの、掲載先、そして他の人の使われ方。',
    empty: 'まだ何も公開していません',
    emptyHint:
      'デザイン、プロンプト、ワークフローなど自分で作ったものを開き、「共有」から「Store に公開」を選びます。',
    loadFailed: '掲載を読み込めませんでした。',
    status: { live: '公開中', restricted: '制限中', withdrawn: '取り下げ済み' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: '掲載', status: '状態', reports: '報告', updated: '更新日' },
    publishListing: '掲載を公開',
    reports: ({ count }) => `報告 ${count} 件`,
    restrictedTitle: ({ name }) => `${name} は制限されています`,
    restrictedBody: ({ reason }) =>
      `${reason}\nフォロワーはコピーをそのまま使えます。運営者に再確認を依頼できます。`,
    appeal: '異議申し立てまたは反対通知を送る',
    appealTitle: 'この制限に異議を申し立てる',
    appealHint:
      '掲載を復元すべき理由を運営者に伝えてください。著作権に関する通知の場合、これがあなたの反対通知になります。',
    appealLabel: 'あなたの主張',
    appealSend: '送信',
    appealSent: '送信しました。運営者が再確認します。',
    detailsTitle: '詳細',
    detailsHint: '詳細を保存しても新しいバージョンは公開されません。',
    save: '詳細を保存',
    saved: '詳細を保存しました',
    kindLabel: '種類',
    kindLocked:
      '最初に公開したときに決まります。別の種類を公開するには、新しい掲載を作成してください。',
    versionsTitle: 'バージョン',
    publishFromRepository: "リポジトリでデザインを開き、「共有」から公開してください。",
    versionsHint:
      '元の内容から変更して公開すると、ここにバージョンが追加されます。',
    current: '現在',
    withdraw: '掲載を取り下げる…',
    withdrawTitle: ({ name }) => `「${name}」を取り下げますか？`,
    withdrawBody:
      'Store から外れます。すでに使っている人はコピーをそのまま使えます。',
    withdrawn: 'Store から取り下げました',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: 'デザインテンプレート', workflow: 'ワークフロー' },
  },
  report: {
    entry: '報告',
    title: ({ name }) => `「${name}」を報告しますか？`,
    subtitle: 'Store のモデレーターに届きます。作成者に報告者は伝わりません。',
    kinds: {
      abuse: { title: 'スパム・迷惑行為', description: '誤解を招く内容、別のものの宣伝、嫌がらせ。' },
      malware: { title: '有害・危険', description: 'マルウェア、秘密情報を盗む手順、安全でないもの。' },
      impersonation: { title: 'なりすまし', description: '別の人、Team、プロジェクトを装っています。' },
      copyright_dmca: { title: '著作権', description: 'あなたの作品を許可なくコピーしています。' },
    },
    detailsLabel: '問題の内容',
    detailsHint: 'モデレーターが読みます。著作権の場合は、正式な氏名と元の作品へのリンクを書いてください。',
    copyrightConsent: 'この利用が許可されていないと誠実に信じており、記載内容は正確です。',
    send: '報告を送信',
    sent: 'Store のモデレーターに報告を送りました',
    failed: '報告を送信できませんでした。もう一度お試しください。',
  },
  listing: {
    restrictedTitle: 'Store のモデレーターにより制限中',
    restrictedFallback: 'この掲載は審査中です。',
    likes: ({ shown }) => `${shown}件のいいね`,
    verified: '認証済み',
    uses: ({ shown }) => `${shown}回利用`,
    followers: ({ shown }) => `${shown}人のフォロワー`,
    previewUnavailable: 'ここではビジュアルプレビューを表示できません。',
    exactContent: '公開される内容',
    publicContent: '公開中の内容',
    useCopies: '自分用のコピーを保存します。掲載内容は変わりません。',
    updatesCopy: ({ version }) => `自分のコピーをバージョン ${version} から更新します。掲載内容は変わりません。`,
    addSeparateCopy: '別のコピーとして追加',
    copiesTitle: 'ストアからコピー',
    useAddsPack: '絵文字とステッカーのピッカーにパックを追加します。',
    useWorkflowCaution: '自分用のコピーを保存します。自分の接続と Machine で実行されるため、各ステップを先に確認してください。',
    useWorkflowFillIn: '作者だけが持つもの（独自の Agent など）は含まれていません。エディターで自分のものを設定してからコピーを保存してください。',
    workflowNeedsMoreThanCopy: 'この Workflow には別の Workflow が含まれ、そのいずれかに作者だけが持つもの（独自の Agent など）が必要です。追加できません。',
    like: 'いいね',
  },
};

const pl: StoreCommunityTranslation = {
  publish: {
    entry: 'Opublikuj w Store',
    connectCloud: 'Połącz Happier Cloud, aby publikować',
    title: 'Opublikuj w Store',
    subtitle: ({ name }) =>
      `Publiczna kopia, którą każdy może znaleźć, używać i remiksować. „${name}” pozostaje prywatne.`,
    titleLabel: 'Tytuł',
    summaryLabel: 'Podsumowanie',
    summaryHint: 'Jedno lub dwa zdania. Widoczne w Store i w wyszukiwaniu.',
    descriptionLabel: 'Opis',
    descriptionHint:
      'Strona wpisu. Formatuj tekst w trakcie pisania albo przełącz na surowy Markdown.',
    tagsLabel: 'Tagi',
    tagsHint: 'Oddzielaj tagi przecinkami.',
    destinationLabel: 'Miejsce docelowe',
    destinationHint: 'Gdzie publikowany jest ten publiczny wpis.',
    destinationAccountService: 'Happier Community',
    destinationFile: 'Plik katalogu',
    destinationFileHint: 'Zapisuje plik do katalogu, który hostujesz samodzielnie. Nie zawiera obrazów, tagów ani długiego opisu.',
    saveFile: 'Zapisz plik',
    file: {
      summaryHint: 'Jedno lub dwa zdania.',
      categoryHint: 'Opcjonalna kategoria.',
      licenceHint: 'Co inni mogą zrobić ze swoją kopią.',
      bylineHint: 'Jak Twoje imię i nazwisko wyświetla się w katalogu.',
      previewHint: 'Tak wygląda w katalogu',
      contentTitle: 'Co zawiera plik',
      removedNothing: 'Nie ma nic do usunięcia.',
    },
    categoryLabel: 'Kategoria',
    categoryHint: 'Opcjonalna kategoria wyświetlana w Store.',
    coverLabel: "Okładka",
    galleryLabel: "Galeria",
    addImages: "Dodaj obrazy",
    addImagesHint: "PNG, JPEG, WebP, SVG lub GIF",
    galleryImageTitle: ({ index }) => `Obraz ${index}`,
    makeCover: "Ustaw jako okładkę",
    moveImageEarlier: "Przesuń wcześniej",
    imagePickFailed: "Nie udało się otworzyć niektórych obrazów.",
    imageCaptureFailed: "Nie udało się utworzyć obrazów z pracy. Możesz dodać je ręcznie.",
    imageCaptureUnavailable: "To urządzenie nie może przechwycić obrazów z pracy. Możesz dodać je ręcznie.",
    licenceLabel: 'Licencja',
    licenceHint:
      'Co inni mogą zrobić ze swoją kopią. Możesz ją zmienić później w Moich wpisach.',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'Każdy może tego używać i to adaptować, podając Ciebie jako autora.',
      },
      cc0: {
        title: 'CC0',
        description: 'Bez zastrzeżonych praw. Każdy może używać tego do czegokolwiek.',
      },
      mit: {
        title: 'MIT',
        description:
          'Liberalna. Zwykły wybór dla kodu, tokenów i przepływów pracy.',
      },
      custom: {
        title: 'Własne warunki',
        description: 'Podaj nazwę licencji, której chcesz użyć.',
      },
    },
    customLicenceLabel: 'Nazwa licencji',
    bylineLabel: 'Publiczny podpis',
    bylineHint:
      'Jak Twoje imię i nazwisko wyświetla się we wpisie. Jeśli masz opublikowany profil publiczny, użyj nazwy, którą pokazuje.',
    previewTitle: 'Podgląd',
    previewHint: 'Tak wygląda w Store',
    contentTitle: 'Co zostanie opublikowane',
    alsoPublished: ({ titles }) => `Opublikujemy też: ${titles}`,
    contentHint: 'Dokładna kopia, którą otworzą inni.',
    visibility: 'Widoczność',
    visibilityValue: 'Publiczne · bez szyfrowania',
    byline: 'Podpis',
    licence: 'Licencja',
    listedOn: 'Wystawione w',
    listedOnValue: 'Store tego Home',
    link: 'Link',
    version: 'Wersja',
    removedTitle: 'Najpierw usunięte',
    removedHint: 'Nigdy nie opuszcza Twojego Home',
    removedNothing: 'Nie ma nic do usunięcia. Wszystko ma być publiczne.',
    bylineMissing: 'Dodaj publiczny podpis, aby opublikować.',
    publicNotice: 'Ta kopia jest publiczna i nieszyfrowana',
    publicNoticeAs: ({ name }) => `Ta kopia jest publiczna i nieszyfrowana, publikowana jako „${name}”`,
    listingLabel: 'Wpis',
    newVersion: 'Opublikuj nową wersję',
    newVersionNotice: ({ name }) => `To będzie nowa wersja „${name}”. Jest publiczna i nieszyfrowana.`,
    restrictedVersionNotice: 'Ta nowa wersja nie jest szyfrowana. Pozostaje objęta ograniczeniami podczas weryfikacji i może stać się publiczna po przywróceniu wpisu.',
    primary: 'Opublikuj',
    primaryTo: ({ name }) => `Opublikuj w ${name}`,
    newListing: 'Nowe',
    liveTitle: ({ name }) => `„${name}” jest już opublikowane`,
    liveSubtitle:
      'Każdy może to znaleźć, używać i remiksować. Zmieniaj szczegóły w dowolnej chwili w Moich wpisach; zmiana treści publikuje nową wersję.',
    openListing: 'Otwórz wpis',
    openMyListings: 'Edytuj w Moich wpisach',
    sourceLinkFailed: 'Wpis jest opublikowany. Nie udało się dodać do źródła odnośnika do wpisu.',
    signInToPublish: ({ name }) => `Zaloguj się do ${name}, aby tam publikować.`,
    errors: {
      slug_taken:
        'Inny wpis już używa linku z tego tytułu. Zmień tytuł.',
      version_exists: 'Ta wersja jest już opublikowana.',
      byline_changed:
        'Twój profil publiczny pokazuje inną nazwę. Użyj jej jako podpisu.',
      invalid_payload: 'Store nie mógł przyjąć tej treści.',
      unknown_gallery_key: "Jeden z obrazów nie należy już do tej oferty.",
      gallery_changed:
        'Obrazy zmieniono w innym miejscu. Twoje zmiany nadal tu są. Zapisz ponownie, aby je zastosować.',
      listing_unavailable: 'Ten wpis nie przyjmuje teraz zmian.',
      not_found: 'Publikowanie w Store jest wyłączone w tym Home.',
      too_large: 'To jest zbyt duże, by opublikować.',
      home_not_linked:
        'Ten Home nie jest połączony z kontem, z którego publikujesz. Połącz go w Ustawieniach, w sekcji Konto, i spróbuj ponownie.',
      failed: 'Publikowanie nie zakończyło się. Spróbuj ponownie.',
      quota_exceeded: ({ used, limit }) =>
        `Publikowanie wymaga więcej miejsca, niż Ci zostało (wykorzystano ${used} z ${limit}).`,
    },
  },
  mine: {
    title: 'Moje wpisy',
    subtitle: 'Co publikujesz, gdzie to jest wystawione i co ludzie z tym robią.',
    empty: 'Nic jeszcze nie opublikowano',
    emptyHint:
      'Otwórz własny projekt, prompt lub przepływ pracy, wybierz Udostępnij, a potem Opublikuj w Store.',
    loadFailed: 'Nie udało się wczytać Twoich wpisów.',
    status: { live: 'Aktywny', restricted: 'Ograniczony', withdrawn: 'Wycofany' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: 'Wpis', status: 'Stan', reports: 'Zgłoszenia', updated: 'Aktualizacja' },
    publishListing: 'Opublikuj wpis',
    reports: ({ count }) => {
      if (count === 1) return '1 zgłoszenie';
      const lastTwo = count % 100;
      const last = count % 10;
      return last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)
        ? `${count} zgłoszenia`
        : `${count} zgłoszeń`;
    },
    restrictedTitle: ({ name }) => `${name} jest ograniczony`,
    restrictedBody: ({ reason }) =>
      `${reason}\nObserwujący zachowują swoje kopie. Możesz poprosić operatora o ponowne sprawdzenie.`,
    appeal: 'Wyślij odwołanie lub sprzeciw',
    appealTitle: 'Odwołaj się od tego ograniczenia',
    appealHint:
      'Napisz operatorowi, dlaczego wpis powinien zostać przywrócony. W przypadku zgłoszenia praw autorskich to jest Twój sprzeciw.',
    appealLabel: 'Twoje oświadczenie',
    appealSend: 'Wyślij',
    appealSent: 'Wysłano. Operator sprawdzi to ponownie.',
    detailsTitle: 'Szczegóły',
    detailsHint: 'Zapisanie szczegółów nie publikuje nowej wersji.',
    save: 'Zapisz szczegóły',
    saved: 'Szczegóły zapisane',
    kindLabel: 'Rodzaj',
    kindLocked:
      'Ustalany przy pierwszej publikacji. Aby opublikować inny rodzaj, dodaj nowy wpis.',
    versionsTitle: 'Wersje',
    publishFromRepository: "Otwórz projekt w jego repozytorium i opublikuj go z menu Udostępnij.",
    versionsHint:
      'Opublikowanie zmienionej treści względem oryginału dodaje tutaj wersję.',
    current: 'Bieżąca',
    withdraw: 'Wycofaj wpis…',
    withdrawTitle: ({ name }) => `Wycofać „${name}”?`,
    withdrawBody:
      'Zniknie ze Store. Osoby, które już z niego korzystają, zachowają swoje kopie.',
    withdrawn: 'Wycofano ze Store',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: 'Szablon projektu', workflow: 'Przepływ pracy' },
  },
  report: {
    entry: 'Zgłoś',
    title: ({ name }) => `Zgłosić „${name}”?`,
    subtitle: 'Trafia do moderatorów Store. Twórca nie dowie się, kto zgłosił.',
    kinds: {
      abuse: { title: 'Spam lub nadużycie', description: 'Wprowadza w błąd, promuje coś innego lub nęka.' },
      malware: { title: 'Szkodliwe lub niebezpieczne', description: 'Złośliwe oprogramowanie, kroki kradnące sekrety lub coś niebezpiecznego.' },
      impersonation: { title: 'Podszywanie się', description: 'Udaje inną osobę, Team lub projekt.' },
      copyright_dmca: { title: 'Prawa autorskie', description: 'Kopiuje twoją pracę bez zgody.' },
    },
    detailsLabel: 'Na czym polega problem',
    detailsHint: 'Czytają to moderatorzy. W sprawie praw autorskich podaj pełne imię i nazwisko oraz link do oryginału.',
    copyrightConsent: 'W dobrej wierze uważam, że to użycie nie jest dozwolone, a dane są prawdziwe.',
    send: 'Wyślij zgłoszenie',
    sent: 'Zgłoszenie wysłane do moderatorów Store',
    failed: 'Nie udało się wysłać zgłoszenia. Spróbuj ponownie.',
  },
  listing: {
    restrictedTitle: 'Ograniczone przez moderatorów Store',
    restrictedFallback: 'Ta pozycja jest sprawdzana.',
    likes: ({ count, shown }) => {
      if (count === 1) return `${shown} polubienie`;
      const lastTwo = count % 100;
      const last = count % 10;
      return last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)
        ? `${shown} polubienia`
        : `${shown} polubień`;
    },
    verified: 'Zweryfikowany',
    uses: ({ count, shown }) => {
      if (count === 1) return `${shown} użycie`;
      const lastTwo = count % 100;
      const last = count % 10;
      return last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)
        ? `${shown} użycia`
        : `${shown} użyć`;
    },
    followers: ({ count, shown }) => {
      if (count === 1) return `${shown} obserwujący`;
      const lastTwo = count % 100;
      const last = count % 10;
      return last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)
        ? `${shown} obserwujących`
        : `${shown} obserwujących`;
    },
    previewUnavailable: 'Podgląd wizualny nie jest tu dostępny.',
    exactContent: 'Co stanie się publiczne',
    publicContent: 'Co jest publiczne',
    useCopies: 'Zapisuje twoją własną kopię. Opublikowany wpis się nie zmienia.',
    updatesCopy: ({ version }) => `Aktualizuje twoją kopię z wersji ${version}. Opublikowany wpis się nie zmienia.`,
    addSeparateCopy: 'Dodaj jako osobną kopię',
    copiesTitle: 'Skopiowane ze Sklepu',
    useAddsPack: 'Dodaje pakiet do twojego wyboru emoji i naklejek.',
    useWorkflowCaution: 'Zapisuje twoją własną kopię. Działa z twoimi połączeniami i Machines, więc najpierw przeczytaj każdy krok.',
    useWorkflowFillIn: 'Nie zawiera tego, co ma tylko autor, na przykład jego własnego Agenta. Uzupełnij to w edytorze, a potem zapisz kopię.',
    workflowNeedsMoreThanCopy: 'Ten Workflow zawiera inne, a jeden z nich wymaga czegoś, co ma tylko autor, na przykład jego własnego Agenta. Nie można go dodać.',
    like: 'Lubię to',
  },
};

const pt: StoreCommunityTranslation = {
  publish: {
    entry: 'Publicar na Store',
    connectCloud: 'Ligar o Happier Cloud para publicar',
    title: 'Publicar na Store',
    subtitle: ({ name }) =>
      `Uma cópia pública que qualquer pessoa pode encontrar, usar e remixar. “${name}” continua privado.`,
    titleLabel: 'Título',
    summaryLabel: 'Resumo',
    summaryHint: 'Uma ou duas frases. Aparece na Store e na pesquisa.',
    descriptionLabel: 'Descrição',
    descriptionHint:
      'A página da listagem. Formate enquanto escreve ou mude para Markdown bruto.',
    tagsLabel: 'Etiquetas',
    tagsHint: 'Separe as etiquetas com vírgulas.',
    destinationLabel: 'Destino',
    destinationHint: 'Onde este item público é publicado.',
    destinationAccountService: 'Happier Community',
    destinationFile: 'Arquivo de catálogo',
    destinationFileHint: 'Salva um arquivo para um catálogo que você mesmo hospeda. Imagens, tags e a descrição longa não são incluídas.',
    saveFile: 'Salvar arquivo',
    file: {
      summaryHint: 'Uma ou duas frases.',
      categoryHint: 'Categoria opcional.',
      licenceHint: 'O que as pessoas podem fazer com a cópia delas.',
      bylineHint: 'Como seu nome aparece no catálogo.',
      previewHint: 'Como aparece no catálogo',
      contentTitle: 'O que o arquivo contém',
      removedNothing: 'Nada a remover.',
    },
    categoryLabel: 'Categoria',
    categoryHint: 'Categoria opcional exibida na Store.',
    coverLabel: "Capa",
    galleryLabel: "Galeria",
    addImages: "Adicionar imagens",
    addImagesHint: "PNG, JPEG, WebP, SVG ou GIF",
    galleryImageTitle: ({ index }) => `Imagem ${index}`,
    makeCover: "Usar como capa",
    moveImageEarlier: "Mover para antes",
    imagePickFailed: "Não foi possível abrir algumas imagens.",
    imageCaptureFailed: "Não foi possível criar imagens do trabalho. Você pode adicioná-las manualmente.",
    imageCaptureUnavailable: "Este dispositivo não consegue capturar imagens do trabalho. Você pode adicioná-las manualmente.",
    licenceLabel: 'Licença',
    licenceHint:
      'O que as pessoas podem fazer com a cópia delas. Você pode mudar depois em Minhas listagens.',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'Qualquer pessoa pode usar e adaptar, dando crédito a você.',
      },
      cc0: {
        title: 'CC0',
        description: 'Sem direitos reservados. Qualquer pessoa pode usar para qualquer fim.',
      },
      mit: {
        title: 'MIT',
        description:
          'Permissiva. A escolha habitual para código, tokens e fluxos de trabalho.',
      },
      custom: {
        title: 'Termos próprios',
        description: 'Indique a licença que você quer usar.',
      },
    },
    customLicenceLabel: 'Nome da licença',
    bylineLabel: 'Assinatura pública',
    bylineHint:
      'Como seu nome aparece na listagem. Com um perfil público publicado, use o nome que ele mostra.',
    previewTitle: 'Pré-visualização',
    previewHint: 'Como aparece na Store',
    contentTitle: 'O que é publicado',
    alsoPublished: ({ titles }) => `Também vai ser publicado: ${titles}`,
    contentHint: 'A cópia exata que as pessoas vão abrir.',
    visibility: 'Visibilidade',
    visibilityValue: 'Pública · sem criptografia',
    byline: 'Assinatura',
    licence: 'Licença',
    listedOn: 'Listado em',
    listedOnValue: 'A Store deste Home',
    link: 'Link',
    version: 'Versão',
    removedTitle: 'Removido antes',
    removedHint: 'Nunca sai do seu Home',
    removedNothing: 'Nada para remover. Tudo foi feito para ser público.',
    bylineMissing: 'Adicione uma assinatura pública para publicar.',
    publicNotice: 'Esta cópia é pública e não é criptografada',
    publicNoticeAs: ({ name }) => `Esta cópia é pública e não é criptografada, publicada como “${name}”`,
    listingLabel: 'Listagem',
    newVersion: 'Publicar nova versão',
    newVersionNotice: ({ name }) => `Isto se torna uma nova versão de “${name}”. Ela é pública e não é criptografada.`,
    restrictedVersionNotice: 'Esta nova versão não é criptografada. Ela permanece restrita durante a análise e pode se tornar pública se a listagem for restaurada.',
    primary: 'Publicar',
    primaryTo: ({ name }) => `Publicar em ${name}`,
    newListing: 'Novo',
    liveTitle: ({ name }) => `“${name}” está no ar`,
    liveSubtitle:
      'Qualquer pessoa pode encontrar, usar e remixar. Altere os detalhes quando quiser em Minhas listagens; mudar o conteúdo publica uma nova versão.',
    openListing: 'Abrir listagem',
    openMyListings: 'Editar em Minhas listagens',
    sourceLinkFailed: 'A listagem está publicada. Não foi possível vinculá-la ao item de origem.',
    signInToPublish: ({ name }) => `Entre em ${name} para publicar lá.`,
    errors: {
      slug_taken:
        'Outra listagem já usa o link deste título. Mude o título.',
      version_exists: 'Esta versão já está publicada.',
      byline_changed:
        'Seu perfil público mostra outro nome. Use esse nome como assinatura.',
      invalid_payload: 'A Store não conseguiu aceitar este conteúdo.',
      unknown_gallery_key: "Uma imagem já não pertence a esta publicação.",
      gallery_changed:
        'As imagens foram alteradas em outro lugar. Suas alterações continuam aqui. Salve de novo para aplicá-las.',
      listing_unavailable: 'Esta listagem não aceita alterações agora.',
      not_found: 'A publicação na Store está desativada neste Home.',
      too_large: 'É grande demais para publicar.',
      home_not_linked:
        'Este Home não está vinculado à conta com que você publica. Vincule-o em Configurações, em Conta, e tente de novo.',
      failed: 'A publicação não foi concluída. Tente de novo.',
      quota_exceeded: ({ used, limit }) =>
        `Publicar precisa de mais espaço do que o que resta (${used} de ${limit} em uso).`,
    },
  },
  mine: {
    title: 'Minhas listagens',
    subtitle: 'O que você publica, onde está listado e o que as pessoas fazem com isso.',
    empty: 'Nada publicado ainda',
    emptyHint:
      'Abra algo que você criou, como um design, um prompt ou um fluxo de trabalho, escolha Compartilhar e depois Publicar na Store.',
    loadFailed: 'Não foi possível carregar suas listagens.',
    status: { live: 'No ar', restricted: 'Restrita', withdrawn: 'Retirada' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: 'Listagem', status: 'Status', reports: 'Denúncias', updated: 'Atualização' },
    publishListing: 'Publicar uma listagem',
    reports: ({ count }) => (count === 1 ? '1 denúncia' : `${count} denúncias`),
    restrictedTitle: ({ name }) => `${name} está restrito`,
    restrictedBody: ({ reason }) =>
      `${reason}\nQuem o segue mantém suas cópias. Você pode pedir a um operador que analise de novo.`,
    appeal: 'Enviar recurso ou contranotificação',
    appealTitle: 'Recorrer desta restrição',
    appealHint:
      'Conte ao operador por que a listagem deve ser restaurada. Em um aviso de direitos autorais, esta é a sua contranotificação.',
    appealLabel: 'Sua declaração',
    appealSend: 'Enviar',
    appealSent: 'Enviado. Um operador vai analisar de novo.',
    detailsTitle: 'Detalhes',
    detailsHint: 'Salvar os detalhes não publica uma nova versão.',
    save: 'Salvar detalhes',
    saved: 'Detalhes salvos',
    kindLabel: 'Tipo',
    kindLocked:
      'Definido na primeira publicação. Para publicar outro tipo, crie uma nova listagem.',
    versionsTitle: 'Versões',
    publishFromRepository: "Abra o design no repositório e publique-o em Compartilhar.",
    versionsHint:
      'Publicar um conteúdo diferente do original adiciona uma versão aqui.',
    current: 'Atual',
    withdraw: 'Retirar listagem…',
    withdrawTitle: ({ name }) => `Retirar “${name}”?`,
    withdrawBody:
      'Ela sai da Store. Quem já usa mantém a própria cópia.',
    withdrawn: 'Retirada da Store',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: 'Modelo de design', workflow: 'Fluxo de trabalho' },
  },
  report: {
    entry: 'Denunciar',
    title: ({ name }) => `Denunciar “${name}”?`,
    subtitle: 'Vai para os moderadores da Store. O criador não sabe quem denunciou.',
    kinds: {
      abuse: { title: 'Spam ou abuso', description: 'Enganoso, publicado para promover outra coisa ou assediador.' },
      malware: { title: 'Nocivo ou inseguro', description: 'Malware, passos que roubam segredos ou algo inseguro.' },
      impersonation: { title: 'Falsificação de identidade', description: 'Finge ser outra pessoa, Team ou projeto.' },
      copyright_dmca: { title: 'Direitos autorais', description: 'Copia o seu trabalho sem permissão.' },
    },
    detailsLabel: 'Qual é o problema',
    detailsHint: 'Os moderadores leem isto. Para direitos autorais, inclua o seu nome legal completo e um link para a obra original.',
    copyrightConsent: 'Acredito de boa-fé que este uso não está autorizado e que os dados estão corretos.',
    send: 'Enviar denúncia',
    sent: 'Denúncia enviada aos moderadores da Store',
    failed: 'Não foi possível enviar a denúncia. Tente novamente.',
  },
  listing: {
    restrictedTitle: 'Restrito pelos moderadores da Store',
    restrictedFallback: 'Esta listagem está em análise.',
    likes: ({ count, shown }) => (count === 1 ? `${shown} curtida` : `${shown} curtidas`),
    verified: 'Verificado',
    uses: ({ count, shown }) => (count === 1 ? `${shown} uso` : `${shown} usos`),
    followers: ({ count, shown }) => (count === 1 ? `${shown} seguidor` : `${shown} seguidores`),
    previewUnavailable: 'Não há pré-visualização visual aqui.',
    exactContent: 'O que se torna público',
    publicContent: 'O que é público',
    useCopies: 'Salva a sua própria cópia. A publicação não muda.',
    updatesCopy: ({ version }) => `Atualiza a sua cópia da versão ${version}. A publicação não muda.`,
    addSeparateCopy: 'Adicionar como cópia separada',
    copiesTitle: 'Copiados da Loja',
    useAddsPack: 'Adiciona o pacote ao seu seletor de emojis e figurinhas.',
    useWorkflowCaution: 'Salva sua própria cópia. Ela roda com suas próprias conexões e Machines, então leia cada etapa antes.',
    useWorkflowFillIn: 'O que só o autor tem, como o próprio Agent, não está incluído. Complete no editor e salve sua cópia.',
    workflowNeedsMoreThanCopy: 'Este Workflow traz outros, e um deles precisa de algo que só o autor tem, como o próprio Agent. Não pode ser adicionado.',
    like: 'Curtir',
  },
};

const ru: StoreCommunityTranslation = {
  publish: {
    entry: 'Опубликовать в Store',
    connectCloud: 'Подключите Happier Cloud, чтобы публиковать',
    title: 'Публикация в Store',
    subtitle: ({ name }) =>
      `Публичная копия, которую каждый может найти, использовать и ремиксовать. «${name}» остаётся приватным.`,
    titleLabel: 'Название',
    summaryLabel: 'Краткое описание',
    summaryHint: 'Одно-два предложения. Показывается в Store и в поиске.',
    descriptionLabel: 'Описание',
    descriptionHint:
      'Страница публикации. Оформляйте текст по ходу или переключитесь на исходный Markdown.',
    tagsLabel: 'Теги',
    tagsHint: 'Разделяйте теги запятыми.',
    destinationLabel: 'Место публикации',
    destinationHint: 'Куда публикуется эта открытая карточка.',
    destinationAccountService: 'Happier Community',
    destinationFile: 'Файл каталога',
    destinationFileHint: 'Сохраняет файл для каталога, который вы размещаете сами. Изображения, теги и подробное описание не включаются.',
    saveFile: 'Сохранить файл',
    file: {
      summaryHint: 'Одно-два предложения.',
      categoryHint: 'Необязательная категория.',
      licenceHint: 'Что люди могут делать со своей копией.',
      bylineHint: 'Как ваше имя отображается в каталоге.',
      previewHint: 'Как это выглядит в каталоге',
      contentTitle: 'Что содержит файл',
      removedNothing: 'Удалять нечего.',
    },
    categoryLabel: 'Категория',
    categoryHint: 'Необязательная категория в Store.',
    coverLabel: "Обложка",
    galleryLabel: "Галерея",
    addImages: "Добавить изображения",
    addImagesHint: "PNG, JPEG, WebP, SVG или GIF",
    galleryImageTitle: ({ index }) => `Изображение ${index}`,
    makeCover: "Использовать как обложку",
    moveImageEarlier: "Переместить раньше",
    imagePickFailed: "Не удалось открыть некоторые изображения.",
    imageCaptureFailed: "Не удалось создать изображения работы. Их можно добавить вручную.",
    imageCaptureUnavailable: "Это устройство не может сделать снимки работы. Их можно добавить вручную.",
    licenceLabel: 'Лицензия',
    licenceHint:
      'Что люди могут делать со своей копией. Позже её можно изменить в разделе «Мои публикации».',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: 'Любой может использовать и адаптировать, указав вас как автора.',
      },
      cc0: {
        title: 'CC0',
        description: 'Все права не защищены. Любой может использовать для чего угодно.',
      },
      mit: {
        title: 'MIT',
        description:
          'Свободная лицензия. Обычный выбор для кода, токенов и рабочих процессов.',
      },
      custom: {
        title: 'Свои условия',
        description: 'Укажите название лицензии, которую хотите использовать.',
      },
    },
    customLicenceLabel: 'Название лицензии',
    bylineLabel: 'Публичная подпись',
    bylineHint:
      'Как ваше имя отображается в публикации. Если у вас есть опубликованный публичный профиль, используйте имя из него.',
    previewTitle: 'Предпросмотр',
    previewHint: 'Как это выглядит в Store',
    contentTitle: 'Что будет опубликовано',
    alsoPublished: ({ titles }) => `Также публикуется: ${titles}`,
    contentHint: 'Точная копия, которую откроют люди.',
    visibility: 'Видимость',
    visibilityValue: 'Публично · без шифрования',
    byline: 'Подпись',
    licence: 'Лицензия',
    listedOn: 'Размещено в',
    listedOnValue: 'Store этого Home',
    link: 'Ссылка',
    version: 'Версия',
    removedTitle: 'Сначала удалено',
    removedHint: 'Никогда не покидает ваш Home',
    removedNothing: 'Удалять нечего. Всё это предназначено для публичного доступа.',
    bylineMissing: 'Чтобы опубликовать, укажите публичную подпись.',
    publicNotice: 'Эта копия публичная и не зашифрована',
    publicNoticeAs: ({ name }) => `Эта копия публичная и не зашифрована, под именем «${name}»`,
    listingLabel: 'Публикация',
    newVersion: 'Опубликовать новую версию',
    newVersionNotice: ({ name }) => `Это станет новой версией «${name}». Она публичная и не зашифрована.`,
    restrictedVersionNotice: 'Эта новая версия не зашифрована. Доступ к ней ограничен на время проверки, но она может стать общедоступной после восстановления публикации.',
    primary: 'Опубликовать',
    primaryTo: ({ name }) => `Опубликовать в ${name}`,
    newListing: 'Новое',
    liveTitle: ({ name }) => `«${name}» опубликовано`,
    liveSubtitle:
      'Каждый может найти, использовать и ремиксовать. Меняйте детали в любое время в разделе «Мои публикации»; изменение содержимого публикует новую версию.',
    openListing: 'Открыть публикацию',
    openMyListings: 'Изменить в «Моих публикациях»',
    sourceLinkFailed: 'Публикация доступна. Не удалось связать её с исходным элементом.',
    signInToPublish: ({ name }) => `Войдите в ${name}, чтобы публиковать там.`,
    errors: {
      slug_taken:
        'Ссылка из этого названия уже занята другой публикацией. Измените название.',
      version_exists: 'Эта версия уже опубликована.',
      byline_changed:
        'В вашем публичном профиле указано другое имя. Используйте его как подпись.',
      invalid_payload: 'Store не смог принять это содержимое.',
      unknown_gallery_key: "Одно из изображений больше не относится к этой публикации.",
      gallery_changed:
        'Изображения изменили в другом месте. Ваши правки сохранились здесь. Сохраните ещё раз, чтобы применить их.',
      listing_unavailable: 'Эту публикацию сейчас нельзя менять.',
      not_found: 'Публикация в Store отключена в этом Home.',
      too_large: 'Слишком большой объём для публикации.',
      home_not_linked:
        'Этот Home не связан с аккаунтом, от имени которого вы публикуете. Свяжите его в настройках, в разделе «Аккаунт», и попробуйте снова.',
      failed: 'Публикация не завершилась. Попробуйте ещё раз.',
      quota_exceeded: ({ used, limit }) =>
        `Для публикации нужно больше места, чем у вас осталось (использовано ${used} из ${limit}).`,
    },
  },
  mine: {
    title: 'Мои публикации',
    subtitle: 'Что вы публикуете, где это размещено и что с этим делают люди.',
    empty: 'Пока ничего не опубликовано',
    emptyHint:
      'Откройте то, что вы создали, например дизайн, промпт или рабочий процесс, выберите «Поделиться», затем «Опубликовать в Store».',
    loadFailed: 'Не удалось загрузить ваши публикации.',
    status: { live: 'Опубликовано', restricted: 'Ограничено', withdrawn: 'Снято' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: 'Публикация', status: 'Статус', reports: 'Жалобы', updated: 'Обновлено' },
    publishListing: 'Опубликовать',
    reports: ({ count }) => {
      const lastTwo = count % 100;
      const last = count % 10;
      if (last === 1 && lastTwo !== 11) return `${count} жалоба`;
      if (last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)) return `${count} жалобы`;
      return `${count} жалоб`;
    },
    restrictedTitle: ({ name }) => `${name} ограничено`,
    restrictedBody: ({ reason }) =>
      `${reason}\nУ подписчиков остаются их копии. Вы можете попросить оператора посмотреть ещё раз.`,
    appeal: 'Отправить апелляцию или встречное уведомление',
    appealTitle: 'Оспорить это ограничение',
    appealHint:
      'Объясните оператору, почему публикацию нужно восстановить. Если это уведомление об авторских правах, здесь вы пишете встречное уведомление.',
    appealLabel: 'Ваше заявление',
    appealSend: 'Отправить',
    appealSent: 'Отправлено. Оператор посмотрит ещё раз.',
    detailsTitle: 'Детали',
    detailsHint: 'Сохранение деталей не публикует новую версию.',
    save: 'Сохранить детали',
    saved: 'Детали сохранены',
    kindLabel: 'Тип',
    kindLocked:
      'Задаётся при первой публикации. Чтобы опубликовать другой тип, создайте новую публикацию.',
    versionsTitle: 'Версии',
    publishFromRepository: "Открой дизайн в его репозитории и опубликуй его через меню «Поделиться».",
    versionsHint:
      'Если опубликовать содержимое, отличающееся от оригинала, здесь появится версия.',
    current: 'Текущая',
    withdraw: 'Снять публикацию…',
    withdrawTitle: ({ name }) => `Снять «${name}» с публикации?`,
    withdrawBody:
      'Она исчезнет из Store. У тех, кто уже ей пользуется, останутся их копии.',
    withdrawn: 'Снято с публикации в Store',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: 'Шаблон дизайна', workflow: 'Рабочий процесс' },
  },
  report: {
    entry: 'Пожаловаться',
    title: ({ name }) => `Пожаловаться на «${name}»?`,
    subtitle: 'Жалоба уйдёт модераторам Store. Автор не узнает, кто её отправил.',
    kinds: {
      abuse: { title: 'Спам или злоупотребление', description: 'Вводит в заблуждение, рекламирует другое или содержит травлю.' },
      malware: { title: 'Вредно или опасно', description: 'Вредоносный код, шаги для кражи секретов или что-то опасное.' },
      impersonation: { title: 'Выдача себя за другого', description: 'Выдаёт себя за другого человека, Team или проект.' },
      copyright_dmca: { title: 'Авторское право', description: 'Копирует вашу работу без разрешения.' },
    },
    detailsLabel: 'В чём проблема',
    detailsHint: 'Это читают модераторы. Для авторского права укажите полное имя и ссылку на оригинал.',
    copyrightConsent: 'Я добросовестно считаю, что это использование не разрешено, и сведения верны.',
    send: 'Отправить жалобу',
    sent: 'Жалоба отправлена модераторам Store',
    failed: 'Не удалось отправить жалобу. Попробуйте ещё раз.',
  },
  listing: {
    restrictedTitle: 'Ограничено модераторами Store',
    restrictedFallback: 'Эта позиция на проверке.',
    likes: ({ count, shown }) => {
      const lastTwo = count % 100;
      const last = count % 10;
      if (last === 1 && lastTwo !== 11) return `${shown} отметка «нравится»`;
      if (last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)) return `${shown} отметки «нравится»`;
      return `${shown} отметок «нравится»`;
    },
    verified: 'Подтверждён',
    uses: ({ count, shown }) => {
      const lastTwo = count % 100;
      const last = count % 10;
      if (last === 1 && lastTwo !== 11) return `${shown} использование`;
      if (last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)) return `${shown} использования`;
      return `${shown} использований`;
    },
    followers: ({ count, shown }) => {
      const lastTwo = count % 100;
      const last = count % 10;
      if (last === 1 && lastTwo !== 11) return `${shown} подписчик`;
      if (last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)) return `${shown} подписчика`;
      return `${shown} подписчиков`;
    },
    previewUnavailable: 'Визуальный предпросмотр здесь недоступен.',
    exactContent: 'Что станет публичным',
    publicContent: 'Что опубликовано',
    useCopies: 'Сохраняет вашу собственную копию. Публикация не меняется.',
    updatesCopy: ({ version }) => `Обновляет вашу копию с версии ${version}. Публикация не меняется.`,
    addSeparateCopy: 'Добавить отдельной копией',
    copiesTitle: 'Скопировано из Магазина',
    useAddsPack: 'Добавляет набор в вашу панель эмодзи и стикеров.',
    useWorkflowCaution: 'Сохраняет вашу собственную копию. Она работает с вашими подключениями и Machines, поэтому сначала прочитайте каждый шаг.',
    useWorkflowFillIn: 'То, что есть только у автора, например его собственный Agent, не входит в комплект. Укажите своё в редакторе и сохраните копию.',
    workflowNeedsMoreThanCopy: 'Этот рабочий процесс включает другие, и одному из них нужно то, что есть только у автора, например его собственный агент. Добавить его нельзя.',
    like: 'Нравится',
  },
};

const zhHans: StoreCommunityTranslation = {
  publish: {
    entry: '发布到 Store',
    connectCloud: '连接 Happier Cloud 以发布',
    title: '发布到 Store',
    subtitle: ({ name }) =>
      `一份公开副本，任何人都能找到、使用和二次创作。「${name}」仍保持私密。`,
    titleLabel: '标题',
    summaryLabel: '摘要',
    summaryHint: '一两句话。会显示在 Store 和搜索中。',
    descriptionLabel: '描述',
    descriptionHint: '条目的页面内容。可以边写边排版，也可以切换到原始 Markdown。',
    tagsLabel: '标签',
    tagsHint: '用逗号分隔标签。',
    destinationLabel: '发布目标',
    destinationHint: '此公开列表的发布位置。',
    destinationAccountService: 'Happier Community',
    destinationFile: '目录文件',
    destinationFileHint: '保存一个文件，用于你自己托管的目录。不包含图片、标签和详细说明。',
    saveFile: '保存文件',
    file: {
      summaryHint: '一两句话。',
      categoryHint: '可选分类。',
      licenceHint: '别人可以怎样使用他们的副本。',
      bylineHint: '你的名字在目录中的显示方式。',
      previewHint: '在目录中的显示效果',
      contentTitle: '文件包含的内容',
      removedNothing: '没有需要移除的内容。',
    },
    categoryLabel: '分类',
    categoryHint: '在 Store 中显示的可选分类。',
    coverLabel: "封面",
    galleryLabel: "图库",
    addImages: "添加图片",
    addImagesHint: "PNG、JPEG、WebP、SVG 或 GIF",
    galleryImageTitle: ({ index }) => `图片${index}`,
    makeCover: "设为封面",
    moveImageEarlier: "向前移动",
    imagePickFailed: "部分图片无法打开。",
    imageCaptureFailed: "无法从作品生成图片。你可以手动添加图片。",
    imageCaptureUnavailable: "此设备无法截取作品图片。你可以手动添加图片。",
    licenceLabel: '许可证',
    licenceHint: '别人可以怎样使用他们的副本。之后可在“我的条目”中修改。',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: '任何人都可以使用和改编，但需要署上你的名字。',
      },
      cc0: {
        title: 'CC0',
        description: '不保留任何权利。任何人都可以随意使用。',
      },
      mit: {
        title: 'MIT',
        description: '宽松许可。代码、令牌和工作流的常见选择。',
      },
      custom: {
        title: '自定义条款',
        description: '填写你想使用的许可证名称。',
      },
    },
    customLicenceLabel: '许可证名称',
    bylineLabel: '公开署名',
    bylineHint: '你的名字在条目中的显示方式。如果已发布公开资料，请使用资料中显示的名字。',
    previewTitle: '预览',
    previewHint: '在 Store 中的显示效果',
    contentTitle: '发布的内容',
    alsoPublished: ({ titles }) => `一并发布：${titles}`,
    contentHint: '别人将打开的完整副本。',
    visibility: '可见性',
    visibilityValue: '公开 · 未加密',
    byline: '署名',
    licence: '许可证',
    listedOn: '上架位置',
    listedOnValue: '此 Home 的 Store',
    link: '链接',
    version: '版本',
    removedTitle: '会先移除',
    removedHint: '绝不会离开你的 Home',
    removedNothing: '没有需要移除的内容。这些内容本来就是要公开的。',
    bylineMissing: '填写公开署名后即可发布。',
    publicNotice: '此副本是公开的，且未加密',
    publicNoticeAs: ({ name }) => `此副本是公开的，且未加密，署名为“${name}”`,
    listingLabel: '条目',
    newVersion: '发布新版本',
    newVersionNotice: ({ name }) => `这将成为“${name}”的新版本。它是公开的，且未加密。`,
    restrictedVersionNotice: '此新版本未加密。审核期间会保持受限，如果条目恢复，则可能会公开。',
    primary: '发布',
    primaryTo: ({ name }) => `发布到${name}`,
    newListing: '新上架',
    liveTitle: ({ name }) => `「${name}」已上线`,
    liveSubtitle:
      '任何人都能找到、使用和二次创作。可随时在“我的条目”中修改详情；修改内容会发布新版本。',
    openListing: '打开条目',
    openMyListings: '在“我的条目”中编辑',
    sourceLinkFailed: '条目已发布。无法将其关联到原始项目。',
    signInToPublish: ({ name }) => `登录 ${name} 后才能在那里发布。`,
    errors: {
      slug_taken: '已有其他条目使用了此标题生成的链接。请修改标题。',
      version_exists: '此版本已发布。',
      byline_changed: '你的公开资料显示的是另一个名字。请使用该名字作为署名。',
      invalid_payload: 'Store 无法接受此内容。',
      unknown_gallery_key: "有一张图片已不属于此条目。",
      gallery_changed:
        '图片已在别处更改。你的更改仍在这里。再次保存即可应用。',
      listing_unavailable: '此条目目前无法修改。',
      not_found: '此 Home 已关闭发布到 Store。',
      too_large: '内容太大，无法发布。',
      home_not_linked:
        '此 Home 尚未与你用于发布的账户关联。请在“设置”的“账户”中关联，然后重试。',
      failed: '发布未完成。请重试。',
      quota_exceeded: ({ used, limit }) =>
        `发布所需的存储空间超出了剩余额度（已用 ${used}，共 ${limit}）。`,
    },
  },
  mine: {
    title: '我的条目',
    subtitle: '你发布了什么、上架在哪里，以及大家怎么使用。',
    empty: '还没有发布任何内容',
    emptyHint: '打开你制作的内容，例如设计、提示词或工作流，选择“分享”，再选择“发布到 Store”。',
    loadFailed: '无法加载你的条目。',
    status: { live: '已上线', restricted: '受限', withdrawn: '已撤下' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: '条目', status: '状态', reports: '举报', updated: '更新' },
    publishListing: '发布条目',
    reports: ({ count }) => `${count} 条举报`,
    restrictedTitle: ({ name }) => `${name} 已受限`,
    restrictedBody: ({ reason }) =>
      `${reason}\n关注者会保留他们的副本。你可以请运营人员再看一看。`,
    appeal: '提交申诉或反通知',
    appealTitle: '对此限制提出申诉',
    appealHint:
      '请告诉运营人员为什么应该恢复此条目。如果是版权通知，这就是你的反通知。',
    appealLabel: '你的说明',
    appealSend: '发送',
    appealSent: '已发送。运营人员会再看一看。',
    detailsTitle: '详情',
    detailsHint: '保存详情不会发布新版本。',
    save: '保存详情',
    saved: '详情已保存',
    kindLabel: '类型',
    kindLocked: '首次发布时确定。如需发布其他类型，请新建一个条目。',
    versionsTitle: '版本',
    publishFromRepository: "在设计所在的仓库中打开它，然后通过“分享”发布。",
    versionsHint: '发布与原始内容不同的内容时，会在这里新增一个版本。',
    current: '当前',
    withdraw: '撤下条目…',
    withdrawTitle: ({ name }) => `撤下「${name}」？`,
    withdrawBody: '它会从 Store 中移除。已在使用的人会保留他们的副本。',
    withdrawn: '已从 Store 撤下',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: '设计模板', workflow: '工作流' },
  },
  report: {
    entry: '举报',
    title: ({ name }) => `举报“${name}”？`,
    subtitle: '将发送给 Store 审核员。创作者不会知道是谁举报的。',
    kinds: {
      abuse: { title: '垃圾内容或滥用', description: '误导、借机推广其他内容或骚扰。' },
      malware: { title: '有害或不安全', description: '恶意软件、窃取密钥的步骤或任何不安全的内容。' },
      impersonation: { title: '冒充', description: '冒充其他人、Team 或项目。' },
      copyright_dmca: { title: '版权', description: '未经许可复制了你的作品。' },
    },
    detailsLabel: '问题说明',
    detailsHint: '审核员会阅读这些内容。涉及版权时，请填写你的法定全名和原作品链接。',
    copyrightConsent: '我善意地相信此使用未经授权，且所述信息准确。',
    send: '发送举报',
    sent: '举报已发送给 Store 审核员',
    failed: '举报未能发送。请重试。',
  },
  listing: {
    restrictedTitle: '已被 Store 审核员限制',
    restrictedFallback: '此条目正在审核中。',
    likes: ({ shown }) => `${shown}个赞`,
    verified: '已验证',
    uses: ({ shown }) => `${shown}次使用`,
    followers: ({ shown }) => `${shown}位关注者`,
    previewUnavailable: '此处无法显示可视预览。',
    exactContent: '将公开的内容',
    publicContent: '已公开的内容',
    useCopies: '保存一份属于你的副本，原发布内容不变。',
    updatesCopy: ({ version }) => `将你的副本从版本 ${version} 更新，原发布内容不变。`,
    addSeparateCopy: '添加为单独副本',
    copiesTitle: '从商店复制',
    useAddsPack: '将此包添加到你的表情与贴纸选择器。',
    useWorkflowCaution: '保存你自己的副本。它会使用你自己的连接和 Machine 运行，请先阅读每个步骤。',
    useWorkflowFillIn: '不包含只有作者才有的内容，例如作者自己的 Agent。请在编辑器中填入你自己的，然后保存副本。',
    workflowNeedsMoreThanCopy: '此 Workflow 还包含其他 Workflow，其中有的需要只有作者才有的内容，例如作者自己的 Agent。无法添加。',
    like: '赞',
  },
};

const zhHant: StoreCommunityTranslation = {
  publish: {
    entry: '發佈到 Store',
    connectCloud: '連結 Happier Cloud 以發佈',
    title: '發佈到 Store',
    subtitle: ({ name }) =>
      `一份公開副本，任何人都能找到、使用和二次創作。「${name}」仍保持私密。`,
    titleLabel: '標題',
    summaryLabel: '摘要',
    summaryHint: '一兩句話。會顯示在 Store 和搜尋中。',
    descriptionLabel: '說明',
    descriptionHint: '項目的頁面內容。可以邊寫邊排版，也可以切換到原始 Markdown。',
    tagsLabel: '標籤',
    tagsHint: '用逗號分隔標籤。',
    destinationLabel: '發佈目標',
    destinationHint: '此公開清單的發佈位置。',
    destinationAccountService: 'Happier Community',
    destinationFile: '目錄檔案',
    destinationFileHint: '儲存一個檔案，用於你自己託管的目錄。不包含圖片、標籤和詳細說明。',
    saveFile: '儲存檔案',
    file: {
      summaryHint: '一兩句話。',
      categoryHint: '可選分類。',
      licenceHint: '別人可以如何使用他們的副本。',
      bylineHint: '你的名字在目錄中的顯示方式。',
      previewHint: '在目錄中的顯示效果',
      contentTitle: '檔案包含的內容',
      removedNothing: '沒有需要移除的內容。',
    },
    categoryLabel: '分類',
    categoryHint: '在 Store 中顯示的可選分類。',
    coverLabel: "封面",
    galleryLabel: "圖庫",
    addImages: "新增圖片",
    addImagesHint: "PNG、JPEG、WebP、SVG 或 GIF",
    galleryImageTitle: ({ index }) => `圖片${index}`,
    makeCover: "設為封面",
    moveImageEarlier: "往前移動",
    imagePickFailed: "部分圖片無法開啟。",
    imageCaptureFailed: "無法從作品產生圖片。你可以手動新增圖片。",
    imageCaptureUnavailable: "此裝置無法擷取作品圖片。你可以手動新增圖片。",
    licenceLabel: '授權條款',
    licenceHint: '別人可以如何使用他們的副本。之後可在「我的項目」中修改。',
    licences: {
      ccBy: {
        title: 'CC BY 4.0',
        description: '任何人都可以使用和改作，但需要標示你的名字。',
      },
      cc0: {
        title: 'CC0',
        description: '不保留任何權利。任何人都可以隨意使用。',
      },
      mit: {
        title: 'MIT',
        description: '寬鬆授權。程式碼、權杖和工作流程的常見選擇。',
      },
      custom: {
        title: '自訂條款',
        description: '填寫你想使用的授權條款名稱。',
      },
    },
    customLicenceLabel: '授權條款名稱',
    bylineLabel: '公開署名',
    bylineHint: '你的名字在項目中的顯示方式。如果已發佈公開個人檔案，請使用檔案中顯示的名字。',
    previewTitle: '預覽',
    previewHint: '在 Store 中的顯示效果',
    contentTitle: '發布的內容',
    alsoPublished: ({ titles }) => `一併發布：${titles}`,
    contentHint: '別人將開啟的完整副本。',
    visibility: '可見性',
    visibilityValue: '公開 · 未加密',
    byline: '署名',
    licence: '授權條款',
    listedOn: '上架位置',
    listedOnValue: '此 Home 的 Store',
    link: '連結',
    version: '版本',
    removedTitle: '會先移除',
    removedHint: '絕不會離開你的 Home',
    removedNothing: '沒有需要移除的內容。這些內容本來就是要公開的。',
    bylineMissing: '填寫公開署名後即可發布。',
    publicNotice: '此副本是公開的，且未加密',
    publicNoticeAs: ({ name }) => `此副本是公開的，且未加密，署名為「${name}」`,
    listingLabel: '項目',
    newVersion: '發佈新版本',
    newVersionNotice: ({ name }) => `這將成為「${name}」的新版本。它是公開的，且未加密。`,
    restrictedVersionNotice: '這個新版本未加密。審查期間會維持限制，如果項目恢復上架，則可能會公開。',
    primary: '發佈',
    primaryTo: ({ name }) => `發佈到${name}`,
    newListing: '新上架',
    liveTitle: ({ name }) => `「${name}」已上線`,
    liveSubtitle:
      '任何人都能找到、使用和二次創作。可隨時在「我的項目」中修改詳細資料；修改內容會發佈新版本。',
    openListing: '開啟項目',
    openMyListings: '在「我的項目」中編輯',
    sourceLinkFailed: '項目已發布。無法將它連結至原始項目。',
    signInToPublish: ({ name }) => `登入 ${name} 後才能在那裡發佈。`,
    errors: {
      slug_taken: '已有其他項目使用了此標題產生的連結。請修改標題。',
      version_exists: '此版本已發佈。',
      byline_changed: '你的公開個人檔案顯示的是另一個名字。請使用該名字作為署名。',
      invalid_payload: 'Store 無法接受此內容。',
      unknown_gallery_key: "有一張圖片已不屬於此項目。",
      gallery_changed:
        '圖片已在其他地方變更。你的變更仍在這裡。再次儲存即可套用。',
      listing_unavailable: '此項目目前無法修改。',
      not_found: '此 Home 已關閉發佈到 Store。',
      too_large: '內容太大，無法發佈。',
      home_not_linked:
        '此 Home 尚未與你用於發佈的帳戶連結。請在「設定」的「帳戶」中連結，然後再試一次。',
      failed: '發佈未完成。請再試一次。',
      quota_exceeded: ({ used, limit }) =>
        `發佈所需的儲存空間超出了剩餘額度（已用 ${used}，共 ${limit}）。`,
    },
  },
  mine: {
    title: '我的項目',
    subtitle: '你發佈了什麼、上架在哪裡，以及大家怎麼使用。',
    empty: '還沒有發佈任何內容',
    emptyHint: '打開你製作的內容，例如設計、提示詞或工作流程，選擇「分享」，再選擇「發佈到 Store」。',
    loadFailed: '無法載入你的項目。',
    status: { live: '已上線', restricted: '受限', withdrawn: '已下架' },
    row: ({ kind, version, licence }) => `${kind} · v${version} · ${licence}`,
    columns: { listing: '項目', status: '狀態', reports: '檢舉', updated: '更新' },
    publishListing: '發佈項目',
    reports: ({ count }) => `${count} 則檢舉`,
    restrictedTitle: ({ name }) => `${name} 已受限`,
    restrictedBody: ({ reason }) =>
      `${reason}\n追蹤者會保留他們的副本。你可以請營運人員再看一看。`,
    appeal: '提交申訴或反通知',
    appealTitle: '對此限制提出申訴',
    appealHint:
      '請告訴營運人員為什麼應該恢復此項目。如果是著作權通知，這就是你的反通知。',
    appealLabel: '你的說明',
    appealSend: '傳送',
    appealSent: '已傳送。營運人員會再看一看。',
    detailsTitle: '詳細資料',
    detailsHint: '儲存詳細資料不會發佈新版本。',
    save: '儲存詳細資料',
    saved: '詳細資料已儲存',
    kindLabel: '類型',
    kindLocked: '首次發佈時確定。如需發佈其他類型，請新增一個項目。',
    versionsTitle: '版本',
    publishFromRepository: "在設計所在的儲存庫中開啟它，再透過「分享」發佈。",
    versionsHint: '發佈與原始內容不同的內容時，會在這裡新增一個版本。',
    current: '目前',
    withdraw: '下架項目…',
    withdrawTitle: ({ name }) => `下架「${name}」？`,
    withdrawBody: '它會從 Store 中移除。已在使用的人會保留他們的副本。',
    withdrawn: '已從 Store 下架',
    versionLabel: ({ version }) => `v${version}`,
    kinds: { designTemplate: '設計範本', workflow: '工作流程' },
  },
  report: {
    entry: '檢舉',
    title: ({ name }) => `檢舉「${name}」？`,
    subtitle: '將傳送給 Store 審核員。創作者不會知道是誰檢舉的。',
    kinds: {
      abuse: { title: '垃圾內容或濫用', description: '誤導、藉機推廣其他內容或騷擾。' },
      malware: { title: '有害或不安全', description: '惡意軟體、竊取密鑰的步驟或任何不安全的內容。' },
      impersonation: { title: '冒充', description: '冒充其他人、Team 或專案。' },
      copyright_dmca: { title: '著作權', description: '未經許可複製了你的作品。' },
    },
    detailsLabel: '問題說明',
    detailsHint: '審核員會閱讀這些內容。涉及著作權時，請填寫你的法定全名和原作品連結。',
    copyrightConsent: '我善意地相信此使用未經授權，且所述資訊正確。',
    send: '傳送檢舉',
    sent: '檢舉已傳送給 Store 審核員',
    failed: '檢舉未能傳送。請再試一次。',
  },
  listing: {
    restrictedTitle: '已被 Store 審核員限制',
    restrictedFallback: '此項目正在審核中。',
    likes: ({ shown }) => `${shown}個讚`,
    verified: '已驗證',
    uses: ({ shown }) => `${shown}次使用`,
    followers: ({ shown }) => `${shown}位追蹤者`,
    previewUnavailable: '此處無法顯示視覺預覽。',
    exactContent: '將公開的內容',
    publicContent: '已公開的內容',
    useCopies: '儲存一份屬於你的副本，原發佈內容不變。',
    updatesCopy: ({ version }) => `將你的副本從版本 ${version} 更新，原發佈內容不變。`,
    addSeparateCopy: '新增為獨立副本',
    copiesTitle: '從商店複製',
    useAddsPack: '將此套件加入你的表情與貼圖選擇器。',
    useWorkflowCaution: '儲存你自己的副本。它會使用你自己的連線和 Machine 執行，請先閱讀每個步驟。',
    useWorkflowFillIn: '不包含只有作者才有的內容，例如作者自己的 Agent。請在編輯器中填入你自己的，然後儲存副本。',
    workflowNeedsMoreThanCopy: '此 Workflow 還包含其他 Workflow，其中有的需要只有作者才有的內容，例如作者自己的 Agent。無法新增。',
    like: '讚',
  },
};

export const storeCommunityTranslations = {
  en,
  ca,
  de,
  es,
  fr,
  it,
  ja,
  pl,
  pt,
  ru,
  zhHans,
  zhHant,
} as const satisfies Record<string, StoreCommunityTranslation>;

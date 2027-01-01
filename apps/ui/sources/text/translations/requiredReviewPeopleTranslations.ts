import type { SupportedLanguage } from '../_all';

/** The people a Team or a Project names for every new Review, and how a Review shows that a rule asks for someone. */
export type RequiredReviewPeopleTranslation = Readonly<{
    title: string;
    teamDescription: string;
    projectDescription: string;
    empty: string;
    choose: string;
    change: string;
    /** A named person the Home no longer resolves. */
    inactive: string;
    /** The Home refused someone who was just added. */
    notSaved: string;
    /** Beside the person in a Review; the reading doesn't say which Team or Project. */
    byRule: string;
    /** In place of Required and Remove while a Review's people are edited. */
    staysInReview: string;
}>;

export const requiredReviewPeopleTranslations: Readonly<Record<SupportedLanguage, RequiredReviewPeopleTranslation>> = {
    en: {
        title: 'People who must review',
        teamDescription: 'Every new Review of this Team’s Projects waits for their verdict. Reviews already started stay as they are.',
        projectDescription: 'Every new Review of this Project waits for their verdict. Reviews already started stay as they are.',
        empty: 'Nobody yet. Choose the people whose eye you never want to go without.',
        choose: 'Choose people',
        change: 'Change',
        inactive: 'Their account may be inactive. New Reviews don’t ask them then.',
        notSaved: 'Nothing was saved. Someone you added may not have an active account here.',
        byRule: 'Required by a rule',
        staysInReview: 'Required by a rule, so they stay',
    },
    de: {
        title: 'Personen, die prüfen müssen',
        teamDescription: 'Jedes neue Review der Projekte dieses Teams wartet auf ihr Urteil. Bereits gestartete Reviews bleiben, wie sie sind.',
        projectDescription: 'Jedes neue Review dieses Projekts wartet auf ihr Urteil. Bereits gestartete Reviews bleiben, wie sie sind.',
        empty: 'Noch niemand. Wähle die Personen, auf deren Blick du nie verzichten möchtest.',
        choose: 'Personen auswählen',
        change: 'Ändern',
        inactive: 'Das Konto ist möglicherweise inaktiv. Neue Reviews fragen dann nicht nach.',
        notSaved: 'Nichts wurde gespeichert. Eine hinzugefügte Person hat hier möglicherweise kein aktives Konto.',
        byRule: 'Durch eine Regel erforderlich',
        staysInReview: 'Durch eine Regel erforderlich, bleibt dabei',
    },
    fr: {
        title: 'Personnes qui doivent relire',
        teamDescription: 'Chaque nouvelle revue des projets de cette équipe attend leur avis. Les revues déjà lancées restent telles quelles.',
        projectDescription: 'Chaque nouvelle revue de ce projet attend leur avis. Les revues déjà lancées restent telles quelles.',
        empty: 'Personne pour l’instant. Choisis les personnes dont tu ne veux jamais te passer du regard.',
        choose: 'Choisir des personnes',
        change: 'Modifier',
        inactive: 'Son compte est peut-être inactif. Dans ce cas, les nouvelles revues ne lui demandent rien.',
        notSaved: 'Rien n’a été enregistré. Une personne ajoutée n’a peut-être pas de compte actif ici.',
        byRule: 'Requis par une règle',
        staysInReview: 'Requis par une règle, reste dans la revue',
    },
    es: {
        title: 'Personas que deben revisar',
        teamDescription: 'Cada revisión nueva de los proyectos de este equipo espera su veredicto. Las revisiones ya iniciadas quedan como están.',
        projectDescription: 'Cada revisión nueva de este proyecto espera su veredicto. Las revisiones ya iniciadas quedan como están.',
        empty: 'Nadie todavía. Elige a las personas cuya mirada nunca quieres que falte.',
        choose: 'Elegir personas',
        change: 'Cambiar',
        inactive: 'Puede que su cuenta esté inactiva. En ese caso, las revisiones nuevas no le preguntan.',
        notSaved: 'No se guardó nada. Puede que alguien que añadiste no tenga una cuenta activa aquí.',
        byRule: 'Obligatorio por una regla',
        staysInReview: 'Obligatorio por una regla, se queda',
    },
    it: {
        title: 'Persone che devono revisionare',
        teamDescription: 'Ogni nuova revisione dei progetti di questo team attende il loro parere. Le revisioni già avviate restano come sono.',
        projectDescription: 'Ogni nuova revisione di questo progetto attende il loro parere. Le revisioni già avviate restano come sono.',
        empty: 'Ancora nessuno. Scegli le persone del cui sguardo non vuoi mai fare a meno.',
        choose: 'Scegli persone',
        change: 'Modifica',
        inactive: 'Il suo account potrebbe essere inattivo. In tal caso le nuove revisioni non glielo chiedono.',
        notSaved: 'Non è stato salvato nulla. Una persona aggiunta potrebbe non avere un account attivo qui.',
        byRule: 'Richiesto da una regola',
        staysInReview: 'Richiesto da una regola, resta qui',
    },
    pt: {
        title: 'Pessoas que precisam revisar',
        teamDescription: 'Cada nova revisão dos projetos desta equipe espera o veredito delas. As revisões já iniciadas ficam como estão.',
        projectDescription: 'Cada nova revisão deste projeto espera o veredito delas. As revisões já iniciadas ficam como estão.',
        empty: 'Ninguém ainda. Escolha as pessoas cujo olhar você nunca quer dispensar.',
        choose: 'Escolher pessoas',
        change: 'Alterar',
        inactive: 'A conta pode estar inativa. Nesse caso, as novas revisões não perguntam a esta pessoa.',
        notSaved: 'Nada foi salvo. Alguém que você adicionou pode não ter uma conta ativa aqui.',
        byRule: 'Exigido por uma regra',
        staysInReview: 'Exigido por uma regra, continua aqui',
    },
    ca: {
        title: 'Persones que han de revisar',
        teamDescription: 'Cada revisió nova dels projectes d’aquest equip espera el seu veredicte. Les revisions ja iniciades es queden com estan.',
        projectDescription: 'Cada revisió nova d’aquest projecte espera el seu veredicte. Les revisions ja iniciades es queden com estan.',
        empty: 'Encara ningú. Tria les persones la mirada de les quals no vols que falti mai.',
        choose: 'Tria persones',
        change: 'Canvia',
        inactive: 'Pot ser que el seu compte estigui inactiu. En aquest cas, les revisions noves no li pregunten.',
        notSaved: 'No s’ha desat res. Pot ser que algú que has afegit no tingui un compte actiu aquí.',
        byRule: 'Obligatori per una regla',
        staysInReview: 'Obligatori per una regla, es queda',
    },
    pl: {
        title: 'Osoby, które muszą ocenić',
        teamDescription: 'Każdy nowy przegląd projektów tego zespołu czeka na ich ocenę. Rozpoczęte przeglądy pozostają bez zmian.',
        projectDescription: 'Każdy nowy przegląd tego projektu czeka na ich ocenę. Rozpoczęte przeglądy pozostają bez zmian.',
        empty: 'Jeszcze nikogo. Wybierz osoby, bez których spojrzenia nie chcesz się obyć.',
        choose: 'Wybierz osoby',
        change: 'Zmień',
        inactive: 'To konto może być nieaktywne. Nowe przeglądy nie pytają wtedy tej osoby.',
        notSaved: 'Nic nie zapisano. Dodana osoba może nie mieć tu aktywnego konta.',
        byRule: 'Wymagane przez regułę',
        staysInReview: 'Wymagane przez regułę, zostaje',
    },
    ru: {
        title: 'Кто должен проверить',
        teamDescription: 'Каждая новая проверка проектов этой команды ждёт их решения. Уже начатые проверки не меняются.',
        projectDescription: 'Каждая новая проверка этого проекта ждёт их решения. Уже начатые проверки не меняются.',
        empty: 'Пока никого. Выберите людей, без чьего взгляда вы не хотите обходиться.',
        choose: 'Выбрать людей',
        change: 'Изменить',
        inactive: 'Возможно, аккаунт неактивен. Тогда новые проверки не обращаются к этому человеку.',
        notSaved: 'Ничего не сохранено. Возможно, у кого-то из добавленных нет активного аккаунта здесь.',
        byRule: 'Требуется по правилу',
        staysInReview: 'Требуется по правилу, остаётся',
    },
    ja: {
        title: 'レビューが必須のメンバー',
        teamDescription: 'このチームのプロジェクトの新しいレビューは、すべてこのメンバーの判定を待ちます。開始済みのレビューは変わりません。',
        projectDescription: 'このプロジェクトの新しいレビューは、すべてこのメンバーの判定を待ちます。開始済みのレビューは変わりません。',
        empty: 'まだ誰もいません。必ず見てもらいたい人を選びましょう。',
        choose: 'メンバーを選択',
        change: '変更',
        inactive: 'アカウントが無効になっている可能性があります。その場合、新しいレビューでは依頼されません。',
        notSaved: '何も保存されていません。追加した人のアカウントがここで有効でない可能性があります。',
        byRule: 'ルールにより必須',
        staysInReview: 'ルールにより必須のため外せません',
    },
    'zh-Hans': {
        title: '必须审查的人员',
        teamDescription: '此团队项目的每次新审查都会等待他们的结论。已开始的审查保持不变。',
        projectDescription: '此项目的每次新审查都会等待他们的结论。已开始的审查保持不变。',
        empty: '还没有人。选择你始终希望把关的人。',
        choose: '选择人员',
        change: '更改',
        inactive: '其账户可能已停用。若已停用，新审查不会询问此人。',
        notSaved: '未保存任何更改。你添加的人在这里可能没有可用的账户。',
        byRule: '规则要求',
        staysInReview: '规则要求，不能移除',
    },
    'zh-Hant': {
        title: '必須審查的人員',
        teamDescription: '此團隊專案的每次新審查都會等待他們的結論。已開始的審查維持不變。',
        projectDescription: '此專案的每次新審查都會等待他們的結論。已開始的審查維持不變。',
        empty: '還沒有人。選擇你始終希望把關的人。',
        choose: '選擇人員',
        change: '變更',
        inactive: '其帳號可能已停用。若已停用，新審查不會詢問此人。',
        notSaved: '未儲存任何變更。你新增的人在這裡可能沒有可用的帳號。',
        byRule: '規則要求',
        staysInReview: '規則要求，無法移除',
    },
};

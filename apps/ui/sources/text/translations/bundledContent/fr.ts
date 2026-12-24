import type { BundledContentTexts } from './en';

export const bundledContentFr = {
    bundledPlugins: {
        backupDestinations: {
            name: "Destinations de sauvegarde",
        },
        botTemplates: {
            name: "Modèles de bots",
            description: "Des bots prêts à l’emploi, par Happier.",
        },
        cloudflareAiGateway: {
            description: "Utilise Cloudflare AI Gateway avec un jeton de passerelle du compte ; pour Claude, votre propre clé API Anthropic est aussi utilisée.",
        },
        customAcp: {
            name: "Agent ACP personnalisé",
        },
        deepseek: {
            description: "Utilise les modèles DeepSeek avec des agents compatibles Anthropic ou OpenAI.",
        },
        deployCloudflare: {
            name: "Déploiements Cloudflare",
        },
        deploymentNeon: {
            name: "Déploiements Neon",
        },
        deploymentRailway: {
            name: "Bases de données Railway",
        },
        deploymentSupabase: {
            name: "Déploiements Supabase",
        },
        deploymentTemplates: {
            name: "Modèles de déploiement",
        },
        kiro: {
            description: "Agent de code Kiro.",
        },
        klipy: {
            description: "Trouvez et partagez des GIF de KLIPY par lien.",
        },
        langMarkdown: {
            description: "Liens, titres, références et diagnostics Markdown sur la machine de l’espace de travail.",
        },
        langTypescript: {
            description: "Assistance TypeScript et JavaScript sur la machine de l’espace de travail.",
        },
        langWeb: {
            name: "Langages du web",
            description: "Assistance JSON, CSS, SCSS, Less et HTML sur la machine de l’espace de travail.",
        },
        lmstudio: {
            description: "Utilise les modèles servis localement par LM Studio 0.4.1 ou plus récent.",
        },
        machineRecipes: {
            name: "Recettes de machine",
            description: "Des logiciels au choix pour configurer une machine.",
            recipes: {
                automaticSecurityUpdates: {
                    title: "Mises à jour de sécurité automatiques",
                    description: "Applique les mises à jour de sécurité du système selon le calendrier de la distribution, sans redémarrage automatique.",
                },
                sshHardening: {
                    title: "Renforcement SSH",
                    description: "Accès administrateur par clé uniquement, sans connexion root ni redirection. Le port SSH et la politique PAM du système restent inchangés.",
                },
                sshFail2ban: {
                    title: "Blocages SSH",
                    description: "Surveille les échecs de connexion SSH et les blocages répétés tant que SSH est public. Vérifiez chaque tentative et chaque délai.",
                },
                auditLogging: {
                    title: "Journal d’audit",
                    description: "Enregistre les changements des comptes, de SSH et des règles sudo. Les règles d’audit existantes restent en place.",
                },
                boundedJournal: {
                    title: "Journal limité",
                    description: "Conserve les journaux système dans la limite que vous choisissez.",
                },
                tailscaleServer: {
                    title: "Serveur Tailscale",
                    description: "Installe le paquet signé de l’éditeur, déconnecte le profil actuel et s’authentifie avec la clé enregistrée choisie. Ni nœud de sortie ni routes annoncées.",
                },
                dockerEngine: {
                    description: "Docker sans root est recommandé pour les bacs à sable. L’accès par le groupe Docker fonctionne, mais donne presque les droits d’un administrateur.",
                },
                railpack: {
                    description: "Prépare des builds à partir de dépôts sur une machine Linux avec Docker.",
                },
                cloudflared: {
                    description: "Crée des URL de test publiques et temporaires pour les services de cette machine.",
                },
                coolify: {
                    description: "Déployez et gérez vos apps depuis votre propre serveur.",
                },
                dokploy: {
                    description: "Déployez et gérez vos apps depuis votre propre serveur.",
                },
                caddy: {
                    description: "Sert vos apps en HTTPS.",
                },
                coder: {
                    description: "Héberge un serveur Coder pour vos espaces de développement.",
                },
                firewall: {
                    title: "Pare-feu",
                    description: "Bloque les connexions entrantes sur les ports que vous laissez fermés.",
                },
                binfmtQemu: {
                    title: "Émulation de build",
                    description: "Compile pour d’autres architectures Linux sur cette machine. Les builds émulés sont plus lents.",
                },
                backupReceiver: {
                    title: "Récepteur de sauvegardes",
                    description: "Un accès privé où une autre machine envoie ses sauvegardes. Le supprimer conserve toutes les sauvegardes.",
                },
                journalReader: {
                    title: "Lire les journaux système",
                    description: "Permet à Happier de lire les journaux système de cette machine. Les agents n’y ont pas d’accès direct. Redémarrez Happier pour l’activer.",
                },
                installPackage: {
                    title: "Installer un paquet par son nom",
                    description: "Tout le reste, par son nom exact dans apt, dnf, Homebrew ou WinGet.",
                },
                googleChrome: {
                    description: "Le navigateur pour les agents qui testent des sites et font des captures.",
                },
                fonts: {
                    title: "Polices",
                    description: "Des polices pour que captures et pages rendues soient bien lisibles.",
                },
                ffmpeg: {
                    description: "Enregistrer, convertir et couper de l’audio et de la vidéo.",
                },
                virtualDisplay: {
                    title: "Écran virtuel",
                    description: "Un bureau pour les bots qui ont besoin d’un écran. Il ne démarre que lorsqu’un bot le demande.",
                },
                browserBotV1: {
                    title: "Bot navigateur",
                    description: "Chrome et des polices, pour qu’un bot navigue et fasse des captures. Ajoutez « Écran virtuel » s’il lui faut un bureau.",
                },
                secureWebHostV1: {
                    title: "Serveur web sécurisé",
                    description: "Mises à jour de sécurité, SSH par clé avec blocages, audit et journaux limités, Docker, Caddy et un pare-feu ouvert pour SSH et le web.",
                },
                privateBoxV1: {
                    title: "Machine privée",
                    description: "Mises à jour de sécurité, SSH par clé, journaux limités, Tailscale avec une clé enregistrée de votre choix et un pare-feu ouvert uniquement pour SSH.",
                },
                productionWebServerV1: {
                    title: "Serveur web de production",
                    description: "Installe Docker et Caddy sur un serveur web sécurisé. Ajoutez Uptime Kuma depuis le catalogue d’apps pour votre propre surveillance.",
                },
            },
        },
        minimax: {
            description: "Utilise les modèles MiniMax avec des agents compatibles, via le point d’accès mondial ou chinois.",
        },
        ollama: {
            description: "Se connecte aux modèles Ollama locaux et à Ollama Cloud.",
        },
        onepassword: {
            description: "Relie des champs de secrets enregistrés à 1Password, les utilise et teste les coffres avec la CLI 1Password sur cette machine.",
        },
        openaiModels: {
            description: "Utilise les modèles de l’API OpenAI avec une clé enregistrée.",
        },
        openrouter: {
            description: "Utilise les modèles OpenRouter avec une connexion fournisseur ou une passerelle gérée.",
        },
        outboundNotify: {
            name: "Notifications sortantes",
            description: "Envoie des notifications à ntfy, Teams Workflows, Mattermost, Gotify et Pushover.",
        },
        reviewCoderabbit: {
            name: "Moteur de revue CodeRabbit",
            description: "Utilise CodeRabbit uniquement pour relire du code.",
        },
        reviewDeepsec: {
            name: "Moteur de revue DeepSec",
            description: "Utilise DeepSec pour les revues de code et de sécurité.",
        },
        reviewPanels: {
            description: "Revues de code par un ou plusieurs relecteurs sur la machine sélectionnée.",
        },
        reviewSlices: {
            description: "Relit des parties d’un dépôt avec des preuves et peut reprendre où elle s’est arrêtée.",
        },
        scmGit: {
            name: "Gestion de versions Git",
            description: "Prise en charge locale de Git par Happier.",
            backend: "Dépôts Git locaux.",
        },
        scmSapling: {
            name: "Gestion de versions Sapling",
            description: "Prise en charge locale de Sapling par Happier, avec des fonctions limitées et vérifiées.",
            backend: "Gestion de versions locale avec Sapling.",
        },
        seoDataforseo: {
            description: "Lit mots-clés, résultats de recherche et backlinks avec vos identifiants DataForSEO.",
            skills: {
                keywordResearch: "Utilise Search Console et DataForSEO pour prioriser les opportunités de recherche d’un produit.",
            },
        },
        seo: {
            name: "SEO et croissance",
            description: "Explore des sites, vérifie le SEO technique et mesure les performances dans Search Console.",
            workflows: {
                crawlAfterDeploy: {
                    title: "Explorer un site après un déploiement",
                    description: "Compare le site avec la dernière exploration réussie et signale les régressions critiques.",
                },
                seoDeployImpactLearning: {
                    title: "Tirer des leçons des derniers déploiements SEO",
                    description: "Examine les pages modifiées 14 à 28 jours après le déploiement et enregistre des conclusions modifiables.",
                },
            },
            skills: {
                seoGrowth: "Vérifie un site et classe les améliorations SEO selon l’exploration et les données Search Console dans Happier.",
                seoRegressions: "Retrouve l’origine d’une régression de recherche après un déploiement et prépare un correctif vérifié.",
                productMarketing: "Crée et tient à jour le contexte marketing partagé d’un dépôt.",
            },
        },
        vercelAiGateway: {
            description: "Utilise les modèles Vercel AI Gateway via une seule connexion fournisseur.",
        },
        zai: {
            description: "Utilise les modèles Z.AI Coding Plan avec des agents compatibles.",
        },
    },
    builtInSkills: {
        happier: "Utiliser Happier depuis cette session",
        deploy: "Préparer et publier des déploiements, vérifier leur résultat et leur état, ou analyser un déploiement échoué dans Happier",
        workflows: "Créer ou modifier vos flux de travail, en lancer un une seule fois, régler déclencheurs et emplacement, ou analyser et réparer une exécution échouée dans Happier",
        hatchPet: "Créer, réparer, valider et ajouter un animal animé à partir d’une idée ou d’une image",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "Surveille la disponibilité de vos sites et services.",
            },
            healthchecks: {
                description: "Remarque quand une tâche planifiée ne donne plus signe de vie.",
            },
            ntfy: {
                description: "Exécute un service de notifications push.",
            },
            chrome: {
                description: "Un navigateur pour tester des sites et faire des captures.",
            },
            coolify: {
                description: "Déployez vos apps depuis votre propre serveur.",
            },
            dokploy: {
                description: "Déployez vos apps depuis votre propre serveur, avec Dokploy.",
            },
            playwrightMcp: {
                description: "Laisse un agent parcourir votre site dans un vrai navigateur.",
                reason: "L’agent parcourt votre site pendant que vous suivez le même serveur de développement dans l’aperçu du navigateur.",
            },
            webappTesting: {
                description: "Apprend à votre agent à tester des apps web locales.",
            },
            frontendDesign: {
                description: "Des conseils pour concevoir et créer des interfaces web qui se distinguent.",
            },
            goose: {
                description: "Essayez un autre agent de code open source.",
            },
            mistralVibe: {
                description: "Essayez l’agent de code de Mistral.",
            },
            deepseekProvider: {
                description: "Relie les modèles DeepSeek à un agent compatible.",
            },
            ollamaProvider: {
                description: "Se connecte aux modèles servis par Ollama.",
            },
            ollamaCloudProvider: {
                description: "Se connecte aux modèles hébergés par Ollama avec une clé API Ollama.",
            },
            supabaseMcp: {
                description: "Donne à un agent des outils pour un projet Supabase connecté.",
            },
            postgresBestPractices: {
                description: "Conseils sur les schémas, la sécurité et les requêtes Postgres, tenus à jour par Supabase.",
            },
            sentryPlugin: {
                description: "Apporte les erreurs Sentry dans « PR et tickets » de Happier.",
            },
            sentryMcp: {
                description: "Laisse un agent consulter erreurs et tickets.",
            },
            glitchtip: {
                description: "Exécute une app de suivi d’erreurs sur votre serveur.",
            },
            ffmpeg: {
                description: "Enregistrer, convertir et couper de l’audio et de la vidéo.",
            },
            notoSans: {
                description: "Polices pour sous-titres et captures.",
            },
            python: {
                description: "Un environnement Python pour vos scripts de traitement multimédia.",
            },
            context7Plugin: {
                description: "La documentation à jour des bibliothèques pour votre agent, par Upstash.",
                reason: "L’import de plugins apporte ce plugin Claude Code à tous vos agents, serveur MCP compris.",
            },
            codeReviewSkill: {
                description: "La compétence de revue de code de Matt Pocock pour vos agents.",
                reason: "Ajoutez-la aux sessions qui relisent vos pull requests dans Revues.",
            },
            n8n: {
                description: "Automatise des processus sur un serveur qui vous appartient.",
                reason: "Déploiements l’installe sur la machine de votre choix et montre chaque service avant son démarrage.",
            },
            cline: {
                description: "Exécutez l’agent de code Cline sur vos machines.",
                reason: "Tout agent ACP fonctionne dans Happier à côté de Claude Code et Codex, sur vos propres machines.",
            },
        },
        categories: {
            monitoring: {
                title: "Surveillance",
                description: "Sachez quand un site ou une tâche planifiée a besoin de vous.",
            },
            browserTesting: {
                title: "Tests dans le navigateur",
                description: "Laissez des agents ouvrir, tester et capturer votre site.",
            },
            codingAgentsModels: {
                title: "Agents de code et modèles",
                description: "Plus d’agents, et plus de modèles pour eux.",
            },
            databases: {
                title: "Bases de données",
                description: "Travaillez avec vos données et obtenez de meilleurs schémas et requêtes de votre agent.",
            },
            errorTracking: {
                title: "Suivi des erreurs",
                description: "Voyez ce qui a cassé et laissez un agent s’en occuper.",
            },
            videoTools: {
                title: "Outils vidéo",
                description: "Ce qu’il faut à une machine pour enregistrer, sous-titrer et couper des vidéos.",
            },
        },
        jobs: {
            down: {
                title: "Savoir quand mon site est en panne",
                description: "Soyez prévenu quand quelque chose ne répond plus, et laissez un agent chercher pourquoi.",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "Surveiller sites et tâches planifiées",
                    },
                    runANotificationService: {
                        title: "Exécuter un service de notifications",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "Consulter les erreurs pendant une enquête",
                    },
                },
            },
            browser: {
                title: "Donner un vrai navigateur aux agents",
                description: "Un navigateur, un outil MCP et une compétence de test pour le web.",
                groups: {
                    browserSoftware: {
                        title: "Logiciel de navigation",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "Laisser un agent piloter le navigateur",
                    },
                    testALocalWebApp: {
                        title: "Tester une app web locale",
                    },
                },
            },
            agent: {
                title: "Essayer un autre agent de code",
                description: "Ajoutez un autre agent, ou reliez plus de modèles à ceux que vous utilisez.",
                groups: {
                    codingAgents: {
                        title: "Agents de code",
                    },
                    optionalModelConnections: {
                        title: "Connexions de modèles facultatives",
                        description: "Choisissez uniquement un fournisseur pris en charge par l’agent sélectionné.",
                    },
                },
            },
            db: {
                title: "Exécuter et sauvegarder une base de données",
                description: "Exécutez Postgres, connectez un projet Supabase et laissez votre agent aider pour les schémas et requêtes.",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Exécuter et sauvegarder Postgres",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "Consulter un projet Supabase connecté",
                    },
                    designAndTunePostgres: {
                        title: "Concevoir et optimiser Postgres",
                    },
                },
            },
            errors: {
                title: "Suivre les erreurs de mon app",
                description: "Amenez les erreurs dans Happier, laissez un agent les examiner ou exécutez une app de suivi d’erreurs.",
                groups: {
                    errorsInHappier: {
                        title: "Erreurs dans Happier",
                    },
                    errorsAnAgentCanInspect: {
                        title: "Erreurs qu’un agent peut examiner",
                    },
                    runAnErrortrackingApp: {
                        title: "Exécuter une app de suivi d’erreurs",
                    },
                },
            },
            media: {
                title: "Enregistrer et monter des vidéos",
                description: "Tout ce qu’il faut à une machine pour enregistrer, sous-titrer et couper des vidéos.",
                groups: {
                    recordAndEditMedia: {
                        title: "Enregistrer et modifier des médias",
                    },
                    renderCaptions: {
                        title: "Générer des sous-titres",
                    },
                    runMediaprocessingScripts: {
                        title: "Exécuter des scripts de traitement multimédia",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "Répondre à la demande",
        "Find the pull request in PRs & Issues": "Trouver la pull request dans PR et tickets",
        "Read the connected source": "Lire la source connectée",
        "Read the pull request head": "Lire la tête de la pull request",
        "Prepare the selected pull request": "Préparer la pull request choisie",
        "Quick review": "Revue rapide",
        "For each file": "Pour chaque fichier",
        "Analyze the file": "Analyser le fichier",
        "Review the analysis": "Relire l’analyse",
        "Repeat until it passes": "Répéter jusqu’à la réussite",
        "Repair the task": "Réparer la tâche",
        "Check the fix": "Vérifier la correction",
        "Review the last fix": "Relire la dernière correction",
        "Classify the issue": "Classer le ticket",
        "If this is a bug": "Si c’est un bug",
        "Fix the bug": "Corriger le bug",
        "Draft a reply": "Rédiger une réponse",
        "Prepare the morning digest": "Préparer le point du matin",
        "Tell me about it": "Me prévenir",
        "Deploy the exact commit": "Déployer ce commit précis",
        "Tell me the agent needs input": "Me dire que l’agent attend une réponse",
        "Summarize this session": "Résumer cette session",
        "Memory upkeep": "Entretien de la mémoire",
        "Install dependencies in a new worktree": "Installer les dépendances dans un nouveau worktree",
        "Run the tests": "Lancer les tests",
        "Read the deployed service drift": "Lire les écarts du service déployé",
        "Run the service job": "Lancer la tâche du service",
        "Verify the exact backup snapshot": "Vérifier cet instantané de sauvegarde précis",
        "Read the current backup target": "Lire la destination de sauvegarde actuelle",
        "Back up the configured data": "Sauvegarder les données configurées",
        "Verify every returned snapshot": "Vérifier chaque instantané renvoyé",
        "Verify this backup snapshot": "Vérifier cet instantané de sauvegarde",
        "Apply the chosen retention policy": "Appliquer la durée de conservation choisie",
        "Read the Environment Domains": "Lire les domaines de l’environnement",
        "Move this stateless app without Domains": "Déplacer cette app sans état ni domaine",
        "Select the destination and retain the source": "Choisir la destination et garder la source",
        "Prepare destination reference grants": "Préparer les accès de la destination",
        "Deploy the exact source receipt revision": "Déployer la révision exacte de la source",
        "Verify the settled destination": "Vérifier la destination stabilisée",
        "Read the destination primary service": "Lire le service principal de la destination",
        "Verify the observed destination service": "Vérifier le service de destination observé",
        "Check the destination health once": "Vérifier une fois la santé de la destination",
        "Retire the source only after current healthy evidence": "Retirer la source après une preuve de bonne santé",
        "Retire only the replaced Machine and retain its data": "Retirer seulement la machine remplacée et garder ses données",
        "Detach the source after teardown proof": "Détacher la source après preuve du démontage",
        "Read the source link after teardown": "Lire le lien de la source après le démontage",
        "Find the exact retained source link": "Trouver le lien conservé de la source",
        "Detach the reviewed source link": "Détacher le lien vérifié de la source",
        "Complete Move with source teardown proof": "Terminer le déplacement avec preuve du démontage",
        "Source retained": "Source conservée",
        "Use every reviewed writer slot": "Utiliser chaque emplacement d’écriture vérifié",
        "Seal the source backup credential for the destination Machine": "Sceller l’accès de sauvegarde pour la machine de destination",
        "Quiesce this source writer": "Suspendre les écritures de cette source",
        "Observe this source writer stopped": "Vérifier l’arrêt des écritures de la source",
        "Capture the final backup with source writes quiesced": "Faire la sauvegarde finale, écritures suspendues",
        "Restore only the reviewed final data source": "Restaurer seulement la source finale vérifiée",
        "Select the reviewed backup source": "Choisir la source de sauvegarde vérifiée",
        "Verify the exact final snapshot": "Vérifier l’instantané final précis",
        "Resume source": "Reprendre la source",
        "Resume this source writer": "Reprendre les écritures de cette source",
        "Observe source writer running": "Vérifier la reprise des écritures",
        "Check source recovery": "Vérifier la reprise de la source",
        "Needs decision": "Décision requise",
        "Prepare the destination restore": "Préparer la restauration à destination",
        "Restore the verified final snapshot": "Restaurer l’instantané final vérifié",
        "Read the exact destination service": "Lire le service de destination précis",
        "Verify current serving health": "Vérifier la santé actuelle du service",
        "Accept the restore without its integrity check": "Accepter la restauration sans contrôle d’intégrité",
        "Apply the reviewed Connect and definition change": "Appliquer le changement vérifié de Connect et de la définition",
        "Deploy the app against the restored data": "Déployer l’app sur les données restaurées",
        "Retire only explicitly reviewed source resources": "Retirer seulement les ressources vérifiées de la source",
        "Check whether the Action returned a result": "Vérifier si l’Action a renvoyé un résultat",
        "Ignore another backup source": "Ignorer une autre source de sauvegarde",
        "Recover a missing final source snapshot": "Récupérer un instantané final manquant",
        "Review source writers": "Relire les écritures de la source",
        "Restore and check the retained drill Environment": "Restaurer et vérifier l’environnement d’exercice",
        "Read the isolated Environment services": "Lire les services de l’environnement isolé",
        "Start the retained drill services": "Démarrer les services d’exercice conservés",
        "Start this drill service": "Démarrer ce service d’exercice",
        "Verify the exact source snapshot": "Vérifier l’instantané source précis",
        "Prepare restore into the isolated Environment": "Préparer la restauration dans l’environnement isolé",
        "Restore this recovery point": "Restaurer ce point de récupération",
        "Read current health and backup facts": "Lire l’état de santé et des sauvegardes",
        "Read Project readiness": "Lire l’état de préparation du projet",
        "Read each selected backup Automation": "Lire chaque automatisation de sauvegarde choisie",
        "Read the saved schedule and its next due time": "Lire la planification et la prochaine échéance",
        "Read actual backup run summaries": "Lire les résumés des sauvegardes effectuées",
        "Check whether updates require a restart": "Vérifier si les mises à jour exigent un redémarrage",
        "Restart when needed": "Redémarrer si nécessaire",
        "Investigate the failed checks": "Examiner les vérifications en échec",
        "Review an active pull request": "Relire une pull request active",
        "Choose the review composition": "Choisir la composition de la revue",
        "Standard review": "Revue standard",
        "Check dependencies": "Vérifier les dépendances",
        "Investigate the issue": "Examiner le ticket",
        "File follow-up tasks": "Créer les tâches de suivi",
        "Review with the selected steps": "Relire avec les étapes choisies",
        "Review the repository": "Relire le dépôt",
        "Read the Task": "Lire la tâche",
        "Start a work Session": "Démarrer une session de travail",
        "Claim the Task": "Prendre la tâche",
        "Work the claimed Task": "Traiter la tâche prise",
        "Fix the issue": "Corriger le problème",
        "Get an independent review": "Obtenir une revue indépendante",
        "Push the feature branch": "Pousser la branche de fonctionnalité",
        "Open a pull request": "Ouvrir une pull request",
        "Investigate": "Enquêter",
        "Watch CI": "Surveiller la CI",
        "Check the incident pull request": "Vérifier la pull request de l’incident",
        "Check CI status": "Vérifier l’état de la CI",
        "If nothing needs attention": "Si rien ne demande d’attention",
        "Nothing to do": "Rien à faire",
        "Investigate failing CI checks": "Examiner les vérifications CI en échec",
        "Check Sentry regressions": "Vérifier les régressions Sentry",
        "Triage Sentry regression": "Trier la régression Sentry",
        "Check deployment health": "Vérifier la santé du déploiement",
        "Diagnose deployment health issue": "Diagnostiquer le problème de santé du déploiement",
        "Check dependency advisories": "Vérifier les avis sur les dépendances",
        "Assess dependency advisories": "Évaluer les avis sur les dépendances",
        "Check flaky test runs": "Vérifier les tests instables",
        "Collect flaky-test evidence": "Réunir les preuves de tests instables",
        "Tell me the session is blocked": "Me dire que la session est bloquée",
        "Read pending session requests": "Lire les demandes en attente de la session",
        "If there is no triggering question": "S’il n’y a pas de question déclenchante",
        "Nothing to triage": "Rien à trier",
        "Triage the pending question": "Trier la question en attente",
        "If the classifier abstains": "Si le classement s’abstient",
        "Record the classifier’s decision": "Noter la décision du classement",
        "Leave decision for the person": "Laisser la décision à la personne",
        "Abstained for human decision": "Abstention, décision humaine",
        "Answer within approval profile bounds": "Répondre dans les limites du profil d’approbation",
        "Classify arrived file urgency": "Classer l’urgence du fichier arrivé",
        "If the file should be ignored": "Si le fichier doit être ignoré",
        "Ignore arrived file": "Ignorer le fichier arrivé",
        "Summarize the arrived file": "Résumer le fichier arrivé",
        "Send arrived-file summary": "Envoyer le résumé du fichier arrivé",
        "Project readiness": "État de préparation du projet",
        "Last started backup runs": "Dernières sauvegardes lancées",
        "Enabled schedules and next due": "Planifications actives et prochaines échéances",
        "Leave the Task for review": "Laisser la tâche à relire",
        "Release the Task claim": "Libérer la tâche",
        "Check whether the Run opened a pull request": "Vérifier si l’exécution a ouvert une pull request",
        "Settle the Task claim": "Régler la prise en charge de la tâche",
        "Read the retained drill services after the check": "Lire les services d’exercice conservés après la vérification",
        "Stop this drill service": "Arrêter ce service d’exercice",
        "Stop the isolated Environment and retain its data": "Arrêter l’environnement isolé et garder ses données",
        "Check this recovery point": "Vérifier ce point de récupération",
        "Check the result: {step}": "Vérifier le résultat : {step}",
    },
} satisfies BundledContentTexts;

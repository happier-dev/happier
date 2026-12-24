import type { BundledContentTexts } from './en';

export const bundledContentEs = {
    bundledPlugins: {
        backupDestinations: {
            name: "Destinos de copia de seguridad",
        },
        botTemplates: {
            name: "Plantillas de bots",
            description: "Bots listos para usar, de Happier.",
        },
        cloudflareAiGateway: {
            description: "Usa Cloudflare AI Gateway con un token de la pasarela de la cuenta; para Claude también se usa tu propia clave de API de Anthropic.",
        },
        customAcp: {
            name: "Agente ACP personalizado",
        },
        deepseek: {
            description: "Usa modelos de DeepSeek con agentes compatibles con Anthropic u OpenAI.",
        },
        deployCloudflare: {
            name: "Despliegues en Cloudflare",
        },
        deploymentNeon: {
            name: "Despliegues en Neon",
        },
        deploymentRailway: {
            name: "Bases de datos de Railway",
        },
        deploymentSupabase: {
            name: "Despliegues en Supabase",
        },
        deploymentTemplates: {
            name: "Plantillas de despliegue",
        },
        kiro: {
            description: "Agente de programación Kiro.",
        },
        klipy: {
            description: "Busca y comparte GIF de KLIPY como enlaces.",
        },
        langMarkdown: {
            description: "Enlaces, títulos, referencias y diagnósticos de Markdown en la máquina del espacio de trabajo.",
        },
        langTypescript: {
            description: "Asistencia para TypeScript y JavaScript en la máquina del espacio de trabajo.",
        },
        langWeb: {
            name: "Lenguajes web",
            description: "Asistencia para JSON, CSS, SCSS, Less y HTML en la máquina del espacio de trabajo.",
        },
        lmstudio: {
            description: "Usa modelos servidos localmente por LM Studio 0.4.1 o posterior.",
        },
        machineRecipes: {
            name: "Recetas de máquina",
            description: "Software a elegir para configurar una máquina.",
            recipes: {
                automaticSecurityUpdates: {
                    title: "Actualizaciones de seguridad automáticas",
                    description: "Aplica las actualizaciones de seguridad del sistema según el calendario de la distribución, sin reiniciar automáticamente.",
                },
                sshHardening: {
                    title: "Refuerzo de SSH",
                    description: "Acceso de administrador solo con clave, sin inicio de sesión root ni reenvío. Se mantienen el puerto SSH y la política PAM del sistema.",
                },
                sshFail2ban: {
                    title: "Bloqueos de SSH",
                    description: "Vigila los inicios de sesión SSH fallidos y los bloqueos repetidos mientras SSH sea público. Revisa cada intento y cada plazo.",
                },
                auditLogging: {
                    title: "Registro de auditoría",
                    description: "Registra los cambios en cuentas, SSH y reglas de sudo. Las reglas de auditoría existentes se mantienen.",
                },
                boundedJournal: {
                    title: "Registro limitado",
                    description: "Conserva los registros del sistema dentro del tamaño que elijas.",
                },
                tailscaleServer: {
                    title: "Servidor Tailscale",
                    description: "Instala el paquete firmado del fabricante, desconecta el perfil actual y se autentica con la clave guardada elegida. Sin nodo de salida ni rutas anunciadas.",
                },
                dockerEngine: {
                    description: "Para entornos aislados se recomienda Docker sin root. El acceso por el grupo de Docker funciona, pero equivale casi a ser administrador.",
                },
                railpack: {
                    description: "Prepara compilaciones a partir de repositorios en una máquina Linux con Docker.",
                },
                cloudflared: {
                    description: "Crea URL de prueba públicas y temporales para los servicios de esta máquina.",
                },
                coolify: {
                    description: "Despliega y gestiona tus apps desde tu propio servidor.",
                },
                dokploy: {
                    description: "Despliega y gestiona tus apps desde tu propio servidor.",
                },
                caddy: {
                    description: "Sirve tus apps por HTTPS.",
                },
                coder: {
                    description: "Aloja un servidor Coder para tus espacios de desarrollo.",
                },
                firewall: {
                    title: "Cortafuegos",
                    description: "Bloquea las conexiones entrantes en los puertos que dejes cerrados.",
                },
                binfmtQemu: {
                    title: "Emulación de compilación",
                    description: "Compila para otras arquitecturas Linux en esta máquina. Las compilaciones emuladas son más lentas.",
                },
                backupReceiver: {
                    title: "Receptor de copias de seguridad",
                    description: "Un acceso privado al que otra máquina envía sus copias. Al quitarlo se conservan todas las copias.",
                },
                journalReader: {
                    title: "Leer registros del sistema",
                    description: "Permite que Happier lea los registros del sistema de esta máquina. Los agentes no tienen acceso directo. Reinicia Happier para activarlo.",
                },
                installPackage: {
                    title: "Instalar un paquete por su nombre",
                    description: "Cualquier otra cosa, por su nombre exacto en apt, dnf, Homebrew o WinGet.",
                },
                googleChrome: {
                    description: "El navegador para agentes que prueban sitios y hacen capturas.",
                },
                fonts: {
                    title: "Fuentes",
                    description: "Fuentes para que las capturas y páginas se lean bien.",
                },
                ffmpeg: {
                    description: "Graba, convierte y corta audio y vídeo.",
                },
                virtualDisplay: {
                    title: "Pantalla virtual",
                    description: "Un escritorio para bots que necesitan una pantalla. Solo arranca cuando uno la pide.",
                },
                browserBotV1: {
                    title: "Bot de navegador",
                    description: "Chrome y fuentes, para que un bot navegue y haga capturas. Añade «Pantalla virtual» si necesita un escritorio.",
                },
                secureWebHostV1: {
                    title: "Servidor web seguro",
                    description: "Actualizaciones de seguridad, SSH solo con clave y bloqueos, auditoría y registros limitados, Docker, Caddy y un cortafuegos abierto para SSH y la web.",
                },
                privateBoxV1: {
                    title: "Máquina privada",
                    description: "Actualizaciones de seguridad, SSH solo con clave, registros limitados, Tailscale con una clave guardada que elijas y un cortafuegos abierto solo para SSH.",
                },
                productionWebServerV1: {
                    title: "Servidor web de producción",
                    description: "Instala Docker y Caddy en un servidor web seguro. Añade Uptime Kuma desde el catálogo de apps si quieres tu propia monitorización.",
                },
            },
        },
        minimax: {
            description: "Usa modelos de MiniMax con agentes compatibles, en el punto de acceso global o el de China.",
        },
        ollama: {
            description: "Conecta con modelos locales de Ollama y de Ollama Cloud.",
        },
        onepassword: {
            description: "Vincula campos de secretos guardados con 1Password, los usa y prueba las bóvedas con la CLI de 1Password en esta máquina.",
        },
        openaiModels: {
            description: "Usa modelos de la API de OpenAI con una clave guardada.",
        },
        openrouter: {
            description: "Usa modelos de OpenRouter con una conexión de proveedor o una pasarela gestionada.",
        },
        outboundNotify: {
            name: "Notificaciones salientes",
            description: "Envía notificaciones a ntfy, Teams Workflows, Mattermost, Gotify y Pushover.",
        },
        reviewCoderabbit: {
            name: "Motor de revisión CodeRabbit",
            description: "Usa CodeRabbit solo para revisar código.",
        },
        reviewDeepsec: {
            name: "Motor de revisión DeepSec",
            description: "Usa DeepSec para revisiones de código y de seguridad.",
        },
        reviewPanels: {
            description: "Revisiones de código con uno o varios revisores en la máquina seleccionada.",
        },
        reviewSlices: {
            description: "Revisa partes de un repositorio con pruebas y puede reanudarse.",
        },
        scmGit: {
            name: "Control de versiones con Git",
            description: "Compatibilidad local con Git, de Happier.",
            backend: "Repositorios Git locales.",
        },
        scmSapling: {
            name: "Control de versiones con Sapling",
            description: "Compatibilidad local con Sapling, de Happier, con funciones limitadas y verificadas.",
            backend: "Control de versiones local con Sapling.",
        },
        seoDataforseo: {
            description: "Lee métricas de palabras clave, resultados de búsqueda y backlinks con tus credenciales de DataForSEO.",
            skills: {
                keywordResearch: "Usa Search Console y DataForSEO para priorizar oportunidades de búsqueda de un producto.",
            },
        },
        seo: {
            name: "SEO y crecimiento",
            description: "Rastrea sitios, audita el SEO técnico y mide el rendimiento en Search Console.",
            workflows: {
                crawlAfterDeploy: {
                    title: "Rastrear un sitio tras un despliegue",
                    description: "Compara el sitio con el último rastreo correcto y avisa de regresiones críticas.",
                },
                seoDeployImpactLearning: {
                    title: "Aprender de los últimos despliegues de SEO",
                    description: "Revisa las páginas cambiadas entre 14 y 28 días después del despliegue y guarda conclusiones editables.",
                },
            },
            skills: {
                seoGrowth: "Audita un sitio y prioriza mejoras de SEO con el rastreo y los datos de Search Console en Happier.",
                seoRegressions: "Rastrea una regresión de búsqueda tras un despliegue y prepara una corrección verificada.",
                productMarketing: "Crea y mantiene el contexto de marketing compartido de un repositorio.",
            },
        },
        vercelAiGateway: {
            description: "Usa modelos de Vercel AI Gateway con una sola conexión de proveedor.",
        },
        zai: {
            description: "Usa modelos de Z.AI Coding Plan con agentes compatibles.",
        },
    },
    builtInSkills: {
        happier: "Usar Happier desde esta sesión",
        deploy: "Preparar y publicar despliegues, comprobar su resultado y estado, o diagnosticar un despliegue fallido en Happier",
        workflows: "Crear o editar tus flujos de trabajo, ejecutar uno una sola vez, configurar activadores y ubicación, o diagnosticar y reparar una ejecución fallida en Happier",
        hatchPet: "Crear, reparar, validar y añadir una mascota animada a partir de una idea o una imagen",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "Vigila la disponibilidad de tus sitios y servicios.",
            },
            healthchecks: {
                description: "Detecta cuándo una tarea programada deja de dar señales.",
            },
            ntfy: {
                description: "Ejecuta un servicio de notificaciones push.",
            },
            chrome: {
                description: "Un navegador para probar sitios y hacer capturas.",
            },
            coolify: {
                description: "Despliega tus apps desde tu propio servidor.",
            },
            dokploy: {
                description: "Despliega tus apps desde tu propio servidor, con Dokploy.",
            },
            playwrightMcp: {
                description: "Deja que un agente recorra tu sitio en un navegador real.",
                reason: "El agente recorre tu sitio mientras sigues el mismo servidor de desarrollo en la vista previa del navegador.",
            },
            webappTesting: {
                description: "Enseña a tu agente a probar apps web locales.",
            },
            frontendDesign: {
                description: "Consejos para diseñar y crear interfaces web con personalidad.",
            },
            goose: {
                description: "Prueba otro agente de programación de código abierto.",
            },
            mistralVibe: {
                description: "Prueba el agente de programación de Mistral.",
            },
            deepseekProvider: {
                description: "Conecta modelos de DeepSeek con un agente compatible.",
            },
            ollamaProvider: {
                description: "Conecta con modelos servidos por Ollama.",
            },
            ollamaCloudProvider: {
                description: "Conecta con modelos alojados por Ollama mediante una clave de API de Ollama.",
            },
            supabaseMcp: {
                description: "Da a un agente herramientas para un proyecto de Supabase conectado.",
            },
            postgresBestPractices: {
                description: "Consejos sobre esquemas, seguridad y consultas de Postgres, mantenidos por Supabase.",
            },
            sentryPlugin: {
                description: "Lleva los errores de Sentry a «PR e incidencias» de Happier.",
            },
            sentryMcp: {
                description: "Deja que un agente consulte errores e incidencias.",
            },
            glitchtip: {
                description: "Ejecuta una app de seguimiento de errores en tu servidor.",
            },
            ffmpeg: {
                description: "Graba, convierte y corta audio y vídeo.",
            },
            notoSans: {
                description: "Fuentes para subtítulos y capturas.",
            },
            python: {
                description: "Un entorno Python para tus scripts de procesamiento multimedia.",
            },
            context7Plugin: {
                description: "Documentación actualizada de bibliotecas para tu agente, de Upstash.",
                reason: "La importación de plugins lleva este plugin de Claude Code a todos tus agentes, con su servidor MCP.",
            },
            codeReviewSkill: {
                description: "La habilidad de revisión de código de Matt Pocock para tus agentes.",
                reason: "Añádela a las sesiones que revisan tus pull requests en Revisiones.",
            },
            n8n: {
                description: "Automatiza flujos en un servidor propio.",
                reason: "Despliegues lo instala en la máquina que elijas y muestra cada servicio antes de arrancar.",
            },
            cline: {
                description: "Ejecuta el agente de programación Cline en tus máquinas.",
                reason: "Cualquier agente ACP funciona en Happier junto a Claude Code y Codex, en tus propias máquinas.",
            },
        },
        categories: {
            monitoring: {
                title: "Monitorización",
                description: "Entérate cuando un sitio o una tarea programada te necesite.",
            },
            browserTesting: {
                title: "Pruebas en el navegador",
                description: "Deja que los agentes abran, prueben y capturen tu sitio.",
            },
            codingAgentsModels: {
                title: "Agentes de programación y modelos",
                description: "Más agentes, y más modelos para ellos.",
            },
            databases: {
                title: "Bases de datos",
                description: "Trabaja con tus datos y obtén mejores esquemas y consultas de tu agente.",
            },
            errorTracking: {
                title: "Seguimiento de errores",
                description: "Mira qué se rompió y deja que un agente lo investigue.",
            },
            videoTools: {
                title: "Herramientas de vídeo",
                description: "Lo que necesita una máquina para grabar, subtitular y cortar vídeo.",
            },
        },
        jobs: {
            down: {
                title: "Saber cuándo se cae mi sitio",
                description: "Recibe un aviso cuando algo deje de responder y deja que un agente averigüe por qué.",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "Vigilar sitios y tareas programadas",
                    },
                    runANotificationService: {
                        title: "Ejecutar un servicio de notificaciones",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "Consultar errores durante una investigación",
                    },
                },
            },
            browser: {
                title: "Dar a los agentes un navegador real",
                description: "Un navegador, una herramienta MCP y una habilidad de pruebas para trabajar en la web.",
                groups: {
                    browserSoftware: {
                        title: "Software de navegador",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "Dejar que un agente maneje el navegador",
                    },
                    testALocalWebApp: {
                        title: "Probar una app web local",
                    },
                },
            },
            agent: {
                title: "Probar otro agente de programación",
                description: "Añade otro agente o conecta más modelos a los que ya usas.",
                groups: {
                    codingAgents: {
                        title: "Agentes de programación",
                    },
                    optionalModelConnections: {
                        title: "Conexiones de modelos opcionales",
                        description: "Elige solo un proveedor compatible con el agente seleccionado.",
                    },
                },
            },
            db: {
                title: "Ejecutar una base de datos y hacer copias",
                description: "Ejecuta Postgres, conecta un proyecto de Supabase y deja que tu agente ayude con esquemas y consultas.",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Ejecutar Postgres y hacer copias",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "Consultar un proyecto de Supabase conectado",
                    },
                    designAndTunePostgres: {
                        title: "Diseñar y ajustar Postgres",
                    },
                },
            },
            errors: {
                title: "Seguir los errores de mi app",
                description: "Lleva los errores a Happier, deja que un agente los revise o ejecuta una app de seguimiento de errores.",
                groups: {
                    errorsInHappier: {
                        title: "Errores en Happier",
                    },
                    errorsAnAgentCanInspect: {
                        title: "Errores que un agente puede revisar",
                    },
                    runAnErrortrackingApp: {
                        title: "Ejecutar una app de seguimiento de errores",
                    },
                },
            },
            media: {
                title: "Grabar y editar vídeo",
                description: "Todo lo que necesita una máquina para grabar, subtitular y cortar vídeo.",
                groups: {
                    recordAndEditMedia: {
                        title: "Grabar y editar contenido multimedia",
                    },
                    renderCaptions: {
                        title: "Generar subtítulos",
                    },
                    runMediaprocessingScripts: {
                        title: "Ejecutar scripts de procesamiento multimedia",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "Responder a la solicitud",
        "Find the pull request in PRs & Issues": "Buscar la pull request en PR e incidencias",
        "Read the connected source": "Leer la fuente conectada",
        "Read the pull request head": "Leer el estado de la pull request",
        "Prepare the selected pull request": "Preparar la pull request elegida",
        "Quick review": "Revisión rápida",
        "For each file": "Para cada archivo",
        "Analyze the file": "Analizar el archivo",
        "Review the analysis": "Revisar el análisis",
        "Repeat until it passes": "Repetir hasta que funcione",
        "Repair the task": "Reparar la tarea",
        "Check the fix": "Comprobar la corrección",
        "Review the last fix": "Revisar la última corrección",
        "Classify the issue": "Clasificar la incidencia",
        "If this is a bug": "Si es un error",
        "Fix the bug": "Corregir el error",
        "Draft a reply": "Redactar una respuesta",
        "Prepare the morning digest": "Preparar el resumen de la mañana",
        "Tell me about it": "Avisarme",
        "Deploy the exact commit": "Desplegar ese commit exacto",
        "Tell me the agent needs input": "Avisarme de que el agente necesita respuesta",
        "Summarize this session": "Resumir esta sesión",
        "Memory upkeep": "Cuidado de la memoria",
        "Install dependencies in a new worktree": "Instalar dependencias en un worktree nuevo",
        "Run the tests": "Ejecutar las pruebas",
        "Read the deployed service drift": "Leer las diferencias del servicio desplegado",
        "Run the service job": "Ejecutar el trabajo del servicio",
        "Verify the exact backup snapshot": "Verificar esa instantánea exacta",
        "Read the current backup target": "Leer el destino de copia actual",
        "Back up the configured data": "Copiar los datos configurados",
        "Verify every returned snapshot": "Verificar cada instantánea devuelta",
        "Verify this backup snapshot": "Verificar esta instantánea",
        "Apply the chosen retention policy": "Aplicar la retención elegida",
        "Read the Environment Domains": "Leer los dominios del entorno",
        "Move this stateless app without Domains": "Mover esta app sin estado ni dominios",
        "Select the destination and retain the source": "Elegir el destino y conservar el origen",
        "Prepare destination reference grants": "Preparar los accesos del destino",
        "Deploy the exact source receipt revision": "Desplegar la revisión exacta del origen",
        "Verify the settled destination": "Verificar el destino ya estable",
        "Read the destination primary service": "Leer el servicio principal del destino",
        "Verify the observed destination service": "Verificar el servicio de destino observado",
        "Check the destination health once": "Comprobar una vez la salud del destino",
        "Retire the source only after current healthy evidence": "Retirar el origen solo con prueba de buena salud",
        "Retire only the replaced Machine and retain its data": "Retirar solo la máquina sustituida y conservar sus datos",
        "Detach the source after teardown proof": "Separar el origen tras probar el desmontaje",
        "Read the source link after teardown": "Leer el enlace del origen tras el desmontaje",
        "Find the exact retained source link": "Buscar el enlace conservado del origen",
        "Detach the reviewed source link": "Separar el enlace revisado del origen",
        "Complete Move with source teardown proof": "Terminar el traslado con prueba del desmontaje",
        "Source retained": "Origen conservado",
        "Use every reviewed writer slot": "Usar cada puesto de escritura revisado",
        "Seal the source backup credential for the destination Machine": "Sellar el acceso de copia para la máquina de destino",
        "Quiesce this source writer": "Pausar las escrituras de este origen",
        "Observe this source writer stopped": "Comprobar que el origen dejó de escribir",
        "Capture the final backup with source writes quiesced": "Hacer la copia final con las escrituras en pausa",
        "Restore only the reviewed final data source": "Restaurar solo el origen final revisado",
        "Select the reviewed backup source": "Elegir el origen de copia revisado",
        "Verify the exact final snapshot": "Verificar la instantánea final exacta",
        "Resume source": "Reanudar el origen",
        "Resume this source writer": "Reanudar las escrituras de este origen",
        "Observe source writer running": "Comprobar que el origen vuelve a escribir",
        "Check source recovery": "Comprobar la recuperación del origen",
        "Needs decision": "Necesita una decisión",
        "Prepare the destination restore": "Preparar la restauración en el destino",
        "Restore the verified final snapshot": "Restaurar la instantánea final verificada",
        "Read the exact destination service": "Leer el servicio de destino exacto",
        "Verify current serving health": "Verificar la salud actual del servicio",
        "Accept the restore without its integrity check": "Aceptar la restauración sin control de integridad",
        "Apply the reviewed Connect and definition change": "Aplicar el cambio revisado de Connect y la definición",
        "Deploy the app against the restored data": "Desplegar la app con los datos restaurados",
        "Retire only explicitly reviewed source resources": "Retirar solo los recursos revisados del origen",
        "Check whether the Action returned a result": "Comprobar si la Action devolvió un resultado",
        "Ignore another backup source": "Ignorar otro origen de copia",
        "Recover a missing final source snapshot": "Recuperar una instantánea final que falta",
        "Review source writers": "Revisar las escrituras del origen",
        "Restore and check the retained drill Environment": "Restaurar y comprobar el entorno de simulacro",
        "Read the isolated Environment services": "Leer los servicios del entorno aislado",
        "Start the retained drill services": "Iniciar los servicios de simulacro conservados",
        "Start this drill service": "Iniciar este servicio de simulacro",
        "Verify the exact source snapshot": "Verificar la instantánea de origen exacta",
        "Prepare restore into the isolated Environment": "Preparar la restauración en el entorno aislado",
        "Restore this recovery point": "Restaurar este punto de recuperación",
        "Read current health and backup facts": "Leer el estado de salud y de las copias",
        "Read Project readiness": "Leer la preparación del proyecto",
        "Read each selected backup Automation": "Leer cada automatización de copia elegida",
        "Read the saved schedule and its next due time": "Leer la programación y su próxima fecha",
        "Read actual backup run summaries": "Leer los resúmenes de las copias hechas",
        "Check whether updates require a restart": "Comprobar si las actualizaciones piden reinicio",
        "Restart when needed": "Reiniciar si hace falta",
        "Investigate the failed checks": "Investigar las comprobaciones fallidas",
        "Review an active pull request": "Revisar una pull request activa",
        "Choose the review composition": "Elegir la composición de la revisión",
        "Standard review": "Revisión estándar",
        "Check dependencies": "Comprobar las dependencias",
        "Investigate the issue": "Investigar la incidencia",
        "File follow-up tasks": "Crear tareas de seguimiento",
        "Review with the selected steps": "Revisar con los pasos elegidos",
        "Review the repository": "Revisar el repositorio",
        "Read the Task": "Leer la tarea",
        "Start a work Session": "Iniciar una sesión de trabajo",
        "Claim the Task": "Asumir la tarea",
        "Work the claimed Task": "Trabajar en la tarea asumida",
        "Fix the issue": "Corregir el problema",
        "Get an independent review": "Pedir una revisión independiente",
        "Push the feature branch": "Enviar la rama de la función",
        "Open a pull request": "Abrir una pull request",
        "Investigate": "Investigar",
        "Watch CI": "Vigilar la CI",
        "Check the incident pull request": "Comprobar la pull request del incidente",
        "Check CI status": "Comprobar el estado de la CI",
        "If nothing needs attention": "Si nada necesita atención",
        "Nothing to do": "Nada que hacer",
        "Investigate failing CI checks": "Investigar las comprobaciones de CI fallidas",
        "Check Sentry regressions": "Comprobar regresiones de Sentry",
        "Triage Sentry regression": "Clasificar la regresión de Sentry",
        "Check deployment health": "Comprobar la salud del despliegue",
        "Diagnose deployment health issue": "Diagnosticar el problema del despliegue",
        "Check dependency advisories": "Comprobar avisos de dependencias",
        "Assess dependency advisories": "Valorar los avisos de dependencias",
        "Check flaky test runs": "Comprobar pruebas inestables",
        "Collect flaky-test evidence": "Reunir datos de pruebas inestables",
        "Tell me the session is blocked": "Avisarme de que la sesión está bloqueada",
        "Read pending session requests": "Leer las solicitudes pendientes de la sesión",
        "If there is no triggering question": "Si no hay una pregunta que lo active",
        "Nothing to triage": "Nada que clasificar",
        "Triage the pending question": "Clasificar la pregunta pendiente",
        "If the classifier abstains": "Si la clasificación se abstiene",
        "Record the classifier’s decision": "Anotar la decisión de la clasificación",
        "Leave decision for the person": "Dejar la decisión a la persona",
        "Abstained for human decision": "Abstención: decide una persona",
        "Answer within approval profile bounds": "Responder dentro del perfil de aprobación",
        "Classify arrived file urgency": "Clasificar la urgencia del archivo recibido",
        "If the file should be ignored": "Si el archivo debe ignorarse",
        "Ignore arrived file": "Ignorar el archivo recibido",
        "Summarize the arrived file": "Resumir el archivo recibido",
        "Send arrived-file summary": "Enviar el resumen del archivo recibido",
        "Project readiness": "Preparación del proyecto",
        "Last started backup runs": "Últimas copias iniciadas",
        "Enabled schedules and next due": "Programaciones activas y próximas fechas",
        "Leave the Task for review": "Dejar la tarea para revisar",
        "Release the Task claim": "Liberar la tarea",
        "Check whether the Run opened a pull request": "Comprobar si la ejecución abrió una pull request",
        "Settle the Task claim": "Cerrar la asignación de la tarea",
        "Read the retained drill services after the check": "Leer los servicios de simulacro tras la comprobación",
        "Stop this drill service": "Detener este servicio de simulacro",
        "Stop the isolated Environment and retain its data": "Detener el entorno aislado y conservar sus datos",
        "Check this recovery point": "Comprobar este punto de recuperación",
        "Check the result: {step}": "Comprobar el resultado: {step}",
    },
} satisfies BundledContentTexts;

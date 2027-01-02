import { workflowRunRoleTranslationsEnglish as workflowRunRoleTranslations } from './workflowRunRoleTranslations.shared';


import { workflowRunCompositionTranslationsEnglish as workflowRunCompositionTranslations } from './workflowRunCompositionTranslations.shared';



export type Copy = typeof en;



export const en = {
    ...workflowRunRoleTranslations.en,
    ...workflowRunCompositionTranslations.en,
    shortcutStarts: 'starts',
    runPattern: 'Run…', runPatternTitle: 'Run a pattern', allPatterns: 'All patterns', anotherRound: 'Another round',
    computerStaysOn: 'The machine this start got stays on. If you choose another place, you can stop or delete it.',
    chooseOwnMachine: 'Choose one of my Machines',
    accountOnlyStep: ({ step }: { step: string }) => `Step “${step}” needs your Account. Choose one of your own computers with Full access.`,
    codeStepTools: ({ steps, count }: { steps: string; count: number }) => `${count === 1 ? `Step “${steps}” uses` : `The steps ${steps} use`} tools that don’t work with Restricted access. Choose your own computer or one with Full access.`,
    answerCount: ({ count }: { count: number }) => count === 1 ? '1 answer' : `${count} answers`,
    participantTitle: 'Choose who takes part', participantSearch: 'Find a session or model', participantSession: 'Each answers with its own setup', participantModel: ({ agent, machine }: { agent: string; machine: string }) => `New ${agent} session on ${machine}`, participantDone: 'Done', choicesFailed: 'Couldn’t load the choices', choicesNeedOwnComputer: 'Turn on one of your own computers to load these choices.', choicesNeedField: ({ field }: { field: string }) => `Choose ${/^[aeiou]/i.test(field) ? 'an' : 'a'} ${field} first`,
    workflow: 'Workflow', inputs: 'Inputs', start: 'Start', starting: 'Starting…', stillStarting: 'Still starting…',
    retry: { action: 'Try again', start: 'Couldn’t confirm this Run started. Try again re-sends this exact request; it won’t start twice.', runAgain: 'Couldn’t confirm Run again started. Try again re-sends this exact request; it won’t start twice.', anotherRound: 'Couldn’t confirm Another round started. Try again re-sends this exact request; it won’t start twice.' },
    needed: ({ count }: { count: number }) => `Inputs · ${count} needed`,
    neededNamed: ({ name }: { name: string }) => `Inputs · ${name} needed`,
    inputNeeded: ({ name }: { name: string }) => `${name} needed`,
    minimumItems: ({ name, count }: { name: string; count: number }) => `${name} (at least ${count})`,
    copyNeedsFullAccess: 'Copy once can’t bring the folder to a computer with Restricted access. Choose one with Full access, or Git clone if the folder uses Git. Or choose No folder to run with no files.',
    copyOnlyToOwnComputers: 'Copy once can’t bring the folder to another person’s computer when a trigger starts this workflow. Choose one of your own computers, or Git clone if the folder uses Git. Or choose No folder to run with no files.',
    copySourceOffline: ({ machine }: { machine: string }) => `Bring ${machine} online to copy the folder.`,
    computerOffline: ({ machine }: { machine: string }) => `${machine} is offline. You can start this once it’s back online.`,
    tests: {
        title: 'Tests to run', choose: 'Choose tests…', search: 'Search tests', failed: 'Only what failed last time', atLeastOne: 'At least one test',
        runFailed: 'Run failed tests again',
        changedFiles: 'Tests for the changed files', changedFilesNote: 'A start without a pull request runs all tests.',
        some: ({ count }: { count: number }) => count === 1 ? '1 test' : `${count} tests`,
        all: ({ count }: { count: number }) => `All ${count} tests`,
        chosen: ({ chosen, total }: { chosen: number; total: number }) => `${chosen} of ${total} tests`,
    },
    addToStart: ({ name }: { name: string }) => `${name} needed to start`,
    required: 'Required to start', preview: 'What it will do', unsaved: 'Includes unsaved edits',
    remove: 'Return to a plain session', search: 'Find a pattern', builtin: 'Built-in', library: 'Your library',
    noInputs: 'No inputs needed', needsSession: 'Needs a session', asksFor: ({ names }: { names: string }) => `Asks for ${names}`,
    optional: 'Optional — left empty', defaultValue: ({ value }: { value: string }) => `Default: ${value}`,
    capture: {
        session: {
            choose: 'Choose what you want to do again.',
            planTitle: 'The plan',
            helpersTitle: 'Helper agents',
            requestsTitle: 'What you asked',
            loading: 'Reading what this session did…',
            loadFailed: 'Couldn’t read what this session did',
            empty: 'Once this session has a plan, a helper agent or a request from you, you can make a workflow of it.',
            change: 'Change steps',
            needsReview: ({ count }: { count: number }) => count === 1 ? '1 step needs a change before it opens in the editor' : `${count} steps need a change before they open in the editor`,
            roleInput: 'Ask each run',
            instruction: 'What it should do',
            agentFor: ({ number }: { number: number }) => `Agent for step ${number}`,
            missingUse: ({ name }: { name: string }) => `Uses “${name}”, which isn’t chosen.`,
            addUse: 'Add it',
            dropUse: 'Don’t use it',
            privacy: 'Opens unsaved in the editor. Once saved it’s private to you and links back to this session. The conversation, keys and accounts stay here.',
            reasons: {
                agent_required: 'Each run asks which agent does this. You can choose one for good in the editor.',
                dependency_cycle: 'Some steps wait for each other. Change what one of them uses.',
                no_steps: 'Nothing is left to do. Make at least one of these a step.',
                instruction_required: 'Write what this step should do.',
                saved_secret: 'It used a saved secret. The secret stays with you, and each run asks which one to use.',
                account: 'It used an account. The account stays with you, and each run asks for one.',
                key: 'It used a key. The key stays with you, and each run asks for it.',
                folder: 'It worked in a folder of yours. Each run asks for the folder.',
                computer: 'It ran on one of your computers. Each run asks for the computer.',
                consent: 'You allowed something here. Each run asks for it again.',
            },
        },
        title: 'Save as pattern', subtitle: ({ title }: { title: string }) => `From ${title}`,
        chooseTitle: 'Build it from', chooseDescription: 'Choose the question and the answers that make up the exchange.',
        chosenCount: ({ count }: { count: number }) => count === 1 ? '1 chosen' : `${count} chosen`,
        emptyTitle: 'Nothing to save yet', emptyBody: 'Once people and agents have talked here, choose the messages to save as a pattern.',
        reviewSteps: 'Review steps', openInEditor: 'Open in editor', name: 'Name',
        stepsTitle: 'Steps, from what happened here', changeMessages: 'Change messages', building: 'Building the steps…',
        failedTitle: 'Couldn’t build the steps',
        needsReview: ({ count }: { count: number }) => count === 1 ? '1 message needs a choice before it opens in the editor' : `${count} messages need a choice before they open in the editor`,
        question: 'Question', context: ({ number }: { number: number }) => `Context ${number}`,
        answers: ({ name }: { name: string }) => `${name} answers`, someoneAnswers: 'Someone answers', leftOut: 'Left out',
        uses: ({ steps }: { steps: string }) => `Uses ${steps}`, usesLabel: 'Uses', usedAs: 'Used as',
        roleInput: 'Input', roleStep: 'Step', roleExclude: 'Leave out',
        whoAnswers: 'Who answers', chooseParticipant: 'Choose…',
        askEachRun: 'Ask each time it runs', askEachRunOn: 'Run… asks for it', askEachRunOff: 'Kept as it is here',
        askedTitle: 'Asked each time you run it', askedNone: 'Nothing. It runs as saved.',
        agentFor: ({ number }: { number: number }) => `Who answers ${number}`,
        privacy: ({ count }: { count: number }) => `Opens unsaved in the editor. Once saved it’s private to you and links back to ${count === 1 ? 'this message' : `these ${count} messages`}.`,
        reasons: {
            unlinked_message: 'Not tied to an answer. Choose whether it’s an input, a step, or left out.',
            missing_dependency: 'Uses a message that isn’t included. Add it or change what this uses.',
            participant_required: 'Choose who answers this step.',
            no_steps: 'No answer is chosen yet. Add an agent’s answer to make a step.',
            unsupported_content: 'A pattern can’t reuse this kind of message. Leave it out.',
            ambiguous_workflow: 'These messages came from more than one run. Choose messages from one run.',
        },
    },
};


export const workflowStartTranslationsEnglish: Pick<Record<'en'|'de'|'es'|'fr'|'it'|'pt'|'ca'|'pl'|'ru'|'ja'|'zhHans'|'zhHant', Copy>, "en"> = { en };

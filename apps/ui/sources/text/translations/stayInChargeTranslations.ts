/**
 * Staying in charge of work that others do: what a limit holds up and who goes on, another agent or person taking
 * over, and what a pause holds. `names` is always a finished list in the reader's language.
 */

type Names = { names: string; count: number };

const en = {
  standsStill: ({ names, count }: Names) => count === 1 ? `${names} stands still and keeps what it made.` : `${names} stand still and keep what they made.`,
  goesOn: ({ names, count }: Names) => count === 1 ? `${names} goes on.` : `${names} go on.`,
  goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} goes on with ${agent}.` : `${names} go on with ${agent}.`,
  helpersStay: ({ count }: { count: number }) => count === 1 ? 'Another agent goes on in this chat. Its helper and everything here stay.' : `Another agent goes on in this chat. Its ${count} helpers and everything here stay.`,
};

type Copy = { [K in keyof typeof en]: (typeof en)[K] };

export const stayInChargeTranslations = {
  en,
  ca: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} està aturat i conserva el que ha fet.` : `${names} estan aturats i conserven el que han fet.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continua.` : `${names} continuen.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continua amb ${agent}.` : `${names} continuen amb ${agent}.`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? 'Un altre agent continua en aquest xat. L’ajudant i tot el que hi ha aquí es queden.' : `Un altre agent continua en aquest xat. Els ${count} ajudants i tot el que hi ha aquí es queden.`,
  },
  de: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} steht still und behält das bisher Erledigte.` : `${names} stehen still und behalten das bisher Erledigte.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} arbeitet weiter.` : `${names} arbeiten weiter.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} arbeitet mit ${agent} weiter.` : `${names} arbeiten mit ${agent} weiter.`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? 'Ein anderer Agent macht in diesem Chat weiter. Der Helfer und alles hier bleiben.' : `Ein anderer Agent macht in diesem Chat weiter. Die ${count} Helfer und alles hier bleiben.`,
  },
  es: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} está en pausa y conserva lo que ha hecho.` : `${names} están en pausa y conservan lo que han hecho.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continúa.` : `${names} continúan.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continúa con ${agent}.` : `${names} continúan con ${agent}.`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? 'Otro agente continúa en este chat. El ayudante y todo lo que hay aquí se quedan.' : `Otro agente continúa en este chat. Los ${count} ayudantes y todo lo que hay aquí se quedan.`,
  },
  fr: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} est à l’arrêt et garde ce qui est déjà fait.` : `${names} sont à l’arrêt et gardent ce qui est déjà fait.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continue.` : `${names} continuent.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continue avec ${agent}.` : `${names} continuent avec ${agent}.`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? 'Un autre agent continue dans cette discussion. L’assistant et tout ce qui est ici restent.' : `Un autre agent continue dans cette discussion. Les ${count} assistants et tout ce qui est ici restent.`,
  },
  it: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} è in attesa e conserva ciò che ha fatto.` : `${names} sono in attesa e conservano ciò che hanno fatto.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continua.` : `${names} continuano.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continua con ${agent}.` : `${names} continuano con ${agent}.`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? 'Un altro agente continua in questa chat. L’aiutante e tutto ciò che è qui restano.' : `Un altro agente continua in questa chat. I ${count} aiutanti e tutto ciò che è qui restano.`,
  },
  ja: {
    standsStill: ({ names }: Names) => `${names} は止まっています。これまでの成果は残ります。`,
    goesOn: ({ names }: Names) => `${names} は続行します。`,
    goesOnWith: ({ names, agent }: Names & { agent: string }) => `${names} は ${agent} で続行します。`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? '別のエージェントがこのチャットを引き継ぎます。ヘルパーとここにある内容はそのまま残ります。' : `別のエージェントがこのチャットを引き継ぎます。${count} 人のヘルパーとここにある内容はそのまま残ります。`,
  },
  pl: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} czeka i zachowuje dotychczasową pracę.` : `${names} czekają i zachowują dotychczasową pracę.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} pracuje dalej.` : `${names} pracują dalej.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} pracuje dalej z ${agent}.` : `${names} pracują dalej z ${agent}.`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? 'Inny agent przejmuje ten czat. Pomocnik i wszystko tutaj zostają.' : `Inny agent przejmuje ten czat. Pomocnicy (${count}) i wszystko tutaj zostają.`,
  },
  pt: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} está em espera e mantém o que já fez.` : `${names} estão em espera e mantêm o que já fizeram.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continua.` : `${names} continuam.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continua com ${agent}.` : `${names} continuam com ${agent}.`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? 'Outro agente continua neste chat. O ajudante e tudo o que está aqui ficam.' : `Outro agente continua neste chat. Os ${count} ajudantes e tudo o que está aqui ficam.`,
  },
  ru: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} ждёт и сохраняет сделанное.` : `${names} ждут и сохраняют сделанное.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} продолжает работу.` : `${names} продолжают работу.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} продолжает работу с ${agent}.` : `${names} продолжают работу с ${agent}.`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? 'Другой агент продолжит в этом чате. Помощник и всё здесь останутся.' : `Другой агент продолжит в этом чате. Помощники (${count}) и всё здесь останутся.`,
  },
  'zh-Hans': {
    standsStill: ({ names }: Names) => `${names}已停下，已完成的内容会保留。`,
    goesOn: ({ names }: Names) => `${names}继续工作。`,
    goesOnWith: ({ names, agent }: Names & { agent: string }) => `${names}继续使用 ${agent} 工作。`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? '另一个智能体会在此聊天中继续。助手和这里的一切都会保留。' : `另一个智能体会在此聊天中继续。${count} 个助手和这里的一切都会保留。`,
  },
  'zh-Hant': {
    standsStill: ({ names }: Names) => `${names}已停下，已完成的內容會保留。`,
    goesOn: ({ names }: Names) => `${names}繼續工作。`,
    goesOnWith: ({ names, agent }: Names & { agent: string }) => `${names}繼續使用 ${agent} 工作。`,
    helpersStay: ({ count }: { count: number }) => count === 1 ? '另一個代理程式會在此聊天中繼續。助手和這裡的一切都會保留。' : `另一個代理程式會在此聊天中繼續。${count} 個助手和這裡的一切都會保留。`,
  },
} satisfies Record<string, Copy>;

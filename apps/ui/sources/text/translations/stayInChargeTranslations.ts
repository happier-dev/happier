/**
 * Staying in charge of work that others do: what a limit holds up and who goes on, another agent or person taking
 * over, and what a pause holds. `names` is always a finished list in the reader's language.
 */

type Names = { names: string; count: number };

const en = {
  standsStill: ({ names, count }: Names) => count === 1 ? `${names} stands still and keeps what it made.` : `${names} stand still and keep what they made.`,
  goesOn: ({ names, count }: Names) => count === 1 ? `${names} goes on.` : `${names} go on.`,
  goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} goes on with ${agent}.` : `${names} go on with ${agent}.`,
};

type Copy = { [K in keyof typeof en]: (typeof en)[K] };

export const stayInChargeTranslations = {
  en,
  ca: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} està aturat i conserva el que ha fet.` : `${names} estan aturats i conserven el que han fet.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continua.` : `${names} continuen.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continua amb ${agent}.` : `${names} continuen amb ${agent}.`,
  },
  de: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} steht still und behält das bisher Erledigte.` : `${names} stehen still und behalten das bisher Erledigte.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} arbeitet weiter.` : `${names} arbeiten weiter.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} arbeitet mit ${agent} weiter.` : `${names} arbeiten mit ${agent} weiter.`,
  },
  es: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} está en pausa y conserva lo que ha hecho.` : `${names} están en pausa y conservan lo que han hecho.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continúa.` : `${names} continúan.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continúa con ${agent}.` : `${names} continúan con ${agent}.`,
  },
  fr: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} est à l’arrêt et garde ce qui est déjà fait.` : `${names} sont à l’arrêt et gardent ce qui est déjà fait.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continue.` : `${names} continuent.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continue avec ${agent}.` : `${names} continuent avec ${agent}.`,
  },
  it: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} è in attesa e conserva ciò che ha fatto.` : `${names} sono in attesa e conservano ciò che hanno fatto.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continua.` : `${names} continuano.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continua con ${agent}.` : `${names} continuano con ${agent}.`,
  },
  ja: {
    standsStill: ({ names }: Names) => `${names} は止まっています。これまでの成果は残ります。`,
    goesOn: ({ names }: Names) => `${names} は続行します。`,
    goesOnWith: ({ names, agent }: Names & { agent: string }) => `${names} は ${agent} で続行します。`,
  },
  pl: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} czeka i zachowuje dotychczasową pracę.` : `${names} czekają i zachowują dotychczasową pracę.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} pracuje dalej.` : `${names} pracują dalej.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} pracuje dalej z ${agent}.` : `${names} pracują dalej z ${agent}.`,
  },
  pt: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} está em espera e mantém o que já fez.` : `${names} estão em espera e mantêm o que já fizeram.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} continua.` : `${names} continuam.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} continua com ${agent}.` : `${names} continuam com ${agent}.`,
  },
  ru: {
    standsStill: ({ names, count }: Names) => count === 1 ? `${names} ждёт и сохраняет сделанное.` : `${names} ждут и сохраняют сделанное.`,
    goesOn: ({ names, count }: Names) => count === 1 ? `${names} продолжает работу.` : `${names} продолжают работу.`,
    goesOnWith: ({ names, count, agent }: Names & { agent: string }) => count === 1 ? `${names} продолжает работу с ${agent}.` : `${names} продолжают работу с ${agent}.`,
  },
  'zh-Hans': {
    standsStill: ({ names }: Names) => `${names}已停下，已完成的内容会保留。`,
    goesOn: ({ names }: Names) => `${names}继续工作。`,
    goesOnWith: ({ names, agent }: Names & { agent: string }) => `${names}继续使用 ${agent} 工作。`,
  },
  'zh-Hant': {
    standsStill: ({ names }: Names) => `${names}已停下，已完成的內容會保留。`,
    goesOn: ({ names }: Names) => `${names}繼續工作。`,
    goesOnWith: ({ names, agent }: Names & { agent: string }) => `${names}繼續使用 ${agent} 工作。`,
  },
} satisfies Record<string, Copy>;

import { isBaseCredentialDiagnosticKey, splitSensitiveDiagnosticKeySegments } from '@happier-dev/protocol/diagnostics/sensitive-keys';
import { isSensitiveCliValueFlag, SENSITIVE_CLI_VALUE_FLAG_NAMES } from '@/auth/sensitiveCliFlags';

// A shell word may join quoted/unquoted fragments or contain escaped whitespace.
const SECRET_VALUE_SOURCE = String.raw`(?:"(?:\\[\s\S]|[^"\\])*(?:"|$)|'[^']*(?:'|$)|\\[\s\S]|[^\s"'\\])*`;
const SECRET_FLAG_PATTERN = new RegExp(String.raw`((?:--?|\/)(?:api[-_]?key|auth|bearer|passphrase|password|passwd|pwd|secret|token)(?:=|\s+))(${SECRET_VALUE_SOURCE})`, 'gi');
// Happier's own secret flags come from their CLI owner; the generic list above covers other tools.
const HAPPIER_SECRET_FLAG_SOURCE = SENSITIVE_CLI_VALUE_FLAG_NAMES.join('|');
const HAPPIER_SECRET_FLAG_PATTERN = new RegExp(String.raw`(^|\s)(?:"(${HAPPIER_SECRET_FLAG_SOURCE})=(?:\\[\s\S]|[^"\\])*(?:"|$)${SECRET_VALUE_SOURCE}|'(${HAPPIER_SECRET_FLAG_SOURCE})=[^']*(?:'|$)${SECRET_VALUE_SOURCE}|((?:${HAPPIER_SECRET_FLAG_SOURCE})(?:=|\s+))${SECRET_VALUE_SOURCE})`, 'g');
const SECRET_ENV_NAME_SOURCE = '(?=[A-Za-z_])[A-Za-z0-9_]*(?:api[-_]?key|auth|bearer|passphrase|password|passwd|pwd|secret|token|_pass(?![A-Za-z0-9_]))[A-Za-z0-9_]*';
const QUOTED_SECRET_ENV_ASSIGNMENT_PATTERN = new RegExp(String.raw`(^|[\s=])(?:"((?:--env=)?${SECRET_ENV_NAME_SOURCE})=(?:\\[\s\S]|[^"\\])*(?:"|$)|'((?:--env=)?${SECRET_ENV_NAME_SOURCE})=[^']*(?:'|$))`, 'gi');
const SECRET_ENV_ASSIGNMENT_PATTERN = new RegExp(`((?:^|[\\s{,=])${SECRET_ENV_NAME_SOURCE}=)(${SECRET_VALUE_SOURCE})`, 'gi');
// Looks back for the scheme only from `://`: searching for the scheme first would begin again at every letter of a long word.
const URL_USERINFO_PATTERN = /:\/\/(?<=[A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s\/?#"'<>]*@/gu;
const URL_PARAMETER_PATTERN = /([?&#]([^\s"'?&#=]+)=)[^\s"'&#]+/gu;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const PROVIDER_KEY_PATTERN = /\b(?:sk|pk|rk|ghp|github_pat|glpat|xox[baprs])[-_][A-Za-z0-9._-]{8,}\b/g;
const AWS_ACCESS_KEY_ID_PATTERN = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
const GOOGLE_API_KEY_PATTERN = /\bAIza[0-9A-Za-z_-]{30,}\b/g;
const PREFIXED_PROVIDER_TOKEN_PATTERN = /\b(?:hf|npm)_[A-Za-z0-9]{16,}\b/g;
const SECRET_ARGUMENT_NAME = /^(?:--?|\/)(?:api[-_]?key|auth|bearer|password|passwd|pwd|secret|token)$/iu;
const SECRET_ENV_ARGUMENT_NAME = new RegExp(`^${SECRET_ENV_NAME_SOURCE}$`, 'iu');
const PRIVATE_CONTAINER_TOKEN_PATTERN = /--(?:unit|job)(?:=|\s|$)/u;

const PROCESS_CREDENTIAL_SEGMENTS = new Set([
  'auth',
  'authentication',
  'credential',
  'credentials',
  'password',
  'proof',
  'recovery',
  'secret',
]);

type ProgramSecretOptions = Readonly<{
  /** Short options: the secret is attached (`-pX`) or the next word (`-p X`). */
  letters?: string;
  /** Short options without a value that may stand before the letter in one word (`curl -sSu X`). */
  switches?: string;
  /** The secret is only ever attached: the word after a bare `-p` is something else. */
  attachedOnly?: true;
  /** Whole option words: `--user X` or `--user=X`. */
  words?: readonly string[];
  /** Options whose value is a `Name: value` header; only headers with a secret's name are hidden. */
  headers?: readonly string[];
  /** The options mean this only after the subcommand (`docker login -p X`, not `docker run -p 8080:80`). */
  subcommand?: string;
  /** The program starts another command: its options end at the first other word. These letters take a value. */
  startsCommand?: string;
}>;

/** The switches of all these tools together; `-e` is one only in the last two, elsewhere its value is the SQL. */
const MYSQL: ProgramSecretOptions = {
  letters: 'p', switches: '1?#ABCEFGHIKLMNQRTUVWXYZabcdfgijklmnoqrstvwxy', attachedOnly: true,
  words: ['--password1', '--password2', '--password3'],
};
const MYSQL_TABLES: ProgramSecretOptions = { ...MYSQL, switches: `${MYSQL.switches}e` };
const MONGO: ProgramSecretOptions = { letters: 'p', switches: 'v' };
const REGISTRY_LOGIN: ProgramSecretOptions = { letters: 'p', switches: 'v', subcommand: 'login' };

/**
 * Programs with their own option for a secret, each as its manual describes it. Only these are known: another
 * program's own form, a secret in a request body, or one printed by `echo` still gets through.
 */
const PROGRAM_SECRET_OPTIONS: ReadonlyMap<string, ProgramSecretOptions> = new Map(Object.entries({
  // https://dev.mysql.com/doc/refman/8.4/en/mysql-command-options.html and mariadb(1): -p[password], "no space"
  mysql: MYSQL, mysqldump: MYSQL_TABLES, mysqladmin: MYSQL, mysqlimport: MYSQL, mysqlcheck: MYSQL_TABLES, mysqlshow: MYSQL,
  mariadb: MYSQL, 'mariadb-dump': MYSQL_TABLES, 'mariadb-admin': MYSQL, 'mariadb-import': MYSQL, 'mariadb-check': MYSQL_TABLES, 'mariadb-show': MYSQL,
  // mongosh --help and the MongoDB Database Tools: -p, --password
  mongosh: MONGO, mongo: MONGO, mongodump: MONGO, mongorestore: MONGO, mongoexport: MONGO, mongoimport: MONGO, mongostat: MONGO, mongotop: MONGO,
  // https://redis.io/docs/latest/develop/tools/cli/: -a <password>, --pass <password>
  'redis-cli': { letters: 'a', words: ['--pass'] },
  // redis.conf: requirepass, masterauth; each directive is also an option of the server
  'redis-server': { words: ['--requirepass', '--masterauth'] },
  // sqlcmd utility (Microsoft Learn): -P password
  sqlcmd: { letters: 'P', switches: 'ACEGILNRWXbegjkprux' },
  // sshpass(1): -ppassword; -f, -d and -P take another value, then follows the command it starts
  sshpass: { letters: 'p', switches: 'ev', startsCommand: 'fdP' },
  // docker login, podman-login(1): -p, --password
  docker: REGISTRY_LOGIN, podman: REGISTRY_LOGIN,
  // zip(1), unzip(1): -P password
  zip: { letters: 'P', switches: '0-9@ABCDEFJLNSTUVXacdefgjklmopqruvwyz' },
  unzip: { letters: 'P', switches: ':2^ABCDEFJKLMNSTUVWXYZabcfijklnopqstuvz' },
  // gpg(1): --passphrase string
  gpg: { words: ['--passphrase'] }, gpg2: { words: ['--passphrase'] },
  // openssl-enc(1): -k password, -K key, -pass arg; openssl-passphrase-options(1): -passin arg, -passout arg
  openssl: { words: ['-k', '-K', '-pass', '-passin', '-passout'] },
  // curl(1): -u user:password, -U user:password, -b cookies, -E certificate[:password], the phrases and tokens, -H header
  curl: {
    letters: 'uUbE', switches: '#0-6BGIJLMNORSVZafgijklnpqsv',
    words: ['--user', '--proxy-user', '--cookie', '--cert', '--proxy-cert', '--pass', '--proxy-pass', '--tlspassword', '--proxy-tlspassword', '--oauth2-bearer'],
    headers: ['-H', '--header', '--proxy-header'],
  },
} satisfies Record<string, ProgramSecretOptions>));

const KNOWN_PROGRAM = new RegExp([...PROGRAM_SECRET_OPTIONS.keys()].join('|'), 'i');
const SECRET_HEADER = /^([\w-]*(?:auth|cookie|credential|key|password|secret|session|token)[\w-]*:)\s*\S/iu;
/**
 * One word of a command with its quotes, or signs that can stand between two commands. In raw Windows text a path can
 * end in a backslash and an apostrophe is a letter: a space ends the word also after `\`, and a lone `'` opens no quote.
 */
const SHELL_WORD = /(?:"(?:\\[\s\S]|[^"\\])*(?:"|$)|'[^']*'|'(?![^']*')|\\[^ \t]?|[<>]&|&>|[^\s"'\\;|&()`])+|[;|&()`]+|[\r\n]+/gu;
const CLOSED_QUOTE = /"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]/gu;
const opensQuote = (word: string): boolean => word.replace(CLOSED_QUOTE, '').includes("'");
/** The quoted texts in a word: `"mysql -pX"`, `--command='mysql -pX'`. */
const QUOTED_TEXT = /"((?:\\[\s\S]|[^"\\])*)(?:"|$)|'((?:[^']|'\\'')*)(?:'|$)/gu;

/** The beginning of a word that is one of these short options, also behind joined switches: `-sSu` of `-sSuX`. */
function matchLetter(text: string, switches: string | undefined, letters: string): string | undefined {
  return new RegExp(`^-${switches ? `[${switches}]*` : ''}[${letters}]`, 'u').exec(text)?.[0];
}

/**
 * Reads the words of one command in order and hides the values a known program takes as a secret.
 * A word that names a program may be an ordinary argument, so it only adds its options to those already in force.
 */
function createProgramSecretHider() {
  const inForce = new Set<ProgramSecretOptions>();
  const beforeSubcommand = new Set<ProgramSecretOptions>();
  let next: { secret?: boolean; header?: boolean; starterValue?: boolean } = {};
  let secretMayAttach = false;

  const readWord = (text: string, isStarterValue: boolean | undefined): void => {
    for (const program of inForce) if (program.startsCommand !== undefined && !isStarterValue) inForce.delete(program);
    for (const program of beforeSubcommand) if (program.subcommand === text) inForce.add(program);
    const known = PROGRAM_SECRET_OPTIONS.get((text.split(/[\\/]/u).at(-1) ?? '').replace(/\.exe$/iu, '').toLowerCase());
    if (known) (known.subcommand === undefined ? inForce : beforeSubcommand).add(known);
  };
  const hideHeader = (word: string, option: string): string => {
    // The value of `'X-Api-Key: X` without its closing quote stands in the next word.
    const name = SECRET_HEADER.exec(word.replace(/["']/gu, '').slice(option.length) + (opensQuote(word) ? 'X' : ''))?.[1];
    const quote = /^["']/u.exec(word)?.[0] ?? '';
    return name === undefined ? word : `${quote}${option}${name} [REDACTED]${quote}`;
  };
  const readOption = (word: string, text: string): string => {
    const assignment = text.indexOf('=');
    const option = assignment < 0 ? text : text.slice(0, assignment);
    let shown = word;
    let visible = text.length;
    for (const program of inForce) {
      if (program.words?.includes(option)) {
        if (assignment < 0) next.secret = true;
        else return `${option}=[REDACTED]`;
      }
      if (program.headers) {
        const header = program.headers.includes(option) ? text.slice(0, assignment + 1) || text : matchLetter(text, program.switches, 'H');
        if (header === text) next.header = true;
        else if (header !== undefined) shown = hideHeader(word, header);
      }
      if (program.startsCommand && matchLetter(text, program.switches, program.startsCommand) === text) next.starterValue = true;
      const letter = program.letters && matchLetter(text, program.switches, program.letters);
      if (letter === text) {
        secretMayAttach = true;
        if (!program.attachedOnly) next.secret = true;
      } else if (letter) visible = Math.min(visible, letter.length);
    }
    return visible < text.length ? `${text.slice(0, visible)}[REDACTED]` : shown;
  };
  return {
    /** The word as it may be shown. A hidden or header value is still read, because it can be an option itself. */
    hide: (word: string): string => {
      const text = word.replace(/["']/gu, '');
      const expected = next;
      next = {};
      secretMayAttach = false;
      let shown = word;
      if (text.startsWith('-')) shown = readOption(word, text);
      else readWord(text, expected.starterValue);
      if (expected.secret) return '[REDACTED]';
      return expected.header && shown === word ? hideHeader(word, '') : shown;
    },
    /** Whether a secret can begin here, directly after the last word or after a space. */
    expectsSecret: (attached: boolean): boolean => next.secret === true || (attached && secretMayAttach),
    endCommand: (): void => {
      inForce.clear();
      beforeSubcommand.clear();
      next = {};
      secretMayAttach = false;
    },
  };
}

function hideProgramSecrets(command: string): string {
  if (!KNOWN_PROGRAM.test(command)) return command;
  const hider = createProgramSecretHider();
  let previousEnd = -1;
  let inSecret = false;
  let inOpenQuote = false;
  return command.replace(SHELL_WORD, (word, offset: number) => {
    const end = offset + word.length;
    const attached = offset === previousEnd;
    // In a shell a secret also goes on after `\ ` and up to the end of an open quote.
    const continued = attached || inOpenQuote || (offset === previousEnd + 1 && command[previousEnd - 1] === '\\');
    previousEnd = end;
    if (/^[\r\n]/u.test(word) && !inOpenQuote) {
      hider.endCommand();
      inSecret = false;
      return word;
    }
    // Windows reports one raw text, in which these signs are ordinary characters: a secret runs to the next space.
    if (continued && inSecret) {
      // In a shell it can name the next program, whose own secret follows: `mysql -pX&&curl -u a:X`.
      hider.hide(word);
      inOpenQuote ||= opensQuote(word);
      return '';
    }
    if (/^[;|&()`]/u.test(word) && !word.startsWith('&>')) {
      inSecret = hider.expectsSecret(attached);
      if (inSecret) {
        hider.hide('');
        return '[REDACTED]';
      }
      if (/^[;|&]/u.test(word) && !(attached && /\S/u.test(command.charAt(end)))) hider.endCommand();
      return word;
    }
    const read = hider.hide(word);
    // Quoted text with spaces may itself be a command: `bash -lc "mysql -pX"`.
    const shown = read !== word || !/\s/u.test(word) ? read : word.replace(QUOTED_TEXT, (quoted, double: string | undefined, single: string | undefined) => {
      const inner = double?.replace(/\\(["\\])/gu, '$1') ?? (single ?? '').replaceAll(`'\\''`, `'`);
      const hidden = hideProgramSecrets(inner);
      if (hidden === inner) return quoted;
      return double === undefined ? `'${hidden.replaceAll(`'`, `'\\''`)}'` : `"${hidden.replaceAll('"', '\\"')}"`;
    });
    const goesOn = opensQuote(word) || word.endsWith('\\');
    inSecret = shown.endsWith('[REDACTED]') || (goesOn && shown !== word);
    inOpenQuote = inSecret && opensQuote(word);
    return shown;
  });
}

export type PrivateContainerPredicate = (value: string) => boolean;

export function isSensitiveProcessDiagnosticKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/gu, '');
  if (normalized === 'notsecret' || normalized === 'notauthentication') return false;
  if (isBaseCredentialDiagnosticKey(key)) return true;
  const segments = splitSensitiveDiagnosticKeySegments(key);
  return segments.some((segment) => PROCESS_CREDENTIAL_SEGMENTS.has(segment))
    || segments.at(-1) === 'token'
    || (segments.length === 1 && segments[0] === 'session')
    || segments.some((segment, index) => segment === 'session' && segments[index + 1] === 'id');
}

export function redactProcessTextWith(command: string, isPrivateContainer: PrivateContainerPredicate): string {
  return hideProgramSecrets(command)
    .replace(/(--(?:unit|job)(?:=|\s+))("[^"\n]*"|'[^'\n]*'|[^\s]+)/gu, (match, prefix: string, value: string) => {
      const unquoted = /^["']/u.test(value) ? value.slice(1, -1) : value;
      return isPrivateContainer(unquoted) ? `${prefix}[REDACTED]` : match;
    })
    .replace(/(\bHAPPIER_PROCESS_OWNER=)("[^"\n]*"|'[^'\n]*'|[^\s]+)/gu, (_match, prefix: string) => `${prefix}[REDACTED]`)
    .replace(QUOTED_SECRET_ENV_ASSIGNMENT_PATTERN, (_match, prefix: string, doubleQuotedName: string | undefined, singleQuotedName: string | undefined) =>
      `${prefix}${doubleQuotedName ?? singleQuotedName}=[REDACTED]`)
    .replace(SECRET_ENV_ASSIGNMENT_PATTERN, (_match, prefix: string) => `${prefix}[REDACTED]`)
    .replace(URL_USERINFO_PATTERN, '://[REDACTED]@')
    .replace(URL_PARAMETER_PATTERN, (match, prefix: string, name: string) => isSensitiveProcessDiagnosticKey(name) ? `${prefix}[REDACTED]` : match)
    .replace(HAPPIER_SECRET_FLAG_PATTERN, (_match, boundary: string, doubleFlag: string | undefined, singleFlag: string | undefined, prefix: string | undefined) =>
      `${boundary}${prefix ?? `${doubleFlag ?? singleFlag}=`}[REDACTED]`)
    .replace(SECRET_FLAG_PATTERN, (_match, prefix: string) => `${prefix}[REDACTED]`)
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(PROVIDER_KEY_PATTERN, '[REDACTED]')
    .replace(AWS_ACCESS_KEY_ID_PATTERN, '[REDACTED]')
    .replace(GOOGLE_API_KEY_PATTERN, '[REDACTED]')
    .replace(PREFIXED_PROVIDER_TOKEN_PATTERN, '[REDACTED]');
}

export function redactProcessArgvWith(
  command: readonly string[],
  isPrivateContainer: PrivateContainerPredicate,
): string[] {
  let secretValue = false;
  let containerValue = false;
  const words = command.some(argument => KNOWN_PROGRAM.test(argument)) ? command.map(createProgramSecretHider().hide) : command;
  return words.map(argument => {
    const hideValue = secretValue;
    // A flag-shaped value may also be followed by a real secret value. Keep
    // recognizing adjacent flag spellings even when this argument is hidden.
    secretValue = SECRET_ARGUMENT_NAME.test(argument) || isSensitiveCliValueFlag(argument)
      || (argument.trim().startsWith('-') && !argument.includes('=')
        && isSensitiveProcessDiagnosticKey(argument.trim().replace(/^-+/u, '')));
    if (hideValue) return '[REDACTED]';
    if (containerValue) { containerValue = false; if (isPrivateContainer(argument)) return '[REDACTED]'; }
    // Its value is read like the separate argument `NAME=X`.
    const env = /^(?:--env=)+/u.exec(argument)?.[0];
    if (env) return `${env}${redactProcessArgvWith([argument.slice(env.length)], isPrivateContainer)[0]}`;
    const assignmentIndex = argument.indexOf('=');
    if (assignmentIndex >= 0 && /^--(?:unit|job)$/u.test(argument.slice(0, assignmentIndex))
      && isPrivateContainer(argument.slice(assignmentIndex + 1))) return `${argument.slice(0, assignmentIndex + 1)}[REDACTED]`;
    if (assignmentIndex >= 0 && (argument.slice(0, assignmentIndex) === 'HAPPIER_PROCESS_OWNER'
      || SECRET_ARGUMENT_NAME.test(argument.slice(0, assignmentIndex))
      || isSensitiveCliValueFlag(argument.slice(0, assignmentIndex))
      || isSensitiveProcessDiagnosticKey(argument.slice(0, assignmentIndex).replace(/^-+/u, ''))
      || SECRET_ENV_ARGUMENT_NAME.test(argument.slice(0, assignmentIndex)))) {
      // A whole shell command or an address also stands before this `=`, with its own secrets.
      return `${redactProcessTextWith(argument.slice(0, assignmentIndex), isPrivateContainer)}=[REDACTED]`;
    }
    containerValue = argument === '--unit' || argument === '--job';
    return redactProcessTextWith(argument, isPrivateContainer);
  });
}

function commandMayReferencePrivateContainer(command: readonly string[]): boolean {
  for (let i = 0; i < command.length; i += 1) {
    if (PRIVATE_CONTAINER_TOKEN_PATTERN.test(command[i]!)) return true;
  }
  return false;
}

const neverPrivateContainer: PrivateContainerPredicate = () => false;

/**
 * Cold-path-safe argv redaction: loads `@/processes/ownerTag` (and its configuration
 * dependency graph) only when an argument actually mentions `--unit` or `--job`.
 */
export async function redactProcessArgvAsync(command: readonly string[]): Promise<string[]> {
  if (!commandMayReferencePrivateContainer(command)) {
    return redactProcessArgvWith(command, neverPrivateContainer);
  }
  const { parseHappierLinuxScopeName, parseWindowsJobCustodyOwnerTag } = await import('@/processes/ownerTag');
  return redactProcessArgvWith(
    command,
    (value) => parseHappierLinuxScopeName(value) !== null || parseWindowsJobCustodyOwnerTag(value) !== null,
  );
}

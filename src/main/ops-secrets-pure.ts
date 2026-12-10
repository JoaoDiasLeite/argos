/**
 * Secrets in the command lines Argos records: the host's syslog line and the ledger keep
 * the full command, with the common forms of a secret replaced by `***` and a short keyed
 * hash of the original line, so two records of the same call can be matched without
 * either one carrying the secret.
 *
 * Only what is written down is masked. The gate matches, the host runs and the operator
 * approves the real command; masking happens after the decision, on the copy that is kept.
 *
 * The patterns lean towards masking too much: a lost value in a log line costs a second
 * look, a password in a client's SIEM stays there for good.
 *
 * The hash is an HMAC under a key made fresh for each run and never written anywhere. A
 * plain hash of a line whose only unknown is a short password could be reversed from
 * the masked line itself by trying passwords; with the key, it only says that two
 * records of one run name the same command.
 *
 * Pure: no Electron, no fs.
 */
import { createHmac } from "crypto";
import path from "path";
import { canonicalCommand, parseSimpleCommand } from "./ops-gate-pure";
import type { ExecResult } from "./ops-exec-pure";
import type { OpsAuditEvent, OpsLoggedPlanStep } from "./ops-types";

export const SECRET_MASK = "***";
/** Hex characters of the HMAC kept: enough to tell calls apart, short enough for a log line. */
export const SECRET_HASH_HEX = 16;

/** A name that holds a secret: password, passwd, pwd, secret, token, api key and the like. */
const SECRET_NAME =
  "[A-Za-z0-9_.-]{0,64}?(?:pass(?:word|wd|phrase)?|pwd|secrets?|tokens?|api[_-]?keys?|apikeys?|access[_-]?keys?|secret[_-]?keys?|private[_-]?keys?|credentials?)(?![A-Za-z])[A-Za-z0-9_.-]{0,64}";

/** `name=value` or `name: value`, the name a secret's: env assignments, `--password=…`, query strings, headers, YAML, JSON, Ruby's `=>`. */
const NAMED_VALUE = new RegExp(
  `((?:^|[\\s?&;,{("'])-{0,2}(?:${SECRET_NAME}|key)["']?\\s*(?:=>|[=:])\\s*)("[^"]*"|'[^']*'|[^\\s&;,"'})]+)`,
  "gi",
);
/** `scheme://user:password@host`: the user stays, the password goes. */
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]{0,31}:\/\/[^\s/:@]{0,256}:)([^\s/@]{1,256})@/gi;
/** An Authorization header: its scheme stays, its credentials go. */
const AUTH_HEADER =
  /\b((?:proxy-)?authorization\s*:\s*)(?:(bearer|basic|digest|token|negotiate)\s+)?([^\s"']+)/gi;
/** A bearer token anywhere else (a curl line split across words, a log line). */
const BEARER = /\b(bearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
/** Keys whose shape gives them away, wherever they appear. */
const KEY_SHAPES: RegExp[] = [
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];

export interface Masked<T> {
  value: T;
  /** How many secrets were replaced. */
  count: number;
}

/** The secret forms above, masked in any text: one argv word, a command line, a plan, a file. */
export function maskSecretText(s: string): Masked<string> {
  let count = 0;
  let t = s.replace(URL_CREDENTIALS, (m, head: string, pw: string) => {
    if (pw === SECRET_MASK) return m;
    count++;
    return `${head}${SECRET_MASK}@`;
  });
  t = t.replace(
    AUTH_HEADER,
    (m, head: string, scheme: string | undefined, cred: string) => {
      if (cred === SECRET_MASK) return m;
      count++;
      return `${head}${scheme ? `${scheme} ` : ""}${SECRET_MASK}`;
    },
  );
  t = t.replace(BEARER, (m, head: string, tok: string) => {
    if (tok === SECRET_MASK) return m;
    count++;
    return `${head}${SECRET_MASK}`;
  });
  t = t.replace(NAMED_VALUE, (m, head: string, value: string) => {
    if (value === SECRET_MASK || value === "" || /^["']\*\*\*["']$/.test(value))
      return m;
    count++;
    return `${head}${SECRET_MASK}`;
  });
  for (const re of KEY_SHAPES) {
    t = t.replace(re, () => {
      count++;
      return SECRET_MASK;
    });
  }
  return { value: t, count };
}

/** MySQL and MariaDB clients read `-p<password>` (attached) as the password. */
const MYSQL_CLIENTS = new Set([
  "mysql",
  "mysqldump",
  "mysqladmin",
  "mysqlcheck",
  "mysqlimport",
  "mysqlshow",
  "mysqlpump",
  "mysqlbinlog",
  "mysqlsh",
  "mariadb",
  "mariadb-dump",
  "mariadb-admin",
  "mariadb-check",
]);

/** `--password <value>` as two words, for any program. Only flags that end in the secret's
 *  name: `--no-password`, `--password-stdin` and `--password-file` take no secret after them. */
const SECRET_FLAG =
  /^--?(?!no-)(?:[a-z0-9]+[-_])*(?:password|passwd|pass|pwd|secret|token|api-?key|access-token|auth-token|client-secret)$/i;

const base = (w: string): string => path.posix.basename(w);

/** Clients that take `user%password` after `-U` or `--user` (Samba's tools). */
const SMB_CLIENTS = new Set([
  "smbclient",
  "rpcclient",
  "smbcacls",
  "smbcquotas",
  "smbget",
  "smbtree",
  "net",
  "samba-tool",
]);

/** Registry clients: `-p` is a secret only in their `login`. */
const REGISTRY_CLIENTS = new Set([
  "docker",
  "podman",
  "nerdctl",
  "buildah",
  "skopeo",
]);

/**
 * Short flags that carry a password for this program only: `-p` is a port to psql and
 * redis-cli, a password to mongosh; `-a` is redis-cli's password; `-w` is an LDAP bind
 * password. `attached` also takes the value in the flag's word (`-wS`); openssl's `-k` does
 * not, as `-kfile` is a file. `login`: only once the word `login` was seen.
 */
function programSecretFlags(
  program: string,
): { flags: string[]; attached: boolean; login?: true } | null {
  if (/^(redis|valkey|keydb)-(cli|benchmark)$/.test(program))
    return { flags: ["-a"], attached: false };
  if (/^mongo(sh|dump|restore|export|import|stat|top|files)?$/.test(program))
    return { flags: ["-p"], attached: true };
  if (program === "ldappasswd")
    return { flags: ["-w", "-s", "-a"], attached: true };
  if (/^ldap[a-z]+$/.test(program)) return { flags: ["-w"], attached: true };
  if (program === "openssl") return { flags: ["-k", "-K"], attached: false };
  if (REGISTRY_CLIENTS.has(program))
    return { flags: ["-p"], attached: true, login: true };
  return null;
}

/** A program whose command line maskSecretArgv reads by its own rules. */
function isClient(b: string): boolean {
  return (
    MYSQL_CLIENTS.has(b) ||
    SMB_CLIENTS.has(b) ||
    b === "sshpass" ||
    b === "curl" ||
    b === "htpasswd" ||
    programSecretFlags(b) !== null
  );
}

/** Words a shell reads as the end of a command, in text split on spaces. */
const SHELL_BREAK = /^(\||\|\||&&|&|;|>>?|<|\d?>&?\d?)$/;

/** Wrappers that run the command after them, and their flags that take a value. */
const WRAPPERS: Record<string, Set<string>> = {
  sudo: new Set([
    "-u",
    "-g",
    "-C",
    "-h",
    "-p",
    "-r",
    "-t",
    "-U",
    "-D",
    "-R",
    "-T",
  ]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "-C", "-S"]),
  nice: new Set(["-n"]),
  nohup: new Set(),
  timeout: new Set(["-s", "-k"]),
};

/** The index of the word a wrapped command runs (`sudo -u postgres mysql`, `env A=b mysql`), or -1. */
function commandIndex(argv: readonly string[]): number {
  let i = 0;
  while (i < argv.length) {
    const w = argv[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
      continue;
    }
    const takes = WRAPPERS[base(w)];
    if (!takes) return i;
    const wrapper = base(w);
    i++;
    while (i < argv.length && argv[i].startsWith("-")) {
      i += takes.has(argv[i]) ? 2 : 1;
    }
    // timeout's duration, then the command.
    if (wrapper === "timeout" && i < argv.length) i++;
  }
  return -1;
}

/**
 * The secret forms in an argv, word by word, plus the ones that span two words or depend
 * on the program: `--password X`, a MySQL client's `-pX`, `sshpass -p X`, `curl -u user:pass`,
 * `redis-cli -a X`, `mongosh -p X`, an LDAP client's `-w X`, `htpasswd -b … X`,
 * `smbclient -U user%X`, `openssl enc -k X`, `docker login -p X`.
 * `psql -p 5432`, `ssh -p 22`, `redis-cli -p 6379`, `docker run -p 80:80` and `mkdir -p`
 * keep their `-p`. The program is the command
 * word (after sudo, env and the like), so `find /var/lib/mysql -perm …` is not a MySQL
 * client; `anywhere` takes any word with a client's name, for words split out of free text.
 * `textDone`: the text forms (maskSecretText) were already masked over the whole text.
 */
export function maskSecretArgv(
  argv: readonly string[],
  opts: { anywhere?: boolean; textDone?: boolean } = {},
): Masked<string[]> {
  let count = 0;
  let program = "";
  let login = false;
  // htpasswd -b: its operands so far, whether -n drops the file, a value word to skip.
  let ht = { b: false, n: false, operands: 0, skip: false };
  const at = opts.anywhere ? -2 : commandIndex(argv);
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i];
    const prev = i > 0 ? argv[i - 1] : "";
    const b = base(w);
    const starts = (at === -2 || i === at) && isClient(b);
    if (starts) {
      program = b;
      login = false;
      ht = { b: false, n: false, operands: 0, skip: false };
    }
    if (w === "login") login = true;

    const pf = programSecretFlags(program);
    if (pf && (!pf.login || login)) {
      if (
        pf.flags.includes(prev) &&
        !w.startsWith("-") &&
        w !== SECRET_MASK
      ) {
        out.push(SECRET_MASK);
        count++;
        continue;
      }
      const flag = pf.attached
        ? pf.flags.find((f) => w.startsWith(f) && w.length > f.length)
        : undefined;
      if (flag && w !== `${flag}${SECRET_MASK}`) {
        out.push(`${flag}${SECRET_MASK}`);
        count++;
        continue;
      }
    }
    if (SMB_CLIENTS.has(program)) {
      // `-U user%password`, `-Uuser%password`, `--user=user%password`: the user stays.
      const m =
        prev === "-U" || prev === "--user"
          ? ["", "", w]
          : /^(-U|--user=)(.+)$/.exec(w);
      const val = m?.[2] ?? "";
      const pct = val.indexOf("%");
      if (
        m &&
        pct >= 0 &&
        pct + 1 < val.length &&
        val.slice(pct + 1) !== SECRET_MASK
      ) {
        out.push(`${m[1]}${val.slice(0, pct + 1)}${SECRET_MASK}`);
        count++;
        continue;
      }
    }
    if (program === "htpasswd" && !starts) {
      // `htpasswd -b [-c] FILE USER PASSWORD`, `htpasswd -nb USER PASSWORD`: with -b the
      // password is the last operand; -C and -r take a value.
      if (SHELL_BREAK.test(w)) program = "";
      else if (ht.skip) ht.skip = false;
      else if (w.startsWith("-") && w.length > 1 && ht.operands === 0) {
        if (w.includes("b")) ht.b = true;
        if (w.includes("n")) ht.n = true;
        if (/[Cr]$/.test(w)) ht.skip = true;
      } else {
        ht.operands++;
        if (ht.b && ht.operands === (ht.n ? 2 : 3) && w !== SECRET_MASK) {
          out.push(SECRET_MASK);
          count++;
          continue;
        }
      }
    }

    if (i > 0 && SECRET_FLAG.test(prev) && w !== SECRET_MASK) {
      out.push(SECRET_MASK);
      count++;
      continue;
    }
    if (
      MYSQL_CLIENTS.has(program) &&
      /^-p.+$/.test(w) &&
      w !== `-p${SECRET_MASK}`
    ) {
      out.push(`-p${SECRET_MASK}`);
      count++;
      continue;
    }
    if (program === "sshpass" && prev === "-p" && w !== SECRET_MASK) {
      out.push(SECRET_MASK);
      count++;
      continue;
    }
    if (program === "sshpass" && /^-p.+$/.test(w) && w !== `-p${SECRET_MASK}`) {
      out.push(`-p${SECRET_MASK}`);
      count++;
      continue;
    }
    if (program === "curl") {
      const userWord =
        prev === "-u" || prev === "--user" ? w : /^(-u|--user=)(.+)$/.exec(w);
      if (userWord !== null) {
        const [flag, val] =
          typeof userWord === "string"
            ? ["", userWord]
            : [userWord[1], userWord[2]];
        const colon = val.indexOf(":");
        if (
          colon >= 0 &&
          val.slice(colon + 1) !== SECRET_MASK &&
          val.slice(colon + 1) !== ""
        ) {
          out.push(`${flag}${val.slice(0, colon + 1)}${SECRET_MASK}`);
          count++;
          continue;
        }
      }
    }
    if (opts.textDone) {
      out.push(w);
      continue;
    }
    const m = maskSecretText(w);
    out.push(m.value);
    count += m.count;
  }
  return { value: out, count };
}

/** A line that may hold a command whose secret maskSecretArgv knows by its program or flag. */
const ARGV_HINT =
  /(?:^|[\s/])(?:mysql[a-z]*|mariadb[a-z-]*|sshpass|curl|htpasswd|smb[a-z]+|rpcclient|net|samba-tool|(?:redis|valkey|keydb)-(?:cli|benchmark)|mongo[a-z]*|ldap[a-z]+|openssl|docker|podman|nerdctl|buildah|skopeo)(?=\s|$)|(?:^|\s)--?(?!no-)(?:[a-z0-9]+[-_])*(?:password|passwd|pass|pwd|secret|token|api-?key|access-token|auth-token|client-secret)(?=\s|$)/i;

/**
 * Text that may hold whole commands (a plan, a pipeline the gate will not parse): the text
 * forms first, then each line's whitespace-separated words as an argv, so `mysql -pX`
 * inside a sentence is caught too. The spacing is kept.
 */
export function maskSecretFreeText(s: string): Masked<string> {
  const first = maskSecretText(s);
  let count = first.count;
  const value = first.value
    .split("\n")
    .map((line) => {
      // Word by word only where a client's name or a secret flag could be: the text forms
      // were already masked above, and a long output must not cost a pass per word.
      if (!ARGV_HINT.test(line)) return line;
      const parts = line.split(/(\s+)/);
      const words = parts.filter((_, i) => i % 2 === 0);
      const m = maskSecretArgv(words, { anywhere: true, textDone: true });
      if (m.count === 0) return line;
      count += m.count;
      return parts.map((p, i) => (i % 2 === 0 ? m.value[i / 2] : p)).join("");
    })
    .join("\n");
  return { value, count };
}

/** A command as one line (a plan step, an `ask_operator` command, a `run`'s cmd): parsed
 *  and masked as an argv when it parses, as free text otherwise. */
export function maskSecretCommandLine(cmd: string): Masked<string> {
  const parsed = parseSimpleCommand(cmd);
  if (!parsed.ok) return maskSecretFreeText(cmd);
  const m = maskSecretArgv(parsed.argv);
  return m.count === 0
    ? { value: cmd, count: 0 }
    : { value: canonicalCommand(m.value), count: m.count };
}

/** The keyed hash of an original line, cut to SECRET_HASH_HEX characters. */
export function secretHash(key: Uint8Array, original: string): string {
  return createHmac("sha256", key)
    .update(original, "utf-8")
    .digest("hex")
    .slice(0, SECRET_HASH_HEX);
}

const SECRET_KEY_NAME = new RegExp(`^(?:${SECRET_NAME}|key)$`, "i");

/** Any value, its strings masked as free text and the value of a secret-named field
 *  masked whole: a malformed input is logged whole, so it is masked whole. */
function maskAny(v: unknown): Masked<unknown> {
  if (typeof v === "string") return maskSecretFreeText(v);
  if (Array.isArray(v)) {
    let count = 0;
    const value = v.map((x) => {
      const m = maskAny(x);
      count += m.count;
      return m.value;
    });
    return { value, count };
  }
  if (v && typeof v === "object") {
    let count = 0;
    const value: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const m =
        SECRET_KEY_NAME.test(k) &&
        typeof x === "string" &&
        x !== "" &&
        x !== SECRET_MASK
          ? { value: SECRET_MASK, count: 1 }
          : maskAny(x);
      value[k] = m.value;
      count += m.count;
    }
    return { value, count };
  }
  return { value: v, count: 0 };
}

/**
 * A tool input as the ledger keeps it: `cmd` as a command, `args` as an argv, anything
 * else through maskAny. A write's `content` stays as it was: it is the record of what was
 * written, and its sha256 must still match the one in the syslog line and write.backup.
 */
function maskToolInput(raw: unknown): Masked<unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return maskAny(raw);
  let count = 0;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const m =
      k === "content"
        ? { value: v, count: 0 }
        : k === "cmd" && typeof v === "string"
          ? maskSecretCommandLine(v)
          : k === "args" &&
              Array.isArray(v) &&
              v.every((a) => typeof a === "string")
            ? maskSecretArgv(v as string[])
            : maskAny(v);
    out[k] = m.value;
    count += m.count;
  }
  return { value: out, count };
}

function maskSteps(steps: OpsLoggedPlanStep[]): Masked<OpsLoggedPlanStep[]> {
  let count = 0;
  const value = steps.map((s) => ({
    ...s,
    commands: s.commands.map((c) => {
      const m = maskSecretCommandLine(c);
      count += m.count;
      return m.value;
    }),
  }));
  return { value, count };
}

/**
 * The event as the ledger keeps it. A `call.decided` keeps its argv, tool input and
 * reason masked, and `argvHash` (the keyed hash of the original canonical command, the
 * same value the host's syslog line carries) when anything in them was masked. Plans,
 * `ask_operator` commands and an approval's edited input are masked the same way.
 * Everything else passes as it is.
 */
export function maskAuditEvent(
  event: OpsAuditEvent,
  key: Uint8Array,
): OpsAuditEvent {
  switch (event.kind) {
    case "call.decided": {
      const argv = event.argv ? maskSecretArgv(event.argv) : undefined;
      const input = maskToolInput(event.rawInput);
      const reason = maskSecretFreeText(event.reason);
      if ((argv?.count ?? 0) + input.count + reason.count === 0) return event;
      const original = event.argv
        ? canonicalCommand(event.argv)
        : JSON.stringify(event.rawInput ?? null);
      return {
        ...event,
        rawInput: input.value,
        ...(argv ? { argv: argv.value } : {}),
        reason: reason.value,
        argvHash: secretHash(key, original),
      };
    }
    case "call.answered": {
      if (event.updatedInput === undefined) return event;
      const input = maskToolInput(event.updatedInput);
      return input.count === 0
        ? event
        : { ...event, updatedInput: input.value };
    }
    case "operator.asked": {
      const cmd = maskSecretCommandLine(event.cmd);
      return cmd.count === 0 ? event : { ...event, cmd: cmd.value };
    }
    case "plan.approved":
    case "plan.rejected": {
      const steps = event.steps ? maskSteps(event.steps) : undefined;
      const text =
        event.planText !== undefined
          ? maskSecretFreeText(event.planText)
          : undefined;
      if ((steps?.count ?? 0) + (text?.count ?? 0) === 0) return event;
      return {
        ...event,
        ...(steps ? { steps: steps.value } : {}),
        ...(text ? { planText: text.value } : {}),
      };
    }
    case "run.start": {
      if (event.planText === undefined) return event;
      const text = maskSecretFreeText(event.planText);
      return text.count === 0 ? event : { ...event, planText: text.value };
    }
    default:
      return event;
  }
}

// ─── What a server sends back ─────────────────────────────────────────────────

/**
 * Personal data whose shape gives it away, in a log line, a process's command line or the
 * Redis slow log: the local part of an e-mail address (the domain stays, it names a
 * platform rather than a person), a phone number, a Portuguese tax number, an IBAN and a
 * payment card number. Numbers are only taken when their own check digits hold (IBAN, card)
 * or, for a bare 9-digit number, when it reads as a tax number or a phone and is labelled
 * as a value (`nif`, `tel` and the like just before it, or `=` or a quote): a size in an
 * `ls`, `df` or `du` table, a PID or an inode stays as it is.
 * IP addresses stay: they are what a diagnosis reads logs for, and mostly the servers'.
 */
const EMAIL = /\b([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.([A-Za-z]{2,24}))\b/g;
/** systemd's instance units (`postgresql@14.service`) read as an e-mail address and are not one. */
const UNIT_SUFFIX = /^(?:service|socket|timer|mount|automount|target|path|slice|scope|device|swap)$/i;
/** `+351 912 345 678`, `00351912345678`, any `+` and 8 to 15 digits; a bare Portuguese 9-digit phone is taken with the tax number. */
const PHONE_INTL = /(?<![\w+])(?:\+\d|00351)(?:[ -]?\d){7,14}(?!\w)/g;
const NINE_DIGITS = /(?<![\w.,-])\d{9}(?!\w|[.,-]\d)/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}|(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?)\b/g;
/** Contiguous digits, or groups of four split by one space or dash, as a card is written. */
const CARD = /(?<![\w.-])(?:[3-6]\d{12,18}|[3-6]\d{3}(?:([ -])\d{4})(?:\1\d{4}){1,2}(?:\1\d{1,3})?)(?!\w|[ .-]\d)/g;
/** What labels a bare 9-digit number as a tax number or a phone, just before it. */
const NUMBER_LABEL = /(?:nif|nipc|vat|contribuinte|tax|tel|telefone|telem[oó]vel|phone|mobile|msisdn|sms|contact[oa]?)\W{0,3}$|["'=]\s?$/i;

/** A Portuguese tax number's check digit (mod 11). */
function validNif(d: string): boolean {
  if (!/^[1-35-9]\d{8}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(d[i]) * (9 - i);
  const check = 11 - (sum % 11);
  return (check >= 10 ? 0 : check) === Number(d[8]);
}

/** A Portuguese phone number without its country code: mobile 91/92/93/96, landline 2x. */
const ptPhone = (d: string): boolean => /^(?:9[1236]|2)\d+$/.test(d);

function validIban(s: string): boolean {
  const v = s.replace(/ /g, "");
  if (v.length < 15 || v.length > 34) return false;
  const moved = v.slice(4) + v.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const n = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const digit of n) rem = (rem * 10 + Number(digit)) % 97;
  }
  return rem === 1;
}

function luhn(d: string): boolean {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}

/** The personal-data forms above, masked in any text. */
export function maskPersonalText(s: string): Masked<string> {
  let count = 0;
  const hit = (): string => {
    count++;
    return SECRET_MASK;
  };
  let t = s.replace(EMAIL, (m, local: string, domain: string, tld: string) => {
    if (local === SECRET_MASK || UNIT_SUFFIX.test(tld)) return m;
    count++;
    return `${SECRET_MASK}@${domain}`;
  });
  t = t.replace(IBAN, (m) => (validIban(m) ? hit() : m));
  t = t.replace(CARD, (m) => {
    const d = m.replace(/[ -]/g, "");
    return d.length >= 13 && d.length <= 19 && luhn(d) ? hit() : m;
  });
  t = t.replace(PHONE_INTL, hit);
  t = t.replace(NINE_DIGITS, (m, offset: number, all: string) =>
    (validNif(m) || ptPhone(m)) && NUMBER_LABEL.test(all.slice(Math.max(0, offset - 16), offset)) ? hit() : m,
  );
  return { value: t, count };
}

/**
 * What a server sends back (a command's streams, a file read), as the model reads it and
 * the ledger keeps it: the secret forms of maskSecretFreeText, then the personal-data
 * forms. Masking leans towards too much, as for the command lines: a lost value costs a
 * second look with the operator, a value sent away cannot be taken back.
 */
export function maskOutputText(s: string): Masked<string> {
  if (s === "") return { value: s, count: 0 };
  const secrets = maskSecretFreeText(s);
  const personal = maskPersonalText(secrets.value);
  return { value: personal.value, count: secrets.count + personal.count };
}

/** Both streams of an exec through maskOutputText; the byte counts stay those of the real streams. */
export function maskExecResult(r: ExecResult): Masked<ExecResult> {
  const out = maskOutputText(r.stdout);
  const err = maskOutputText(r.stderr);
  const count = out.count + err.count;
  return count === 0
    ? { value: r, count: 0 }
    : { value: { ...r, stdout: out.value, stderr: err.value }, count };
}

/** One line after a masked output, for the model: what happened, and never to write `***` back. */
export function maskedOutputNote(count: number): string {
  return `[${count} value${count === 1 ? "" : "s"} that looked like a secret or personal data ${count === 1 ? "was" : "were"} replaced with ${SECRET_MASK}. The real values were not shown to you: never write ${SECRET_MASK} back into a file, and ask the operator when you need one.]`;
}

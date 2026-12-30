import { describe, it, expect } from "vitest";
import {
  maskAuditEvent,
  maskedOutputNote,
  maskOutputText,
  maskPersonalText,
  maskSecretArgv,
  maskSecretCommandLine,
  maskSecretText,
  secretHash,
  SECRET_HASH_HEX,
} from "./ops-secrets-pure";
import type { OpsAuditEvent } from "./ops-types";

const KEY = new Uint8Array(32).fill(1);
const argv = (a: string[]): string[] => maskSecretArgv(a).value;

describe("maskSecretArgv", () => {
  it("masks --password=, --password <value> and secret-named assignments", () => {
    expect(
      argv([
        "app",
        "--password=abc",
        "--db-pass",
        "xyz",
        "PGPASSWORD=pw",
        "MYSQL_PWD=pw2",
        "API_TOKEN=t",
      ]),
    ).toEqual([
      "app",
      "--password=***",
      "--db-pass",
      "***",
      "PGPASSWORD=***",
      "MYSQL_PWD=***",
      "API_TOKEN=***",
    ]);
  });

  it("masks a MySQL client's attached -p, and leaves -p alone everywhere else", () => {
    expect(argv(["mysql", "-uroot", "-psecret", "app"])).toEqual([
      "mysql",
      "-uroot",
      "-p***",
      "app",
    ]);
    expect(argv(["/usr/bin/mysqldump", "-pX", "db"])).toEqual([
      "/usr/bin/mysqldump",
      "-p***",
      "db",
    ]);
    expect(argv(["psql", "-p5432", "-p", "5432"])).toEqual([
      "psql",
      "-p5432",
      "-p",
      "5432",
    ]);
    expect(argv(["ssh", "-p", "22", "host"])).toEqual([
      "ssh",
      "-p",
      "22",
      "host",
    ]);
    expect(argv(["mkdir", "-p", "/srv/app"])).toEqual([
      "mkdir",
      "-p",
      "/srv/app",
    ]);
    expect(argv(["sudo", "-u", "mysql", "mysql", "-pX"])).toEqual([
      "sudo",
      "-u",
      "mysql",
      "mysql",
      "-p***",
    ]);
    expect(
      argv(["env", "LANG=C", "timeout", "10", "mysqladmin", "-pX", "status"]),
    ).toEqual([
      "env",
      "LANG=C",
      "timeout",
      "10",
      "mysqladmin",
      "-p***",
      "status",
    ]);
  });

  it("takes the program from the command word only, not from a path or a unit named mysql", () => {
    for (const a of [
      ["find", "/var/lib/mysql", "-perm", "-o+w"],
      ["journalctl", "-u", "mysql", "-perr"],
      ["ls", "/usr/bin/curl", "-u", "a:b"],
    ]) {
      expect(maskSecretArgv(a)).toEqual({ value: a, count: 0 });
    }
  });

  it("masks sshpass -p and curl -u user:pass, keeping the user", () => {
    expect(argv(["sshpass", "-p", "pw", "ssh", "h"])).toEqual([
      "sshpass",
      "-p",
      "***",
      "ssh",
      "h",
    ]);
    expect(argv(["curl", "-u", "admin:pw", "https://x"])).toEqual([
      "curl",
      "-u",
      "admin:***",
      "https://x",
    ]);
    expect(argv(["curl", "--user=admin:pw", "https://x"])).toEqual([
      "curl",
      "--user=admin:***",
      "https://x",
    ]);
    expect(argv(["sudo", "-u", "postgres", "psql"])).toEqual([
      "sudo",
      "-u",
      "postgres",
      "psql",
    ]);
  });

  it("masks Authorization headers and Bearer tokens in one word, keeping the scheme", () => {
    expect(argv(["curl", "-H", "Authorization: Bearer abc.def.ghi"])).toEqual([
      "curl",
      "-H",
      "Authorization: Bearer ***",
    ]);
    expect(argv(["curl", "-H", "authorization: Basic dXNlcjpwYXNz"])).toEqual([
      "curl",
      "-H",
      "authorization: Basic ***",
    ]);
    expect(argv(["curl", "-H", "PRIVATE-TOKEN: glpat-abc"])).toEqual([
      "curl",
      "-H",
      "PRIVATE-TOKEN: ***",
    ]);
  });

  it("masks the password of a URL and the tokens of a query string", () => {
    expect(argv(["psql", "postgres://app:pw@db.local:5432/app"])).toEqual([
      "psql",
      "postgres://app:***@db.local:5432/app",
    ]);
    expect(argv(["curl", "https://api.x/v1?user=a&token=abc&key=k1"])).toEqual([
      "curl",
      "https://api.x/v1?user=a&token=***&key=***",
    ]);
  });

  it("masks keys whose shape gives them away", () => {
    const keys = [
      "sk-ant-" + "a".repeat(30),
      "ghp_" + "b".repeat(36),
      "glpat-" + "c".repeat(20),
      "AKIA" + "D".repeat(16),
      "xoxb-1234567890-abc",
    ];
    expect(argv(["tool", ...keys])).toEqual([
      "tool",
      "***",
      "***",
      "***",
      "***",
      "***",
    ]);
  });

  it("leaves paths, services, ports, flags that take no secret and plain words alone", () => {
    const plain = [
      ["systemctl", "status", "puma.service"],
      ["tail", "-n", "200", "/var/log/nginx/error.log"],
      ["psql", "--no-password", "-d", "app"],
      ["docker", "login", "--password-stdin", "registry"],
      ["grep", "PassengerMaxPool", "/etc/httpd/conf.d/passenger.conf"],
      ["ss", "-tlnp"],
    ];
    for (const a of plain)
      expect(maskSecretArgv(a)).toEqual({ value: a, count: 0 });
  });

  it("counts each secret once and is stable on its own output", () => {
    const once = maskSecretArgv(["mysql", "-pX", "--password=Y"]);
    expect(once.count).toBe(2);
    expect(maskSecretArgv(once.value)).toEqual({ value: once.value, count: 0 });
  });
});

describe("maskSecretArgv: flags that are a password for one program only", () => {
  const S = "S3cr3t-0000";
  // [command line, the same line masked]
  const masked: [string[], string[]][] = [
    [["redis-cli", "-a", S, "ping"], ["redis-cli", "-a", "***", "ping"]],
    [["redis-cli", "-h", "10.0.0.5", "-p", "6379", "-a", S], ["redis-cli", "-h", "10.0.0.5", "-p", "6379", "-a", "***"]],
    [["redis-cli", "--pass", S], ["redis-cli", "--pass", "***"]],
    [["redis-cli", "-u", `redis://app:${S}@10.0.0.5:6379`], ["redis-cli", "-u", "redis://app:***@10.0.0.5:6379"]],
    [["valkey-cli", "-a", S], ["valkey-cli", "-a", "***"]],
    [["mongo", "-u", "admin", "-p", S, "app"], ["mongo", "-u", "admin", "-p", "***", "app"]],
    [["mongosh", "-p", S], ["mongosh", "-p", "***"]],
    [["mongosh", `-p${S}`], ["mongosh", "-p***"]],
    [["mongosh", "--password", S], ["mongosh", "--password", "***"]],
    [["mongosh", `--password=${S}`], ["mongosh", "--password=***"]],
    [["mongodump", "-u", "backup", "-p", S, "--out", "/tmp/d"], ["mongodump", "-u", "backup", "-p", "***", "--out", "/tmp/d"]],
    [["ldapsearch", "-x", "-D", "cn=admin,dc=x", "-w", S, "-b", "dc=x"], ["ldapsearch", "-x", "-D", "cn=admin,dc=x", "-w", "***", "-b", "dc=x"]],
    [["ldapmodify", `-w${S}`, "-f", "x.ldif"], ["ldapmodify", "-w***", "-f", "x.ldif"]],
    [["ldappasswd", "-w", S, "-s", S, "uid=u"], ["ldappasswd", "-w", "***", "-s", "***", "uid=u"]],
    [["htpasswd", "-b", "/etc/httpd/.htpasswd", "ops", S], ["htpasswd", "-b", "/etc/httpd/.htpasswd", "ops", "***"]],
    [["htpasswd", "-bc", "/etc/httpd/.htpasswd", "ops", S], ["htpasswd", "-bc", "/etc/httpd/.htpasswd", "ops", "***"]],
    [["htpasswd", "-B", "-C", "10", "-b", "/etc/httpd/.htpasswd", "ops", S], ["htpasswd", "-B", "-C", "10", "-b", "/etc/httpd/.htpasswd", "ops", "***"]],
    [["htpasswd", "-nb", "ops", S], ["htpasswd", "-nb", "ops", "***"]],
    [["smbclient", "-U", `ops%${S}`, "//fs/share"], ["smbclient", "-U", "ops%***", "//fs/share"]],
    [["smbclient", `-Uops%${S}`, "//fs/share"], ["smbclient", "-Uops%***", "//fs/share"]],
    [["smbclient", `--user=ops%${S}`, "//fs/share"], ["smbclient", "--user=ops%***", "//fs/share"]],
    [["net", "ads", "join", "-U", `admin%${S}`], ["net", "ads", "join", "-U", "admin%***"]],
    [["openssl", "enc", "-aes-256-cbc", "-k", S, "-in", "a"], ["openssl", "enc", "-aes-256-cbc", "-k", "***", "-in", "a"]],
    [["openssl", "rsa", "-in", "k.pem", "-passin", `pass:${S}`], ["openssl", "rsa", "-in", "k.pem", "-passin", "pass:***"]],
    [["openssl", "pkcs12", "-export", "-passout", `pass:${S}`], ["openssl", "pkcs12", "-export", "-passout", "pass:***"]],
    [["docker", "login", "-u", "ci", "-p", S, "registry.example"], ["docker", "login", "-u", "ci", "-p", "***", "registry.example"]],
    [["podman", "login", `-p${S}`, "registry.example"], ["podman", "login", "-p***", "registry.example"]],
    [["sudo", "-u", "redis", "redis-cli", "-a", S], ["sudo", "-u", "redis", "redis-cli", "-a", "***"]],
  ];
  it.each(masked)("masks %j", (a, want) => {
    const m = maskSecretArgv(a);
    expect(m.value).toEqual(want);
    expect(m.count).toBeGreaterThan(0);
    expect(m.value.join(" ")).not.toContain(S);
    // Stable on its own output.
    expect(maskSecretArgv(m.value)).toEqual({ value: m.value, count: 0 });
  });

  it.each([
    ["redis-cli", "-p", "6379", "ping"],
    ["psql", "-a", "-p", "5432"],
    ["mongosh", "-p", "--host", "10.0.0.5"],
    ["docker", "run", "-p", "80:80", "nginx"],
    ["docker", "ps", "-a"],
    ["grep", "-w", "error", "/var/log/messages"],
    ["htpasswd", "-v", "/etc/httpd/.htpasswd", "ops"],
    ["htpasswd", "-D", "/etc/httpd/.htpasswd", "ops"],
    ["smbclient", "-U", "ops", "//fs/share"],
    ["openssl", "enc", "-kfile", "/etc/pki/k", "-in", "a"],
    ["ldapsearch", "-x", "-W", "-b", "dc=x"],
    ["ldapsearch", "-x", "-y", "/root/.ldappw", "-b", "dc=x"],
  ])("leaves %j alone", (...a) => {
    expect(maskSecretArgv(a)).toEqual({ value: a, count: 0 });
  });

  it("masks the same flags in a line the gate will not parse", () => {
    const lines = [
      `echo ping | redis-cli -a ${S}`,
      `mongosh -u admin -p ${S} app < /tmp/q.js`,
      `ldapsearch -x -w ${S} -b dc=x | grep uid`,
      `htpasswd -nb ops ${S} > /tmp/h`,
      `smbclient -U ops%${S} //fs/share -c 'ls'; echo done`,
      `docker login -p ${S} registry.example && docker pull x`,
    ];
    for (const l of lines) {
      const m = maskSecretCommandLine(l);
      expect(m.value, l).not.toContain(S);
      expect(m.count, l).toBeGreaterThan(0);
    }
    expect(maskSecretCommandLine(`htpasswd -nb ops ${S} > /tmp/h`).value).toBe(
      "htpasswd -nb ops *** > /tmp/h",
    );
  });

  it("still masks what it masked before: mysql, psql, sshpass, curl, wget, pg_dump", () => {
    for (const l of [
      `mysql -u root -p${S} app`,
      `mysql --password=${S}`,
      `mysqldump -p${S} app`,
      `PGPASSWORD=${S} psql -c 'select 1'`,
      `psql postgres://app:${S}@10.0.0.12/app`,
      `pg_dump postgresql://app:${S}@10.0.0.12/app`,
      `pg_dump --dbname=postgresql://app:${S}@10.0.0.12/app`,
      `sshpass -p ${S} ssh ops@10.0.0.12`,
      `curl -u admin:${S} https://127.0.0.1/`,
      `curl --user admin:${S} https://127.0.0.1/`,
      `wget --password=${S} https://127.0.0.1/`,
      `wget --http-password ${S} https://127.0.0.1/`,
      `docker login --password ${S} registry.example`,
    ]) {
      expect(maskSecretCommandLine(l).value, l).not.toContain(S);
    }
  });
});

describe("maskSecretText and maskSecretCommandLine", () => {
  it("masks secrets in free text: a plan line, JSON, a private key block", () => {
    expect(
      maskSecretText("then run with password=abc and token: xyz").value,
    ).toBe("then run with password=*** and token: ***");
    expect(maskSecretText('{"password":"abc","user":"app"}').value).toBe(
      '{"password":***,"user":"app"}',
    );
    expect(
      maskSecretText(
        "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----",
      ).value,
    ).toBe("***");
  });

  it("masks a command line as an argv when it parses, keeping the canonical spelling", () => {
    expect(maskSecretCommandLine("mysql -uroot -psecret app").value).toBe(
      "mysql -uroot '-p***' app",
    );
    expect(maskSecretCommandLine("uptime")).toEqual({
      value: "uptime",
      count: 0,
    });
    // A line the gate would refuse to parse is still masked as text.
    expect(maskSecretCommandLine("echo x | mysql --password=abc").value).toBe(
      "echo x | mysql --password=***",
    );
  });
});

describe("secretHash and maskedCommand", () => {
  it("is a short keyed hash: the same line and key match, another key does not", () => {
    const h = secretHash(KEY, "mysql -pX");
    expect(h).toMatch(new RegExp(`^[0-9a-f]{${SECRET_HASH_HEX}}$`));
    expect(secretHash(KEY, "mysql -pX")).toBe(h);
    expect(secretHash(new Uint8Array(32).fill(2), "mysql -pX")).not.toBe(h);
    expect(secretHash(KEY, "mysql -pY")).not.toBe(h);
  });
});

describe("maskAuditEvent", () => {
  const decided = (
    over: Partial<Extract<OpsAuditEvent, { kind: "call.decided" }>>,
  ): OpsAuditEvent => ({
    kind: "call.decided",
    runId: "r",
    callId: "r-1",
    tool: "run",
    hostId: "h1",
    host: "web",
    rawInput: { hostId: "h1", cmd: "mysql -psecret app", why: "check" },
    argv: ["mysql", "-psecret", "app"],
    class: "read",
    decision: "allow",
    reason: "matched allow rule",
    ...over,
  });

  it("masks argv and the raw command of a call, and adds the hash of the original", () => {
    const e = maskAuditEvent(decided({}), KEY);
    expect(JSON.stringify(e)).not.toContain("secret");
    expect(e).toMatchObject({
      argv: ["mysql", "-p***", "app"],
      rawInput: { hostId: "h1", cmd: "mysql '-p***' app", why: "check" },
      argvHash: secretHash(KEY, "mysql -psecret app"),
    });
  });

  it("masks a script argument the gate quoted in its reason", () => {
    const e = maskAuditEvent(
      decided({
        tool: "script",
        argv: undefined,
        rawInput: { name: "x.sh", args: ["token=abc"] },
        decision: "deny",
        reason: "script argument 'token=abc' does not match",
      }),
      KEY,
    );
    expect(JSON.stringify(e)).not.toContain("abc");
  });

  it("keeps a write's content as written, so its sha256 still matches", () => {
    const e = decided({
      tool: "write",
      argv: undefined,
      rawInput: { path: "/etc/app.conf", content: "password = s3cr3t\n" },
    });
    expect(maskAuditEvent(e, KEY)).toBe(e);
  });

  it("masks a malformed input whole, whatever its shape", () => {
    const e = maskAuditEvent(
      decided({
        argv: undefined,
        rawInput: {
          cmd: ["mysql", "--password=abc"],
          args: ["x", 1, { token: "tok=abc" }],
        },
      }),
      KEY,
    );
    expect(JSON.stringify(e)).not.toContain("abc");
  });

  it("leaves a call with nothing to mask exactly as it was, with no hash", () => {
    const e = decided({
      rawInput: { hostId: "h1", cmd: "uptime" },
      argv: ["uptime"],
    });
    expect(maskAuditEvent(e, KEY)).toBe(e);
  });

  it("masks plan commands, plan text, ask_operator commands and an edited approval input", () => {
    const plan = maskAuditEvent(
      {
        kind: "plan.approved",
        runId: "r",
        by: "user",
        planText: "1. mysql -pX",
        steps: [{ title: "t", commands: ["mysql -pX app"], verdict: "ok" }],
      },
      KEY,
    );
    expect(JSON.stringify(plan)).not.toContain("-pX");
    const asked = maskAuditEvent(
      {
        kind: "operator.asked",
        runId: "r",
        askId: "a",
        cmd: "PGPASSWORD=pw psql",
        why: "w",
      },
      KEY,
    );
    // The gate does not parse an assignment, so this one goes the free-text way.
    expect(asked).toMatchObject({ cmd: "PGPASSWORD=*** psql" });
    const answered = maskAuditEvent(
      {
        kind: "call.answered",
        runId: "r",
        callId: "c",
        answer: "allow",
        updatedInput: { cmd: "curl -u a:pw x" },
      },
      KEY,
    );
    expect(answered).toMatchObject({
      updatedInput: { cmd: "curl -u 'a:***' x" },
    });
  });

  it("passes other events through untouched", () => {
    const e: OpsAuditEvent = { kind: "call.started", runId: "r", callId: "c" };
    expect(maskAuditEvent(e, KEY)).toBe(e);
  });
});

describe("maskOutputText: what a server sends back", () => {
  const out = (s: string): string => maskOutputText(s).value;

  it("masks secrets in log lines, process command lines and the Redis slow log", () => {
    // A Rails log line, with Ruby's => between a parameter and its value.
    expect(out('Parameters: {"user"=>"ana", "password"=>"hunter2"}')).not.toContain("hunter2");
    // ps -ef: a client's password on another process's command line.
    const ps = "app  4242  1  0 10:00 ?  00:00:01 mysql -uapp -pS3cretPw app_db";
    expect(out(ps)).not.toContain("S3cretPw");
    expect(out(ps)).toContain("4242");
    // redis-cli slowlog get: the arguments of a slow command, one per line.
    const slow = '1) 1) (integer) 7\n   4) 1) "AUTH"\n      2) "token=abcdef123456"';
    expect(out(slow)).not.toContain("abcdef123456");
    expect(out("GET /api?access_token=zzzz9999 HTTP/1.1")).not.toContain("zzzz9999");
  });

  it("masks the personal data whose shape gives it away", () => {
    const line =
      "contact ana.silva@cm-exemplo.invalid tel +351 912 345 678 nif 123456789 " +
      "iban PT50000201231234567890154 card 4111 1111 1111 1111";
    const m = maskOutputText(line);
    expect(m.value).not.toContain("ana.silva");
    expect(m.value).toContain("***@cm-exemplo.invalid");
    expect(m.value).not.toContain("912 345 678");
    expect(m.value).not.toContain("123456789");
    expect(m.value).not.toContain("PT50000201231234567890154");
    expect(m.value).not.toContain("4111 1111 1111 1111");
    expect(m.count).toBe(5);
    expect(maskPersonalText("ligar tel: 912345678").value).toBe("ligar tel: ***");
    expect(maskPersonalText('{"nif":"123456789"}').value).toBe('{"nif":"***"}');
    expect(maskPersonalText("card=4111111111111111").value).toBe("card=***");
  });

  it("keeps what a diagnosis reads: PIDs, sizes, times, addresses, unit names", () => {
    const keep = [
      "postgres  1234  0.0  1.2 123456 7890 ?  Ss  10:00  0:00 /usr/pgsql-14/bin/postmaster",
      "10.0.0.12 - - [19/Oct/2026:17:13:02 +0000] \"GET / HTTP/1.1\" 200 5123",
      "postgresql@14.service - PostgreSQL 14 database server",
      "MemTotal:       16303412 kB",
      "uptime 123456780 s",
      "2026-10-19 17:13:02.123456 UTC",
      "000000010000000000000003",
      // A size, a volume and a total that read as a phone or a tax number, in their tables.
      "-rw-r--r--. 1 app app 250123456 Oct 19 17:13 production.log",
      "/dev/mapper/data  xfs  912345678  123456789  788888889  14% /data",
      "923456789\t/var/log",
      // /proc/N/stat: numbers split by single spaces that a card rule could join.
      "4242 (nginx) S 1 4242 4242 0 -1 4194560 4111 1111 1111 1111 0 0",
    ];
    for (const l of keep) expect(maskOutputText(l), l).toEqual({ value: l, count: 0 });
  });

  it("leaves an empty output and an already masked one as they are", () => {
    expect(maskOutputText("")).toEqual({ value: "", count: 0 });
    expect(maskOutputText("password=***")).toEqual({ value: "password=***", count: 0 });
  });

  it("tells the model what was masked and not to write it back", () => {
    expect(maskedOutputNote(1)).toMatch(/1 value that .* was replaced/);
    expect(maskedOutputNote(3)).toMatch(/never write \*\*\* back/);
  });

  // The limit is the 10 s below; the runner's own must be longer, or it cuts in first.
  it("masks a large output in reasonable time", { timeout: 30_000 }, () => {
    const line = `${"2026-10-19T17:13:02 INFO request id=4242 path=/api/v1/items took 12ms ".repeat(25)}\n`;
    const big = line.repeat(Math.ceil((1024 * 1024) / line.length));
    const t0 = Date.now();
    maskOutputText(big);
    // One unbroken line, the shapes a pattern could rescan from every start: the server
    // chooses what it sends, and this runs in the app's main process.
    for (const unit of ["a-", "a.", "pass.", "x@", "-p", "4 ", "curl a "]) {
      maskOutputText(unit.repeat(Math.ceil((1024 * 1024) / unit.length)));
    }
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});

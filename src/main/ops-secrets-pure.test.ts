import { describe, it, expect } from "vitest";
import {
  maskAuditEvent,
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

import { describe, expect, it } from 'vitest'
import { operatorLineVerdict } from './ops-operator-cmd-pure'

const denied = (line: string): string | undefined => {
  const v = operatorLineVerdict(line)
  return v && 'denied' in v ? v.denied : undefined
}
const hidden = (line: string): boolean => {
  const v = operatorLineVerdict(line)
  return !!v && 'hidden' in v
}

describe('operatorLineVerdict: the denylist applies to the command that runs', () => {
  it.each([
    'sudo reboot',
    'reboot',
    '/sbin/shutdown -h now',
    'X=1 reboot',
    'sudo -i reboot',
    'sudo -s reboot',
    'sudo -E -u root reboot',
    "sudo -s 'shutdown -h now'",
    'sudo --login reboot',
    "bash -c 'sudo reboot'",
    'bash -lc "sudo reboot"',
    "sh -c 'tail -n 5 /var/log/messages; sudo reboot'",
    "/bin/bash -x -c 'reboot'",
    "sudo bash -c 'systemctl poweroff'",
    'nohup sudo reboot',
    'nohup reboot &',
    'env reboot',
    'env -i PATH=/usr/bin reboot',
    "env -S 'sudo reboot'",
    'timeout 5 reboot',
    'timeout -s KILL 5 sudo reboot',
    'timeout --signal=KILL 5s reboot',
    'nice -n 10 reboot',
    'nice -5 reboot',
    'ionice -c 3 reboot',
    'setsid -f reboot',
    'stdbuf -o L reboot',
    'exec reboot',
    'command reboot',
    'builtin reboot',
    'time reboot',
    'doas reboot',
    'doas -u root reboot',
    'pkexec --user root reboot',
    "su -c 'reboot'",
    "su - root -c 'reboot'",
    "su root -c 'systemctl reboot'",
    "sudo su -c 'reboot'",
    'runuser -u root -- reboot',
    "runuser -l root -c 'reboot'",
    "watch -n 5 'sudo reboot'",
    'watch -n 5 reboot',
    "flock /tmp/x.lock -c 'reboot'",
    'flock -w 5 /tmp/x.lock reboot',
    'chroot / reboot',
    "ssh db-01 'sudo reboot'",
    'ssh -p 22 db-01 sudo reboot',
    'ssh db-01 -t sudo reboot',
    'busybox reboot',
    "eval 'sudo reboot'",
    'eval sudo reboot',
    'xargs -a /tmp/list sudo reboot',
    'find /tmp -maxdepth 0 -exec sudo reboot \\;',
    "nohup timeout 5 nice -n 5 env -i bash -c 'sudo -i reboot'",
    'strace -f -o /tmp/t reboot',
    "tmux new-session -d 'sudo reboot'",
    'systemd-run --unit=x reboot',
    'echo "$(sudo reboot)"',
    "echo \"$(bash -c 'reboot')\"",
    'echo `reboot`',
    'diff <(sudo reboot) /dev/null',
    'if true; then sudo reboot; fi',
    'for i in 1; do sudo reboot; done',
    '{ sudo reboot; }',
    'tail -n 5 /var/log/messages\nsudo reboot'
  ])('refuses %j', (line) => {
    expect(denied(line)).toBeDefined()
  })

  it('names the shape that fired', () => {
    expect(denied("bash -c 'sudo reboot'")).toBe('power')
    expect(denied("nohup sudo rm -rf /")).toBe('rm-recursive-root')
    expect(denied("sudo -i psql -c 'drop table users'")).toBe('pg-drop')
    expect(denied("timeout 5 sudo systemctl isolate rescue.target")).toBe('systemctl-power')
    expect(denied("env -i sudo iptables -F")).toBe('firewall-flush')
  })
})

describe('operatorLineVerdict: a line that hides its command is refused', () => {
  it.each([
    'X=reboot; sudo $X',
    'sudo "$CMD"',
    'sudo /sbin/rebo?t',
    'sudo /sbin/reb*',
    'sudo /sbin/{reboot,}',
    '`echo reboot`',
    'echo reboot | sh',
    'echo reboot | sudo bash',
    'printf reboot | sudo -s',
    "echo 'sudo reboot' | su -",
    'echo reboot | bash -s',
    'bash < /tmp/cmds',
    "bash <<< 'reboot'",
    "echo 'reboot' | at now",
    'source /dev/stdin < /tmp/cmds',
    'echo reboot | ssh db-01',
    'echo reboot | xargs sudo',
    'echo reboot | xargs -n1 sudo -u root',
    'echo reboot | xargs sh -c',
    'echo reboot | xargs env',
    "echo reboot | xargs -I{} sh -c '{}'",
    'echo reboot | xargs -I CMD sudo CMD',
    "sudo bash -c 'reboot",
    'echo "unclosed'
  ])('refuses %j', (line) => {
    expect(hidden(line)).toBe(true)
  })

  it('refuses wrappers nested past the limit', () => {
    expect(hidden(`${'nohup '.repeat(20)}uptime`)).toBe(true)
  })

  it('stays fast on a long line of wrappers it can only guess at', () => {
    const t0 = Date.now()
    expect(operatorLineVerdict(`${'tmux '.repeat(300)}uptime`)).not.toBeNull()
    expect(Date.now() - t0).toBeLessThan(2000)
  })
})

describe('operatorLineVerdict: what the operator may be asked to run', () => {
  it.each([
    'sudo -n tail -n 50 /var/log/secure',
    "PGPASSWORD=x psql -h 127.0.0.1 -c 'select 1'",
    "sudo -u postgres psql -c 'select count(*) from users'",
    'tail -n 5 /var/log/messages',
    'journalctl -u nginx --since today | grep -i reboot',
    'grep -c shutdown /var/log/messages',
    'last reboot',
    '/usr/local/sbin/jarvis run script app/restart',
    'sudo systemctl restart nginx',
    "sudo bash -c 'tail -n 50 /var/log/secure'",
    "su - postgres -c 'psql -c \"select 1\"'",
    'timeout 10 sudo systemctl status nginx',
    'nohup /opt/app/bin/worker > /tmp/worker.log 2>&1 &',
    'ssh db-01 uptime',
    "watch -n 5 'systemctl status nginx'",
    'find /var/log -name "*.gz" -mtime +30 -exec ls -l {} \\;',
    'ls /var/log/*.log | xargs -n1 wc -l',
    "ls /etc/nginx/conf.d | xargs -I{} sh -c 'echo {}'",
    'bash /opt/scripts/check.sh',
    'sudo -i',
    'command -v reboot',
    '[ -f /etc/nginx/nginx.conf ]',
    'ls /var/log/*.log',
    'echo "$(date)"',
    'df -h # the root filesystem'
  ])('lets %j through', (line) => {
    expect(operatorLineVerdict(line)).toBeNull()
  })
})

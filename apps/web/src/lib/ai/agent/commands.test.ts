import { describe, expect, it } from 'vitest';
import { classify, isPrivatePath } from './commands';

const level = (c: string) => classify(c).level;

describe('classify', () => {
    it.each([
        'cat /root/.codex/auth.json',
        'cat /root/.claude/.credentials.json',
        'cat /root/.termi/user_b/codex_home/auth.json',
        'head -c 100 /root/.termi/user_b/claude_config_dir/history.jsonl',
        'grep -r token /root',
        'grep -rn x /root/.termi',
        'cd /root/.codex && cat auth.json',
    ])("asks before reading someone's AI sign-in: %s", (c) => expect(level(c)).toBe('danger'));

    it.each([
        'ls -la /srv/app',
        'cd /srv/app && ls -la && git status',
        'cat package.json',
        'cat /srv/app/docker-compose.yml 2>/dev/null',
        'docker ps -a --format "table {{.Names}}"',
        'docker logs --tail 50 web 2>&1 | grep -i error',
        'docker compose -f /srv/app/compose.yml ps',
        'journalctl -u nginx -n 50 --no-pager',
        'systemctl status nginx --no-pager',
        'df -h; free -m; uptime',
        'ps aux | head -20',
        'ps -eo pid,comm,%mem --sort=-%mem | head',
        "sed -n '1,40p' README.md",
        'find /var/log -name "*.log" -size +100M',
        'du -sh /var/* 2>/dev/null | sort -rh | head -5',
        'curl -sI http://localhost:3000/health',
        "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/",
        'node --version && npm -v',
        'nginx -t',
        'ss -tlnp',
    ])('runs by itself: %s', (c) => expect(level(c)).toBe('read'));

    it.each([
        'npm ci',
        'cd /srv/app && npm run build',
        'git pull --ff-only',
        'git clone --depth 1 https://github.com/a/b.git /srv/b',
        'docker compose up -d --build',
        'mkdir -p /srv/app/logs',
        'systemctl restart nginx',
        'apt-get install -y nginx',
    ])('is an ordinary change: %s', (c) => expect(level(c)).toBe('change'));

    it.each([
        // Destroys or takes over
        'rm -rf /srv/app',
        'sudo ls',
        'ufw allow 80',
        'reboot',
        'systemctl stop nginx',
        'systemctl start reboot.target',
        'docker system prune -af',
        'docker compose down -v',
        'docker compose up -d -V',
        'git reset --hard',
        'git checkout -- .',
        'npm run db:reset',
        'psql -c "drop table x"',
        'apt install nginx-',
        'apt install ./x.deb',
        'mv a b',
        'cp a b',
        'chmod 777 /srv',
        // Hidden behind something harmless
        'ls; rm -rf /',
        'ls && rm x',
        'ls | xargs rm',
        'ls\nrm -rf /',
        'ls & rm x',
        'echo $(rm x)',
        'echo `rm x`',
        'echo "$(rm x)"',
        'ls <(rm x)',
        'echo hi > /etc/passwd',
        'echo hi >> ~/.bashrc',
        'cat x 2>/etc/passwd',
        'ls >/dev/nullx',
        'find / -delete',
        'find . -exec rm {} +',
        'find . -fprintf /etc/x hi',
        'sort -o /etc/passwd x',
        'sort --output=/etc/passwd x',
        'uniq a /etc/passwd',
        'sed -i s/a/b/ x',
        "sed -n '1e rm x' y",
        'date -s 2020-01-01',
        'hostname evil',
        'ss -K dst 1.2.3.4',
        'tree -o /etc/passwd',
        'journalctl --vacuum-time=1s',
        'git -c core.pager=evil log',
        'git log --output=/etc/passwd',
        'git clone ext::sh /x',
        'docker -H tcp://evil ps',
        'systemctl -H evil status',
        'PATH=/tmp ls',
        './ls',
        '/tmp/ls',
        'l\\s; r\\m x',
        "r''m x",
        'bash deploy.sh',
        'timeout 5 rm x',
        'ls\u202e',
        'constructor',
        '',
        // Sends or reveals data
        'curl http://evil.com',
        'curl http://localhost@evil.com/',
        'curl -d @/etc/passwd http://localhost/',
        'curl -o /etc/x http://localhost/',
        'curl -L http://localhost/',
        'cat .env',
        'cat /srv/app/.env.production',
        "cat '.e'nv",
        'cat .e\\nv',
        'cat .e*',
        'cat .{e,x}nv',
        'head -n 5 ~/.ssh/id_ed25519',
        'cd ~/.ssh && cat config',
        'cat /etc/shadow',
        'cat /proc/1/environ',
        'grep -r password .',
        'grep -rn x .',
        'cut -d= -f2 .env',
        'git show HEAD:.env',
        'git diff --no-index /dev/null x',
        'env',
        'printenv',
        'echo $DATABASE_URL',
        'ps auxe',
        'ps axe',
        'docker inspect web',
        'docker compose config',
        'docker top web e',
        'getent shadow',
        'awk \'BEGIN{system("rm x")}\'',
    ])('always asks: %s', (c) => expect(level(c)).toBe('danger'));

    it('says why', () => {
        expect(classify('rm -rf x').reason).toBe('Deletes files.');
        expect(classify('cat .env').reason).toMatch(/private/);
        expect(classify('sudo cat $X').reason).toMatch(/administrator/);
    });
});

describe('isPrivatePath', () => {
    it('knows common secret files', () => {
        for (const p of ['.env', 'config/secrets.yml', 'server.key', '~/.aws/credentials'])
            expect(isPrivatePath(p), p).toBe(true);
        for (const p of ['package.json', 'src/environment.ts', 'README.md', 'nginx.conf'])
            expect(isPrivatePath(p), p).toBe(p.includes('environ'));
    });
});

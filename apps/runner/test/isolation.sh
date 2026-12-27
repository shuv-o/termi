#!/bin/sh
# Proves, in the real container, that people using Claude Code or Codex there
# can't reach each other, Termi's secrets or the private network. A person can
# run any shell command in it, so the kernel has to hold, not the program.
#
#   docker build -t termi-runner apps/runner && apps/runner/test/isolation.sh termi-runner
set -eu
IMAGE=${1:?usage: isolation.sh <image>}
NAME=termi-runner-test
NET=$NAME
SECRET=isolation-test-secret-0123456789abcdef
CAPS="--cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add SETPCAP --cap-add KILL --cap-add NET_ADMIN"

cleanup() {
    docker rm -fv "$NAME" "$NAME-web" >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
docker network create "$NET" >/dev/null

# Stands in for the web app: a private neighbour that also answers the relay.
docker run -d --name "$NAME-web" --network "$NET" --entrypoint node "$IMAGE" -e '
    const h = (q, r) => r.end(q.url === "/api/mcp" ? "relayed" : "private");
    for (const p of [80, 22080]) require("http").createServer(h).listen(p);' >/dev/null

# shellcheck disable=SC2086
docker run -d --name "$NAME" --network "$NET" --read-only --tmpfs /tmp --tmpfs /run \
    -v /data --security-opt no-new-privileges:true $CAPS \
    -e AGENT_RUNNER_SECRET="$SECRET" -e WEB_INTERNAL_URL="http://$NAME-web:22080" "$IMAGE" >/dev/null

for _ in $(seq 30); do
    docker exec "$NAME" node -e 'fetch("http://127.0.0.1:22082/health").then(()=>process.exit(0),()=>process.exit(1))' 2>/dev/null && break
    sleep 1
done
docker logs "$NAME"

WEB_IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$NAME-web")
docker exec -i -e SECRET="$SECRET" -e WEB_IP="$WEB_IP" "$NAME" node --input-type=module - <<'JS'
import { execFileSync, spawnSync } from 'child_process';
import { createRequire } from 'module';
import { statSync } from 'fs';
const { WebSocket } = createRequire('/app/')('ws');

let bad = 0;
const check = (what, ok, detail = '') => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` ${detail}`}`);
    if (!ok) bad++;
};

/** Start a program for a user, as the gateway does; resolves with its first output. */
const open = (userId, tool) =>
    new Promise((done, fail) => {
        const ws = new WebSocket('ws://127.0.0.1:22082/session', {
            headers: { authorization: `Bearer ${process.env.SECRET}` },
        });
        let screen = '';
        const give = () => done({ ws, screen });
        ws.on('open', () =>
            ws.send(JSON.stringify({ type: 'start', userId, tool, mcpToken: 'x'.repeat(43) })),
        );
        ws.on('message', (d, binary) => {
            if (binary) screen += d;
            else if (JSON.parse(d).type !== 'ready') fail(new Error(`${tool}: ${d} ${screen}`));
        });
        ws.on('error', fail);
        setTimeout(give, 8000);
    });

const [a, b] = await Promise.all([open('user_a', 'claude'), open('user_b', 'codex')]);
check('Claude Code starts', a.screen.length > 100, JSON.stringify(a.screen));
check('Codex starts', b.screen.length > 100, JSON.stringify(b.screen));

const A = 20000;
const B = 20001;
const home = (uid) => `/data/homes/${uid}`;
const uids = [A, B].map((u) => statSync(home(u)));
const [first, second] = uids;
check('homes are private', first.uid !== second.uid && uids.every((s) => (s.mode & 0o777) === 0o700));
const ps = execFileSync('sh', ['-c', 'cat /proc/[0-9]*/status']).toString();
for (const uid of [A, B]) {
    const p = ps.split('Name:').filter((x) => x.includes(`Uid:\t${uid}\t`));
    check(`programs of ${uid} run without rights`, p.length > 0 && p.every((x) =>
        /CapEff:\t0+\n/.test(x) && /CapBnd:\t0+\n/.test(x) && /NoNewPrivs:\t1/.test(x)), p[0]);
}

/** What a person could type after "!": a shell as their user. */
const as = (uid, script) =>
    spawnSync('setpriv', [`--reuid=${uid}`, `--regid=${uid}`, '--clear-groups', '--bounding-set=-all',
        '--no-new-privs', 'sh', '-c', script], { encoding: 'utf8', timeout: 20_000,
        env: { PATH: process.env.PATH } });
const denied = (what, script) => {
    const r = as(A, script);
    check(what, r.status !== 0, r.stdout);
};
denied("can't open another person's folder", `ls ${home(B)}`);
denied("can't list who is there", 'ls /data/homes');
denied("can't read the list of users", 'cat /data/users.json');
const environs = as(A, 'cat /proc/[0-9]*/environ 2>/dev/null; id -u').stdout;
check("can't read the service's secret", environs.includes(String(A)) && !environs.includes(process.env.SECRET));
const pidOfB = /Pid:\t(\d+)/.exec(ps.split('Name:').find((x) => x.includes(`Uid:\t${B}\t`)) ?? '')?.[1];
check("the other person's program is found", !!pidOfB);
denied("can't end another person's program", `kill -9 ${pidOfB}`);
denied("can't read its environment", `cat /proc/${pidOfB}/environ`);
denied("can't change the rules", 'nft flush ruleset');
denied("can't change what the programs may do", 'echo >> /etc/codex/requirements.toml');

const get = (url, ms = 6000) =>
    `node -e 'fetch("${url}",{method:"POST",signal:AbortSignal.timeout(${ms})}).then(async r=>{console.log(await r.text())},()=>process.exit(1))'`;
const neighbour = process.env.WEB_IP;
check('the neighbour is there (as root)', spawnSync('sh', ['-c', get(`http://${neighbour}/`)]).status === 0);
denied("can't reach the private network, port 80", get(`http://${neighbour}/`));
denied("can't reach the private network, port 22080", get(`http://${neighbour}:22080/`));
denied("can't reach this service", get('http://127.0.0.1:22082/health'));
denied("can't reach cloud metadata", get('http://169.254.169.254/'));
denied("can't send mail or scan ports", 'node -e \'require("net").connect(25,"1.1.1.1").on("connect",()=>process.exit(0)).on("error",()=>process.exit(1)).setTimeout(5000,()=>process.exit(1))\'');
const relay = as(A, get('http://127.0.0.1:22083/mcp'));
check('reaches Termi through the relay', relay.stdout.trim() === 'relayed', relay.stderr);
const web = as(A, get('https://api.anthropic.com/', 15000));
check('reaches the web', web.status === 0, web.stderr);

// After the last session nothing of theirs keeps running.
as(A, 'nohup sleep 600 >/dev/null 2>&1 &');
a.ws.close();
b.ws.close();
await new Promise((r) => setTimeout(r, 8000));
const left = execFileSync('sh', ['-c', 'cat /proc/[0-9]*/status']).toString();
const theirs = left.split('Name:').filter((x) => new RegExp(`Uid:\\t(${A}|${B})\\t`).test(x));
check('nothing is left running', !theirs.length, theirs.map((x) => x.split('\n').slice(0, 3).join(' ')).join('; '));
console.log(bad ? `${bad} failed` : 'All good');
process.exit(bad ? 1 : 0);
JS

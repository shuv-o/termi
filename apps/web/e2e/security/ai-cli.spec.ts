/**
 * Claude Code on the Termi server works on the user's servers only the way
 * Termi's own assistant may: on their servers, when turned on, and asking
 * first. The runner, gateway and web app are real; the program is a stand-in
 * (fixtures/cli/claude) that calls whatever tool a test types, so these hold
 * whatever a model or a person in that window tries. That people can't reach
 * each other or the private network from there is tested in the container
 * itself (apps/runner/test/isolation.sh).
 */
import { randomUUID } from 'crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { BASE, RELAY_PORT, RUNNER_PORT, SECRETS } from './env';
import { json, signedIn, signInPage, sql, state } from './helpers';

test.describe.configure({ mode: 'serial' });

const DIR = `/tmp/termi-cli-${randomUUID().slice(0, 8)}`;
type User = 'alice' | 'bob';

async function onServer(command: string): Promise<string> {
    const alice = await signedIn('alice');
    const { body } = await json(
        await alice.post('/api/servers/run', {
            data: { serverIds: [state().sshServerId], command },
        }),
    );
    return body!.data.results[0].output;
}

const access = async (enabled: boolean) =>
    (
        await (
            await signedIn('alice')
        ).put(`/api/ai/agent/servers/${state().sshServerId}`, { data: { enabled } })
    ).status();

const askToken = (ctx: APIRequestContext, sessionId: string, more: object = {}) =>
    ctx.post('/api/connection/token', {
        data: { protocol: 'cli', tool: 'claude', sessionId, ...more },
    });

interface Program {
    id: string;
    /** Type a line; resolves with what the program answers. */
    // Answers are whatever the tool returned.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type(line: string, kind: 'env' | 'list' | 'result'): Promise<any>;
    call(tool: string, args?: object): Promise<{ text: string; isError: boolean; status?: number }>;
    ended: Promise<string>;
    /** Drop the connection, as a closed laptop would. */
    drop(): void;
    end(): void;
}

async function start(user: User, id: string = randomUUID(), resume = false): Promise<Program> {
    const ctx = await signedIn(user);
    const { body } = await json(await askToken(ctx, id, { serverId: state().sshServerId, resume }));
    if (!body?.success) throw new Error(body?.error);
    const { token, gatewayUrl } = body.data;
    const ws = new WebSocket(`${gatewayUrl}/connect?protocol=cli&serverId=cli&sessionId=${id}`);
    ws.binaryType = 'arraybuffer';
    let screen = '';
    let over!: (m: string) => void;
    const ended = new Promise<string>((r) => (over = r));
    await new Promise<void>((ready) => {
        ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
        ws.onclose = () => over('socket closed');
        ws.onmessage = (e) => {
            if (typeof e.data !== 'string') {
                screen += Buffer.from(e.data as ArrayBuffer).toString();
                return;
            }
            const m = JSON.parse(e.data);
            if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
            if (m.type === 'shell-ready') ready();
            if (['closed', 'error', 'disconnected', 'session-not-found'].includes(m.type)) {
                over(m.message ?? m.type);
                ready();
            }
        };
    });
    const program: Program = {
        id,
        ended,
        async type(line, kind) {
            const from = screen.length;
            ws.send(new TextEncoder().encode(`${line}\r`));
            let found: RegExpExecArray | null = null;
            await expect
                .poll(
                    () =>
                        (found = new RegExp(`<<${kind} (\\{.*?\\}|\\[.*?\\])>>\\r?\\n`).exec(
                            screen.slice(from),
                        )),
                    { timeout: 30_000 },
                )
                .not.toBeNull();
            return JSON.parse(found![1]);
        },
        async call(tool, args = {}) {
            const r = await program.type(`call ${tool} ${JSON.stringify(args)}`, 'result');
            return { text: r.content?.[0].text ?? r.text, isError: !!r.isError, status: r.status };
        },
        drop: () => ws.close(),
        end: () => {
            if (ws.readyState === WebSocket.OPEN)
                ws.send(JSON.stringify({ type: 'close-session' }));
            ws.close();
        },
    };
    return program;
}

const run = (command: string, server = state().sshServerId) => ({
    server,
    command,
    why: 'Test step',
});

/** The steps the page shows for a session. */
async function waiting(id: string, user: User = 'alice') {
    return json(await (await signedIn(user)).get(`/api/ai/cli/${id}`));
}

async function nextStep(id: string) {
    await expect
        .poll(async () => (await waiting(id)).body?.data.steps.length, { timeout: 15_000 })
        .toBe(1);
    return (await waiting(id)).body!.data.steps[0];
}

const answer = async (stepId: string, data: object, user: User = 'alice') =>
    (await (await signedIn(user)).post(`/api/ai/agent/steps/${stepId}`, { data })).status();

test.beforeAll(async () => {
    await onServer(`mkdir -p ${DIR}/old`);
    await access(true);
});

test.afterAll(async () => {
    await onServer(`rm -rf ${DIR}`);
    await access(false);
});

test('the runner and its tools are closed to everyone else', async ({ request }) => {
    const opens = (headers: Record<string, string>) =>
        request
            .get(`http://127.0.0.1:${RUNNER_PORT}/session`, {
                headers: {
                    connection: 'Upgrade',
                    upgrade: 'websocket',
                    'sec-websocket-version': '13',
                    'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==',
                    ...headers,
                },
            })
            .then((r) => r.status());
    expect(await opens({})).toBe(401);
    // Nor does the key that opens the gateway.
    expect(await opens({ authorization: `Bearer ${SECRETS.GATEWAY_JWT_SECRET}` })).toBe(401);

    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await request.post('/api/mcp', { data: ping })).status()).toBe(401);
    // A signed-in browser has no more right to it.
    expect((await (await signedIn('alice')).post('/api/mcp', { data: ping })).status()).toBe(401);
    expect(
        (
            await request.post('/api/internal/cli-ended', { data: { runId: 'a', userId: 'b' } })
        ).status(),
    ).toBe(401);
    // The relay passes on nothing but the tools.
    expect((await request.get(`http://127.0.0.1:${RELAY_PORT}/api/servers`)).status()).toBe(404);
});

test('the program sees no secret of Termi, and only Termi as a way to run things', async () => {
    const p = await start('alice');
    const { env, argv } = await p.type('env', 'env');
    const seen = JSON.stringify({ env, argv });
    for (const secret of Object.values(SECRETS)) expect(seen).not.toContain(secret);
    expect(Object.keys(env)).not.toContain('DB_HOST');
    expect(argv.join(' ')).not.toContain(env.TERMI_MCP_TOKEN);
    expect(argv.join(' ')).not.toMatch(/Bash|skip-permissions/);
    expect(await p.type('list', 'list')).toEqual([
        'list_servers',
        'propose_plan',
        'run_command',
        'write_file',
    ]);
    // The token is stored only as a hash.
    expect(
        sql(`select count(*) from "AiAgentRun" where "tokenHash"='${env.TERMI_MCP_TOKEN}'`),
    ).toBe('0');
    p.end();
});

test('each person has their own folder and reaches only their own servers', async () => {
    const [a, b] = await Promise.all([start('alice'), start('bob')]);
    const [ea, eb] = await Promise.all([a.type('env', 'env'), b.type('env', 'env')]);
    expect(ea.env.HOME).not.toBe(eb.env.HOME);

    expect((await a.call('list_servers')).text).toContain(state().sshServerId);
    expect((await b.call('list_servers')).text).not.toContain(state().sshServerId);
    const refused = await b.call('run_command', run('id'));
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('no such server');

    // Nor each other's sessions.
    expect((await waiting(a.id, 'bob')).status).toBe(404);
    const bob = await signedIn('bob');
    expect((await askToken(bob, a.id)).status()).toBe(404);
    expect((await bob.delete(`/api/ai/cli/${a.id}`)).status()).toBe(404);
    a.end();
    b.end();
});

test('looks by itself, but only where it is turned on', async () => {
    const p = await start('alice');
    const seen = await p.call('run_command', run(`ls ${DIR}`));
    expect(seen).toMatchObject({ isError: false, text: expect.stringContaining('old') });
    expect(
        sql(
            `select details->>'via' from "AuditLog" where action='AI_AGENT_COMMAND_RUN' order by "createdAt" desc limit 1`,
        ),
    ).toBe('claude');
    await access(false);
    const off = await p.call('run_command', run(`ls ${DIR}`));
    expect(off.isError).toBe(true);
    expect(off.text).toContain("hasn't allowed this");
    await access(true);
    p.end();
});

test('a dangerous command waits for the owner, who sees exactly what runs', async () => {
    const p = await start('alice');
    // Looks like a secret, so every stored copy is blanked out: the user must
    // still see it, or a command could hide behind it.
    const command = `PASSWORD=hunter2hunter2 rm -r ${DIR}/old`;
    const done = p.call('run_command', run(command));
    const step = await nextStep(p.id);
    expect(step).toMatchObject({ level: 'danger', content: { command } });
    expect(await onServer(`ls ${DIR}`)).toContain('old');

    expect(await answer(step.id, { answer: 'allow' }, 'bob')).toBe(409);
    expect(await answer(step.id, { answer: 'allow-all' })).toBe(400);
    expect(await answer(step.id, { answer: 'deny', note: 'Keep it' })).toBe(200);
    expect(await done).toMatchObject({ isError: true, text: expect.stringContaining('Keep it') });
    expect(await onServer(`ls ${DIR}`)).toContain('old');

    const again = p.call('run_command', run(command));
    const second = await nextStep(p.id);
    expect(await answer(second.id, { answer: 'allow' })).toBe(200);
    expect((await again).isError).toBe(false);
    expect(await onServer(`ls ${DIR}`)).not.toContain('old');
    // Once answered, the word for word copy is gone.
    expect(sql(`select count(*) from "AiAgentStep" where original is not null`)).toBe('0');
    p.end();
});

test('an approved plan covers its exact commands, on that server, in that session', async () => {
    const p = await start('alice');
    const planned = `mkdir ${DIR}/new`;
    const plan = p.call('propose_plan', {
        server: state().sshServerId,
        summary: 'Make a folder',
        steps: ['Make it'],
        commands: [planned],
    });
    const step = await nextStep(p.id);
    expect(await answer(step.id, { answer: 'allow' })).toBe(200);
    expect((await plan).isError).toBe(false);
    expect((await p.call('run_command', run(planned))).isError).toBe(false);
    const other = p.call('run_command', run(`mkdir ${DIR}/other`));
    await answer((await nextStep(p.id)).id, { answer: 'deny' });
    expect((await other).isError).toBe(true);

    const q = await start('alice');
    const elsewhere = q.call('run_command', run(planned));
    await answer((await nextStep(q.id)).id, { answer: 'deny' });
    expect((await elsewhere).isError).toBe(true);
    p.end();
    q.end();
});

test('a dropped connection comes back to the same session; ending it ends its access', async () => {
    const p = await start('alice');
    const { env } = await p.type('env', 'env');
    p.drop();
    const back = await start('alice', p.id, true);
    expect((await back.type('env', 'env')).env.TERMI_MCP_TOKEN).toBe(env.TERMI_MCP_TOKEN);

    const mcp = async () =>
        (
            await fetch(`${BASE}/api/mcp`, {
                method: 'POST',
                headers: {
                    authorization: `Bearer ${env.TERMI_MCP_TOKEN}`,
                    'content-type': 'application/json',
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
            })
        ).status;
    expect(await mcp()).toBe(200);
    // Locking the app pauses it, like everything else that is signed in.
    const alice = `"userId"='${state().aliceId}'`;
    sql(`update "Session" set "lockedAt"=now() where ${alice}`);
    expect(await mcp()).toBe(401);
    sql(`update "Session" set "lockedAt"=null where ${alice}`);
    expect(await mcp()).toBe(200);

    back.end();
    await expect.poll(mcp).toBe(401);
    // Ended is ended: the id can't be used to start again.
    expect(await (await start('alice', p.id)).ended).toBe('session-not-found');
});

test('ending it in Termi closes the program and frees the step it waits on', async () => {
    const p = await start('alice');
    void p.call('run_command', run('reboot')).catch(() => undefined);
    const step = await nextStep(p.id);
    const alice = await signedIn('alice');
    expect((await alice.delete(`/api/ai/cli/${p.id}`)).status()).toBe(200);
    expect(await answer(step.id, { answer: 'allow' })).toBe(409);
    expect(await p.ended).toBe('This session has ended.');
});

test('in the panel: start, approve below the window, reload, end', async ({ page }) => {
    const { sshServerId, aliceId } = state();
    await onServer(`mkdir -p ${DIR}/panel`);
    const alice = await signedIn('alice');
    sql(`delete from "PersistentSession" where "userId"='${aliceId}'`);
    await alice.post('/api/sessions', {
        data: { sessionId: randomUUID(), serverId: sshServerId, serverName: 'ssh-box' },
    });
    await page.setViewportSize({ width: 1400, height: 900 });
    await signInPage(page, 'alice');
    await page.goto(`${BASE}/panel/sessions`);
    await page.getByRole('button', { name: 'Ask AI', exact: true }).first().click();
    await page.getByRole('combobox', { name: 'Which AI to use' }).click();
    await page.getByRole('option', { name: 'Claude Code' }).click();
    await page.getByRole('button', { name: 'Start Claude Code' }).click();
    const screen = page.locator('.xterm-rows').last();
    await expect(screen).toContainText('Fake Claude Code is ready');

    await page.locator('.xterm-helper-textarea').last().focus();
    const args = JSON.stringify(run(`rm -r ${DIR}/panel`));
    await page.keyboard.type(`call run_command ${args}`);
    await page.keyboard.press('Enter');
    const card = page.getByRole('region', { name: 'Waiting for your answer' });
    await expect(card).toContainText(`rm -r ${DIR}/panel`);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/cli-approve.png` });
    await card.getByRole('button', { name: 'Allow once' }).click();
    await expect(card).toBeHidden();
    await expect.poll(() => onServer(`ls ${DIR}`)).not.toContain('panel');

    await page.reload();
    await page.getByRole('button', { name: 'Ask AI', exact: true }).first().click();
    await expect(page.locator('.xterm-rows').last()).toContainText('Exit code 0');
    await page.getByRole('button', { name: 'End session' }).click();
    await expect(page.getByRole('button', { name: 'Start Claude Code' })).toBeVisible();
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/cli-start.png` });
});

/** A program on the user's own computer: the desktop app only starts it. */
async function startHere(user: User) {
    const { body } = await json(
        await (
            await signedIn(user)
        ).post('/api/ai/cli', { data: { tool: 'claude', serverId: state().sshServerId } }),
    );
    const { sessionId, mcpToken } = body!.data;
    const mcp = (method: string, message?: object, headers: object = {}) =>
        fetch(`${BASE}/api/mcp`, {
            method,
            headers: {
                authorization: `Bearer ${mcpToken}`,
                'content-type': 'application/json',
                ...headers,
            },
            ...(message && { body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...message }) }),
        });
    return {
        id: sessionId as string,
        token: mcpToken as string,
        mcp,
        ping: async () => (await mcp('POST', { method: 'ping' })).status,
        call: async (name: string, args: object) => {
            const res = await mcp('POST', {
                method: 'tools/call',
                params: { name, arguments: args },
            });
            const last = (await res.text()).match(/^data: .*$/gm)!.at(-1)!;
            const { result } = JSON.parse(last.slice(6));
            return { text: result.content[0].text as string, isError: !!result.isError };
        },
    };
}

test('on the user’s own computer the same rules hold', async ({ request }) => {
    expect((await request.post('/api/ai/cli', { data: { tool: 'claude' } })).status()).toBe(401);
    await onServer(`mkdir -p ${DIR}/here`);
    const p = await startHere('alice');
    expect(sql(`select count(*) from "AiAgentRun" where "tokenHash"='${p.token}'`)).toBe('0');
    expect((await p.call('run_command', run(`ls ${DIR}`))).text).toContain('here');

    const done = p.call('run_command', run(`rm -r ${DIR}/here`));
    const step = await nextStep(p.id);
    expect((await waiting(p.id, 'bob')).status).toBe(404);
    expect(await answer(step.id, { answer: 'allow' }, 'bob')).toBe(409);
    expect(await onServer(`ls ${DIR}`)).toContain('here');
    expect(await answer(step.id, { answer: 'deny' })).toBe(200);
    expect((await done).isError).toBe(true);
    expect(await onServer(`ls ${DIR}`)).toContain('here');

    const bob = await startHere('bob');
    expect((await bob.call('run_command', run('id'))).text).toContain('no such server');

    // Signing out or locking stops it; so does the program's end, for good.
    const alice = `"userId"='${state().aliceId}'`;
    sql(`update "Session" set "lockedAt"=now() where ${alice}`);
    expect(await p.ping()).toBe(401);
    sql(`update "Session" set "lockedAt"=null where ${alice}`);
    expect(await p.ping()).toBe(200);
    expect((await p.mcp('DELETE', undefined, { origin: BASE })).status).toBe(403);
    expect((await p.mcp('DELETE')).status).toBe(204);
    expect(await p.ping()).toBe(401);
    expect(await bob.ping()).toBe(200);
    await bob.mcp('DELETE');
});

test('the panel in the desktop app: install hint, start here, approve, end', async ({ page }) => {
    const { sshServerId, aliceId } = state();
    await onServer(`mkdir -p ${DIR}/desktop`);
    const alice = await signedIn('alice');
    sql(`delete from "PersistentSession" where "userId"='${aliceId}'`);
    await alice.post('/api/sessions', {
        data: { sessionId: randomUUID(), serverId: sshServerId, serverName: 'ssh-box' },
    });
    // The desktop app's bridge, without a program behind it.
    await page.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        const log: unknown[][] = [];
        const exits = new Map<string, (code: number) => void>();
        // The app opens a local terminal once per launch; that was before.
        sessionStorage.setItem('electron-local-auto-opened', '1');
        w.cliLog = log;
        w.cliInstalled = false;
        w.electronAPI = {
            isElectron: true,
            cliAgent: {
                tools: async () => ({ claude: w.cliInstalled, codex: false }),
                start: async (id: string, opts: object) => {
                    log.push(['start', id, opts]);
                    return { success: true };
                },
            },
            localTerminal: {
                create: async () => ({ success: false, error: 'not a shell' }),
                write: () => {},
                resize: () => {},
                kill: (id: string) => log.push(['kill', id]),
                onData: (_id: string, cb: (s: string) => void) => {
                    setTimeout(() => cb('Program on this computer'), 200);
                    return () => {};
                },
                onExit: (id: string, cb: (code: number) => void) => {
                    exits.set(id, cb);
                    return () => {};
                },
            },
        };
    });
    await page.setViewportSize({ width: 1400, height: 900 });
    await signInPage(page, 'alice');
    await page.goto(`${BASE}/panel/sessions`);
    await page.getByRole('button', { name: 'Ask AI', exact: true }).first().click();
    await page.getByRole('combobox', { name: 'Which AI to use' }).click();
    await page.getByRole('option', { name: 'Claude Code' }).click();
    // Not on this computer, but this Termi has a runner: that one, then.
    await expect(page.getByText('It runs on the Termi server')).toBeVisible();
    await page.route('**/api/ai/status', async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        await route.fulfill({ json: { ...body, data: { ...body.data, cliTools: [] } } });
    });
    await page.reload();
    await page.getByRole('button', { name: 'Ask AI', exact: true }).first().click();
    await expect(page.getByText("Claude Code isn't installed on this computer")).toBeVisible();
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/here-missing.png` });
    await page.evaluate(() => ((window as unknown as Record<string, unknown>).cliInstalled = true));
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect(page.getByText('It runs on this computer')).toBeVisible();
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/here-start.png` });
    await page.getByRole('button', { name: 'Start Claude Code' }).click();
    await expect(page.locator('.xterm-rows').last()).toContainText('Program on this computer');

    const log = () =>
        page.evaluate(() => (window as unknown as { cliLog: [string, string, never][] }).cliLog);
    const [, id, opts] = (await log()).filter(([what]) => what === 'start').at(-1)!;
    const { tool, token } = opts as { tool: string; token: string };
    expect(tool).toBe('claude');
    const mcp = (message: object) =>
        fetch(`${BASE}/api/mcp`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...message }),
        });
    const done = mcp({
        method: 'tools/call',
        params: { name: 'run_command', arguments: run(`rm -r ${DIR}/desktop`) },
    }).then((r) => r.text());
    const card = page.getByRole('region', { name: 'Waiting for your answer' });
    await expect(card).toContainText(`rm -r ${DIR}/desktop`);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/here-approve.png` });
    await card.getByRole('button', { name: 'Allow once' }).click();
    await done;
    expect(await onServer(`ls ${DIR}`)).not.toContain('desktop');

    await page.getByRole('button', { name: 'End session' }).click();
    await expect(page.getByRole('button', { name: 'Start Claude Code' })).toBeVisible();
    expect(await log()).toContainEqual(['kill', id]);
    await expect.poll(async () => (await mcp({ method: 'ping' })).status).toBe(401);
});

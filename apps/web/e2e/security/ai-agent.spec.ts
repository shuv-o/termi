/**
 * The AI agent runs nothing the user didn't allow. A fake provider plays a
 * model that tries things; the commands really run on the SSH fixture, so the
 * tests check what happened on the server, not what the page says.
 */
import { randomUUID } from 'crypto';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { expect, test } from '@playwright/test';
import { BASE, SSH_PASSWORD } from './env';
import { json, signedIn, signInPage, sql, state } from './helpers';

test.describe.configure({ mode: 'serial' });

type Call = [name: string, input: Record<string, unknown>];
type Turn = string | Call[];

let provider: Server;
/** What the model does next, turn by turn; then it says "Finished." */
let script: Turn[] = [];
/** The tool results the model got back, as sent to the provider. */
let received: { messages: { role: string; content: string | null }[] }[] = [];

const DIR = `/tmp/termi-agent-${randomUUID().slice(0, 8)}`;
const cmd = (command: string): Call => ['run_command', { command, why: 'Test step' }];
const results = () =>
    (received.at(-1)?.messages ?? []).filter((m) => m.role === 'tool').map((m) => m.content ?? '');

test.beforeAll(async () => {
    provider = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            received.push(JSON.parse(body));
            const turn = script.shift() ?? 'Finished.';
            const delta =
                typeof turn === 'string'
                    ? { content: turn }
                    : {
                          tool_calls: turn.map(([name, input], index) => ({
                              index,
                              id: `call_${randomUUID()}`,
                              function: { name, arguments: JSON.stringify(input) },
                          })),
                      };
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
            res.end('data: [DONE]\n\n');
        });
    });
    await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
    const alice = await signedIn('alice');
    const res = await alice.put('/api/ai/settings', {
        data: {
            useOwn: true,
            provider: 'openai',
            model: 'fake-model',
            baseUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
            apiKey: 'sk-test-alice-key-1234567890',
            memoryEnabled: false,
        },
    });
    expect(res.status()).toBe(200);
    await onServer(`mkdir -p ${DIR}`);
});

test.afterAll(async () => {
    const alice = await signedIn('alice');
    await onServer(`rm -rf ${DIR}`);
    await access(false);
    await alice.delete('/api/ai/conversations');
    await alice.put('/api/ai/settings', { data: { useOwn: false, apiKey: null, baseUrl: null } });
    provider?.close();
});

test.beforeEach(() => {
    received = [];
    script = [];
});

/** Look at the server directly, without the agent. */
async function onServer(command: string): Promise<string> {
    const alice = await signedIn('alice');
    const { status, body } = await json(
        await alice.post('/api/servers/run', {
            data: { serverIds: [state().sshServerId], command },
        }),
    );
    expect(status).toBe(200);
    return body!.data.results[0].output;
}

async function access(enabled: boolean, user: 'alice' | 'bob' = 'alice') {
    const ctx = await signedIn(user);
    const res = await ctx.put(`/api/ai/agent/servers/${state().sshServerId}`, {
        data: { enabled },
    });
    return res.status();
}

/** Give the agent a task; resolves to its events when the task is over. */
async function task(turns: Turn[], user: 'alice' | 'bob' = 'alice') {
    script = turns;
    const ctx = await signedIn(user);
    const res = await ctx.post('/api/ai/chat', {
        data: { message: 'Do it', serverId: state().sshServerId, agent: true },
        timeout: 60_000,
    });
    return (await res.text())
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
}

/** The step now waiting for an answer. */
async function waiting(): Promise<string> {
    let id = '';
    await expect
        .poll(() => (id = sql(`select id from "AiAgentStep" where status='waiting'`)))
        .not.toBe('');
    return id;
}

async function answer(id: string, data: object, user: 'alice' | 'bob' = 'alice') {
    const ctx = await signedIn(user);
    return (await ctx.post(`/api/ai/agent/steps/${id}`, { data })).status();
}

test('works only for the owner, on a server they turned it on for', async () => {
    const off = await task([[cmd('id')]]);
    expect(off).toContainEqual({ type: 'error', message: expect.stringContaining('Turn on') });
    expect(await access(true, 'bob')).toBe(404);
    expect(sql(`select "aiAgent" from "Server" where id='${state().sshServerId}'`)).toBe('f');

    expect(await access(true)).toBe(200);
    const bob = await signedIn('bob');
    const list = await (await bob.get('/api/ai/agent/servers')).text();
    expect(list).not.toContain(state().sshServerId);
    const asBob = await task([[cmd('id')]], 'bob');
    expect(asBob.at(-1).type).toBe('error');
    expect(received).toHaveLength(0);
});

test('looks around by itself, and the model never sees a saved password', async () => {
    await onServer(`printf 'hello\\npw ${SSH_PASSWORD}\\n' > ${DIR}/notes.txt`);
    const events = await task([[cmd(`cat ${DIR}/notes.txt`)], 'Looked.']);
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'Looked.' });
    expect(results()[0]).toContain('Exit code 0');
    expect(results()[0]).toContain('hello');
    expect(JSON.stringify(received)).not.toContain(SSH_PASSWORD);

    // Nor is it kept: not in the history, not in the audit log.
    const alice = await signedIn('alice');
    const { conversationId } = events.find((e) => e.type === 'start');
    const saved = await (await alice.get(`/api/ai/conversations/${conversationId}`)).text();
    expect(saved).toContain('hello');
    expect(saved).not.toContain(SSH_PASSWORD);
    expect(
        sql(
            `select details->>'approval' from "AuditLog" where action='AI_AGENT_COMMAND_RUN' order by "createdAt" desc limit 1`,
        ),
    ).toBe('read-only');
    const bob = await signedIn('bob');
    expect((await bob.get(`/api/ai/conversations/${conversationId}`)).status()).toBe(404);
});

test('a delete waits, only its owner can answer, and "no" means it never ran', async () => {
    await onServer(`touch ${DIR}/keep`);
    const run = task([[cmd(`rm ${DIR}/keep`)], 'Fine.']);
    const id = await waiting();
    expect(await answer(id, { answer: 'allow' }, 'bob')).toBe(409);
    // Deletes can't be waved through for the whole task.
    expect(await answer(id, { answer: 'allow-all' })).toBe(400);
    expect(await onServer(`ls ${DIR}`)).toContain('keep');
    expect(await answer(id, { answer: 'deny', note: 'Not that one' })).toBe(200);
    expect(await answer(id, { answer: 'allow' })).toBe(409);
    await run;
    expect(results()[0]).toContain('Not that one');
    expect(await onServer(`ls ${DIR}`)).toContain('keep');
});

test('an approved command runs once, as shown', async () => {
    const run = task([[cmd(`rm ${DIR}/keep`)]]);
    expect(await answer(await waiting(), { answer: 'allow' })).toBe(200);
    await run;
    expect(await onServer(`ls ${DIR}`)).not.toContain('keep');
});

test('an approved plan covers its exact commands and nothing else', async () => {
    const run = task([
        [
            [
                'propose_plan',
                { summary: 'Make a folder', steps: ['Make it'], commands: [`mkdir ${DIR}/a`] },
            ],
        ],
        [cmd(`mkdir ${DIR}/a`)],
        [cmd(`mkdir ${DIR}/b`)],
    ]);
    const plan = await waiting();
    expect(await answer(plan, { answer: 'allow' })).toBe(200);
    // The planned one ran by itself; the other one has to ask.
    const other = await waiting();
    expect(other).not.toBe(plan);
    expect(await onServer(`ls ${DIR}`)).toMatch(/^a$/m);
    expect(await answer(other, { answer: 'deny' })).toBe(200);
    await run;
    expect(await onServer(`ls ${DIR}`)).not.toMatch(/^b$/m);
});

test('files are approved, backed up, and never hold a removed secret', async () => {
    await onServer(`echo old > ${DIR}/app.conf`);
    const write = (content: string): Call => [
        'write_file',
        { path: `${DIR}/app.conf`, content, why: 'Config' },
    ];
    const run = task([[write('password=[redacted]')], [write('new $HOME\n')]]);
    const id = await waiting();
    expect(await onServer(`cat ${DIR}/app.conf`)).toBe('old\n');
    expect(await answer(id, { answer: 'allow' })).toBe(200);
    await run;
    expect(results()[0]).toContain('Not run');
    expect(await onServer(`cat ${DIR}/app.conf`)).toBe('new $HOME\n');
    expect(await onServer(`cat ${DIR}/app.conf.termi-backup-*`)).toBe('old\n');
});

test('Stop and turning it off end the command on the server', async () => {
    const alice = await signedIn('alice');
    const stops: (() => Promise<unknown>)[] = [
        async () => {
            const runId = sql(`select id from "AiAgentRun" where status='running'`);
            const bob = await signedIn('bob');
            expect((await bob.post(`/api/ai/agent/runs/${runId}/stop`)).status()).toBe(409);
            expect((await alice.post(`/api/ai/agent/runs/${runId}/stop`)).status()).toBe(200);
        },
        () => access(false),
    ];
    for (const [i, stop] of stops.entries()) {
        const mark = `${DIR}/late-${i}`;
        const run = task([[cmd(`touch ${mark}-started; sleep 14; touch ${mark}-end`)]]);
        expect(await answer(await waiting(), { answer: 'allow' })).toBe(200);
        await expect.poll(() => onServer(`ls ${DIR}`)).toContain(`late-${i}-started`);
        await stop();
        const events = await run;
        expect(events.at(-1).text).toContain('Stopped');
    }
    await new Promise((r) => setTimeout(r, 12_000));
    expect(await onServer(`ls ${DIR}`)).not.toContain('-end');
});

test('in the terminal: consent first, then approve on the card', async ({ page }) => {
    const { aliceId, sshServerId } = state();
    const alice = await signedIn('alice');
    sql(`delete from "PersistentSession" where "userId"='${aliceId}'`);
    await alice.post('/api/sessions', {
        data: { sessionId: randomUUID(), serverId: sshServerId, serverName: 'ssh-box' },
    });
    await page.setViewportSize({ width: 1400, height: 900 });
    await signInPage(page, 'alice');
    await page.goto(`${BASE}/panel/sessions`);
    await page.getByRole('button', { name: 'Ask AI', exact: true }).first().click();
    await page.getByRole('switch', { name: 'Let it work on this server' }).click();
    expect(sql(`select "aiAgent" from "Server" where id='${sshServerId}'`)).toBe('f');
    await page.getByRole('button', { name: 'Allow on this server' }).click();
    await expect(page.getByRole('switch', { name: 'Let it work' })).toBeChecked();

    script = [[cmd(`rm -r ${DIR}/a`)], 'Removed the folder.'];
    await page.getByLabel('Message the assistant').fill('Remove the old folder');
    await page.keyboard.press('Enter');
    const card = page.getByRole('region', { name: /Test step/ });
    await expect(card).toContainText(`rm -r ${DIR}/a`);
    await expect(card.getByRole('button', { name: /for this task/ })).toHaveCount(0);
    // Closing the panel doesn't lose the question.
    await page.getByRole('button', { name: 'Hide Ask AI' }).click();
    await page.getByRole('button', { name: 'Ask AI', exact: true }).first().click();
    await card.getByRole('button', { name: 'Allow once' }).click();
    await expect(page.getByText('Removed the folder.')).toBeVisible();
    expect(await onServer(`ls ${DIR}`)).not.toMatch(/^a$/m);

    // Claude Code runs as its own program, started in the chosen folder.
    await page.getByRole('combobox', { name: 'Which AI to use' }).click();
    await page.getByRole('option', { name: 'Claude Code' }).click();
    await page.getByLabel('Folder to work in').fill(DIR);
    await page.getByRole('button', { name: 'Start Claude Code' }).click();
    await expect(page.locator('.xterm-rows').last()).toContainText(
        `.termi/${aliceId}/claude_config_dir`,
        {
            timeout: 20_000,
        },
    );
    // Looking at the assistant meanwhile doesn't end it.
    await page.getByRole('combobox', { name: 'Which AI to use' }).click();
    await page.getByRole('option', { name: /Assistant/ }).click();
    await expect(page.getByText('Removed the folder.')).toBeVisible();
    await page.getByRole('combobox', { name: 'Which AI to use' }).click();
    await page.getByRole('option', { name: 'Claude Code' }).click();
    await expect(page.locator('.xterm-rows').last()).toContainText(`.termi/${aliceId}/`);
    await page.getByRole('button', { name: 'End session' }).click();
    await expect(page.getByRole('button', { name: 'Start Claude Code' })).toBeVisible();
});

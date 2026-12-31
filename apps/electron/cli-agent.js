/**
 * Claude Code and Codex on the user's own computer: starts the copy they
 * installed, in a terminal of the side panel, with Termi's tools (/api/mcp) in
 * place of its own shell and files. The page picks which of the two to start
 * and passes a session token; it can't choose the program's path, options or
 * folder. Signing in happens inside the program, and nothing here reads it.
 *
 * What a session may do on servers is decided by the web app, as on the runner
 * (apps/runner/src/programs.ts, etc/): keep the options in step.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TOOLS = ['claude', 'codex'];
const MARK = '__TERMI_ENV__';

const CLAUDE_SETTINGS = {
    permissions: {
        allow: ['mcp__termi'],
        deny: ['Bash', 'Edit', 'Write', 'Read', 'NotebookEdit'],
        disableBypassPermissionsMode: 'disable',
    },
    disableAllHooks: true,
};

const claudeMcp = (url) => ({
    mcpServers: {
        // Claude Code fills the variable in itself, so the token isn't in `ps`.
        termi: { type: 'http', url, headers: { Authorization: 'Bearer ${TERMI_MCP_TOKEN}' } },
    },
});

const codexConfig = (url) => `# Written by Termi each time Codex starts: changes here are lost.
sandbox_mode = "read-only"
# Nothing may be written here, so there is nothing to ask. Termi asks for servers.
approval_policy = "never"
check_for_update_on_startup = false
web_search = "live"

[features]
shell_tool = false
unified_exec = false
apps = false
plugins = false
computer_use = false
browser_use = false
browser_use_external = false
view_image = false
image_generation = false
hooks = false
skill_mcp_dependency_install = false

[mcp_servers.termi]
url = ${JSON.stringify(url)}
bearer_token_env_var = "TERMI_MCP_TOKEN"
tool_timeout_sec = 7200
default_tools_approval_mode = "approve"
`;

/**
 * The variables a terminal of the user's would have. An app started from the
 * Dock or a menu gets only a bare PATH, without Homebrew, nvm or ~/.local/bin.
 */
function shellEnv(timeoutMs = 8000) {
    if (process.platform === 'win32') return Promise.resolve({ ...process.env });
    return new Promise((resolve) => {
        const chunks = [];
        const child = spawn(
            process.env.SHELL || '/bin/sh',
            ['-ilc', `echo ${MARK}; exec /usr/bin/env -0`],
            { detached: true, stdio: ['ignore', 'pipe', 'ignore'] },
        );
        const timer = setTimeout(() => {
            try {
                process.kill(-child.pid, 'SIGKILL');
            } catch {
                /* it ended meanwhile */
            }
            done();
        }, timeoutMs);
        let over = false;
        const done = () => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            const out = Buffer.concat(chunks).toString();
            const at = out.indexOf(`${MARK}\n`);
            const found = {};
            if (at >= 0)
                for (const line of out.slice(at + MARK.length + 1).split('\0')) {
                    const eq = line.indexOf('=');
                    if (eq > 0) found[line.slice(0, eq)] = line.slice(eq + 1);
                }
            resolve(found.PATH ? found : { ...process.env });
        };
        child.stdout.on('data', (d) => chunks.push(d));
        child.on('error', done);
        child.on('close', done);
    });
}

/** The user's copy of the program, or null. */
function findProgram(tool, env, home = os.homedir()) {
    const win = process.platform === 'win32';
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    const dirs = [
        ...(env[key] ?? '').split(path.delimiter),
        path.join(home, '.local', 'bin'),
        ...(win ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
    ].filter((d) => path.isAbsolute(d));
    for (const dir of dirs)
        for (const ext of win ? ['.exe', '.cmd'] : ['']) {
            const file = path.join(dir, tool + ext);
            try {
                fs.accessSync(file, fs.constants.X_OK);
                if (fs.statSync(file).isFile()) return file;
            } catch {
                /* not here */
            }
        }
    return null;
}

/** Writes the program's settings; returns how to start it. */
function prepare(tool, { file, env, dir, url, token }) {
    // An empty folder: no project of the user's is read along.
    const cwd = path.join(dir, 'work');
    const codexHome = path.join(dir, 'codex');
    for (const d of [dir, cwd, codexHome]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const write = (name, text) => {
        const to = path.join(dir, name);
        fs.writeFileSync(to, text, { mode: 0o600 });
        return to;
    };

    const vars = {
        ...env,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        TERMI_MCP_TOKEN: token,
    };
    let args = [];
    if (tool === 'claude') {
        args = [
            '--strict-mcp-config',
            '--mcp-config',
            write('claude-mcp.json', JSON.stringify(claudeMcp(url))),
            '--settings',
            write('claude-settings.json', JSON.stringify(CLAUDE_SETTINGS)),
            '--tools',
            'WebSearch,WebFetch,AskUserQuestion',
        ];
        // A step may wait a long time for the user's answer.
        vars.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT = '3600000';
        vars.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS = '0';
    } else {
        // Its own home: the user's Codex settings may turn on a shell or other
        // tools, and options can only add to them.
        write(path.join('codex', 'config.toml'), codexConfig(url));
        vars.CODEX_HOME = codexHome;
    }

    // npm installs a .cmd on Windows, which only cmd.exe can start. The
    // options hold no quotes, so quoting each one is enough.
    if (/\.cmd$/i.test(file))
        return {
            file: 'cmd.exe',
            args: `/d /s /c "${[file, ...args].map((a) => `"${a}"`).join(' ')}"`,
            env: vars,
            cwd,
        };
    return { file, args, env: vars, cwd };
}

const size = (n, fallback) => (Number.isInteger(n) && n > 0 && n < 1000 ? n : fallback);

/**
 * `ptys` is the app's list of local terminals: writing, resizing and closing
 * go through the same handlers as for those.
 */
function registerCliAgent(ipcMain, { remoteUrl, guard, nodePty, ptys, send, dir }) {
    const url = new URL('/api/mcp', remoteUrl).toString();
    const mine = new Map(); // id -> what is in `ptys` for it

    /** The session's access to servers ends with the program. */
    const end = (token) =>
        fetch(url, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } }).catch(
            () => {}, // offline: signing out or its age limit ends it
        );

    ipcMain.handle('cli-agent:tools', async (event) => {
        guard(event);
        const env = nodePty ? await shellEnv() : {};
        return Object.fromEntries(TOOLS.map((t) => [t, !!nodePty && !!findProgram(t, env)]));
    });

    ipcMain.handle('cli-agent:start', async (event, id, opts) => {
        guard(event);
        const { tool, token, cols, rows } = opts ?? {};
        if (!nodePty) return { success: false, error: 'This app can’t open local terminals.' };
        if (typeof id !== 'string' || !id || id.length > 255 || ptys.has(id))
            return { success: false, error: 'Invalid terminal ID' };
        if (!TOOLS.includes(tool) || typeof token !== 'string' || !/^[\w-]{43}$/.test(token))
            return { success: false, error: 'Invalid request' };

        // Holds the place, so closing the panel meanwhile is noticed.
        const place = { write() {}, resize() {}, kill() {} };
        ptys.set(id, place);
        const fail = (error) => {
            if (ptys.get(id) === place) ptys.delete(id);
            // Unless the same session is being started again.
            if (!ptys.has(id)) void end(token);
            return { success: false, error };
        };
        try {
            const env = await shellEnv();
            if (ptys.get(id) !== place) return fail('Closed');
            const file = findProgram(tool, env);
            if (!file) return fail('It isn’t installed on this computer.');
            const p = prepare(tool, { file, env, dir, url, token });
            const term = nodePty.spawn(p.file, p.args, {
                name: 'xterm-256color',
                cols: size(cols, 80),
                rows: size(rows, 24),
                cwd: p.cwd,
                env: p.env,
            });
            ptys.set(id, term);
            mine.set(id, term);
            term.onData((data) => {
                if (ptys.get(id) === term) send('local-terminal:data', id, data);
            });
            term.onExit(({ exitCode }) => {
                if (mine.get(id) === term) mine.delete(id);
                if (ptys.get(id) === term) {
                    ptys.delete(id);
                    send('local-terminal:exit', id, exitCode);
                }
                if (!ptys.has(id)) void end(token);
            });
            return { success: true };
        } catch (e) {
            console.error('[cli-agent] could not start:', e);
            return fail(e.message);
        }
    });

    /** The page is gone (reloaded, closed): nobody can answer any more. */
    return function stopAll() {
        for (const [id, term] of mine) {
            if (ptys.get(id) === term) ptys.delete(id);
            try {
                term.kill();
            } catch {
                /* it ended meanwhile */
            }
        }
    };
}

module.exports = { registerCliAgent, findProgram, prepare, shellEnv };

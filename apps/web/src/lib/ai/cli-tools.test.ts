import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startCommand, type CliToolId } from './cli-tools';

describe('startCommand', () => {
    // One Linux login, as shared by several Termi users.
    let home: string;
    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), 'termi-cli-'));
        mkdirSync(join(home, '.local/bin'), { recursive: true });
        mkdirSync(join(home, 'my $app'));
        for (const tool of ['claude', 'codex'])
            writeFileSync(join(home, '.local/bin', tool), '#!/bin/sh\npwd\nenv\n', { mode: 0o755 });
    });
    afterEach(() => rmSync(home, { recursive: true }));

    /** Run the line as that login would; returns what the program sees. */
    const start = (tool: CliToolId, folder: string, user: string) =>
        execFileSync('/bin/sh', ['-c', startCommand(tool, folder, user)!], {
            cwd: home,
            env: {
                HOME: home,
                PATH: '/usr/bin:/bin',
                ANTHROPIC_API_KEY: 'shared-key',
                CLAUDE_CODE_OAUTH_TOKEN: 'shared-token',
                OPENAI_API_KEY: 'shared-key',
            } as unknown as NodeJS.ProcessEnv,
        }).toString();

    it('gives each Termi user their own private sign-in folder', () => {
        const seen = (tool: CliToolId, user: string, name: string) =>
            new RegExp(`^${name}=(.*)$`, 'm').exec(start(tool, '', user))![1];
        for (const [tool, name] of [
            ['claude', 'CLAUDE_CONFIG_DIR'],
            ['claude', 'ANTHROPIC_CONFIG_DIR'],
            ['codex', 'CODEX_HOME'],
        ] as const) {
            const [a, b] = [seen(tool, 'user_a', name), seen(tool, 'user_b', name)];
            expect(a).not.toBe(b);
            expect(a).toContain('/user_a/');
            // The folder exists (Codex refuses to start otherwise) and is private.
            for (const d of [a, join(a, '..'), join(a, '../..')])
                expect(statSync(d).mode & 0o777).toBe(0o700);
        }
    });

    it("doesn't use a key from the shared shell profile", () => {
        expect(start('claude', '', 'u')).not.toMatch(/ANTHROPIC_API_KEY|OAUTH_TOKEN/);
        expect(start('codex', '', 'u')).not.toContain('OPENAI_API_KEY');
    });

    it('starts in the chosen folder', () => {
        expect(start('claude', '~/my $app', 'u')).toMatch(/\/my \$app\n/);
        expect(start('claude', join(home, 'my $app'), 'u')).toMatch(/\/my \$app\n/);
    });

    it('never lets a folder name or user id become a command', () => {
        expect(startCommand('codex', "a'; rm -rf / #", 'u')).toContain(`'a'\\''; rm -rf / #'`);
        expect(startCommand('codex', '$(reboot)', 'u')).toContain(`'$(reboot)'`);
        expect(startCommand('codex', 'a\nreboot', 'u')).toBeNull();
        expect(startCommand('codex', '', '../other')).toBeNull();
    });
});

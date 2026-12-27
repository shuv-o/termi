/**
 * What the agent can do on a server: propose a plan, run a command, write a
 * file. Every input is validated here; what may run is decided in the service.
 */

import { z } from 'zod';
import { REDACTED } from '@/lib/ai/redact';
import type { ToolSpec } from '@/lib/ai/providers';
import type { Level } from './commands';

// Text that shows differently from what it does would defeat approval.
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

const text = (max: number) =>
    z
        .string()
        .max(max)
        .refine((s) => !HIDDEN.test(s), 'must not contain control characters')
        .refine(
            (s) => !s.includes(REDACTED) && !s.includes('[private key redacted]'),
            `contains ${REDACTED}, which stands for a value you cannot see. Ask the user to put the real value in place`,
        );

const command = text(4_000).refine((s) => s.trim() !== '', 'is empty');

export const inputs = {
    propose_plan: z.object({
        summary: text(2_000),
        steps: z.array(text(500)).min(1).max(20),
        commands: z.array(command).max(40),
    }),
    run_command: z.object({
        command,
        why: text(500),
        timeout_seconds: z.number().int().min(1).max(1_800).optional(),
    }),
    write_file: z.object({
        path: text(1_000).refine((p) => /^\/[^\n\r]*[^/\n\r]$/.test(p), 'must be an absolute path'),
        content: text(100_000),
        why: text(500),
    }),
};

export type ToolName = keyof typeof inputs;

const str = (description: string) => ({ type: 'string', description });

export const TOOLS: ToolSpec[] = [
    {
        name: 'propose_plan',
        description:
            'Show the user what you intend to do and wait for their approval. Use it before changing anything, after you have looked around. Lists the exact commands you will run: approved commands then run without asking again if you send them character for character, except dangerous ones, which always ask.',
        schema: {
            type: 'object',
            properties: {
                summary: str('One or two plain sentences: what will be different afterwards.'),
                steps: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'The steps in order, in plain words. Name files you will write.',
                },
                commands: {
                    type: 'array',
                    items: { type: 'string' },
                    description:
                        'Every command that changes something, exactly as you will send it to run_command, including cd.',
                },
            },
            required: ['summary', 'steps', 'commands'],
        },
    },
    {
        name: 'run_command',
        description:
            'Run a command on the server and get its output and exit code. Runs in a fresh POSIX sh without a terminal or input. Termi runs plain looking commands at once and asks the user about the rest.',
        schema: {
            type: 'object',
            properties: {
                command: str('The command line.'),
                why: str(
                    'A few plain words the user sees next to it, such as "Check what is using port 80".',
                ),
                timeout_seconds: {
                    type: 'integer',
                    description:
                        'Stop it after this long. Default 120; at most 1800 for installs and builds.',
                },
            },
            required: ['command', 'why'],
        },
    },
    {
        name: 'write_file',
        description:
            'Create or replace a text file. The user sees the whole content and approves it first. A file that is replaced is backed up next to it. The folder must exist.',
        schema: {
            type: 'object',
            properties: {
                path: str('Absolute path.'),
                content: str('The complete new content.'),
                why: str('A few plain words about what this file is for.'),
            },
            required: ['path', 'content', 'why'],
        },
    },
];

/** What a step shows, and (redacted) what is stored of it. */
export type StepContent = { reason: string } & (
    | {
          kind: 'plan';
          summary: string;
          steps: string[];
          /** `key`: planHash of the command as approved; the stored text is redacted. */
          commands: { command: string; level: Level; key?: string }[];
      }
    | { kind: 'command'; command: string; why: string }
    | { kind: 'file'; path: string; content: string; why: string }
);

export type StepStatus = 'waiting' | 'approved' | 'denied' | 'running' | 'done' | 'failed';

export interface StepView {
    id: string;
    level: Level;
    status: StepStatus;
    content: StepContent;
    output: string;
    exitCode: number | null;
    note: string | null;
    createdAt: string;
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The script behind write_file. `stamp` names the backup, `mark` ends the text. */
export function writeScript(path: string, content: string, stamp: string, mark: string): string {
    const body = content.endsWith('\n') || content === '' ? content : `${content}\n`;
    const p = quote(path);
    const backup = quote(`${path}.termi-backup-${stamp}`);
    return [
        `if [ -d ${p} ]; then echo "That path is a folder." >&2; exit 1; fi`,
        `if [ -e ${p} ]; then cp -p ${p} ${backup} || exit 1; echo "Kept a backup:" ${backup}; fi`,
        `cat > ${p} <<'${mark}' || exit 1`,
        `${body}${mark}`,
        `echo "Wrote" ${p}`,
    ].join('\n');
}

/** Command output as data for the model: it can't close its own block. */
export function outputBlock(output: string): string {
    return `<command_output>\n${output.replace(/<\/?command_output>/gi, '')}\n</command_output>`;
}

/**
 * Decides whether a command the agent wants to run may run by itself. Pure.
 *
 *   read    looks without changing anything: runs automatically
 *   change  an ordinary change (install, build, start): runs if the user
 *           approved it in the plan or allowed changes for the task
 *   danger  can destroy or expose something, or isn't recognised: always asks
 *
 * This is an allowlist, not a blocklist: anything the parser or the tables
 * below don't fully understand is "danger". When adding a command, think about
 * every flag it takes (`sort -o`, `find -delete`, `ss -K`, `date -s`).
 */

export type Level = 'read' | 'change' | 'danger';

export interface Verdict {
    level: Level;
    /** Shown to the user when it asks. */
    reason: string;
}

interface Word {
    text: string;
    /** Holds an unquoted *, ? or [ the shell would expand. */
    glob: boolean;
}

const READ: Verdict = { level: 'read', reason: 'Only looks, changes nothing.' };
const change = (reason: string): Verdict => ({ level: 'change', reason });
const danger = (reason: string): Verdict => ({ level: 'danger', reason });

const UNKNOWN = "Termi can't tell what this command does.";

// ── Parsing ──────────────────────────────────────────────────────────────────

/**
 * Split a command line into simple commands. Returns a reason instead when it
 * uses shell syntax whose effect can't be read off the text.
 */
export function parse(command: string): Word[][] | string {
    if (
        /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/.test(
            command,
        )
    )
        return 'Contains hidden characters.';
    const out: Word[][] = [[]];
    let word: Word | null = null;
    const push = () => {
        if (word) out[out.length - 1].push(word);
        word = null;
    };
    const add = (c: string) => {
        word ??= { text: '', glob: false };
        word.text += c;
    };
    const next = () => {
        push();
        out.push([]);
    };

    for (let i = 0; i < command.length; i++) {
        const c = command[i];
        // Output that is thrown away or merged is harmless; any other
        // redirection writes or reads a file.
        if (!word || /^\d$/.test((word as Word).text) || c === '&') {
            const quiet =
                /^(?:&>\s*\/dev\/null|>\s*\/dev\/null|>&[12]|<\s*\/dev\/null)(?=[\s;|&]|$)/.exec(
                    command.slice(i),
                );
            if (quiet) {
                if (c === '&') push();
                word = null;
                i += quiet[0].length - 1;
                continue;
            }
        }
        if (c === "'") {
            const end = command.indexOf("'", i + 1);
            if (end < 0) return 'Has an unclosed quote.';
            add(command.slice(i + 1, end));
            i = end;
        } else if (c === '"') {
            add('');
            for (i++; command[i] !== '"'; i++) {
                if (i >= command.length) return 'Has an unclosed quote.';
                if (command[i] === '$' || command[i] === '`')
                    return 'Uses a variable or a nested command.';
                if (command[i] === '\\' && '"\\$`'.includes(command[i + 1] ?? ' ')) i++;
                add(command[i]);
            }
        } else if (c === '\\') {
            if (i + 1 >= command.length) return UNKNOWN;
            i++;
            if (command[i] !== '\n') add(command[i]);
        } else if (c === ' ' || c === '\t') {
            push();
        } else if (c === '\n' || c === ';') {
            next();
        } else if (c === '|') {
            if (command[i + 1] === '|') i++;
            else if (command[i + 1] === '&') i++;
            next();
        } else if (c === '&') {
            if (command[i + 1] !== '&') return 'Leaves something running in the background.';
            i++;
            next();
        } else if (c === '>' || c === '<') {
            return c === '>' ? 'Writes to a file.' : 'Feeds a file or text into a command.';
        } else if (c === '$' || c === '`') {
            return 'Uses a variable or a nested command.';
        } else if ('(){}'.includes(c) || (c === '#' && !word)) {
            return UNKNOWN;
        } else {
            add(c);
            if (c === '*' || c === '?' || c === '[') word!.glob = true;
        }
    }
    push();
    return out.filter((s) => s.length > 0);
}

// ── Private files ────────────────────────────────────────────────────────────

/** Paths whose contents are never read without asking. */
const PRIVATE_PATH =
    /(?:^|[/:=.])env(?:$|[./_-])|environ|\.envrc|\.ssh|id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|key|p12|pfx|jks|kdbx|ppk|asc|gpg|sql|dump|sqlite3?|db|tfstate|tfvars)(?:$|[^a-z])|shadow|sudoers|secret|credential|passw|pwd\b|token|private|\.termi\b(?!-)|\.claude|\.codex|auth\.json|\.aws|\.kube|\.docker|\.npmrc|\.yarnrc|\.netrc|\.pgpass|\.my\.cnf|\.git(?:$|\/)|\.git-credentials|\.pypirc|\.config\/|_history|history$|htpasswd|\.vault|wp-config|^\/?proc(?:\/|$)|^\/dev\/(?!null$)|\/proc\//i;

export function isPrivatePath(path: string): boolean {
    return PRIVATE_PATH.test(path);
}

const PRIVATE = danger('May show private data such as passwords or keys.');

// ── Read-only commands ───────────────────────────────────────────────────────

type Check = (args: string[], words: Word[]) => Verdict | null;

const always: Check = () => READ;
const flagsOf = (args: string[]) => args.filter((a) => a.startsWith('-') && a !== '-');
const plain = (args: string[]) => args.filter((a) => !a.startsWith('-'));
/** Read-only as long as every flag is one we know. */
const withFlags =
    (allowed: RegExp): Check =>
    (args) =>
        flagsOf(args).every((f) => allowed.test(f)) ? READ : null;
/** Prints file contents: private files and patterns that could match them ask. */
const reader =
    (allowed: RegExp): Check =>
    (args, words) => {
        if (!flagsOf(args).every((f) => allowed.test(f))) return null;
        return words.some((w) => w.glob || isPrivatePath(w.text)) ? PRIVATE : READ;
    };

const LOCAL_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/[\w./?=&%-]*)?$/;

const curl: Check = (args) => {
    let urls = 0;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (/^-[sSIif]+$/.test(a) || /^--(?:silent|show-error|head|include|fail)$/.test(a))
            continue;
        if (a === '-o' && args[i + 1] === '/dev/null') i++;
        else if (a === '-w' && /^(?:%\{(?:http_code|time_total)\}|\\n| )+$/.test(args[i + 1] ?? ''))
            i++;
        else if ((a === '-m' || a === '--max-time') && /^\d+$/.test(args[i + 1] ?? '')) i++;
        else if (LOCAL_URL.test(a)) urls++;
        else return null;
    }
    return urls ? READ : null;
};

const GIT_FLAGS =
    /^(?:-\d+|-[npsbuvarl]|-vv|--oneline|--stat|--short|--porcelain|--graph|--all|--decorate|--name-only|--name-status|--cached|--staged|--show-current|--abbrev-ref|--no-color|--tags|--list|--always|--(?:since|until|author|format|pretty|max-count)=.*)$/;

const git: Check = (args, words) => {
    let rest = args;
    let w = words;
    for (;;) {
        if (rest[0] === '-C' && rest[1]) [rest, w] = [rest.slice(2), w.slice(2)];
        else if (rest[0] === '--no-pager') [rest, w] = [rest.slice(1), w.slice(1)];
        else break;
    }
    const [sub, ...a] = rest;
    const known = flagsOf(a).every((f) => GIT_FLAGS.test(f));
    const names = plain(a);
    switch (sub) {
        case 'status':
        case 'log':
        case 'diff':
        case 'show':
        case 'rev-parse':
        case 'describe':
        case 'ls-files':
        case 'blame':
        case 'shortlog':
            if (!known) return null;
            return w.slice(1).some((x) => x.glob || isPrivatePath(x.text)) ? PRIVATE : READ;
        case 'branch':
            // `-u` sets the upstream and a name creates a branch.
            return a.every((f) => /^(?:-a|-r|-v|-vv|-l|--list|--all|--show-current)$/.test(f))
                ? READ
                : null;
        case 'tag':
            return a.length === 0 || (a.length === 1 && /^(?:-l|--list)$/.test(a[0])) ? READ : null;
        case 'remote':
            return a.length === 0 || (a.length === 1 && a[0] === '-v') ? READ : null;
        case 'stash':
            return a.length === 1 && a[0] === 'list' ? READ : null;
        case 'clone':
            for (let i = 0; i < a.length; i++) {
                if (/^(?:--depth|--branch|-b)$/.test(a[i])) i++;
                else if (
                    a[i].startsWith('-') &&
                    !/^--(?:depth=\d+|branch=[\w./-]+|single-branch)$/.test(a[i])
                )
                    return null;
            }
            return names.some((n) => /^(?:https:\/\/|git@[\w.-]+:)/.test(n))
                ? change('Downloads a repository.')
                : null;
        case 'pull':
        case 'fetch':
            return flagsOf(a).every((f) => /^(?:--ff-only|--all|--tags|--prune)$/.test(f)) &&
                names.every((n) => /^[\w./-]+$/.test(n))
                ? change('Downloads new code.')
                : null;
        default:
            return null;
    }
};

const DOCKER_READ_FLAGS =
    /^(?:-[aqnl]+|--(?:all|quiet|no-trunc|no-stream|no-color|timestamps|format(?:=.*)?|filter(?:=.*)?|tail(?:=\w+)?|since(?:=.*)?|until(?:=.*)?|services))$/;

const docker: Check = (args) => {
    let [sub, ...a] = args;
    if (sub === undefined) return null;
    if (sub === 'compose') return compose(a, []);
    if (/^(?:container|image|network|volume)$/.test(sub)) {
        if (a[0] !== 'ls') return null;
        [sub, a] = ['ps', a.slice(1)];
    }
    const known = flagsOf(a).every((f) => DOCKER_READ_FLAGS.test(f));
    switch (sub) {
        case 'ps':
        case 'images':
        case 'logs':
        case 'version':
        case 'info':
        case 'port':
            return known ? READ : null;
        case 'stats':
            return known && a.includes('--no-stream') ? READ : null;
        case 'top':
            return a.length === 1 && plain(a).length === 1 ? READ : null;
        case 'system':
            return a.length === 1 && a[0] === 'df' ? READ : null;
        case 'build':
            for (let i = 0; i < a.length; i++) {
                if (/^(?:-t|--tag|-f|--file)$/.test(a[i])) i++;
                else if (a[i].startsWith('-') && !/^--(?:pull|no-cache|tag=.*|file=.*)$/.test(a[i]))
                    return null;
            }
            return change('Builds a container image.');
        case 'pull':
            return flagsOf(a).length === 0 ? change('Downloads a container image.') : null;
        case 'start':
        case 'restart':
            return flagsOf(a).length === 0 ? change(`Will ${sub} containers.`) : null;
        default:
            return null;
    }
};

const compose: Check = (args) => {
    let a = args;
    for (;;) {
        if (/^(?:-f|--file|-p|--project-name|--project-directory)$/.test(a[0] ?? '') && a[1])
            a = a.slice(2);
        else break;
    }
    const [sub, ...rest] = a;
    const flags = flagsOf(rest);
    switch (sub) {
        case 'ps':
        case 'logs':
        case 'ls':
        case 'images':
        case 'version':
            return flags.every((f) => DOCKER_READ_FLAGS.test(f)) ? READ : null;
        case 'up':
        case 'build':
        case 'pull':
        case 'start':
        case 'restart':
            return flags.every((f) =>
                /^(?:-d|--detach|--build|--wait|--no-deps|--pull|--no-cache|--quiet-pull)$/.test(f),
            )
                ? change('Builds, starts or restarts containers.')
                : null;
        default:
            return null;
    }
};

const UNIT = /^[\w@.:-]+$/;
const POWER_UNIT =
    /(?:reboot|poweroff|halt|shutdown|rescue|emergency|suspend|hibernate|sleep|kexec|exit)/i;

const systemctl: Check = (args) => {
    const [sub, ...units] = plain(args);
    const flags = flagsOf(args);
    if (
        /^(?:status|is-active|is-enabled|is-failed|list-units|list-unit-files|list-timers)$/.test(
            sub ?? '',
        )
    )
        return flags.every((f) =>
            /^(?:--no-pager|--full|-l|-a|--all|--failed|--no-legend|--(?:type|state|lines)=[\w,]+|-n\d+)$/.test(
                f,
            ),
        )
            ? READ
            : null;
    if (sub === 'daemon-reload' && !flags.length) return change('Reloads service definitions.');
    if (!/^(?:start|restart|reload|enable)$/.test(sub ?? '')) return null;
    if (!units.length || !units.every((u) => UNIT.test(u) && !POWER_UNIT.test(u))) return null;
    return flags.every((f) => f === '--now') ? change(`Will ${sub} a service.`) : null;
};

const service: Check = ([name, action, ...rest]) => {
    if (!name || !UNIT.test(name) || POWER_UNIT.test(name) || rest.length) return null;
    if (action === 'status') return READ;
    return /^(?:start|restart|reload)$/.test(action ?? '')
        ? change(`Will ${action} a service.`)
        : null;
};

/** Package names only: apt reads `name-` as "remove" and `./x.deb` as a file. */
const PACKAGE = /^@?[a-z0-9](?:[\w.+:=~@^/-]*[\w.+~])?$/i;
const installs = (args: string[], flags: RegExp) =>
    flagsOf(args).every((f) => flags.test(f)) &&
    plain(args).every((n) => PACKAGE.test(n) && !n.includes('..'));

const systemPackages: Check = (args) => {
    const [sub, ...names] = plain(args);
    const flags = flagsOf(args);
    if (
        !flags.every((f) =>
            /^(?:-y|-q|-qq|--yes|--quiet|--no-cache|--no-install-recommends)$/.test(f),
        )
    )
        return null;
    if (sub === 'update' && !names.length) return change('Refreshes the package list.');
    // dnf and yum `update` upgrade everything; handled where they are listed.
    if (sub !== 'install' && sub !== 'add') return null;
    return names.length && names.every((n) => PACKAGE.test(n) && !n.includes('/'))
        ? change('Installs packages.')
        : null;
};
const redhatPackages: Check = (args, words) =>
    plain(args)[0] === 'install' ? systemPackages(args, words) : null;

/** A project script named like it wipes or rewrites data always asks. */
const RISKY_SCRIPT =
    /clean|reset|drop|delete|destroy|remove|wipe|purge|prune|migrat|seed|db|database|deploy|publish|release|rollback|down|stop|kill|force/i;

const project =
    (install: RegExp): Check =>
    (args) => {
        const [sub, ...rest] = args;
        if (sub === 'ls' || sub === 'outdated') return rest.length === 0 ? READ : null;
        if (install.test(sub ?? ''))
            return installs(
                rest,
                /^(?:--(?:omit|include)=\w+|--production|--frozen-lockfile|--no-audit|--no-fund|--prod|--immutable|-D|--save-dev)$/,
            )
                ? change('Installs project dependencies.')
                : null;
        const script =
            sub === 'run' ? rest[0] : /^(?:build|test|lint)$/.test(sub ?? '') ? sub : null;
        if (!script || rest.length > (sub === 'run' ? 1 : 0)) return null;
        return /^[\w:.-]+$/.test(script) && !script.startsWith('-') && !RISKY_SCRIPT.test(script)
            ? change(`Runs the project's "${script}" script.`)
            : null;
    };

const NOTHING = /^$/;

const COMMANDS: Record<string, Check> = {
    // Where am I, what is this
    ls: always,
    pwd: always,
    whoami: always,
    id: always,
    groups: always,
    uname: always,
    arch: always,
    nproc: always,
    uptime: always,
    true: always,
    echo: always,
    test: always,
    which: always,
    stat: always,
    realpath: always,
    readlink: always,
    basename: always,
    dirname: always,
    df: always,
    du: always,
    free: always,
    lscpu: always,
    lsblk: always,
    cd: (args, words) =>
        args.length > 1 || words.some((w) => w.glob) || args[0]?.startsWith('-')
            ? null
            : isPrivatePath(args[0] ?? '')
              ? PRIVATE
              : READ,
    // With a name, it renames the machine.
    hostname: (args) => (args.every((a) => /^-[fIsi]$/.test(a)) ? READ : null),
    date: (args) => (args.every((a) => /^(?:\+.*|-u|-R)$/.test(a)) ? READ : null),
    file: withFlags(/^-[bLi]+$/),
    tree: withFlags(/^-(?:[adL]+)$/),
    find: (args) =>
        args.some((a) => /^-(?:exec|ok|delete|fprint|fls|files0)/.test(a)) ? null : READ,
    // Contents of files
    cat: reader(/^-[nbsA]+$/),
    head: reader(/^-(?:[nc]?\d*|q)$/),
    tail: reader(/^-(?:[nc]?\+?\d*|q)$/),
    wc: reader(/^-[lwcm]+$/),
    grep: reader(/^-[ivnEFowclHhqsxABCem\d]+$|^--color(?:=\w+)?$/),
    diff: reader(/^-[uqbwBi]+$/),
    cut: reader(/^-[dfcs].*$/),
    sha256sum: reader(NOTHING),
    md5sum: reader(NOTHING),
    // Only as filters: with a file name, sort and uniq can also write one.
    sort: (args) => (args.every((a) => /^-[nrhuVbfgk\d,.]+$/.test(a)) ? READ : null),
    uniq: (args) => (args.every((a) => /^-[cdui]+$/.test(a)) ? READ : null),
    tr: always,
    sed: (args, words) =>
        args[0] === '-n' && /^\d+(?:,\d+)?p$/.test(args[1] ?? '')
            ? reader(NOTHING)(args.slice(2), words.slice(2))
            : null,
    // Processes, network, logs
    // A bare word with "e" in it (`ps auxe`) prints every process's
    // environment, so only the usual forms are recognised.
    ps: (args) => {
        for (let i = 0; i < args.length; i++) {
            if (/^-e?o$/.test(args[i]) && /^[a-z%,=]+$/.test(args[i + 1] ?? '')) {
                if (/environ/.test(args[i + 1])) return null;
                i++;
            } else if (args[i] === '-p' && /^[\d,]+$/.test(args[i + 1] ?? '')) i++;
            else if (!/^(?:[auxfw]+|-[efAFlw]+|--sort=-?[\w%]+|--no-headers)$/.test(args[i]))
                return null;
        }
        return READ;
    },
    pgrep: withFlags(/^-[aflxnou]+$/),
    ss: withFlags(/^-[tulnpaesx46]+$/),
    netstat: withFlags(/^-[tulnpaersi]+$/),
    ip: (args) => {
        const a = args.filter((x) => !/^-(?:br|brief|4|6|c|o|s)$/.test(x));
        return /^(?:a|addr|address|r|route|l|link)$/.test(a[0] ?? '') &&
            (a.length === 1 || (a.length === 2 && a[1] === 'show'))
            ? READ
            : null;
    },
    lsof: withFlags(/^-(?:i.*|[nPt]+|p)$/),
    curl,
    journalctl: withFlags(
        /^(?:-[unpberxko]+\d*|--(?:no-pager|since|until|unit|lines|boot|priority)(?:=.*)?)$/,
    ),
    systemctl,
    service,
    git,
    docker,
    'docker-compose': compose,
    pm2: (args) => {
        const [sub, ...rest] = args;
        if (/^(?:list|ls|status)$/.test(sub ?? '')) return rest.length ? null : READ;
        if (sub === 'logs' && rest.includes('--nostream'))
            return flagsOf(rest).every((f) => /^--(?:nostream|lines)$/.test(f)) ? READ : null;
        return /^(?:restart|reload)$/.test(sub ?? '') &&
            rest.length &&
            rest.every((r) => /^[\w@.-]+$/.test(r) && !r.startsWith('-'))
            ? change(`Will ${sub} an app.`)
            : null;
    },
    nginx: (args) =>
        args.length === 1 && args[0] === '-t'
            ? READ
            : args[0] === '-s' && args[1] === 'reload' && args.length === 2
              ? change('Reloads nginx.')
              : null,
    // Changes
    mkdir: (args) =>
        flagsOf(args).every((f) => /^-p?v?$/.test(f)) ? change('Creates folders.') : null,
    touch: (args) => (flagsOf(args).length ? null : change('Creates empty files.')),
    apt: systemPackages,
    'apt-get': systemPackages,
    apk: systemPackages,
    dnf: redhatPackages,
    yum: redhatPackages,
    npm: project(/^(?:ci|install|i)$/),
    pnpm: project(/^(?:install|i|add)$/),
    yarn: project(/^(?:install|add)$/),
    bun: project(/^(?:install|add)$/),
    composer: (args) =>
        args[0] === 'install' &&
        args.slice(1).every((f) => /^--(?:no-dev|no-interaction|optimize-autoloader)$/.test(f))
            ? change('Installs project dependencies.')
            : null,
};

/** Tools whose only recognised use beyond the table is printing a version. */
const VERSIONED =
    /^(?:node|npm|yarn|pnpm|bun|deno|python3?|pip3?|php|composer|ruby|go|java|cargo|rustc|docker|nginx|caddy|apache2|psql|mysql|certbot|openssl|pm2|make|gcc|git)$/;

const DANGER_REASON: [RegExp, string][] = [
    [/^(?:rm|rmdir|unlink|shred|truncate)$/, 'Deletes files.'],
    [/^(?:sudo|su|doas|pkexec)$/, 'Runs with administrator rights.'],
    [/^(?:ufw|iptables|ip6tables|nft|firewall-cmd)$/, 'Touches the firewall.'],
    [/^(?:reboot|shutdown|halt|poweroff|init)$/, 'Restarts or turns off the server.'],
    [
        /^(?:psql|mysql|mariadb|mongosh?|redis-cli|sqlite3|dropdb|createdb|pg_restore|pg_dump|mysqldump)$/,
        'Works on a database.',
    ],
    [/^(?:dd|mkfs.*|fdisk|parted|wipefs|mount|umount)$/, 'Touches disks.'],
    [/^(?:kill|pkill|killall)$/, 'Stops running programs.'],
    [/^(?:mv|cp|ln|tee|install|rsync|tar|unzip)$/, 'Can overwrite files.'],
    [
        /^(?:chmod|chown|chgrp|setfacl|usermod|useradd|userdel|passwd)$/,
        'Changes who can access what.',
    ],
    [
        /^(?:sh|bash|zsh|dash|python3?|node|perl|ruby|php|eval|source|\.|xargs|env)$/,
        'Runs a script or another command.',
    ],
    [/^(?:curl|wget|scp|sftp|ssh|nc|ncat|socat)$/, 'Talks to another machine.'],
    [/^(?:crontab|at)$/, 'Changes scheduled jobs.'],
    [/^(?:docker|docker-compose|podman|kubectl|helm)$/, 'Can stop, remove or expose containers.'],
];

function classifyOne(words: Word[]): Verdict {
    const name = words[0].text;
    const rest = words.slice(1);
    const args = rest.map((w) => w.text);
    if (words[0].glob) return danger(UNKNOWN);
    if (
        VERSIONED.test(name) &&
        ((args.length === 1 && /^(?:--version|-v|-V|version)$/.test(args[0])) ||
            (name === 'java' && args.length === 1 && args[0] === '-version'))
    )
        return READ;
    const check = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
    const verdict = check?.(args, rest);
    if (verdict) return verdict;
    const known = DANGER_REASON.find(([re]) => re.test(name));
    if (known) return danger(known[1]);
    return danger(check ? "Termi can't confirm this is safe with these options." : UNKNOWN);
}

const RANK: Record<Level, number> = { read: 0, change: 1, danger: 2 };

/** The verdict for a whole command line: that of its riskiest part. */
export function classify(command: string): Verdict {
    const parts = parse(command);
    if (typeof parts === 'string') {
        // Name the real risk when it's plain to see, not just the syntax.
        const first = /^\s*([\w.-]+)/.exec(command)?.[1];
        const known = first && DANGER_REASON.find(([re]) => re.test(first));
        return danger(known ? known[1] : parts);
    }
    if (!parts.length) return danger(UNKNOWN);
    // `cd` into a private folder makes plain names after it private too; its
    // own check already returns that, and the riskiest part wins.
    return parts
        .map(classifyOne)
        .reduce((worst, v) => (RANK[v.level] > RANK[worst.level] ? v : worst));
}

/** How two commands are compared with the approved plan: exact but for spacing at the ends. */
export const planKey = (command: string) => command.trim();

/**
 * The one door from people's programs to Termi: POST /mcp on this machine,
 * passed on to the web app's /api/mcp. The web app itself is on a private
 * network the programs can't reach. The token in the request says who asks;
 * the web app checks it.
 */

import { createServer, request as httpRequest, type Server } from 'http';
import { request as httpsRequest } from 'https';

const PASS = ['authorization', 'content-type', 'accept', 'mcp-protocol-version', 'mcp-session-id'];

export function startRelay(webUrl: string, port: number): Promise<Server> {
    const target = new URL('/api/mcp', webUrl);
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const server = createServer((req, res) => {
        if (req.url !== '/mcp') return void res.writeHead(404).end();
        if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
        const headers: Record<string, string> = {};
        for (const name of PASS) {
            const v = req.headers[name];
            if (typeof v === 'string') headers[name] = v;
        }
        const up = send(target, { method: 'POST', headers }, (r) => {
            const out: Record<string, string> = {};
            for (const name of ['content-type', 'mcp-session-id']) {
                const v = r.headers[name];
                if (typeof v === 'string') out[name] = v;
            }
            res.writeHead(r.statusCode ?? 502, out);
            r.pipe(res);
            r.on('error', () => res.destroy());
        });
        up.on('error', () => {
            if (res.headersSent) res.destroy();
            else res.writeHead(502).end('Termi is not reachable');
        });
        // The program gave up: so does the step it asked for.
        res.on('close', () => up.destroy());
        req.pipe(up);
    });
    server.requestTimeout = 60_000; // for the request itself, not the answer
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server));
    });
}

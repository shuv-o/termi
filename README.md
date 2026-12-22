# Termi usage statistics

Updated 2026-12-22 from public download counts. Termi itself sends no data anywhere.
Latest release: v1.2.2

| | Total | Last 7 days | Last 30 days |
| --- | --- | --- | --- |
| Docker pulls, web | 1,269 | +0 | +307 |
| Docker pulls, gateway | 1,369 | +9 | +301 |
| Desktop installers downloaded | 248 | +11 | +91 |
| …macOS Intel | 24 | +0 | +3 |
| …macOS Apple Silicon | 84 | +7 | +27 |
| …Windows | 53 | +1 | +20 |
| …Linux x64 | 71 | +3 | +37 |
| …Linux arm64 | 16 | +0 | +4 |
| Desktop update checks | 348 | +0 | +89 |
| GitHub stars | 11 | +1 | +2 |
| GitHub forks | 1 | +0 | +0 |

## GitHub traffic

| | Last 7 days | Last 30 days |
| --- | --- | --- |
| Page views | 17 (7) | 65 (25) |
| Clones | 62 (45) | 955 (288) |

In brackets: unique visitors (or cloners) per day, added up.

## Reading these numbers

- **Docker pulls** count every pull, including upgrades and automated scanners, so real deployments are fewer.
- **Desktop update checks** are the closest thing to active desktop installs: each installed Windows or Linux app checks on launch and every 6 hours. Newer macOS apps check GitHub's API instead and aren't counted.
- **Clones** include every CI run, so they overstate interest; unique visitors are the better signal.

History: `history.json` (one snapshot per day), `traffic.json` (daily views and clones).

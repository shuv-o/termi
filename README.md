# Termi usage statistics

Updated 2026-12-19 from public download counts. Termi itself sends no data anywhere.
Latest release: v1.2.2

| | Total | Last 7 days | Last 30 days |
| --- | --- | --- | --- |
| Docker pulls, web | 1,269 | +20 | +309 |
| Docker pulls, gateway | 1,361 | +24 | +293 |
| Desktop installers downloaded | 243 | +15 | +87 |
| …macOS Intel | 24 | +0 | +3 |
| …macOS Apple Silicon | 81 | +8 | +25 |
| …Windows | 52 | +1 | +19 |
| …Linux x64 | 70 | +5 | +36 |
| …Linux arm64 | 16 | +1 | +4 |
| Desktop update checks | 348 | +1 | +89 |
| GitHub stars | 10 | +0 | +1 |
| GitHub forks | 1 | +0 | +0 |

## GitHub traffic

| | Last 7 days | Last 30 days |
| --- | --- | --- |
| Page views | 5 (4) | 100 (28) |
| Clones | 49 (37) | 1,107 (301) |

In brackets: unique visitors (or cloners) per day, added up.

## Reading these numbers

- **Docker pulls** count every pull, including upgrades and automated scanners, so real deployments are fewer.
- **Desktop update checks** are the closest thing to active desktop installs: each installed Windows or Linux app checks on launch and every 6 hours. Newer macOS apps check GitHub's API instead and aren't counted.
- **Clones** include every CI run, so they overstate interest; unique visitors are the better signal.

History: `history.json` (one snapshot per day), `traffic.json` (daily views and clones).

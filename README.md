# Termi usage statistics

Updated 2026-12-24 from public download counts. Termi itself sends no data anywhere.
Latest release: v1.2.2

| | Total | Last 7 days | Last 30 days |
| --- | --- | --- | --- |
| Docker pulls, web | 1,269 | +0 | +159 |
| Docker pulls, gateway | 1,369 | +9 | +164 |
| Desktop installers downloaded | 250 | +9 | +81 |
| …macOS Intel | 24 | +0 | +2 |
| …macOS Apple Silicon | 85 | +5 | +26 |
| …Windows | 54 | +2 | +19 |
| …Linux x64 | 71 | +2 | +31 |
| …Linux arm64 | 16 | +0 | +3 |
| Desktop update checks | 348 | +0 | +81 |
| GitHub stars | 11 | +1 | +2 |
| GitHub forks | 1 | +0 | +0 |

## GitHub traffic

| | Last 7 days | Last 30 days |
| --- | --- | --- |
| Page views | 15 (5) | 59 (21) |
| Clones | 57 (41) | 880 (264) |

In brackets: unique visitors (or cloners) per day, added up.

## Reading these numbers

- **Docker pulls** count every pull, including upgrades and automated scanners, so real deployments are fewer.
- **Desktop update checks** are the closest thing to active desktop installs: each installed Windows or Linux app checks on launch and every 6 hours. Newer macOS apps check GitHub's API instead and aren't counted.
- **Clones** include every CI run, so they overstate interest; unique visitors are the better signal.

History: `history.json` (one snapshot per day), `traffic.json` (daily views and clones).

# Termi usage statistics

Updated 2026-12-07 from public download counts. Termi itself sends no data anywhere.
Latest release: v1.2.2

| | Total | Last 7 days | Last 30 days |
| --- | --- | --- | --- |
| Docker pulls, web | 1,227 | +43 | — |
| Docker pulls, gateway | 1,314 | +70 | — |
| Desktop installers downloaded | 224 | +35 | — |
| …macOS Intel | 24 | +2 | — |
| …macOS Apple Silicon | 70 | +7 | — |
| …Windows | 51 | +10 | — |
| …Linux x64 | 64 | +14 | — |
| …Linux arm64 | 15 | +2 | — |
| Desktop update checks | 343 | +26 | — |
| GitHub stars | 10 | +0 | — |
| GitHub forks | 1 | +0 | — |

## GitHub traffic

| | Last 7 days | Last 30 days |
| --- | --- | --- |
| Page views | 34 (7) | 155 (34) |
| Clones | 369 (85) | 2,341 (411) |

In brackets: unique visitors (or cloners) per day, added up.

## Reading these numbers

- **Docker pulls** count every pull, including upgrades and automated scanners, so real deployments are fewer.
- **Desktop update checks** are the closest thing to active desktop installs: each installed Windows or Linux app checks on launch and every 6 hours. Newer macOS apps check GitHub's API instead and aren't counted.
- **Clones** include every CI run, so they overstate interest; unique visitors are the better signal.

History: `history.json` (one snapshot per day), `traffic.json` (daily views and clones).

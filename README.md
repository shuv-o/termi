# Termi usage statistics

Updated 2026-12-30 from public download counts. Termi itself sends no data anywhere.
Latest release: v1.2.2

| | Total | Last 7 days | Last 30 days |
| --- | --- | --- | --- |
| Docker pulls, web | 1,282 | +13 | +98 |
| Docker pulls, gateway | 1,381 | +12 | +137 |
| Desktop installers downloaded | 260 | +11 | +71 |
| …macOS Intel | 25 | +1 | +3 |
| …macOS Apple Silicon | 89 | +5 | +26 |
| …Windows | 56 | +2 | +15 |
| …Linux x64 | 74 | +3 | +24 |
| …Linux arm64 | 16 | +0 | +3 |
| Desktop update checks | 348 | +0 | +31 |
| GitHub stars | 11 | +0 | +1 |
| GitHub forks | 1 | +0 | +0 |

## GitHub traffic

| | Last 7 days | Last 30 days |
| --- | --- | --- |
| Page views | 2 (2) | 56 (18) |
| Clones | 321 (109) | 1,018 (347) |

In brackets: unique visitors (or cloners) per day, added up.

## Reading these numbers

- **Docker pulls** count every pull, including upgrades and automated scanners, so real deployments are fewer.
- **Desktop update checks** are the closest thing to active desktop installs: each installed Windows or Linux app checks on launch and every 6 hours. Newer macOS apps check GitHub's API instead and aren't counted.
- **Clones** include every CI run, so they overstate interest; unique visitors are the better signal.

History: `history.json` (one snapshot per day), `traffic.json` (daily views and clones).

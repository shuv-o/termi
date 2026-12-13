# Termi usage statistics

Updated 2026-12-13 from public download counts. Termi itself sends no data anywhere.
Latest release: v1.2.2

| | Total | Last 7 days | Last 30 days |
| --- | --- | --- | --- |
| Docker pulls, web | 1,258 | +33 | +367 |
| Docker pulls, gateway | 1,357 | +57 | +400 |
| Desktop installers downloaded | 230 | +19 | +79 |
| …macOS Intel | 24 | +2 | +3 |
| …macOS Apple Silicon | 74 | +7 | +21 |
| …Windows | 52 | +5 | +19 |
| …Linux x64 | 65 | +3 | +33 |
| …Linux arm64 | 15 | +2 | +3 |
| Desktop update checks | 348 | +5 | +91 |
| GitHub stars | 10 | +0 | +1 |
| GitHub forks | 1 | +0 | +0 |

## GitHub traffic

| | Last 7 days | Last 30 days |
| --- | --- | --- |
| Page views | 0 (0) | 96 (25) |
| Clones | 174 (70) | 1,132 (312) |

In brackets: unique visitors (or cloners) per day, added up.

## Reading these numbers

- **Docker pulls** count every pull, including upgrades and automated scanners, so real deployments are fewer.
- **Desktop update checks** are the closest thing to active desktop installs: each installed Windows or Linux app checks on launch and every 6 hours. Newer macOS apps check GitHub's API instead and aren't counted.
- **Clones** include every CI run, so they overstate interest; unique visitors are the better signal.

History: `history.json` (one snapshot per day), `traffic.json` (daily views and clones).

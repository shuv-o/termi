# Termi usage statistics

Updated 2026-12-15 from public download counts. Termi itself sends no data anywhere.
Latest release: v1.2.2

| | Total | Last 7 days | Last 30 days |
| --- | --- | --- | --- |
| Docker pulls, web | 1,269 | +32 | +376 |
| Docker pulls, gateway | 1,360 | +33 | +373 |
| Desktop installers downloaded | 237 | +13 | +86 |
| …macOS Intel | 24 | +0 | +3 |
| …macOS Apple Silicon | 77 | +7 | +24 |
| …Windows | 52 | +1 | +19 |
| …Linux x64 | 68 | +4 | +36 |
| …Linux arm64 | 16 | +1 | +4 |
| Desktop update checks | 348 | +1 | +91 |
| GitHub stars | 10 | +0 | +1 |
| GitHub forks | 1 | +0 | +0 |

## GitHub traffic

| | Last 7 days | Last 30 days |
| --- | --- | --- |
| Page views | 0 (0) | 96 (25) |
| Clones | 54 (37) | 1,129 (310) |

In brackets: unique visitors (or cloners) per day, added up.

## Reading these numbers

- **Docker pulls** count every pull, including upgrades and automated scanners, so real deployments are fewer.
- **Desktop update checks** are the closest thing to active desktop installs: each installed Windows or Linux app checks on launch and every 6 hours. Newer macOS apps check GitHub's API instead and aren't counted.
- **Clones** include every CI run, so they overstate interest; unique visitors are the better signal.

History: `history.json` (one snapshot per day), `traffic.json` (daily views and clones).

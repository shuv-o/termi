# Termi usage statistics

Updated 2026-12-01 from public download counts. Termi itself sends no data anywhere.
Latest release: v1.2.2

| | Total | Last 7 days | Last 30 days |
| --- | --- | --- | --- |
| Docker pulls, web | 1,200 | +90 | — |
| Docker pulls, gateway | 1,261 | +56 | — |
| Desktop installers downloaded | 197 | +28 | — |
| …macOS Intel | 22 | +0 | — |
| …macOS Apple Silicon | 63 | +4 | — |
| …Windows | 41 | +6 | — |
| …Linux x64 | 58 | +18 | — |
| …Linux arm64 | 13 | +0 | — |
| Desktop update checks | 343 | +76 | — |
| GitHub stars | 10 | +1 | — |
| GitHub forks | 1 | +0 | — |

## GitHub traffic

| | Last 7 days | Last 30 days |
| --- | --- | --- |
| Page views | 5 (5) | 141 (33) |
| Clones | 238 (37) | 2,224 (395) |

In brackets: unique visitors (or cloners) per day, added up.

## Reading these numbers

- **Docker pulls** count every pull, including upgrades and automated scanners, so real deployments are fewer.
- **Desktop update checks** are the closest thing to active desktop installs: each installed Windows or Linux app checks on launch and every 6 hours. Newer macOS apps check GitHub's API instead and aren't counted.
- **Clones** include every CI run, so they overstate interest; unique visitors are the better signal.

History: `history.json` (one snapshot per day), `traffic.json` (daily views and clones).

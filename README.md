# Termi usage statistics

Updated 2026-12-12 from public download counts. Termi itself sends no data anywhere.
Latest release: v1.2.2

| | Total | Last 7 days | Last 30 days |
| --- | --- | --- | --- |
| Docker pulls, web | 1,249 | +28 | +358 |
| Docker pulls, gateway | 1,337 | +45 | +389 |
| Desktop installers downloaded | 228 | +19 | +77 |
| …macOS Intel | 24 | +2 | +3 |
| …macOS Apple Silicon | 73 | +7 | +20 |
| …Windows | 51 | +4 | +18 |
| …Linux x64 | 65 | +4 | +33 |
| …Linux arm64 | 15 | +2 | +3 |
| Desktop update checks | 347 | +4 | +90 |
| GitHub stars | 10 | +0 | +1 |
| GitHub forks | 1 | +0 | +0 |

## GitHub traffic

| | Last 7 days | Last 30 days |
| --- | --- | --- |
| Page views | 8 (3) | 96 (25) |
| Clones | 243 (89) | 1,138 (317) |

In brackets: unique visitors (or cloners) per day, added up.

## Reading these numbers

- **Docker pulls** count every pull, including upgrades and automated scanners, so real deployments are fewer.
- **Desktop update checks** are the closest thing to active desktop installs: each installed Windows or Linux app checks on launch and every 6 hours. Newer macOS apps check GitHub's API instead and aren't counted.
- **Clones** include every CI run, so they overstate interest; unique visitors are the better signal.

History: `history.json` (one snapshot per day), `traffic.json` (daily views and clones).

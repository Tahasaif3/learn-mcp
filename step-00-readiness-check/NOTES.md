# Step 00 notes

## 2. The terminal: tool check (2026-12-05)

| Command | Result |
| --- | --- |
| `node --version` | v24.23.0 (meets the 24.22.1 minimum) |
| `npm --version` | 11.4.2 |
| `git --version` | git version 2.44.0.windows.1 |
| `npx wrangler --version` | 4.171.0 |

Node was upgraded from 24.18.0, which is too old for the MCP Inspector. I installed v24.23.0 from the official nodejs.org MSI after checking its SHA-256 against `SHASUMS256.txt`. The silent install failed with Error 1730 because it needed administrator rights, so I ran it again from an elevated PowerShell.

## Remaining checks

Not done yet: Git and GitHub, the environment variable test, reading TypeScript, HTTP and JSON, SQL basics, secrets, and working with Claude in a project. Add your own answers here.

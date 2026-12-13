#!/usr/bin/env bash
# Local, deployment-free verification. Run in a disposable checkout with Node.js installed.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
npm ci
npm run typecheck
npm run build

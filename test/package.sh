#!/usr/bin/env bash
set -euo pipefail
project=$(mktemp -d)
trap 'rm -rf "$project"' EXIT
npm pack --silent --pack-destination "$project"
cd "$project"
printf '{"private":true,"type":"module"}\n' > package.json
npm install --no-audit --no-fund ./streamvibe-*.tgz effect@4.2.0
cp node_modules/streamvibe/examples/{cdc-outbox.stream,outbox.ts} .
npx --no-install streamvibe prompt | grep -q 'name: streamvibe'
npx --no-install streamvibe check cdc-outbox.stream
npx --no-install streamvibe graph --json cdc-outbox.stream
npx --no-install streamvibe run cdc-outbox.stream | grep '"succeeded":180'
test -s dist/cdc-outbox.stream.d.vibe.ts

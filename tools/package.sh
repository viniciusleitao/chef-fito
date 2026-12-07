#!/bin/sh
# Builds the zip to upload to the Chrome Web Store: dist/chef-fito-<version>.zip
# with manifest.json at its root and only the files the extension uses.
# The repo's manifest.json is named "Chef Fito [DEV]" so a local unpacked copy
# can sit next to the store install; the marker is stripped here.
set -e
cd "$(dirname "$0")/.."

version=$(node -p "require('./manifest.json').version")
out="$PWD/dist/chef-fito-$version.zip"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

cp -R background.js contentScript.js icons fonts "$stage"
node -e '
  const fs = require("fs");
  const m = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
  const strip = (s) => s.replace(/\s*\[DEV\]$/, "");
  m.name = strip(m.name);
  m.action.default_title = strip(m.action.default_title);
  fs.writeFileSync(process.argv[1] + "/manifest.json", JSON.stringify(m, null, 2) + "\n");
' "$stage"

mkdir -p dist
rm -f "$out"
(cd "$stage" && zip -r -X -q "$out" manifest.json background.js contentScript.js icons fonts -x "icons/icon.svg" "*.DS_Store")

echo "Built $out"
unzip -l "$out"

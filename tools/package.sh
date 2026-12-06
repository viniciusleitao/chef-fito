#!/bin/sh
# Builds the zip to upload to the Chrome Web Store: dist/chef-fito-<version>.zip
# with manifest.json at its root and only the files the extension uses.
set -e
cd "$(dirname "$0")/.."

version=$(node -p "require('./manifest.json').version")
out="dist/chef-fito-$version.zip"

mkdir -p dist
rm -f "$out"
zip -r -X -q "$out" manifest.json background.js contentScript.js icons fonts -x "icons/icon.svg" "*.DS_Store"

echo "Built $out"
unzip -l "$out"

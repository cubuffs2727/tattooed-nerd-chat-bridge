#!/bin/zsh
set -eu
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
BRIDGE_PACKAGE_DIR="${0:A:h}"
if ! command -v node >/dev/null 2>&1; then
  print "Install Node.js 22 or later from https://nodejs.org/en/download, then run this installer again."
  read "?Press Return to close."
  exit 1
fi
print "Tattooed Nerd Chat Bridge — private pilot installer"
print "First run: configure your own app IDs and accounts using the setup guide."
print "This installer uses its own service and data directory."
node "$BRIDGE_PACKAGE_DIR/bin/bridge.mjs" verify
BRIDGE_CONFIG_FILE="$HOME/Library/Application Support/Tattooed Nerd Chat Bridge/config.json"
if [[ ! -f "$BRIDGE_CONFIG_FILE" ]]; then
  node "$BRIDGE_PACKAGE_DIR/bin/bridge.mjs" configure --config "$BRIDGE_CONFIG_FILE"
fi
node "$BRIDGE_PACKAGE_DIR/bin/bridge.mjs" install --config "$BRIDGE_CONFIG_FILE"
print "Follow docs/SETUP.md to upload your public certificate and connect all four accounts."
read "?Press Return to close."

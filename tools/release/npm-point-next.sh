#!/usr/bin/env bash
# Points the `next` dist-tag of powerwiki-mcp at a published version.
#
#   tools/release/npm-point-next.sh <version> [--wait]
#
# `next` is "whatever was published last": a pre-release is published straight
# to it, and release-mcp.yml calls this after a stable release so `next` never
# lags behind `latest`. Run in release-mcp.yml only: it authenticates through
# npm trusted publishing, which needs "Allow npm dist-tag" ticked on the
# package's trusted publisher and npm 11.21 or later.
#
# --wait: a version just published can take a few minutes to appear ("Your
# package is being processed"), so wait up to ten minutes for it.
set -euo pipefail

PACKAGE="powerwiki-mcp"
VERSION="${1:?usage: npm-point-next.sh <version> [--wait]}"
ATTEMPTS=1
if [ "${2:-}" = "--wait" ]; then
  ATTEMPTS=20
fi

for attempt in $(seq 1 "$ATTEMPTS"); do
  if npm view "$PACKAGE@$VERSION" version >/dev/null 2>&1; then
    break
  fi
  if [ "$attempt" = "$ATTEMPTS" ]; then
    echo "::error::$PACKAGE@$VERSION is not on npm, so next was left where it was"
    exit 1
  fi
  echo "Waiting for npm to make $PACKAGE@$VERSION available ($attempt/$ATTEMPTS)"
  sleep 30
done

npm dist-tag add "$PACKAGE@$VERSION" next
npm dist-tag ls "$PACKAGE"

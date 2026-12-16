#!/usr/bin/env bash
# Build the app and publish dist/ to the gh-pages branch (served by GitHub Pages).
# Usage: npm run deploy            (runs tests, builds, commits, pushes)
#        npm run deploy -- --dry   (does everything except the push)
set -euo pipefail
cd "$(dirname "$0")/.."

DRY=0
[[ "${1:-}" == "--dry" ]] && DRY=1
REMOTE=origin
BRANCH=gh-pages

npm test
npm run build

SRC=$(git rev-parse --short HEAD)
[[ -n "$(git status --porcelain)" ]] && SRC="$SRC+local changes"

TMP=$(mktemp -d)
cleanup() { git worktree remove --force "$TMP" >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

git fetch "$REMOTE" "$BRANCH" >/dev/null 2>&1 || true
if git rev-parse --verify -q "$REMOTE/$BRANCH" >/dev/null; then
  git worktree add --force -B "$BRANCH" "$TMP" "$REMOTE/$BRANCH" >/dev/null
else
  git worktree add --force --detach "$TMP" >/dev/null
  git -C "$TMP" checkout --orphan "$BRANCH" >/dev/null
fi

# Replace everything on the branch with the fresh build.
git -C "$TMP" rm -rq --ignore-unmatch . >/dev/null
cp -R dist/. "$TMP"/
touch "$TMP/.nojekyll"
git -C "$TMP" add -A

if git -C "$TMP" diff --cached --quiet; then
  echo "gh-pages already matches this build; nothing to publish."
  exit 0
fi
git -C "$TMP" commit -qm "Static build of $SRC"
echo "Committed $(git -C "$TMP" rev-parse --short HEAD) on $BRANCH."

if [[ $DRY == 1 ]]; then
  echo "Dry run: not pushed."
else
  git -C "$TMP" push "$REMOTE" "$BRANCH"
  echo "Pushed. GitHub Pages updates in a minute or so."
fi

#!/usr/bin/env bash
# models-issue.sh <title> <body-file>: comment on the open daily-refresh issue, or open one.
set -euo pipefail
title="$1"; body="$2"; label="${ISSUE_LABEL:-models-refresh}"
gh label create "$label" --color FBCA04 --description 'The daily model refresh needs a look' >/dev/null 2>&1 || true
open=$(gh issue list --label "$label" --state open --json number --jq '.[0].number // empty')
if [ -n "$open" ]; then
  gh issue comment "$open" --body-file "$body"
else
  gh issue create --title "$title" --label "$label" --body-file "$body"
fi

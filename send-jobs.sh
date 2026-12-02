#!/usr/bin/env bash
# Push the daily "Daily AI Job Hunter" payload to your site's ingest pipeline.
#
# Usage:
#   1. Open your ChatGPT "Daily AI Job Hunter" scheduled task's latest run.
#   2. Copy the JSON it produced into ./jobs.json (overwrite the file).
#   3. Run:  ./send-jobs.sh
#
# The dev token lives in ./.jobhunter.token (gitignored, chmod 600) — never in this
# script and never in git. To rotate it, create a new token on /developer and replace
# the file's contents.
set -euo pipefail

cd "$(dirname "$0")"

API_URL="${API_URL:-https://tech-job-hunter-ai-api.vercel.app/pipeline/ingest}"
TOKEN_FILE="${TOKEN_FILE:-.jobhunter.token}"
PAYLOAD="${1:-jobs.json}"

if [[ ! -f "$TOKEN_FILE" ]]; then
  echo "error: token file '$TOKEN_FILE' not found. Put your trk_ token in it." >&2
  exit 1
fi
if [[ ! -f "$PAYLOAD" ]]; then
  echo "error: payload '$PAYLOAD' not found. Paste the ChatGPT JSON into it first." >&2
  exit 1
fi

TOKEN="$(tr -d '[:space:]' < "$TOKEN_FILE")"

echo "Posting $PAYLOAD -> $API_URL"
curl -sS -X POST "$API_URL" \
  -H "authorization: Bearer ${TOKEN}" \
  -H "content-type: application/json" \
  -d @"$PAYLOAD" \
  -w $'\n\nHTTP %{http_code}\n'

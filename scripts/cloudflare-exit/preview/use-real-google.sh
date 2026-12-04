#!/usr/bin/env bash
# Switch the preview from the Google OAuth fixture to the real MyImageUpscaler Web client.
# 1. In Google Cloud (project myimageupscaler-auth) > Clients > MyImageUpscaler, click "Add secret" and copy it.
# 2. Run this script: it reads the copied secret from the clipboard and never prints it.
set -euo pipefail
cd "$(dirname "$0")"
export CLOUDFLARE_ACCOUNT_ID=c5dbf25d94692c78b79a8403959f8e54
secret=$(wl-paste -n)
[[ $secret == GOCSPX-* ]] || { echo "Clipboard does not hold a Google client secret" >&2; exit 1; }
client=$(gcloud secrets versions access latest --secret=myimageupscaler-client-prod --project=myimageupscaler-auth |
  sed -n 's/^NEXT_PUBLIC_GOOGLE_CLIENT_ID=//p' | tr -d "\"'")
# Google shows a secret once: keep it for the production cutover in its own Secret Manager entry.
store=(--project=myimageupscaler-auth --data-file=-)
printf %s "$secret" | gcloud secrets create miu-native-google-client-secret "${store[@]}" ||
  printf %s "$secret" | gcloud secrets versions add miu-native-google-client-secret "${store[@]}"
printf %s "$secret" | npx wrangler secret put GOOGLE_CLIENT_SECRET -c wrangler.json
printf %s "$client" | npx wrangler secret put NEXT_PUBLIC_GOOGLE_CLIENT_ID -c wrangler.json
wl-copy --clear
echo "Preview now uses the real Google client. Try: https://miu-supabase-exit-preview.jfurtado141.workers.dev/en/login"

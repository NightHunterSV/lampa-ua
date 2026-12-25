#!/usr/bin/env bash
# One-shot deploy: Cloudflare Worker (API + /ua.js) and GitHub Pages copy of the plugin.
# Needs: `gh auth login` and `npx wrangler login` done once.
# Usage: bash scripts/deploy.sh [repo-name]   (default repo name: lampa-ua)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="${1:-lampa-ua}"

gh auth status >/dev/null 2>&1 || { echo "Спочатку: gh auth login"; exit 1; }
npx wrangler whoami 2>/dev/null | grep -qi "associated with" || { echo "Спочатку: npx wrangler login"; exit 1; }

echo "== 1/3 Cloudflare Worker"
node scripts/build.js
OUT=$(npx wrangler deploy 2>&1 | tee /dev/stderr)
WORKER_URL=$(echo "$OUT" | grep -oE 'https://[a-z0-9.-]+\.workers\.dev' | head -1)
[ -n "$WORKER_URL" ] || { echo "Не вдалося визначити URL воркера"; exit 1; }
curl -sf "$WORKER_URL/api/health" && echo

echo "== 2/3 GitHub Pages build"
node scripts/build.js "$WORKER_URL"
cat > docs/index.html <<EOF
<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>UA Онлайн для Lampa</title>
<style>body{font:17px/1.6 system-ui;max-width:640px;margin:3em auto;padding:0 1em}code{background:#eee;padding:.2em .5em;border-radius:5px;word-break:break-all}</style>
<h1>🇺🇦 UA Онлайн для Lampa</h1>
<p>Фільми, серіали й аніме українською: UAFlix, Eneyida, UASerials, UASerial, UAni.</p>
<p><b>Встановлення:</b> Lampa → Налаштування → Розширення → Додати плагін → вставте:</p>
<p><code id="u"></code></p>
<script>document.getElementById('u').textContent = location.href.replace(/[^/]*$/, '') + 'ua.js'</script>
EOF
touch docs/.nojekyll

echo "== 3/3 GitHub repo + Pages"
git add -A
git -c user.name="$(gh api user -q .login)" -c user.email="$(gh api user -q .login)@users.noreply.github.com" \
  commit -qm "Deploy: plugin for $WORKER_URL" || true
git branch -M main
if ! git remote get-url origin >/dev/null 2>&1; then
  gh repo create "$REPO" --public --source=. --remote=origin --push
else
  git push -u origin main
fi
OWNER=$(gh api user -q .login)
gh api -X POST "repos/$OWNER/$REPO/pages" -f "source[branch]=main" -f "source[path]=/docs" >/dev/null 2>&1 \
  || gh api -X PUT "repos/$OWNER/$REPO/pages" -f "source[branch]=main" -f "source[path]=/docs" >/dev/null 2>&1 || true

echo
echo "Готово! Посилання для Lampa (поділіться ним):"
echo "  https://$OWNER.github.io/$REPO/ua.js   (GitHub Pages, з'явиться за 1-2 хв)"
echo "  $WORKER_URL/ua.js                     (напряму з Worker)"

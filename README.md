# UA Онлайн — плагін для Lampa

Фільми, серіали та аніме **українською** прямо в Lampa. У картці фільму з'являється кнопка
**UA Онлайн** (іконка з прапором). Далі обираєте джерело, сезон і озвучку, а відео грає вбудований плеєр
Lampa з таймлайном переглядів, субтитрами та перемиканням серій.

## Як це працює

```
Lampa (ТВ / браузер / Android)
   │  plugin ua.js            ← GitHub Pages або сам Worker
   ▼
Cloudflare Worker  /api/find, /api/resolve   ← парсить сайти (обхід CORS)
   ▼
uafix.net, eneyida.tv, uaserials, uani.fun, anihub …
   │
   └─► m3u8-потоки (zetvideo / hdvbua / ashdi …) Lampa грає НАПРЯМУ (там CORS: *)
```

* `plugin/ua.js` — сам плагін (ES5, працює на старих ТВ).
* `src/sources/*.js` — парсер для кожного сайту (контракт описано в `src/sources/README.md`).
* `src/api.js` — HTTP API; той самий код працює і в Worker (`src/worker.js`), і локально.
* Ліниве отримання серій: якщо на сайті кожна серія має окрему сторінку, посилання на відео
  береться тільки тоді, коли серію вибирають (`/api/resolve`).

## Джерела

| Сайт | Статус |
|---|---|
| UAFlix (uafix.net) | ✅ фільми + серіали (серії підтягуються ліниво) |
| Eneyida (eneyida.tv) | ✅ фільми + серіали, кілька озвучок |
| UASerials (uaserials.my) | ✅ серіали + фільми, усі сезони й озвучки одним плейлистом |
| UASerial (uaserial.tv) | ✅ серіали + фільми (часто ті самі потоки, що в UASerials) |
| UAni (uani.fun) | ✅ аніме: серіали та фільми, десятки українських студій (Amanogawa, FanVoxUA, Unimay…) |
| UAKino, HDRezka, AniTube, KinoUkr | 🚫 анти-бот-перевірка, див. нижче |
| AniHub | 🚫 API закрите ключем, див. нижче |

Аніме-джерела опитуються тільки для аніме (жанр «Анімація» + японська, китайська чи корейська мова оригіналу).

### Обмеження

* **UAKino, HDRezka, AniTube, KinoUkr** відповідають серверним запитам сторінкою анти-бот-перевірки
  (Cloudflare «Just a moment…», «Проверяем, что вы не бот», 403). Плагін **не обходить** такий захист,
  тому ці сайти не підключені. Якщо перевірку знімуть, модуль пишеться за ~30 хв за зразком `src/sources/uafix.js`.
* **AniHub** віддає дані лише з ключем `X-API-Key`, який генерує їхній фронтенд, а `/api/` закрите в robots.txt.
  Підробляти ключ ми не стали. Відео там на тих самих хостингах (ashdi/moonanime), що й в UAni.
* **UAni**: озвучки, доступні лише на moonanime.art або fenixplay, пропущено (ці хостинги не віддають потік
  звичайним запитам). Сезони, названі за арками (наприклад, «Клинок, що знищує демонів»), можуть мати тільки 1-й сезон.
* uaserials.**com** шифрує плеєр. Використовується офіційне дзеркало uaserials.**my**, де шифрування немає.

## Встановлення в Lampa (для друзів)

Lampa → **Налаштування → Розширення → Додати плагін** → вставити адресу:

```
https://<ваш-нік>.github.io/lampa-ua/ua.js
```

(або напряму з Worker: `https://lampa-ua.<ваш-субдомен>.workers.dev/ua.js`)

Адресу сервера можна змінити в Lampa: Налаштування → UA Онлайн → «Адреса сервера».

## Локальна перевірка

```bash
npm install
git clone --depth 1 https://github.com/yumata/lampa.git vendor/lampa   # один раз
npm run dev            # http://localhost:8787 — Lampa з уже підключеним плагіном
```

* Одне джерело: `node scripts/try-source.js uafix "Дюна: Частина друга" "Dune: Part Two" 2024 movie`
* Топ TMDB (ті самі списки, що показує Lampa): `npm run test:top`, звіт у `test/out/report.md`

## Деплой

```bash
npx wrangler login                          # один раз
npm run deploy:worker                       # → https://lampa-ua.<subdomain>.workers.dev
node scripts/build.js https://lampa-ua.<subdomain>.workers.dev   # docs/ua.js для GitHub Pages
git add docs && git commit -m "build" && git push
# GitHub → Settings → Pages → Branch: main, folder: /docs
```

Безкоштовного тарифу Cloudflare Workers (100 тис. запитів на добу) з запасом вистачить для себе й друзів:
через Worker ідуть тільки пошукові запити, відео до нього не потрапляє.

# ITFarrier

Static multilingual (`be` / `en` / `ru`) site built with [Hugo](https://gohugo.io/). English is the default language;
the language menu is ordered alphabetically. Belarusian texts follow the modern orthography
([vitba.org](https://www.vitba.org/fofmb/introduction.html)).

## Local development

You need Hugo on your `PATH`; the production preview also needs Python 3.

Development server with live reload at <http://localhost:1313/> (drafts and future-dated posts included):

```bash
npm run dev
```

Production preview at <http://127.0.0.1:8080/> (built like in the deploy workflow, then served):

```bash
npm run prod
```

Create a new post locally (stubs for all three languages):

```bash
./scripts/add-new-post.sh
```

## Posting from phone via Telegram

See the step-by-step guide: **[docs/telegram-posting-ru.md](docs/telegram-posting-ru.md)** (in Russian, for beginners).

Quick reference — message formats (`===` on its own line separates languages in the order `en`, `ru`, `be`):

- **Single language** (published to `be`, `en` and `ru` alike):

  ```text
  Post title

  Optional body text
  ```

- **English + Russian** (no Belarusian version; the language menu then links `be` to its home page):

  ```text
  English title

  English body
  ===
  Русский заголовок

  Русский текст
  ```

- **All three languages**:

  ```text
  English title

  English body
  ===
  Русский заголовок

  Русский текст
  ===
  Беларускі загаловак

  Беларускі тэкст
  ```

`.github/workflows/telegram-post.yml` checks for new messages every 15 minutes (or immediately via **Actions → Telegram
To Blog → Run workflow**), downscales oversized phone photos to max 2400px JPEG, commits to `source`, triggers deploy to
`master`, and replies in Telegram with the live link.

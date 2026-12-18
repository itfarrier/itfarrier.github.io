# ITFarrier

Static multilingual (`en` / `ru`) site built with [Hugo](https://gohugo.io/).

## Local development

```bash
hugo server -D
```

Create a new bilingual post locally:

```bash
./scripts/add-new-post.sh
```

## Posting from phone via Telegram

See the step-by-step guide: **[docs/telegram-posting-ru.md](docs/telegram-posting-ru.md)** (in Russian, for beginners).

Quick reference — message formats:

- **Single language** (published to both `en` and `ru`):

  ```text
  Post title

  Optional body text
  ```

- **Bilingual** (separate EN and RU with `===` on its own line):

  ```text
  English title

  English body
  ===
  Русский заголовок

  Русский текст
  ```

`.github/workflows/telegram-post.yml` checks for new messages every 15 minutes (or immediately via **Actions → Telegram To Blog → Run workflow**), downscales oversized phone photos to max 2400px JPEG, commits to `source`, triggers deploy to `master`, and replies in Telegram with the live link.

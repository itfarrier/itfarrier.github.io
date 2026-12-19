#!/usr/bin/env python3
"""Sync private Telegram bot messages/albums into Hugo blog posts."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

TELEGRAM_API = "https://api.telegram.org"
LANGUAGES = ("en", "ru", "be")
MAX_PHOTO_DIM = 2400
JPEG_QUALITY = 88
ALBUM_SETTLE_SECONDS = 10

CYRILLIC_MAP = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo",
    "ж": "zh", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
    "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
    "ф": "f", "х": "h", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch",
    "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
    "і": "i", "ў": "u",
}


def slugify(text: str, fallback: str = "post") -> str:
    translit = "".join(CYRILLIC_MAP.get(ch, ch) for ch in text.lower())
    slug = re.sub(r"[^a-z0-9]+", "-", translit).strip("-")
    return (slug[:60].strip("-")) or fallback


def yaml_quote(value: str) -> str:
    cleaned = re.sub(r"[\r\n]+", " ", value).strip()
    return "'" + cleaned.replace("'", "''") + "'"


def parse_post_text(raw_text: str, default_title: str) -> dict[str, tuple[str, str]]:
    """Parse raw Telegram text into {lang: (title, body)}.

    `===` lines split the text into sections that map onto LANGUAGES in order. A single
    section is published in every language; languages without a section are omitted.
    """
    text = raw_text.strip()
    if not text:
        return {lang: (default_title, "") for lang in LANGUAGES}

    parts = re.split(r"(?m)^\s*===\s*$", text, maxsplit=len(LANGUAGES) - 1)

    def split_title_body(chunk: str) -> tuple[str, str]:
        lines = chunk.strip().splitlines()
        if not lines:
            return default_title, ""
        title = lines[0].strip() or default_title
        body = "\n".join(lines[1:]).strip()
        return title, body

    localized = {lang: split_title_body(part) for lang, part in zip(LANGUAGES, parts)}
    if len(parts) == 1:
        return {lang: localized["en"] for lang in LANGUAGES}
    return localized


def is_authorized(msg: dict[str, Any], allowed_user_id: str) -> bool:
    chat = msg.get("chat") or {}
    sender = msg.get("from") or {}
    return chat.get("type") == "private" and str(sender.get("id", "")) == str(allowed_user_id)


def extract_media_file_id(msg: dict[str, Any]) -> tuple[str, str] | None:
    """Return (file_id, ext) if message contains a photo or image document."""
    photos = msg.get("photo")
    if isinstance(photos, list) and photos:
        return photos[-1]["file_id"], ".jpg"
    doc = msg.get("document")
    if isinstance(doc, dict):
        mime = str(doc.get("mime_type", "")).lower()
        if mime.startswith("image/"):
            ext = {
                "image/jpeg": ".jpg",
                "image/png": ".png",
                "image/webp": ".webp",
                "image/gif": ".gif",
            }.get(mime, ".jpg")
            return doc["file_id"], ext
    return None


def group_updates(
    updates: list[dict[str, Any]],
    allowed_user_id: str,
    now_ts: float,
) -> tuple[list[list[dict[str, Any]]], int | None]:
    """Group authorized messages (merging albums) and compute safe next offset."""
    if not updates:
        return [], None

    # Find any album still within settle window so we never split an in-flight album.
    deferred_update_id: int | None = None
    group_latest_date: dict[str, int] = {}
    group_first_uid: dict[str, int] = {}
    for upd in updates:
        msg = upd.get("message")
        if not isinstance(msg, dict) or not is_authorized(msg, allowed_user_id):
            continue
        gid = msg.get("media_group_id")
        if gid:
            uid = int(upd["update_id"])
            group_first_uid.setdefault(gid, uid)
            group_latest_date[gid] = max(group_latest_date.get(gid, 0), int(msg.get("date", 0)))

    for gid, latest_date in group_latest_date.items():
        if now_ts - latest_date < ALBUM_SETTLE_SECONDS:
            uid = group_first_uid[gid]
            if deferred_update_id is None or uid < deferred_update_id:
                deferred_update_id = uid

    posts: list[list[dict[str, Any]]] = []
    by_gid: dict[str, list[dict[str, Any]]] = {}
    max_processed_uid: int | None = None

    for upd in sorted(updates, key=lambda u: int(u["update_id"])):
        uid = int(upd["update_id"])
        if deferred_update_id is not None and uid >= deferred_update_id:
            break
        max_processed_uid = uid
        msg = upd.get("message")
        if not isinstance(msg, dict) or not is_authorized(msg, allowed_user_id):
            continue
        text = (msg.get("text") or msg.get("caption") or "").strip()
        media = extract_media_file_id(msg)
        if not text and not media:
            continue
        gid = msg.get("media_group_id")
        if gid:
            if gid not in by_gid:
                by_gid[gid] = []
                posts.append(by_gid[gid])
            by_gid[gid].append(msg)
        else:
            posts.append([msg])

    next_offset = (max_processed_uid + 1) if max_processed_uid is not None else None
    return posts, next_offset


def tg_request(token: str, method: str, params: dict[str, Any] | None = None) -> Any:
    url = f"{TELEGRAM_API}/bot{token}/{method}"
    data = urllib.parse.urlencode(params).encode("utf-8") if params else None
    req = urllib.request.Request(url, data=data)
    with urllib.request.urlopen(req, timeout=30) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    if not payload.get("ok"):
        raise RuntimeError(f"Telegram API error on {method}: {payload}")
    return payload["result"]


def download_tg_file(token: str, file_id: str, dest: Path) -> Path:
    info = tg_request(token, "getFile", {"file_id": file_id})
    file_path = str(info["file_path"])
    if ".." in Path(file_path).parts or file_path.startswith("/"):
        raise ValueError(f"Unexpected Telegram file_path: {file_path}")
    url = f"{TELEGRAM_API}/file/bot{token}/{file_path}"
    with urllib.request.urlopen(url, timeout=60) as resp:
        dest.write_bytes(resp.read())
    return optimize_image(dest)


def optimize_image(path: Path) -> Path:
    """Downscale oversized phone photos before committing to Git."""
    tool = shutil.which("magick") or shutil.which("convert")
    if not tool or path.suffix.lower() == ".gif":
        return path
    target = path.with_suffix(".jpg")
    tmp = path.with_name(path.stem + ".tmp.jpg")
    subprocess.run(
        [
            tool,
            str(path),
            "-auto-orient",
            "-resize",
            f"{MAX_PHOTO_DIM}x{MAX_PHOTO_DIM}>",
            "-strip",
            "-quality",
            str(JPEG_QUALITY),
            str(tmp),
        ],
        check=True,
    )
    if path != target and path.exists():
        path.unlink()
    tmp.replace(target)
    return target


def unique_post_dir(blog_dir: Path, base_name: str) -> Path:
    candidate = blog_dir / base_name
    suffix = 2
    while candidate.exists():
        candidate = blog_dir / f"{base_name}-{suffix}"
        suffix += 1
    return candidate


def render_markdown(timestamp: dt.datetime, title: str, body: str, image_names: list[str]) -> str:
    sections: list[str] = []
    if body:
        sections.append(body)
    if image_names:
        sections.append("\n\n".join(f"![]({name})" for name in image_names))
    content = "\n\n".join(sections)
    frontmatter = (
        "---\n"
        f"date: {timestamp.strftime('%Y-%m-%d %H:%M:%S')}\n"
        f"title: {yaml_quote(title)}\n"
        "type: post\n"
        "---\n"
    )
    return f"{frontmatter}\n{content}\n" if content else frontmatter


def create_post_from_messages(
    messages: list[dict[str, Any]],
    blog_dir: Path,
    download_fn,
) -> dict[str, Any]:
    timestamp = dt.datetime.fromtimestamp(int(messages[0].get("date", int(time.time()))), tz=dt.timezone.utc)
    raw_texts = [(m.get("text") or m.get("caption") or "").strip() for m in messages]
    combined_text = "\n\n".join(t for t in raw_texts if t)
    default_title = timestamp.strftime("%Y-%m-%d")
    localized = parse_post_text(combined_text, default_title)

    slug = slugify(localized["en"][0], fallback="post")
    folder_name = f"{timestamp.strftime('%Y-%m-%d')}-{slug}"
    post_dir = unique_post_dir(blog_dir, folder_name)
    post_dir.mkdir(parents=True, exist_ok=True)

    image_names: list[str] = []
    img_idx = 0
    for msg in messages:
        media = extract_media_file_id(msg)
        if not media:
            continue
        file_id, ext = media
        img_idx += 1
        saved = download_fn(file_id, post_dir / f"img_{img_idx:02d}{ext}")
        image_names.append(saved.name)

    for lang in LANGUAGES:
        if lang not in localized:
            continue
        title, body = localized[lang]
        md = render_markdown(timestamp, title, body, image_names)
        (post_dir / f"index.{lang}.md").write_text(md, encoding="utf-8")

    return {
        "slug": post_dir.name,
        "title": localized["en"][0],
        "images": len(image_names),
        "chat_id": messages[0]["chat"]["id"],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync Telegram bot updates to Hugo blog posts.")
    parser.add_argument("--blog-dir", default="content/blog", help="Hugo blog directory")
    parser.add_argument("--site-url", default="https://itfarrier.github.io", help="Public site URL")
    parser.add_argument("--state-out", help="Write JSON summary (next_offset, posts) for two-phase ack")
    parser.add_argument("--ack-from", help="Acknowledge offset & send Telegram confirmations from state JSON")
    args = parser.parse_args()

    token = os.environ.get("ITFARRIER_BOT_TOKEN", "").strip()
    allowed_user_id = os.environ.get("ITFARRIER_BOT_ID", "").strip()
    if not token or not allowed_user_id:
        print("Error: ITFARRIER_BOT_TOKEN and ITFARRIER_BOT_ID must be set.", file=sys.stderr)
        return 1

    if args.ack_from:
        state_path = Path(args.ack_from)
        if not state_path.exists():
            return 0
        state = json.loads(state_path.read_text(encoding="utf-8"))
        next_offset = state.get("next_offset")
        if next_offset is not None:
            tg_request(token, "getUpdates", {"offset": next_offset, "timeout": 0})
        base = args.site_url.rstrip("/")
        for post in state.get("posts", []):
            url = f"{base}/en/blog/{post['slug']}/"
            text = f"Published: {post['title']}\n{url}"
            tg_request(token, "sendMessage", {"chat_id": post["chat_id"], "text": text})
        return 0

    updates = tg_request(token, "getUpdates", {"timeout": 0, "allowed_updates": json.dumps(["message"])})
    grouped, next_offset = group_updates(updates, allowed_user_id, time.time())

    blog_dir = Path(args.blog_dir)
    created: list[dict[str, Any]] = []
    for messages in grouped:
        created.append(
            create_post_from_messages(
                messages,
                blog_dir,
                lambda fid, dest: download_tg_file(token, fid, dest),
            )
        )

    summary = {"next_offset": next_offset, "posts": created}
    if args.state_out:
        Path(args.state_out).write_text(json.dumps(summary, ensure_ascii=False), encoding="utf-8")
    elif next_offset is not None:
        tg_request(token, "getUpdates", {"offset": next_offset, "timeout": 0})

    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

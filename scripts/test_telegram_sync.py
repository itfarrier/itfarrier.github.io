#!/usr/bin/env python3
"""Unit tests for scripts/telegram_sync.py."""

import tempfile
import unittest
from pathlib import Path

from telegram_sync import (
    create_post_from_messages,
    group_updates,
    parse_post_text,
    slugify,
    yaml_quote,
)


class TelegramSyncTests(unittest.TestCase):
    def test_slugify_cyrillic_and_latin(self) -> None:
        self.assertEqual(slugify("Поездка в горы!"), "poezdka-v-gory")
        self.assertEqual(slugify("  Hello, World 2026  "), "hello-world-2026")
        self.assertEqual(slugify("!!!", fallback="post"), "post")

    def test_yaml_quote_escapes_quotes_and_newlines(self) -> None:
        self.assertEqual(yaml_quote("It's\na test"), "'It''s a test'")

    def test_parse_single_bilingual_and_trilingual(self) -> None:
        single = parse_post_text("My Title\n\nBody paragraph", "fallback")
        self.assertEqual(single["en"], ("My Title", "Body paragraph"))
        self.assertEqual(single["ru"], ("My Title", "Body paragraph"))
        self.assertEqual(single["be"], ("My Title", "Body paragraph"))

        bilingual = parse_post_text(
            "English Title\nEnglish body\n===\nРусский заголовок\nРусский текст",
            "fallback",
        )
        self.assertEqual(bilingual["en"], ("English Title", "English body"))
        self.assertEqual(bilingual["ru"], ("Русский заголовок", "Русский текст"))
        self.assertNotIn("be", bilingual)

        trilingual = parse_post_text(
            "English Title\n===\nРусский заголовок\n===\nБеларускі загаловак\nБеларускі тэкст",
            "fallback",
        )
        self.assertEqual(trilingual["en"], ("English Title", ""))
        self.assertEqual(trilingual["ru"], ("Русский заголовок", ""))
        self.assertEqual(trilingual["be"], ("Беларускі загаловак", "Беларускі тэкст"))

    def test_group_updates_auth_albums_and_settle_window(self) -> None:
        updates = [
            # Unauthorized user must be ignored (but still acknowledged in offset)
            {"update_id": 10, "message": {"date": 1000, "from": {"id": 999}, "chat": {"id": 999, "type": "private"}, "text": "spam"}},
            # Authorized album (settled)
            {"update_id": 11, "message": {"date": 1000, "from": {"id": 42}, "chat": {"id": 42, "type": "private"}, "media_group_id": "g1", "caption": "Trip", "photo": [{"file_id": "p1"}]}},
            {"update_id": 12, "message": {"date": 1001, "from": {"id": 42}, "chat": {"id": 42, "type": "private"}, "media_group_id": "g1", "photo": [{"file_id": "p2"}]}},
            # In-flight album (within settle window) must defer update 13
            {"update_id": 13, "message": {"date": 1995, "from": {"id": 42}, "chat": {"id": 42, "type": "private"}, "media_group_id": "g2", "photo": [{"file_id": "p3"}]}},
        ]
        posts, next_offset = group_updates(updates, allowed_user_id="42", now_ts=2000)
        self.assertEqual(len(posts), 1)
        self.assertEqual(len(posts[0]), 2)
        self.assertEqual(next_offset, 13)

    def test_create_post_bilingual_writes_en_ru_only_and_avoids_collisions(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            blog_dir = Path(tmp)
            msgs = [
                {"date": 1709917732, "chat": {"id": 42}, "caption": "Trip\nGreat day\n===\nПоездка\nОтличный день", "photo": [{"file_id": "f1"}]},
                {"date": 1709917733, "chat": {"id": 42}, "photo": [{"file_id": "f2"}]},
            ]

            def fake_download(_fid: str, dest: Path) -> Path:
                dest.write_bytes(b"img")
                return dest

            first = create_post_from_messages(msgs, blog_dir, fake_download)
            second = create_post_from_messages(msgs, blog_dir, fake_download)

            self.assertEqual(first["slug"], "2024-03-08-trip")
            self.assertEqual(second["slug"], "2024-03-08-trip-2")

            en_md = (blog_dir / first["slug"] / "index.en.md").read_text(encoding="utf-8")
            ru_md = (blog_dir / first["slug"] / "index.ru.md").read_text(encoding="utf-8")
            self.assertIn("title: 'Trip'", en_md)
            self.assertIn("![](img_01.jpg)", en_md)
            self.assertIn("![](img_02.jpg)", en_md)
            self.assertIn("title: 'Поездка'", ru_md)
            self.assertIn("Отличный день", ru_md)
            self.assertFalse((blog_dir / first["slug"] / "index.be.md").exists())

    def test_create_post_single_language_writes_all_languages(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            blog_dir = Path(tmp)
            msgs = [{"date": 1709917732, "chat": {"id": 42}, "text": "Мой пост\nТэкст"}]

            created = create_post_from_messages(msgs, blog_dir, lambda _fid: Path("unused"))

            self.assertEqual(created["slug"], "2024-03-08-moy-post")
            for lang in ("be", "en", "ru"):
                md = (blog_dir / created["slug"] / f"index.{lang}.md").read_text(encoding="utf-8")
                self.assertIn("title: 'Мой пост'", md)
                self.assertIn("Тэкст", md)


if __name__ == "__main__":
    unittest.main()

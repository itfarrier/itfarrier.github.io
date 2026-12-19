#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BLOG_DIR="${SCRIPT_DIR}/../content/blog"
LANGUAGES=(en ru be)

read -r -p "Please, enter the post title: [no-title] " post_title
post_title="${post_title:-no-title}"

today_date="$(date -u +%Y-%m-%d)"
today_time="$(date -u +%H:%M:%S)"

title_with_dashes="$(cd "$SCRIPT_DIR" && python3 -c 'import sys, telegram_sync; print(telegram_sync.slugify(sys.argv[1]))' "$post_title")"

new_post_folder="${BLOG_DIR}/${today_date}-${title_with_dashes}"

mkdir -p "$new_post_folder"

title_escaped="${post_title//\'/\'\'}"

frontmatter="---
date: ${today_date} ${today_time}
title: '${title_escaped}'
type: post
---
"

for lang in "${LANGUAGES[@]}"; do
  printf '%s' "$frontmatter" > "${new_post_folder}/index.${lang}.md"
done

echo "Created: ${new_post_folder}/"
for lang in "${LANGUAGES[@]}"; do
  echo "  index.${lang}.md"
done

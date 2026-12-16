#!/usr/bin/env bash
# Regenerate public/blank-template.xlsx (the empty workbook "Start a new rota" fills in) from the
# Python template generator, so the app and build_template.py always agree on the layout.
set -euo pipefail
cd "$(dirname "$0")/.."
GEN=../rota_template_v2/build_template.py
OUT=public/blank-template.xlsx
rm -f "$OUT"
python3 "$GEN" --blank "$OUT"

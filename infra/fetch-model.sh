#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Fetch the WebLLM model ONCE at a pinned revision into apps/web/public/models and verify SHA-256 sums.
# First run (no SHA256SUMS yet): records the sums - review and commit them. Later runs: any change fails.
set -euo pipefail
MODEL=Qwen2.5-1.5B-Instruct-q4f16_1-MLC
REV=${MODEL_REVISION:?set MODEL_REVISION to a full commit hash of mlc-ai/$MODEL}
DEST=apps/web/public/models/$MODEL
mkdir -p "$DEST"
git clone --filter=blob:none --no-checkout "https://huggingface.co/mlc-ai/$MODEL" /tmp/model-src
git -C /tmp/model-src checkout "$REV" && git -C /tmp/model-src lfs pull
rsync -a --exclude .git /tmp/model-src/ "$DEST/"
cd "$DEST"
if [ -f ../SHA256SUMS.$MODEL ]; then sha256sum -c ../SHA256SUMS.$MODEL; else find . -type f -print0 | sort -z | xargs -0 sha256sum > ../SHA256SUMS.$MODEL; fi

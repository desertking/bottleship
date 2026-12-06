#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
    echo "Usage: bash tools/bench-v86/build-shared-v86.sh OUTPUT_DIR" >&2
    exit 2
fi

tools_dir="$(cd "$(dirname "$0")" && pwd)"
source_dir="$tools_dir/../../vendor/v86"
mkdir -p "$1"
output="$(cd "$1" && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

git -C "$source_dir" archive HEAD | tar -x -C "$scratch"
git -C "$scratch" apply "$tools_dir/shared-memory.patch"
bash "$scratch/build-wasm.sh"
cp "$scratch/build/v86.wasm" "$output/v86.wasm"

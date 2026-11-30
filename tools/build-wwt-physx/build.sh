#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out=../../src/worker/wwt/physx
kernel=${1:-actor_filter}
shift "$(( $# > 0 ? 1 : 0 ))"
output="$out/$kernel.wasm"
rustc actor_filter.rs --edition=2024 --target wasm32-unknown-unknown \
    --crate-type=cdylib -C opt-level=3 -C panic=abort \
    -C link-arg=--import-memory -C link-arg=--shared-memory -C target-feature=+atomics,+bulk-memory \
    -C link-arg=--stack-first -C link-arg=-zstack-size=16384 \
    -C link-arg=--export=__stack_pointer -C link-arg=--max-memory=4294967296 -C strip=symbols "$@" -o "$output"

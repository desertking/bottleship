#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
rustc +1.99.0 prefix.rs --edition=2024 --target wasm32-unknown-unknown \
    --crate-type cdylib -C opt-level=3 -C strip=symbols -C panic=abort \
    -C target-feature=+simd128,+atomics,+bulk-memory -C link-arg=--import-memory \
    -C link-arg=--shared-memory -C link-arg=--stack-first -C link-arg=-zstack-size=16384 \
    -C link-arg=--max-memory=4294967296 -o ../../src/worker/wwt/opcode-aabb/prefix.wasm

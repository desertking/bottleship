#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
exe="${1:?Pfad zur MDickie-Blitz3D-EXE}"
objdump -d -M intel "$exe" > /tmp/blitz3d.dis
python3 gen2.py /tmp/blitz3d.dis src/gen_terrain.rs 1008d1b0,1007fc50 1008d1b0,1007fc50,1007d8e0,1007dd40
python3 sig.py src/gen_terrain.rs.sig.json "$exe"
RUSTC_BOOTSTRAP=1 rustc +1.99.0 src/lib.rs --edition=2024 --target wasm32-unknown-unknown \
    --crate-type cdylib -C opt-level=3 -C panic=abort -C strip=symbols \
    -C target-feature=+simd128,+atomics,+bulk-memory -C link-arg=--import-memory \
    -C link-arg=--shared-memory -C link-arg=--stack-first -C link-arg=-zstack-size=65536 \
    -C link-arg=--max-memory=4294967296 -o ../../src/worker/wwt/blitz3d/kernel.wasm

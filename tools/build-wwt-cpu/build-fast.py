"""Rebuild the pinned fast i386 compiler and verify its upstream Wine reference."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
<<<<<<< HEAD

from x87 import link_x87
import tarfile
=======
>>>>>>> upstream/develop
import tempfile

from source import CRATES_IO_INDEX, UPSTREAM_REVISION, export_source, fast_revision

RUST_HOST = "x86_64-unknown-linux-gnu"
RUST_COMMIT = "b940084d7eb6a299eb4bfeb8e34901bc051e7ac4"
WINE_PROVIDER_SHA256 = "95f8ad6ee983acd0f7f466f25ebe71be3965da796d47befbc44b1cf56e958f42"
<<<<<<< HEAD
CI_REGISTRY = "/home/runner/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f"
PATCHES = [ROOT / name for name in ("abi11-osr-preempt.patch", "abi11-pe-progress.patch", "abi11-x87-int64.patch", "abi11-smc.patch", "abi11-maskmov.patch", "abi11-x87-extended.patch", "abi11-x87-lazy-fallback.patch", "abi11-x87-inline.patch", "abi11-x87-stack-values.patch", "abi11-x87-pc24.patch", "abi11-x87-pc24-midpoint.patch", "abi11-x87-binary64-operands.patch", "abi11-x87-f32-load-product.patch", "abi11-x87-pc64-exact.patch", "abi11-instruction-coverage.patch", "abi11-x87-relaxed.patch", "abi11-x87-relaxed-stack.patch", "abi11-x87-relaxed-status.patch", "abi11-x87-relaxed-rounding.patch", "abi11-a2-exit-chain.patch", "abi11-merged-lazy-flags.patch", "abi11-silent-code-store.patch")]
=======
CI_REGISTRY = f"/home/runner/.cargo/registry/src/{CRATES_IO_INDEX}"
>>>>>>> upstream/develop


def sha256(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
<<<<<<< HEAD
    parser.add_argument("archive", type=Path, help=f"GitHub source archive at {REVISION}")
    parser.add_argument("output", type=Path, help="directory to write the ABI 11 compiler")
    parser.add_argument("--late-bound-pe", action="store_true")
    parser.add_argument("--compact-x87-compare", action="store_true")
    parser.add_argument("--indirect-cache", action="store_true")
    parser.add_argument("--code-page-bits", action="store_true")
    parser.add_argument("--memory-execution", action="store_true")
    parser.add_argument("--function-regions", action="store_true")
    parser.add_argument("--combined-split", action="store_true")
=======
    parser.add_argument("output", type=Path, help="directory to write wwt_abi11.wasm")
>>>>>>> upstream/develop
    parser.add_argument("--offline", action="store_true", help="use the local Cargo cache")
    parser.add_argument("--vendor", type=Path, help="use an existing cargo-vendor directory")
    args = parser.parse_args()

<<<<<<< HEAD
    if sha256(args.archive) != SHA256:
        parser.error(f"archive checksum mismatch for {REVISION}")
    if args.memory_execution and (args.indirect_cache or args.compact_x87_compare or args.late_bound_pe or args.combined_split or args.code_page_bits):
        parser.error("--memory-execution includes the page-bit compiler and builds a standalone provider")
    if args.code_page_bits and (args.indirect_cache or args.compact_x87_compare or args.late_bound_pe or args.combined_split):
        parser.error("--code-page-bits builds the standalone page-bit compiler")
    if args.indirect_cache and (args.compact_x87_compare or args.late_bound_pe or args.combined_split):
        parser.error("--indirect-cache builds the standalone demand compiler")

    if args.function_regions and any((args.late_bound_pe, args.compact_x87_compare, args.indirect_cache,
                                      args.code_page_bits, args.memory_execution, args.combined_split)):
        parser.error("--function-regions builds a standalone provider")
=======
    toolchain = subprocess.check_output(["rustc", "-vV"], text=True)
    required = {f"host: {RUST_HOST}", "release: 1.99.0", f"commit-hash: {RUST_COMMIT}"}
    if not required.issubset(toolchain.splitlines()):
        parser.error("select Rust 1.99.0 for x86_64 Linux before building")
    print(toolchain.rstrip(), flush=True)
>>>>>>> upstream/develop

    vendor = args.vendor.resolve() if args.vendor else None
    cargo_home = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")).resolve()
    registry = vendor or cargo_home / "registry/src" / CRATES_IO_INDEX
    env = dict(os.environ, CARGO_INCREMENTAL="0", CARGO_ENCODED_RUSTFLAGS=f"--remap-path-prefix={registry}={CI_REGISTRY}")
<<<<<<< HEAD

    build_options = ["--target", "wasm32-unknown-unknown", "--profile", "release-wasm"]
=======
    command = ["cargo", "build", "--locked", "-p", "wwt-wasm", "-p", "wwt-heap", "-p", "wwt-strings",
               "--target", "wasm32-unknown-unknown", "--profile", "release-wasm"]
>>>>>>> upstream/develop
    if args.offline or vendor:
        build_options.append("--offline")
    if vendor:
        build_options.extend(["--config", 'source.crates-io.replace-with="bottleship-vendor"',
                              "--config", f"source.bottleship-vendor.directory={json.dumps(vendor.as_posix())}"])

    with tempfile.TemporaryDirectory(prefix="bottleship-abi11-") as tmp:
        target_root = Path(os.environ.get("CARGO_TARGET_DIR", Path(tmp) / "target")).resolve()

        def build(revision, variant):
            workspace = Path(tmp) / variant / f"WebWindows-{UPSTREAM_REVISION}"
            export_source(revision, workspace)
            target = target_root / variant
            subprocess.run([*command, "--target-dir", str(target)], cwd=workspace, env=env, check=True)
            return target / "wasm32-unknown-unknown/release-wasm/wwt_wasm.wasm"

<<<<<<< HEAD
        target = Path(os.environ.get("CARGO_TARGET_DIR", workspace / "target")).resolve()
        build_options.extend(["--target-dir", str(target)])
        artifact = target / "wasm32-unknown-unknown/release-wasm/wwt_wasm.wasm"

        subprocess.run(["cargo", "build", "--locked", "-p", "wwt-wasm", "-p", "wwt-heap", "-p", "wwt-strings",
                        *build_options], cwd=workspace, env=env, check=True)
        original = sha256(artifact)
=======
        original = sha256(build(UPSTREAM_REVISION, "wine-reference"))
>>>>>>> upstream/develop
        print(f"WebWindows + Wine reference SHA-256 {original}", flush=True)
        if original != WINE_PROVIDER_SHA256:
            parser.error(f"clean compiler differs from the Wine reference ({WINE_PROVIDER_SHA256})")

<<<<<<< HEAD
        patches = PATCHES + [ROOT / "abi11-x87-compact-compare.patch"] if args.compact_x87_compare else PATCHES
        if args.indirect_cache:
            patches = patches + [ROOT / "abi11-indirect-cache.patch"]
        if args.code_page_bits or args.memory_execution:
            patches = patches + [ROOT / "abi11-code-page-bits.patch"]
        if not any((args.late_bound_pe, args.compact_x87_compare, args.indirect_cache,
                    args.code_page_bits, args.combined_split)):
            patches = patches + [ROOT / name for name in (
                "abi11-x87-dot-rounding.patch",
                "abi11-sse-trunc.patch",
                "abi11-x87-relaxed-slot-writes.patch",
            )]
            if not (args.memory_execution or args.function_regions):
                patches = patches + [
                    ROOT / "abi11-fp-rounding-stack.patch",
                    ROOT / "abi11-fp-carry.patch",
                ]
        if args.memory_execution:
            patches = patches + [ROOT / "abi11-memory-execution.patch"]
        if args.function_regions:
            patches = patches + [ROOT / name for name in (
                "abi11-function-regions.patch", "abi11-unit-stack.patch", "abi11-unit-pic.patch",
                "abi11-unit-nested-inline.patch", "abi11-unit-selective.patch", "abi11-unit-cache-sites.patch", "abi11-unit-early-filter.patch", "abi11-unit-regular-resume.patch",
                "abi11-unit-fp-bundle.patch", "abi11-unit-state-stack-cost.patch", "abi11-analysis-work.patch", "abi11-store-map-groups.patch", "abi11-x87-t12h.patch", "abi11-translator-speed.patch", "abi11-x87-trusted-guard.patch", "abi11-pe-reloc-seed-filter.patch",
            )]
        for patch in patches:
            subprocess.run(["git", "apply", "--whitespace=nowarn", str(patch)], cwd=workspace, check=True)
        if args.late_bound_pe:
            subprocess.run(["git", "apply", str(ROOT / "abi11-pe-late-bound.patch")], cwd=workspace, check=True)
        if args.combined_split and not args.late_bound_pe:
            subprocess.run(["git", "apply", str(ROOT / "abi11-a2-combined-split.patch")], cwd=workspace, check=True)
        x87_command = ["cargo", "rustc", "--locked", "-p", "wwt-wasm", *build_options]
        link_x87(x87_command, workspace, env, fast=True)

=======
        artifact = build(fast_revision(), "fast")
>>>>>>> upstream/develop
        args.output.mkdir(parents=True, exist_ok=True)
        name = "wwt_abi11_pe" if args.late_bound_pe else "wwt_abi11"
        if args.compact_x87_compare:
            name += "_compact"
        if args.indirect_cache:
            name += "_ic"
        if args.code_page_bits:
            name += "_page_bits"
        if args.memory_execution:
            name += "_memory"
        if args.function_regions:
            name += "_function_regions"
        dest = args.output / (name + ".wasm")
        shutil.copyfile(artifact, dest)
        print(f"BottleShip ABI11 SHA-256 {sha256(dest)}  {dest}", flush=True)


if __name__ == "__main__":
    main()

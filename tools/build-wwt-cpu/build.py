"""Rebuild the protected CPU-only compiler from the pinned WebWindows source."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

<<<<<<< HEAD
from x87 import link_x87

REVISION = "5c845c1b45659cfb5ed00a0da5d3870025c022f3"
SHA256 = "80f1cf88b45436c0fa3765f1d2955f6faf000f971bf833c350273bd5b16b9408"
ROOT = Path(__file__).resolve().parent
=======
from source import CRATES_IO_INDEX, PROTECTED_REVISION, export_source
>>>>>>> upstream/develop


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="directory passed to BS_WWT_PROVIDER_DIR")
    parser.add_argument("--offline", action="store_true", help="use the local Cargo cache")
<<<<<<< HEAD
    parser.add_argument("--vendor", type=Path, help="optional cargo-vendor directory for an offline build")
    parser.add_argument("--shared-handoff", action="store_true", help="enable relocated guest RAM for the v86 handoff probe")
=======
    parser.add_argument("--vendor", type=Path, help="use an existing cargo-vendor directory")
>>>>>>> upstream/develop
    args = parser.parse_args()
    output = args.output.resolve()
    with tempfile.TemporaryDirectory(prefix="bottleship-wwt-") as temp:
        workspace = Path(temp)
<<<<<<< HEAD
        with tarfile.open(args.archive, "r:gz") as archive:
            prefix = "WebWindows-" + REVISION + "/"
            for entry in archive:
                if not entry.isfile() or not entry.name.startswith(prefix):
                    continue
                name = entry.name[len(prefix):]
                if not name.startswith(("crates/wwt/", "crates/wwt-wasm/")):
                    continue
                path = workspace / name
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open("wb") as dest:
                    shutil.copyfileobj(archive.extractfile(entry), dest)
        # Build the two translation crates without unrelated graphics and Wine tools.
        shutil.copyfile(ROOT / "Cargo.toml", workspace / "Cargo.toml")
        shutil.copyfile(ROOT / "Cargo.lock", workspace / "Cargo.lock")
        crate = workspace / "crates/wwt/Cargo.toml"
        crate.write_text(crate.read_text().split("[dev-dependencies]")[0], encoding="utf-8")
        patches = ["bottleship.patch", "protected-x87-int64.patch", "protected-maskmov.patch", "protected-x87-extended.patch", "protected-instruction-coverage.patch"]
        if args.shared_handoff:
            # Keep the strict arithmetic and paging contract while adopting the
            # ABI 11 x87 operand fast paths in the staged provider.
            patches.extend(["protected-shared-guest.patch", "protected-x87-staged-inline.patch",
                            "protected-staged-helpers.patch", "protected-staged-relaxed-x87.patch"])
        for patch in patches:
            subprocess.run(["git", "apply", "--whitespace=nowarn", str(ROOT / patch)], cwd=workspace, check=True)
=======
        export_source(PROTECTED_REVISION, workspace, "Cargo.toml", "Cargo.lock", "crates/wwt", "crates/wwt-wasm")
>>>>>>> upstream/develop
        target = Path(os.environ.get("CARGO_TARGET_DIR", workspace / "target")).resolve()
        command = ["cargo", "rustc", "--locked", "-p", "wwt-wasm", "--target", "wasm32-unknown-unknown",
                   "--profile", "release-wasm", "--target-dir", str(target)]
        if args.offline or args.vendor:
            command.append("--offline")
        vendor = args.vendor.resolve() if args.vendor else None
        if vendor:
            command += ["--config", 'source.crates-io.replace-with="bottleship-vendor"',
<<<<<<< HEAD
                        "--config", f'source.bottleship-vendor.directory="{directory}"']
        link_x87(command, workspace)
=======
                       "--config", f"source.bottleship-vendor.directory={json.dumps(vendor.as_posix())}"]
        # Dependency paths end up in panic messages. Keep the local Cargo home out of the artifact.
        cargo_home = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")).resolve()
        registry = vendor or cargo_home / "registry/src" / CRATES_IO_INDEX
        env = dict(os.environ, CARGO_ENCODED_RUSTFLAGS=f"--remap-path-prefix={registry}=/cargo/registry")
        subprocess.run(command, cwd=workspace, env=env, check=True)
>>>>>>> upstream/develop
        output.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(target / "wasm32-unknown-unknown/release-wasm/wwt_wasm.wasm", output / "wwt_wasm.wasm")


if __name__ == "__main__":
    main()

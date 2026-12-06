"""Link the shared x87 software arithmetic into the WebWindows compiler."""
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent
SOFTFLOAT = ROOT.parent.parent / "vendor/v86/lib/softfloat"


def link_x87(command, workspace, env=None, *, fast=False):
    obj = workspace / "x87.o"
    subprocess.run([
        "clang", "-c", "--target=wasm32", "-O2", "-fgnu89-inline", "-nostdlib",
        "-fvisibility=hidden", "-ffunction-sections", "-fdata-sections",
        *(["-DWWT_FAST_ABI11"] if fast else []),
        "-DSOFTFLOAT_FAST_INT64", "-DINLINE_LEVEL=5", "-DSOFTFLOAT_FAST_DIV32TO16",
        "-DSOFTFLOAT_FAST_DIV64TO32", "-I", str(SOFTFLOAT), "-o", str(obj),
        str(ROOT / "wwt-x87.c"),
    ], check=True, env=env)
    subprocess.run([*command, "--", "-C", f"link-arg={obj}"], cwd=workspace, env=env, check=True)

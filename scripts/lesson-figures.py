"""Draws the ```figure blocks of lesson sources as pictures for make-lessons.mjs.

    python3 scripts/lesson-figures.py <sources folder> <pictures folder>

Each block is matplotlib code that draws on a ready-made `fig`, with `np` and `plt`
at hand. This runs that code, so use it only on sources you trust.
"""
import re, sys
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

plt.rcParams.update({"font.size": 12, "axes.spines.top": False, "axes.spines.right": False})
source, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
failed = 0
for file in sorted(source.glob("*.md")):
    text = file.read_text(encoding="utf-8")
    for name, code in re.findall(r"^```figure id=([\w-]+)[^\n]*\n(.*?)^```", text, re.M | re.S):
        fig = plt.figure()
        try:
            exec(compile(code, f"{file.name}:{name}", "exec"), {"fig": fig, "np": np, "plt": plt, "matplotlib": matplotlib})
            fig.savefig(out / f"{file.stem}.{name}.png", dpi=200, transparent=True, bbox_inches="tight")
        except Exception as err:
            failed += 1
            print(f"{file.name}: figure {name} failed: {err!r}")
        plt.close("all")
print(f"{len(list(out.glob('*.png')))} pictures, {failed} failed")
sys.exit(bool(failed))

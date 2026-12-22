"""Cut the static Anek Latin headline font from Google's variable file.

Parava's display face is Anek Latin at weight 650, width 87.5 (docs/Parava — Typography.md).
Google ships only the variable file (~400 KB TTF, ~100 KB WOFF2, both axes), so we pin
both axes and subset to Latin, Latin-1 and Latin Extended-A (enough for species, authority
and place names), giving one small WOFF2.

Usage (needs fonttools and brotli: `pip install fonttools brotli`):
    curl -L -o AnekLatin.ttf "https://github.com/google/fonts/raw/main/ofl/aneklatin/AnekLatin%5Bwdth,wght%5D.ttf"
    python3 site/fonts/cut-anek.py AnekLatin.ttf site/src/assets/fonts/anek-latin-650-w87.woff2
"""

import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

WEIGHT = 650
WIDTH = 87.5
UNICODES = (
    "U+0000-00FF,U+0100-017F,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,"
    "U+2000-206F,U+20B9,U+2122,U+2190-2199,U+2212,U+2215"
)


def main(src: str, out: str) -> None:
    font = instancer.instantiateVariableFont(TTFont(src), {"wght": WEIGHT, "wdth": WIDTH})
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = ["kern", "liga", "calt", "ccmp", "locl", "mark", "mkmk", "tnum", "lnum"]
    opts.name_IDs = ["*"]
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=subset.parse_unicodes(UNICODES))
    sub.subset(font)
    font.flavor = "woff2"
    font.save(out)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])

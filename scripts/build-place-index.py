"""Build the offline city index from the Natural Earth 5.1.2 populated places archive.

Usage: python scripts/build-place-index.py path/to/ne_10m_populated_places.zip
Source: https://naturalearth.s3.amazonaws.com/10m_cultural/ne_10m_populated_places.zip
Terms: https://www.naturalearthdata.com/about/terms-of-use/
"""
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys
import unicodedata
from zipfile import ZipFile

ARCHIVE_SHA256 = "cd149186f03d2603e0410da399b980a4357d0ac32d3a2305a49ed3dffcc41d7b"
TARGET = Path(__file__).resolve().parents[1] / "public" / "search" / "places.json"
COLUMNS = ("NAME_ZH", "NAME_ZHT", "NAME", "NAME_EN", "NAMEASCII", "NAMEALT")


def fold(text: str) -> str:
    """Fold search aliases once at build time. Example: fold('São Paulo') == 'saopaulo'."""
    return "".join(c for c in unicodedata.normalize("NFKD", text).lower() if c.isalnum())


def places(archive: Path) -> list:
    """Read the pinned UTF-8 dBASE and WGS84 point records together, preserving source accuracy."""
    if sha256(archive.read_bytes()).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Expected Natural Earth 5.1.2 populated places (10m)")
    with ZipFile(archive) as z:
        data = z.read("ne_10m_populated_places.dbf")
        shape = z.read("ne_10m_populated_places.shp")

    count, first, stride = struct.unpack_from("<IHH", data, 4)
    offsets, pos = {}, 1
    # Each 32-byte dBASE field descriptor has a one-byte length at offset 16.
    for i in range(32, first - 1, 32):
        name = data[i:i + 11].strip(b"\0").decode("ascii")
        offsets[name] = slice(pos, pos + data[i + 16])
        pos += data[i + 16]

    result = []
    location = 100
    for index in range(count):
        size = struct.unpack_from(">i", shape, location + 4)[0] * 2
        if size != 20 or struct.unpack_from("<i", shape, location + 8)[0] != 1:
            raise ValueError(f"Non-point record at {index}")
        lon, lat = struct.unpack_from("<dd", shape, location + 12)
        location += 8 + size
        row = data[first + index * stride:first + (index + 1) * stride]

        def field(name: str) -> str:
            """Read one non-deleted record's column, stripping dBASE padding."""
            return row[offsets[name]].strip().decode("utf-8")

        if row[0] != 32 or not -180 <= lon <= 180 or not -90 <= lat <= 90:
            raise ValueError(f"Invalid place at {index}")
        aliases = {fold(field(name)) for name in COLUMNS}
        aliases.discard("")
        name = field("NAME_ZH") or field("NAME")
        region = " · ".join(dict.fromkeys(filter(None, [field("ADM1NAME"), field("ADM0NAME")])))
        key = (int(field("SCALERANK")), -int(field("POP_MAX") or "0"), index)
        result.append((key, [index, name, region, lon, lat, "|" + "|".join(sorted(aliases)) + "|"]))
    return [place for _, place in sorted(result)]


if __name__ == "__main__":
    rows = places(Path(sys.argv[1]))
    TARGET.parent.mkdir(exist_ok=True, parents=True)
    with TARGET.open("w", encoding="utf-8", newline="\n") as output:
        output.write("[\n" + ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows) + "\n]\n")
    print(f"Indexed {len(rows)} places")

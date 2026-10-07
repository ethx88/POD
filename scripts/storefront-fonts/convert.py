"""Decode editor WOFF2 files to sfnt, preserving glyphs and OFL attribution."""
import hashlib
import json
import pathlib
import sys
import fontTools
from fontTools.ttLib import TTFont
from xml.sax.saxutils import escape

repo, output = map(pathlib.Path, sys.argv[1:])
fonts = json.load(sys.stdin)
if fontTools.__version__ != "4.61.1":
    raise RuntimeError("Use fontTools 4.61.1 for reproducible generated assets")
output.mkdir(parents=True, exist_ok=True)
for stale in output.glob("*.ttf"):
    stale.unlink()
manifest = {"schemaVersion": 1, "converter": "fontTools 4.61.1", "fonts": []}

def sha(data):
    return hashlib.sha256(data).hexdigest()

def ranges(values):
    result = []
    for value in sorted(values):
        if result and result[-1][1] + 1 == value:
            result[-1][1] = value
        else:
            result.append([value, value])
    return result

for entry in fonts:
    source_dir = repo / "node_modules" / "@fontsource" / entry["packageId"]
    license_name = entry["packageId"] + "-LICENSE.txt"
    license_data = (source_dir / "LICENSE").read_bytes()
    (output / license_name).write_bytes(license_data)
    record = {**entry, "license": license_name, "licenseSha256": sha(license_data), "files": []}
    for weight in entry["weights"]:
        for subset in entry["subsets"]:
            source = source_dir / "files" / f'{entry["packageId"]}-{subset}-{weight}-normal.woff2'
            font = TTFont(source, recalcTimestamp=False)
            cmap = font.getBestCmap()
            # OFL reserved names cannot be used for modified font software.
            for name in font["name"].names:
                if name.nameID in (1, 16, 21):
                    value = entry["internalFamily"]
                elif name.nameID == 4:
                    value = f'{entry["internalFamily"]} {weight}'
                elif name.nameID == 6:
                    value = f'PODStorefront-{entry["packageId"]}-{weight}'
                elif name.nameID == 3:
                    value = f'PODStorefront:{entry["packageId"]}:{subset}:{weight}'
                else:
                    continue
                name.string = value.encode(name.getEncoding())
            font.flavor = None
            filename = f'{entry["packageId"]}-{subset}-{weight}-normal.ttf'
            target = output / filename
            font.save(target)
            converted = TTFont(target)
            if converted.getBestCmap() != cmap:
                raise RuntimeError(f"Character map changed: {filename}")
            record["files"].append({"file": filename, "subset": subset, "weight": weight,
                "source": str(source.relative_to(repo)), "sourceSha256": sha(source.read_bytes()),
                "sha256": sha(target.read_bytes()), "unicodeRanges": ranges(cmap)})
    manifest["fonts"].append(record)
(output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
aliases = [f'<alias binding="strong"><family>{escape(f["family"])}</family><prefer><family>{escape(f["internalFamily"])}</family></prefer></alias>' for f in fonts]
(output / "99-pod-storefront.conf").write_text('<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">\n<fontconfig>\n' + '\n'.join(aliases) + '\n</fontconfig>\n')
print(f'Generated {sum(len(f["files"]) for f in manifest["fonts"])} fonts in {output}')

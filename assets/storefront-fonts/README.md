# Storefront fonts

These sfnt TrueType files are decoded from the exact normal-style Fontsource
WOFF2 subsets used by the editor, for every allowed weight in `shared/fonts.mjs`.
All source subsets are retained, including Vietnamese, Latin extended, Cyrillic,
and Greek where the upstream font supports them. Each subset retains its cmap.

The OFL considers a format conversion a modified version. Internal family names
are prefixed with `POD Storefront` to respect reserved font names. Fontconfig
aliases map editor names to these families without modifying editor/API values.
Copyright metadata is retained and each package's complete license is included.

Regenerate after updating editor fonts:

```sh
python3 -m pip install 'fonttools[woff]==4.61.1'
node scripts/storefront-fonts/build.mjs
node --test tests/storefront-container-fonts.test.mjs
```

`manifest.json` records package versions, source WOFF2 hashes, generated TTF
hashes, license hashes and actual Unicode ranges. The generator preserves source
timestamps and checks that the decoded cmap is unchanged. The deploy preparation
copies these checked-in assets, so production builds need no Python dependency.

Runtime smoke checks 44 Fontconfig matches (Latin and Vietnamese), 22 SVG render
pairs using editor aliases versus internal families, and distinct regular-weight
silhouettes for all eight families. Local macOS verification must explicitly use
Pango's Fontconfig backend; its default CoreText backend ignores this isolated
Fontconfig configuration. `local-smoke.mjs` does this without changing host fonts:

```sh
node scripts/storefront-fonts/local-smoke.mjs
```

For the freshly built Cloudflare image, run the smoke script mounted under `/app`
so it resolves the image's own Sharp dependency and installed Fontconfig assets:

```sh
docker run --rm -v "$PWD/scripts/storefront-fonts/smoke.mjs:/app/font-smoke.mjs:ro" pod-storefront-font-smoke node /app/font-smoke.mjs
```

The image tag above is a local test tag. Linux uses the Fontconfig backend by
default. Local smoke success does not replace verification of the built image.

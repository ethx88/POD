# Guitar strap review

The 26 original product kinds at a1f32750 contained no instrument suspension strap. The new seed is `generic-guitar-strap` (Dây đeo đàn guitar). The 36 × 164 mm print areas and price are editable examples. Each side uses the uninterrupted run of webbing away from the adjuster and end tabs.

## Source

Built-in OpenAI image_gen generated the neutral woven strap and a matching reverse view with cross stitching. Both 1254 × 1254 RGBA originals are unchanged. The [build manifest](../product-templates/guitar-strap/manifest.json) records SHA-256 hashes, print bounds and full-source placement. The original vertical margins are narrower than the suggested 12%. The back has one border pixel at alpha 1. Neither view clips visible material. The compiler retained both complete images. Enlarged inspection confirmed open buttonholes, intact tab edges and the buckle on opposite sides.

## Renderer evidence

The [contact sheet](contact-sheet.png) shows front and back on four backgrounds, with rows for white, red, navy and black. Red was an extra test color. The monochrome cloth profile tints the hardware and tabs together with the webbing. The REVERB graphic is test artwork only.

A disposable Electron window loaded the Vite app modules, selected the seed, applied the artwork on both layouts and exported 32 canvases through renderProductMockup and canvasToBlob at WebP quality 0.92. Each WebP decoded to 1024 × 1024. The maximum mean absolute RGB difference from the corresponding canvas was 1.229 or less on a 0–255 scale. [Measurements](evidence.json) include all hashes. Representative decoded exports were inspected at full size.

- [Navy front](front-172231-e8e6e2.webp)
- [White reverse](back-ffffff-2456a0.webp)

A disposable local database preserved the selected back surface and all three variants across close, reopen and catalog migration. These checks used application modules directly. No live store or supplier was involved.

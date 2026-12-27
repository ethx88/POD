# Personalized pet food mat

The catalog seed `generic-pet-food-mat` has one flat printable face, 420 × 150 mm at 300 DPI with a 5 mm safe inset. The 52 × 28 cm size and price are editable visualization examples. No supplier SKU or cost is implied. The bone silhouette and stitched rim distinguish this pet feeding accessory from the rectangular doormat and mousepad.

## Source and calibration

The built-in image_gen tool produced [the original RGBA pair](../../assets/product-sources/pet-food-mat/mat.png) in a single generation. The brief specified a neutral woven polyester bone mat, stitched perimeter and matching charcoal herringbone rubber underside in overhead studio light. The original SHA-256 is `2224133a81934bdc3652ea2679c57e10d712a22a8f6937ccec2e04637889aa0f`. The [build manifest](../product-templates/pet-food-mat/manifest.json) records the mechanical split at row 658. The compiler discarded only alpha-1 pixels outside the placement windows (332 front and 369 back). Repository paths use forward slashes for portability.

The central print rectangle spans 0.164–0.836 horizontally and 0.38–0.62 vertically, inside both concave seams. The rubber view preserves its source color and accepts no artwork.

## Local browser checks

A disposable Vite fixture mounted HomePage in headless Chrome and clicked the rendered tile. The createProduct callback received `pet-food-mat`. A catalog snapshot with an editable MILO text layer was validated and rendered through renderProductMockup in strict mode with maxDimension 2048. The app's canvasToBlob WebP encoder used quality 0.92. Visual checks covered the full mats, magnified seams and contrasting backgrounds. Red was a temporary custom color. The seed offers white, black and navy.

| WebP at 1024 × 1024 | Background | Mean absolute channel error vs canvas (0–255) |
| --- | --- | ---: |
| [White](white.webp) | #22272f | 0.783 |
| [Navy](navy.webp) | #ff8a36 | 0.841 |
| [Red](red.webp) | #0284cb | 1.154 |
| [Black](black.webp) | #eceae6 | 0.498 |
| [Rubber underside](back.webp) | #b0ced5 | 0.697 |

# Hoodie Cordless Source Provenance

- Generator: built-in `image_gen`
- Generation mode: new image, no reference image and no edit target
- Generated source: `/Users/ethan/.codex/generated_images/01a0981e-f030-7732-af68-e96e71023689/exec-039e08b9-7e5c-4181-ad07-e08124661d7c.png`
- Workspace copy: `artifacts/material-v3/source/hoodie-cordless.png`
- SHA-256: `122f71b0063a00babf2c31a41ad5520b4d9c6bf7c95abd5763a5fc33c26eb4b8`
- Dimensions and mode: `1774x887`, RGBA PNG
- Source and workspace bytes: identical

## Prompt

```text
Use case: product-mockup
Asset type: 2D POD garment material source, one 2:1 diptych PNG
Primary request: Create a photorealistic flat-lay product photograph of the same cordless pullover hoodie in two equal square panels placed directly side by side. The left panel shows the complete FRONT and the right panel shows the complete BACK.
Scene/backdrop: genuinely transparent RGBA canvas. Outside the garments must have alpha 0. No studio floor, backdrop, checkerboard, outside cast shadow, props, person, mannequin, or hanger.
Subject: medium graphite gray real cotton-fleece pullover hoodie. This is an intentionally cordless hoodie design: absolutely no drawstrings, no cords, no eyelets, no toggles, and no cord channels. The hood has a clean sewn neckline and folds naturally behind/around the collar. Front kangaroo pocket sits low, fully below a large uninterrupted blank chest print area. Back has a broad uninterrupted blank body panel.
Style/medium: high-end realistic apparel catalog photography with natural organic folds, soft fabric tension, visible cotton microtexture, rib-knit cuffs and hem, precise seams, and plausible construction. Avoid inflated ghost-mannequin volume and CGI smoothness.
Composition/framing: strict 2:1 landscape diptych corresponding to 1774x887; two equal square views with an invisible center division. Each full garment, including sleeves and hood, fits within the central 80% of its square panel with generous transparent margins. Both views have matching scale, alignment, and pose. Camera perfectly top-down.
Lighting/mood: soft neutral light from upper left retained only as tonal shading on the fabric, no detached shadow outside the garment.
Color palette: RGB-neutral medium graphite gray.
Constraints: native PNG transparency; garment pixels opaque with clean naturally antialiased edges; hood and body must not contain holes except physically open neckline regions; no semi-transparent fabric; no fringe particles; no text, graphics, logos, labels, borders, dividers, or watermarks.
Avoid: any drawstring-like line, narrow dangling fold, eyelet, toggle, zipper, branding, duplicate garment parts, clipped sleeves, asymmetrical scale, floor color baked into transparent pixels.
```

## QA

- Visual: PASS for a clearly cordless pullover design, clean uninterrupted chest, low kangaroo pocket, graphite cotton-fleece texture, complete front/back views, and absence of text, logos, props, floor, model, hanger, cords, eyelets, toggles, and detached shadows.
- Alpha topology at threshold 128: PASS, exactly two connected foreground components, one garment per panel, with no detached opaque particles.
- Panel foreground bounds: front `(25, 0)-(860, 852)`; back `(915, 0)-(1744, 868)`.
- Alpha values: 596,880 pixels at 0; 2,700 pixels at 255; 973,958 partially transparent pixels. Of the foreground, 939,316 pixels have alpha at least 250 and the dominant garment alpha is 253.
- Limitation: the generated garment is visually opaque but its interior alpha is predominantly 253 rather than 255. Both hood tips touch the top edge at `y=0`, so the requested top margin is absent. The original was preserved byte-identically and was not postprocessed.

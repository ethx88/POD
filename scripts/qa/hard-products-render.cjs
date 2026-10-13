// Disposable Electron/Vite renderer evidence. This script does not approve visual quality.
const {app, BrowserWindow} = require('electron');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const sharp = require('sharp');
const profile = syncFs.mkdtempSync(path.join(os.tmpdir(), 'pod-hard-products-render-'));
app.setPath('userData', profile);
const output = path.resolve('artifacts/hard-products/render');
const origin = process.env.POD_QA_URL || 'http://127.0.0.1:5193';
const kinds = ['backpack', 'socks', 'calendar', 'bucket-hat', 'pet-bowl'];
const colors = ['#f7f4ee', '#172231'];
const backgrounds = ['#ffffff', '#172231', '#d83b42'];
const results = [];
app.on('will-quit', () => syncFs.rmSync(profile, {recursive: true, force: true}));

async function writeRecord(record) {
  const {png, webp, ...evidence} = record;
  for (const [format, url] of Object.entries({png, webp})) {
    const buffer = Buffer.from(url.split(',')[1], 'base64');
    const filename = `${record.key}.${format}`;
    await fs.writeFile(path.join(output, filename), buffer);
    evidence[`${format}File`] = filename;
    evidence[`${format}Sha256`] = crypto.createHash('sha256').update(buffer).digest('hex');
  }
  results.push(evidence);
}

async function createContactSheet() {
  const tileWidth = 256, labelHeight = 46, columns = 6;
  const composites = [];
  for (let index = 0; index < results.length; index++) {
    const record = results[index];
    const x = index % columns * tileWidth, y = Math.floor(index / columns) * (tileWidth + labelHeight);
    composites.push({input: await sharp(path.join(output, record.pngFile)).resize(tileWidth, tileWidth).png().toBuffer(), left: x, top: y});
    const label = record.key.replace(/[<>&]/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="46"><rect width="256" height="46" fill="white"/><text x="6" y="16" font-size="9" font-family="sans-serif">${label.slice(0, 48)}</text><text x="6" y="33" font-size="9" font-family="sans-serif">${label.slice(48)}</text></svg>`;
    composites.push({input: Buffer.from(svg), left: x, top: y + tileWidth});
  }
  const sheet = sharp({create: {width: columns * tileWidth, height: Math.ceil(results.length / columns) * (tileWidth + labelHeight), channels: 4, background: '#dddddd'}}).composite(composites);
  await sheet.clone().png().toFile(path.join(output, 'contact-sheet.png'));
  await sheet.webp({quality: 92}).toFile(path.join(output, 'contact-sheet.webp'));
}

app.whenReady().then(async () => {
  try {
    await fs.mkdir(output, {recursive: true});
    await fs.writeFile(path.join(output, 'index.html'), '<!doctype html><title>Hard product renderer evidence</title>');
    const win = new BrowserWindow({show: false, webPreferences: {sandbox: true, contextIsolation: true}});
    await win.loadURL(`${origin}/artifacts/hard-products/render/index.html`);
    const fixtureSummary = await win.webContents.executeJavaScript(`(async () => {
      await Promise.all([400,600,700].map(weight=>import('/node_modules/@fontsource/be-vietnam-pro/'+weight+'.css')));
      const fontFaces=await document.fonts.load('600 24px "Be Vietnam Pro"','THÁNG · NĂM T2 CN');
      if(!fontFaces.length)throw Error('Calendar font faces were not registered');
      const {renderProductMockup} = await import('/src/lib/product-mockup.ts');
      const {canvasToBlob} = await import('/src/lib/mockup-renderer.ts');
      const {createProductType, createCatalogProduct} = await import('/shared/catalog.mjs');
      const {resolvePrintSurface, resolvePrintSurfaces, zoneToQuad} = await import('/shared/print-layout.mjs');
      const {createCalendarLayers} = await import('/shared/calendar.mjs');
      const image = (label, color) => {
        const canvas = document.createElement('canvas'); canvas.width = 900; canvas.height = 900;
        const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 900, 900);
        context.strokeStyle = '#193b65'; context.lineWidth = 9;
        for (let position = 0; position <= 900; position += 90) {
          context.beginPath(); context.moveTo(position, 0); context.lineTo(position, 900); context.stroke();
          context.beginPath(); context.moveTo(0, position); context.lineTo(900, position); context.stroke();
        }
        context.fillStyle = '#ffffff'; context.fillRect(45, 345, 810, 210);
        context.fillStyle = '#193b65'; context.font = 'bold 100px sans-serif'; context.textAlign = 'center'; context.fillText(label, 450, 485);
        return canvas.toDataURL();
      };
      const main = image('MAIN 123', '#ffce48'), pocket = image('POCKET 456', '#f357cc'), changedPocket = image('EDIT 789', '#28cbd4');
      const photo = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="550"><rect width="900" height="550" fill="#f7ce55"/><circle cx="720" cy="110" r="70" fill="#f357cc"/><path d="M0 550V410L260 170L470 400L690 220L900 420V550Z" fill="#193b65"/><path d="M0 550V480L270 340L480 500L730 360L900 470V550Z" fill="#2ac3c1"/></svg>');
      const fixtures = {};
      for (const kind of ${JSON.stringify(kinds)}) {
        const type = createProductType(kind, 'qa-hard-' + kind, 'QA ' + kind);
        if (kind === 'calendar') type.calendarYear = 2028;
        const product = createCatalogProduct(type, {id: 'qa-hard-design', title: 'QA', imageUrl: main}, {id: 'qa-hard-' + kind});
        for (const layout of product.catalog.layouts) {
          const surface = product.catalog.typeSnapshot.surfaces.find((item) => item.id === layout.surfaceId);
          const source = kind === 'backpack' && surface.id.includes('pocket') ? pocket : main;
          layout.artworkUrl = kind === 'calendar' ? photo : source;
          layout.placement = {x: .06, y: .06, width: .88, height: .88, rotation: 0};
          layout.mode = 'continuous';
          layout.layers = kind === 'calendar' ? createCalendarLayers(surface, 2028, photo, 'qa-hard-design')
            : [{id: 'qa-' + surface.id, type: 'image', name: surface.id, src: source, visible: true, locked: false, ...layout.placement}];
        }
        fixtures[kind] = product;
      }
      if (fixtures.calendar.catalog.typeSnapshot.surfaces.length !== 13) throw Error('Calendar must have cover and twelve months');
      const backpackPanels = resolvePrintSurfaces(fixtures.backpack.catalog, 'front');
      if (backpackPanels.length < 2 || !backpackPanels.some((surface) => surface.id.includes('pocket'))) throw Error('Backpack fixture lacks independent pocket');
      const encode = async (canvas) => {
        if (canvas.width !== 1024 || canvas.height !== 1024) throw Error('Native stage must be 1024 x 1024');
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        let transparentPixels = 0;
        for (let offset = 3; offset < pixels.length; offset += 4) if (pixels[offset] !== 255) transparentPixels++;
        if (transparentPixels) throw Error('Contrast-background export must be opaque');
        const blob = await canvasToBlob(canvas, 'image/webp', .92);
        const bitmap = await createImageBitmap(blob);
        if (bitmap.width !== 1024 || bitmap.height !== 1024) throw Error('WebP must decode at 1024 x 1024');
        const decoded = document.createElement('canvas'); decoded.width = 1024; decoded.height = 1024; decoded.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close();
        const readback = decoded.getContext('2d').getImageData(0, 0, 1024, 1024).data;
        let error = 0;
        for (let offset = 0; offset < pixels.length; offset++) if (offset % 4 !== 3) error += Math.abs(pixels[offset] - readback[offset]);
        const exportMeanError = error / (1024 * 1024 * 3);
        if (exportMeanError > 4) throw Error('WebP preview difference too high: ' + exportMeanError);
        const webp = await new Promise((resolve) => {const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(blob);});
        return {width: 1024, height: 1024, transparentPixels, exportMeanError, png: canvas.toDataURL(), webp};
      };
      window.hardQA = {
        fixtures,
        async render(kind, view, color, background, surfaceId) {
          const product = structuredClone(fixtures[kind]); product.color = color; product.mockupBackgroundColor = background;
          for (const variant of product.catalog.variants) variant.colorHex = color;
          const panels = kind === 'calendar' ? [resolvePrintSurface(product.catalog, view, surfaceId)].filter(Boolean) : resolvePrintSurfaces(product.catalog, view);
          const canvas = await renderProductMockup(product, {view, surfaceId, maxDimension: 2048, strict: true});
          const blank = structuredClone(product);
          for (const layout of blank.catalog.layouts) {layout.artworkUrl = ''; layout.layers = []; layout.secondaryArtworkUrl = '';}
          blank.artworkUrl = ''; blank.backArtworkUrl = '';
          const blankCanvas = await renderProductMockup(blank, {view, surfaceId, maxDimension: 2048, strict: true});
          const pixels = canvas.getContext('2d').getImageData(0, 0, 1024, 1024).data;
          const blankPixels = blankCanvas.getContext('2d').getImageData(0, 0, 1024, 1024).data;
          let artworkChangedPixels = 0;
          for (let offset = 0; offset < pixels.length; offset += 4) if (pixels[offset] !== blankPixels[offset] || pixels[offset + 1] !== blankPixels[offset + 1] || pixels[offset + 2] !== blankPixels[offset + 2]) artworkChangedPixels++;
          if (panels.length && artworkChangedPixels < 100) throw Error('Printable view lacks rendered artwork: ' + kind + ' ' + surfaceId);
          if (!panels.length) {
            product.backArtworkUrl = main;
            const leaked = await renderProductMockup(product, {view, maxDimension: 2048, strict: true});
            if (leaked.toDataURL() !== canvas.toDataURL()) throw Error('Legacy artwork leaks into blank back');
            if (artworkChangedPixels) throw Error('Non-printable view differs from blank');
          }
          return {kind, view, surfaceId: surfaceId ?? null, color, background, printable: panels.length > 0, panels: panels.map((surface) => ({id: surface.id, widthMm: surface.widthMm, heightMm: surface.heightMm, quad: surface.quad, zone: surface.zone, pageRole: surface.pageRole, month: surface.month})), artworkChangedPixels, strict: true, ...await encode(canvas)};
        },
        async pocketProbe() {
          const product = structuredClone(fixtures.backpack); product.mockupBackgroundColor = '#ffffff';
          const surface = resolvePrintSurfaces(product.catalog, 'front').find((item) => item.id.includes('pocket'));
          const before = await renderProductMockup(product, {view: 'front', maxDimension: 2048, strict: true});
          const layout = product.catalog.layouts.find((item) => item.surfaceId === surface.id);
          layout.artworkUrl = changedPocket; layout.layers[0].src = changedPocket;
          const after = await renderProductMockup(product, {view: 'front', maxDimension: 2048, strict: true});
          const a = before.getContext('2d').getImageData(0, 0, 1024, 1024).data, b = after.getContext('2d').getImageData(0, 0, 1024, 1024).data;
          const quad = surface.quad ?? zoneToQuad(surface.zone);
          const bounds = {x0: Math.min(...quad.map((point) => point.x)) - .01, x1: Math.max(...quad.map((point) => point.x)) + .01, y0: Math.min(...quad.map((point) => point.y)) - .01, y1: Math.max(...quad.map((point) => point.y)) + .01};
          let changedPixels = 0, outsidePocketChangedPixels = 0;
          for (let offset = 0; offset < a.length; offset += 4) if (a[offset] !== b[offset] || a[offset + 1] !== b[offset + 1] || a[offset + 2] !== b[offset + 2]) {
            changedPixels++; const pixel = offset / 4, x = pixel % 1024 / 1024, y = Math.floor(pixel / 1024) / 1024;
            if (x < bounds.x0 || x > bounds.x1 || y < bounds.y0 || y > bounds.y1) outsidePocketChangedPixels++;
          }
          if (changedPixels < 100 || outsidePocketChangedPixels !== 0) throw Error('Independent pocket edit is not localized');
          return {kind: 'backpack', view: 'front', probe: 'independent-pocket-edit', surfaceId: surface.id, changedPixels, outsidePocketChangedPixels, bounds, ...await encode(after)};
        },
      };
      return Object.fromEntries(Object.entries(fixtures).map(([kind, product]) => [kind, product.catalog.typeSnapshot.surfaces.map((surface) => ({id: surface.id, views: surface.views, pageRole: surface.pageRole, month: surface.month}))]));
    })()`);
    for (const kind of kinds) {
      const pages = kind === 'calendar' ? fixtureSummary.calendar.map((surface) => surface.id) : [undefined];
      for (const color of colors) for (const background of backgrounds) {
        for (const surfaceId of pages) {
          const record = await win.webContents.executeJavaScript(`window.hardQA.render(${JSON.stringify(kind)}, 'front', ${JSON.stringify(color)}, ${JSON.stringify(background)}, ${JSON.stringify(surfaceId)})`);
          record.key = `${kind}-front-${surfaceId || 'all-panels'}-${color.slice(1)}-bg-${background.slice(1)}`;
          await writeRecord(record);
        }
        const back = await win.webContents.executeJavaScript(`window.hardQA.render(${JSON.stringify(kind)}, 'back', ${JSON.stringify(color)}, ${JSON.stringify(background)})`);
        back.key = `${kind}-back-${color.slice(1)}-bg-${background.slice(1)}`;
        await writeRecord(back);
      }
      console.log(`${kind}: strict PNG/WebP exports recorded`);
    }
    const probe = await win.webContents.executeJavaScript('window.hardQA.pocketProbe()');
    probe.key = 'backpack-front-independent-pocket-edit';
    await writeRecord(probe);
    const monthHashes = results.filter((record) => record.kind === 'calendar' && record.view === 'front' && record.color === colors[0] && record.background === backgrounds[0]).map((record) => record.pngSha256);
    if (new Set(monthHashes).size !== 13) throw Error('Calendar cover and monthly previews are not distinct');
    await createContactSheet();
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({status: 'passed', acceptance: 'renderer-contracts-only', visualApproval: false, disposableData: true, origin, fixtureSummary, colors, backgrounds, count: results.length, records: results}, null, 2) + '\n');
    app.quit();
  } catch (error) {
    await fs.mkdir(output, {recursive: true});
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({status: 'failed', visualApproval: false, error: error.stack || String(error), records: results}, null, 2) + '\n');
    console.error(error); app.exit(1);
  }
});

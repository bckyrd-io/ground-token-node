/* eslint-disable no-undef -- Node script: Buffer and __dirname are provided by Node. */
/**
 * Generates the Expo app assets from the brand logo.
 *
 * Source: assets/images/favicon.png (the original square logo, transparent background).
 * It is read, never overwritten, so the script can be re-run at any time.
 *
 * Output (all sizes follow Expo's recommendations):
 *   icon.png                        1024x1024  opaque app icon (iOS / Android fallback)
 *   android-icon-background.png     1024x1024  adaptive icon background layer
 *   android-icon-foreground.png     1024x1024  adaptive icon foreground layer (safe zone)
 *   android-icon-monochrome.png     1024x1024  themed icon (monochrome) layer
 *   splash-icon.png                 1024x1024  transparent splash image
 *
 * Run: node scripts/generate-assets.js
 */
const path = require('path');
const sharp = require('sharp');

const IMAGES = path.join(__dirname, '..', 'assets', 'images');
const SRC = path.join(IMAGES, 'favicon.png');

const GREEN_TOP = '#1cb217';
const GREEN_BOTTOM = '#0f960d';
const SIZE = 1024;

/** Green background, full-bleed, matching the logo's lighting. */
function backgroundSvg(size = SIZE) {
  return Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${GREEN_TOP}"/>
          <stop offset="1" stop-color="${GREEN_BOTTOM}"/>
        </linearGradient>
        <radialGradient id="h" cx="50%" cy="18%" r="70%">
          <stop offset="0" stop-color="#6ee85c" stop-opacity="0.22"/>
          <stop offset="1" stop-color="#6ee85c" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="100%" height="100%" fill="url(#g)"/>
      <rect width="100%" height="100%" fill="url(#h)"/>
    </svg>
  `);
}

/**
 * Extracts the white location pin from the logo by keying out the green.
 * Returns a trimmed RGBA buffer plus its dimensions.
 */
async function extractPin() {
  const { data, info } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const out = Buffer.alloc(width * height * 4);

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const srcAlpha = data[i + 3] / 255;

    // A pin pixel is neutral (g ~= (r + b) / 2); the green / its shadow is not.
    const greenness = g - (r + b) / 2;
    let alpha = 1 - (greenness - 10) / 60;
    alpha = Math.max(0, Math.min(1, alpha)) * srcAlpha;

    // Neutralize the colour so the green-tinted anti-aliased edge does not
    // leave a dark fringe when the pin is composited on another background.
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const shade = Math.round(255 * Math.max(0.86, Math.min(1, luminance / 235)));

    out[i] = shade;
    out[i + 1] = shade;
    out[i + 2] = shade;
    out[i + 3] = Math.round(alpha * 255);
  }

  const pin = await sharp(out, { raw: { width, height, channels: 4 } })
    .trim({ threshold: 1 })
    .png()
    .toBuffer({ resolveWithObject: true });

  return { buffer: pin.data, width: pin.info.width, height: pin.info.height };
}

/** Renders the pin at a given height, both in colour and pure white. */
async function renderPin(pin, height, { white = false } = {}) {
  const width = Math.round((pin.width / pin.height) * height);
  let image = sharp(pin.buffer).resize(width, height, { kernel: 'lanczos3' });
  if (white) {
    image = image.composite([
      { input: Buffer.from([255, 255, 255, 255]), raw: { width: 1, height: 1, channels: 4 }, tile: true, blend: 'in' },
    ]);
  }
  return { buffer: await image.png().toBuffer(), width, height };
}

async function main() {
  const pin = await extractPin();

  // 1. App icon: full-bleed green with the pin centered.
  const iconPin = await renderPin(pin, 620);
  await sharp(backgroundSvg())
    .composite([{ input: iconPin.buffer, left: Math.round((SIZE - iconPin.width) / 2), top: Math.round((SIZE - iconPin.height) / 2) }])
    .removeAlpha()
    .png()
    .toFile(path.join(IMAGES, 'icon.png'));

  // 2. Adaptive icon background.
  await sharp(backgroundSvg()).removeAlpha().png().toFile(path.join(IMAGES, 'android-icon-background.png'));

  // 3. Adaptive icon foreground (pin inside the 66% safe zone).
  const fgPin = await renderPin(pin, 440);
  const fg = await sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: fgPin.buffer, left: Math.round((SIZE - fgPin.width) / 2), top: Math.round((SIZE - fgPin.height) / 2) }])
    .png()
    .toBuffer();
  await sharp(fg).toFile(path.join(IMAGES, 'android-icon-foreground.png'));

  // 4. Monochrome (themed) icon: white pin silhouette, same placement.
  const monoPin = await renderPin(pin, 440, { white: true });
  await sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: monoPin.buffer, left: Math.round((SIZE - monoPin.width) / 2), top: Math.round((SIZE - monoPin.height) / 2) }])
    .png()
    .toFile(path.join(IMAGES, 'android-icon-monochrome.png'));

  // 5. Splash icon: the original logo mark, transparent, 1024x1024.
  await sharp(SRC).resize(SIZE, SIZE, { kernel: 'lanczos3' }).png().toFile(path.join(IMAGES, 'splash-icon.png'));

  console.log('Generated:', [
    'icon.png (1024x1024)',
    'android-icon-background.png (1024x1024)',
    'android-icon-foreground.png (1024x1024)',
    'android-icon-monochrome.png (1024x1024)',
    'splash-icon.png (1024x1024)',
  ].join('\n  '));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

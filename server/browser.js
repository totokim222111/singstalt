import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { pathToFileURL } from 'node:url';
import { extractSlide } from '../viewer/pptx-dom.js';

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {typeof import('../viewer/measure.js').measurement} Api */

export async function startBrowser() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const cdp = await page.context().newCDPSession(page);
    return {
      close: () => browser.close(),
      version: browser.version(),
      /** @param {string} origin */
      async open(origin) {
        await page.goto(origin + '/measure', { waitUntil: 'load' });
        await page.waitForFunction(() => Boolean(/** @type {{measurement?:Api}} */ (window).measurement));
      },
      /** @param {Scene} scene @param {Parameters<Api['measureOps']>[1]} prepared @param {string} base */
      measureOps(scene, prepared, base) {
        return page.evaluate(({ scene, prepared, base }) => (/** @type {{measurement:Api}} */ (/** @type {unknown} */ (window))).measurement.measureOps(scene, prepared, base), { scene, prepared, base });
      },
      /** @param {Parameters<Api['fitText']>[0]} input */
      fitText(input) {
        return page.evaluate(input => (/** @type {{measurement:Api}} */ (/** @type {unknown} */ (window))).measurement.fitText(input), input);
      },
      /** @param {Scene} scene @param {string} base @param {{url:string,opacity:number}|null} [overlay] @param {string} [frame] */
      draw(scene, base, overlay = null, frame) {
        return page.evaluate(({ scene, base, overlay, frame }) => (/** @type {{measurement:Api}} */ (/** @type {unknown} */ (window))).measurement.draw(scene, base, overlay, frame), { scene, base, overlay, frame });
      },
      /** @param {Scene} scene @param {string} frame */
      slide(scene, frame) {
        return page.evaluate(extractSlide, { frame, nodes:scene.nodes, name:scene.nodes[frame].name });
      },
      /** @param {string} file @param {number} width @param {number} height */
      async htmlSlide(file, width, height) {
        const context = await browser.newContext({ viewport:{ width, height }, deviceScaleFactor:1 });
        try {
          const local = await context.newPage();
          await local.addInitScript(() => Object.defineProperty(window, Symbol.for('singstalt.staticDocument'), { value:true }));
          await local.goto(pathToFileURL(file).href, { waitUntil:'load' });
          return await local.evaluate(extractSlide, { width, height });
        } finally { await context.close(); }
      },
      /** @param {string[]} values */
      resolveColors(values) {
        return page.evaluate(values => {
          const context = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));
          return Object.fromEntries(values.flatMap(value => {
            context.fillStyle = 'transparent';
            context.fillStyle = value;
            const hex = context.fillStyle;
            return /^#[0-9a-f]{6}$/i.test(hex) ? [[value, hex]] : [];
          }));
        }, values);
      },
      /** @param {string[]} ids */
      textPaint(ids) {
        return page.evaluate(ids => (/** @type {{measurement:Api}} */ (/** @type {unknown} */ (window))).measurement.textPaint(ids), ids);
      },
      /** @param {string[]} ids @param {'hide'|'probe'|null} mode */
      markInk(ids, mode) {
        return page.evaluate(({ ids, mode }) =>
          (/** @type {{measurement:Api}} */ (/** @type {unknown} */ (window))).measurement.markInk(ids, mode), { ids, mode });
      },
      /** @param {Box} box @param {number} scale */
      async capture(box, scale) {
        const { data } = await cdp.send('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: true, fromSurface: true,
          clip: { x: box.x, y: box.y, width: box.w, height: box.h, scale }
        });
        const png = Buffer.from(data, 'base64');
        const width = Math.max(1, Math.round(box.w * scale));
        const height = Math.max(1, Math.round(box.h * scale));
        const size = await sharp(png).metadata();
        return size.width === width && size.height === height ? png :
          sharp(png).resize(width, height, { fit: 'fill' }).png().toBuffer();
      },
      /** @param {Scene} scene @param {string} frame @param {string} base @param {string} [playUrl] */
      exportMarkup(scene, frame, base, playUrl) {
        return page.evaluate(({ scene, frame, base, playUrl }) =>
          (/** @type {{measurement:Api}} */ (/** @type {unknown} */ (window))).measurement.exportMarkup(scene, frame, base, playUrl),
        { scene, frame, base, playUrl });
      },
      /** @param {string} text @param {Parameters<Api['previewFonts']>[1]} fonts @param {number} size
       * @param {Parameters<Api['previewFonts']>[3]} [options] */
      previewFonts(text, fonts, size, options) {
        return page.evaluate(({ text, fonts, size, options }) =>
          (/** @type {{measurement:Api}} */ (/** @type {unknown} */ (window))).measurement.previewFonts(text, fonts, size, options),
        { text, fonts, size, options });
      },
      /** @param {Parameters<Api['previewIcons']>[0]} icons @param {number} size */
      previewIcons(icons, size) {
        return page.evaluate(({ icons, size }) =>
          (/** @type {{measurement:Api}} */ (/** @type {unknown} */ (window))).measurement.previewIcons(icons, size), { icons, size });
      },
      /** @param {string} markup */
      validateSvg(markup) {
        return page.evaluate(markup => (/** @type {{measurement:Api}} */ (/** @type {unknown} */ (window))).measurement.validateSvg(markup), markup);
      }
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

import { readFile, mkdir } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import sharp from 'sharp';
import { replaceFile } from './store.js';
import { installedFaces, matchingFaces } from './pptx-fonts.js';
import { lineInsets } from '../core/scene.js';

/** @typedef {Awaited<ReturnType<typeof import('../viewer/pptx-dom.js').extractSlide>>} Slide */
/** @typedef {import('../viewer/pptx-dom.js').SlideItem} Item */
/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('./pptx-fonts.js').InstalledFace} InstalledFace */
/** @typedef {{extension:string,data:Buffer,crop?:number[]}} Media */
/** @typedef {{type:string,font?:string,detail?:string}} Warning */

const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships';
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const ns = ' xmlns:p="' + p + '" xmlns:a="' + a + '" xmlns:r="' + r + '"';
const emu = (/** @type {number} */ n) => Math.round(n * 9525);
const points = (/** @type {number} */ n) => Math.round(n * 75);
const percent = (/** @type {number} */ n) => Math.round(Math.min(1, Math.max(0, n)) * 100000);
const signedPercent = (/** @type {number} */ n) => Math.round(n * 100000);
const px = (/** @type {string} */ s) => Number.parseFloat(s) || 0;
const textXml = (/** @type {string} */ value) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  .replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;' }[char] ?? char));

/** @param {string} value */
export function pptxFilename(value) {
  const stem = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[ .]+$/g, '').trim().slice(0, 160) || 'Presentation';
  return (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem) ? '_' : '') + stem + '.pptx';
}

/** @param {string} value */
function color(value) {
  if (value === 'transparent') return { hex:'000000', alpha:0 };
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i);
  if (rgb) return { hex:rgb.slice(1, 4).map(v => Math.round(Number(v)).toString(16).padStart(2, '0')).join('').toUpperCase(), alpha:Number(rgb[4] ?? 1) };
  const hash = value.match(/^#([a-f\d]{3,8})$/i)?.[1];
  if (hash) {
    const full = hash.length <= 4 ? [...hash].map(c => c + c).join('') : hash;
    return { hex:full.slice(0, 6).toUpperCase(), alpha:full.length === 8 ? parseInt(full.slice(6), 16) / 255 : 1 };
  }
  return { hex:'000000', alpha:0 };
}

/** @param {ReturnType<typeof color>} value @param {number} opacity */
function rgbXml(value, opacity) {
  const alpha = percent(value.alpha * opacity);
  return '<a:srgbClr val="' + value.hex + '">' + (alpha < 100000 ? '<a:alpha val="' + alpha + '"/>' : '') + '</a:srgbClr>';
}

/** @param {string} value @param {number} opacity */
function solid(value, opacity) {
  const rgba = color(value);
  return rgba.alpha * opacity > 0 ? '<a:solidFill>' + rgbXml(rgba, opacity) + '</a:solidFill>' : '<a:noFill/>';
}

/** @param {string} expression */
function splitCss(expression) {
  const parts = [];
  let depth = 0, start = 0;
  for (const [index, ch] of Array.from(expression).entries()) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(expression.slice(start, index).trim()); start = index + 1; }
  }
  return [...parts, expression.slice(start).trim()];
}

/** @param {string} gradient @param {Box} box */
function readGradient(gradient, box) {
  const match = gradient.match(/^(linear|radial)-gradient\((.*)\)$/s);
  if (!match) return;
  const args = splitCss(match[2]), linear = match[1] === 'linear';
  let direction = '';
  if (args.length && !/^(?:rgba?\(|#|transparent)/i.test(args[0])) direction = args.shift() ?? '';
  const to = direction.match(/^to (.*)/)?.[1];
  let angle = direction.endsWith('deg') ? px(direction) : 180;
  if (to) {
    const x = to.includes('right') ? box.h : to.includes('left') ? -box.h : 0;
    const y = to.includes('bottom') ? box.w : to.includes('top') ? -box.w : 0;
    angle = Math.atan2(x, -y) * 180 / Math.PI;
  }
  const radians = angle * Math.PI / 180;
  const length = Math.abs(box.w * Math.sin(radians)) + Math.abs(box.h * Math.cos(radians));
  const stops = args.flatMap(arg => {
    const m = arg.match(/^(rgba?\([^)]*\)|#[a-f\d]+|transparent)(?:\s+(.*))?$/i);
    if (!m) return [];
    return (m[2]?.split(/\s+/) ?? ['']).map(at => ({
      rgba: color(m[1]), at: at.endsWith('%') ? px(at) / 100 : at.endsWith('px') && length ? px(at) / length : NaN
    }));
  });
  if (stops.length < 2) return;
  if (Number.isNaN(stops[0].at)) stops[0].at = 0;
  if (Number.isNaN(stops.at(-1)?.at)) stops[stops.length - 1].at = 1;
  let previous = 0;
  for (let i = 1; i < stops.length; i++) {
    if (!Number.isFinite(stops[i].at)) continue;
    stops[i].at = Math.max(stops[i].at, stops[previous].at);
    for (let j = previous + 1; j < i; j++) stops[j].at = stops[previous].at +
      (stops[i].at - stops[previous].at) * (j - previous) / (i - previous);
    previous = i;
  }
  return { linear, angle, direction, stops };
}

/** @param {Item} item */
function shapeFill(item) {
  const gradient = readGradient(item.gradient, item.box);
  if (!gradient) return solid(item.background, item.opacity);
  const { linear, angle, direction } = gradient;
  let { stops } = gradient;
  let path, tile = '<a:tileRect/>';
  if (linear) {
    path = '<a:lin ang="' + Math.round(((angle - 90) % 360 + 360) % 360 * 60000) + '" scaled="0"/>';
  } else {
    const [size, position = '50% 50%'] = direction.split(' at ');
    const [cx, cy = '50%'] = position.split(/\s+/).map(value => ({ center:'50%', left:'0%', right:'100%', top:'0%', bottom:'100%' }[value] ?? value));
    const x = cx.endsWith('%') ? px(cx) / 100 : px(cx) / item.box.w;
    const y = cy.endsWith('%') ? px(cy) / 100 : px(cy) / item.box.h;
    const w = item.box.w, h = item.box.h;
    const fx = Math.max(x,1-x), fy = Math.max(y,1-y);
    const ex = (size.includes('closest') ? Math.min(x,1-x) : fx) * w;
    const ey = (size.includes('closest') ? Math.min(y,1-y) : fy) * h;
    const corner = !size.includes('side');
    const circle = size.startsWith('circle');
    const dimensions = [...size.matchAll(/([\d.]+)(%|px)/g)];
    const rx = dimensions[0] ? Number(dimensions[0][1]) * (dimensions[0][2] === '%' ? w/100 : 1) : ex;
    const ry = dimensions[1] ? Number(dimensions[1][1]) * (dimensions[1][2] === '%' ? h/100 : 1) : ey;
    // Office's path="circle" paints a circle even on a stretched shape. An
    // area-equivalent radius keeps the center and stop proportions of a CSS ellipse.
    const radius = circle ? (dimensions.length ? rx : corner ? Math.hypot(ex,ey) :
      size.includes('closest') ? Math.min(ex,ey) : Math.max(ex,ey)) :
      Math.sqrt(rx*ry) * (!dimensions.length && corner ? Math.SQRT2 : 1);
    const cornerDistance = Math.hypot(fx*w,fy*h);
    const rise = Math.max(1,radius * Math.max(1,stops.at(-1)?.at ?? 1) / cornerDistance);
    const tx = fx * rise, ty = fy * rise;
    stops = stops.map(stop => ({ ...stop, at:stop.at * radius / (cornerDistance*rise) }));
    path = '<a:path path="circle"><a:fillToRect l="' + percent(x) + '" t="' + percent(y) +
      '" r="' + percent(1 - x) + '" b="' + percent(1 - y) + '"/></a:path>';
    // Extend the paint tile equally around the focus so every ray uses the same radius.
    tile = '<a:tileRect l="' + signedPercent(x-tx) + '" t="' + signedPercent(y-ty) +
      '" r="' + signedPercent(1-x-tx) + '" b="' + signedPercent(1-y-ty) + '"/>';
  }
  const list = stops.map(({ at, rgba }, index) => {
    // CSS interpolates a transparent stop using the adjacent opaque stop's hue.
    const neighbor = stops[index - 1]?.rgba.alpha ? stops[index - 1].rgba : stops[index + 1]?.rgba;
    const value = rgba.alpha === 0 && neighbor ? { ...rgba, hex:neighbor.hex } : rgba;
    return '<a:gs pos="' + percent(at) + '">' + rgbXml(value, item.opacity) + '</a:gs>';
  }).join('');
  return '<a:gradFill rotWithShape="1"><a:gsLst>' + list + '</a:gsLst>' + path + tile + '</a:gradFill>';
}

/** @param {Box} box @param {number} angle @param {number} scale @param {Box} offset */
function transform(box, angle, scale, offset) {
  const rotation = Math.round((angle % 360 + 360) % 360 * 60000);
  return '<a:xfrm' + (rotation ? ' rot="' + rotation + '"' : '') + '><a:off x="' + emu(box.x * scale + offset.x) +
    '" y="' + emu(box.y * scale + offset.y) + '"/><a:ext cx="' + Math.max(1, emu(box.w * scale)) +
    '" cy="' + Math.max(1, emu(box.h * scale)) + '"/></a:xfrm>';
}

const point = (/** @type {number} */ x, /** @type {number} */ y) => '<a:pt x="' + emu(x) + '" y="' + emu(y) + '"/>';
const move = (/** @type {number} */ x, /** @type {number} */ y) => '<a:moveTo>' + point(x, y) + '</a:moveTo>';
const line = (/** @type {number} */ x, /** @type {number} */ y) => '<a:lnTo>' + point(x, y) + '</a:lnTo>';
const cubic = (/** @type {number[][]} */ vertices) => '<a:cubicBezTo>' + vertices.map(([x, y]) => point(x, y)).join('') + '</a:cubicBezTo>';
const noLine = '<a:ln><a:noFill/></a:ln>';

/** @param {Box} box @param {string} path @param {boolean} fill */
function custom(box, path, fill) {
  return '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="' +
    Math.max(1, emu(box.w)) + '" h="' + Math.max(1, emu(box.h)) + '"' + (fill ? '' : ' fill="none"') + '>' +
    path + '</a:path></a:pathLst></a:custGeom>';
}

/** @param {Box} box @param {number[][]} radii @param {number} [inset] */
function outline(box, radii, inset = 0) {
  const { w, h } = box;
  const [[tlx,tly],[trx,try_],[brx,bry],[blx,bly]] = radii;
  const ratio = Math.min(1, w / (tlx + trx), w / (blx + brx), h / (tly + bly), h / (try_ + bry));
  const [[x1,y1],[x2,y2],[x3,y3],[x4,y4]] = radii.map(pair => pair.map(r => Math.max(0, r * ratio - inset)));
  const l = inset, t = inset, r = w - inset, b = h - inset, k = 0.5522847498;
  return move(l + x1, t) + line(r - x2, t) + cubic([[r - x2 + k*x2,t],[r,t + y2 - k*y2],[r,t + y2]]) +
    line(r,b-y3) + cubic([[r,b-y3+k*y3],[r-x3+k*x3,b],[r-x3,b]]) +
    line(l+x4,b) + cubic([[l+x4-k*x4,b],[l,b-y4+k*y4],[l,b-y4]]) +
    line(l,t+y1) + cubic([[l,t+y1-k*y1],[l+x1-k*x1,t],[l+x1,t]]) + '<a:close/>';
}

/** @param {Item} item */
function geometry(item) {
  if (item.node?.type === 'ellipse') return '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>';
  if (item.radii.some(([x,y]) => x && y)) {
    return custom(item.box, outline(item.box, item.radii), true);
  }
  return '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
}

/** @param {number} width @param {string} fill @param {number} scale @param {number[]} [dash] */
function stroke(width, fill, scale, dash) {
  return '<a:ln w="' + emu(width * scale) + '" cap="flat">' + fill + (dash && width ?
    '<a:custDash><a:ds d="' + Math.round(dash[0] / width * 100000) + '" sp="' + Math.round(dash[1] / width * 100000) + '"/></a:custDash>' :
    '<a:prstDash val="solid"/>') + '<a:miter/></a:ln>';
}

/** @param {number} id @param {string} name @param {string} [link] */
const nv = (id, name, link) => '<p:cNvPr id="' + id + '" name="' + textXml(name) + '"' +
  (link ? '>' + link + '</p:cNvPr>' : '/>');

/** @param {number} id @param {string} name @param {string} properties @param {string} [text] @param {string} [link] */
function shape(id, name, properties, text, link) {
  return '<p:sp><p:nvSpPr>' + nv(id, name, link) + '<p:cNvSpPr' + (text ? ' txBox="1"' : '') +
    '/><p:nvPr/></p:nvSpPr><p:spPr>' + properties + '</p:spPr>' + (text ?? '') + '</p:sp>';
}

/** @param {Item} item @param {number} scale @param {Box} offset @param {()=>number} next @param {string} [hyperlink] */
function drawing(item, scale, offset, next, hyperlink) {
  const box = item.box, node = item.node;
  const xf = transform(box, item.rotation, scale, offset);
  if (node?.segment) {
    const { dx, dy } = node.segment;
    const w = node.stroke?.width ?? 1;
    const u = lineInsets(dx, dy, w);
    const path = move(u.x + Math.max(0, -dx), u.y + Math.max(0, -dy)) + line(u.x + Math.max(0, dx), u.y + Math.max(0, dy));
    const fill = node.stroke?.color ?? node.fill;
    const paint = item.strokeColor ? solid(item.strokeColor,item.opacity) :
      typeof fill === 'object' ? shapeFill({ ...item, gradient:cssGradient(fill) }) :
        solid(item.borders[0].color, item.opacity);
    return shape(next(), item.name, xf + custom(box, path, false) + '<a:noFill/>' + stroke(w, paint, scale, node.stroke?.dash), undefined, hyperlink);
  }
  const fill = shapeFill(item);
  const clickableFill = hyperlink && fill === '<a:noFill/>' ? '<a:solidFill><a:srgbClr val="FFFFFF"><a:alpha val="0"/></a:srgbClr></a:solidFill>' : fill;
  let xml = shape(next(), item.name, xf + geometry(item) + clickableFill + noLine, undefined, hyperlink);
  const uniform = node?.stroke && !node.stroke.sides;
  if (uniform && node.stroke) {
    const { width:w, dash } = node.stroke;
    if (!w) return xml;
    const fill = solid(item.strokeColor ?? item.borders[0].color,item.opacity);
    if (node.type === 'ellipse') {
      const inner = { x:box.x+w/2,y:box.y+w/2,w:box.w-w,h:box.h-w };
      xml += shape(next(), item.name + ' 테두리', transform(inner,item.rotation,scale,offset) + geometry(item) + '<a:noFill/>' + stroke(w,fill,scale,dash));
    } else {
      xml += shape(next(), item.name + ' 테두리', xf + custom(box, outline(box, item.radii, w/2), false) + '<a:noFill/>' + stroke(w,fill,scale,dash));
    }
    return xml;
  }
  const first = item.borders[0];
  if (!node && first.width && color(first.color).alpha && item.borders.every(edge =>
    edge.width === first.width && edge.color === first.color && edge.style === first.style)) {
    const w = first.width;
    const dash = first.style === 'dashed' ? [w*3,w*2] : first.style === 'dotted' ? [w,w] : undefined;
    return xml + shape(next(),item.name + ' 테두리',xf + custom(box,outline(box,item.radii,w/2),false) +
      '<a:noFill/>' + stroke(w,solid(first.color,item.opacity),scale,dash));
  }
  for (const [index, edge] of item.borders.entries()) {
    const dash = node?.stroke?.dash ?? (edge.style === 'dashed' ? [edge.width*3, edge.width*2] : edge.style === 'dotted' ? [edge.width, edge.width] : undefined);
    if (!edge.width || !color(edge.color).alpha) continue;
    const inset = edge.width / 2;
    const path = [
      move(0,inset)+line(box.w,inset), move(box.w-inset,0)+line(box.w-inset,box.h),
      move(0,box.h-inset)+line(box.w,box.h-inset), move(inset,0)+line(inset,box.h)
    ][index];
    xml += shape(next(), item.name + ' ' + ['위','오른쪽','아래','왼쪽'][index] + ' 테두리',
      xf + custom(box,path,false) + '<a:noFill/>' + stroke(edge.width,solid(edge.color,item.opacity),scale,dash));
  }
  return xml;
}

/** @param {Exclude<import('../core/scene.js').Fill,string>} fill */
function cssGradient(fill) {
  const direction = fill.type === 'linear' ? fill.angle + 'deg' :
    'ellipse ' + fill.r * 100 + '% ' + fill.r * 100 + '% at ' + fill.cx * 100 + '% ' + fill.cy * 100 + '%';
  return fill.type + '-gradient(' + [direction, ...fill.stops.map(stop => stop.color + ' ' + stop.at * 100 + '%')].join(', ') + ')';
}

/** @param {Item} item @param {number} scale @param {Box} offset @param {number} id @param {InstalledFace[]} faces @param {string} [link] */
function textbox(item, scale, offset, id, faces, link) {
  const text = /** @type {NonNullable<Item['text']>} */ (item.text);
  const font = text.font, bold = text.weight >= 600;
  const variants = matchingFaces(faces, font);
  const face = variants.find(v => v.weight === (bold ? 700 : 400) && v.italic === text.italic) ?? variants[0];
  const first = text.lines[0];
  // PowerPoint distributes explicit line leading around its natural line box.
  const leading = text.step - (face?.height ?? 1.18) * text.size;
  const dy = first.baseline - (face?.baseline ?? 0.93) * text.size - leading / 2;
  const radians = item.rotation * Math.PI / 180;
  const align = text.align === 'right' ? 'r' : text.align === 'center' ? 'ctr' : 'l';
  // Office can omit OpenType pair positioning. Center the advance discrepancy
  // along the ink axis without changing the authored alignment or character spacing.
  const dx = text.kerningDelta * (align === 'l' ? -0.5 : align === 'r' ? 0.5 : 0);
  const box = { ...item.box, x:item.box.x + Math.cos(radians)*dx - Math.sin(radians)*dy,
    y:item.box.y + Math.sin(radians)*dx + Math.cos(radians)*dy };
  const size = Math.max(100, Math.min(400000, points(text.size * scale)));
  const attrs = ' sz="' + size + '" b="' + Number(bold) + '" i="' + Number(text.italic) + '" spc="' +
    Math.max(-400000, Math.min(400000, points(text.spacing * scale))) + '" kern="100"' +
    (text.decoration.includes('underline') ? ' u="sng"' : '') + (text.decoration.includes('line-through') ? ' strike="sngStrike"' : '');
  const family = ' typeface="' + textXml(font) + '"/>';
  const run = attrs + '>' + solid(text.color,item.opacity) + '<a:latin' + family + '<a:ea' + family + '<a:cs' + family;
  const lineHeight = Math.max(0, Math.min(20116800, points(text.step * scale)));
  const paragraph = '<a:pPr marL="0" marR="0" indent="0" algn="' + align + '"><a:lnSpc><a:spcPts val="' +
    lineHeight + '"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft><a:defRPr' + run + '</a:defRPr></a:pPr>';
  const content = text.lines.map(({ text }) => text ?
    '<a:r><a:rPr' + run + '</a:rPr><a:t xml:space="preserve">' + textXml(text) + '</a:t></a:r>' : '')
    .join('<a:br><a:rPr' + run + '</a:rPr></a:br>');
  const body = '<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr>' +
    '<a:lstStyle/><a:p>' + paragraph + content + '<a:endParaRPr' + run + '</a:endParaRPr></a:p></p:txBody>';
  return shape(id, item.name, transform(box,item.rotation,scale,offset) + geometry(item) + '<a:noFill/>' + noLine,body,link);
}

/** @param {Item} item @param {(url:string)=>Promise<Buffer>} fetchImage */
async function mediaFor(item, fetchImage) {
  const image = /** @type {NonNullable<Item['picture']>} */ (item.picture);
  const source = await fetchImage(image.src);
  const { w, h } = item.box;
  const supported = await sharp(source).metadata();
  const extension = supported.format === 'jpeg' ? 'jpg' : 'png';
  let data = supported.format === 'png' || supported.format === 'jpeg' ? source : await sharp(source).png().toBuffer();
  /** @type {number[]|undefined} */
  let crop;
  const ratio = image.fit === 'cover' ? Math.max(w / image.width, h / image.height) :
    image.fit === 'contain' ? Math.min(w / image.width, h / image.height) :
      image.fit === 'scale-down' ? Math.min(1, w / image.width, h / image.height) : 1;
  const sw = image.width * ratio, sh = image.height * ratio;
  /** @param {string} value @param {number} space */
  const position = (value, space) => value.endsWith('%') ? space * px(value) / 100 : px(value);
  const left = position(image.position[0] ?? '50%', w - sw), top = position(image.position[1] ?? '50%', h - sh);
  if (image.fit !== 'fill' && left <= 0 && top <= 0 && left + sw >= w && top + sh >= h) {
    crop = [-left/sw, -top/sh, (left+sw-w)/sw, (top+sh-h)/sh];
  } else if (image.fit !== 'fill' && (Math.abs(sw-w) > 0.001 || Math.abs(sh-h) > 0.001)) {
    const density = Math.max(1, Math.min(4, 4096 / Math.max(w,h,sw,sh)));
    const width = Math.max(1,Math.round(w*density)), height = Math.max(1,Math.round(h*density));
    const pictureWidth = Math.max(1,Math.round(sw*density)), pictureHeight = Math.max(1,Math.round(sh*density));
    const x = Math.round(left*density), y = Math.round(top*density);
    const startX = Math.max(0,-x), startY = Math.max(0,-y);
    const visibleW = Math.min(pictureWidth-startX,width-Math.max(0,x)), visibleH = Math.min(pictureHeight-startY,height-Math.max(0,y));
    const canvas = sharp({ create:{ width,height,channels:4,background:'#00000000' } });
    if (visibleW > 0 && visibleH > 0) {
      const resized = await sharp(source).resize(pictureWidth,pictureHeight,{ fit:'fill' }).png().toBuffer();
      const clipped = await sharp(resized).extract({ left:startX,top:startY,width:visibleW,height:visibleH }).png().toBuffer();
      canvas.composite([{input:clipped,left:Math.max(0,x),top:Math.max(0,y)}]);
    }
    data = await canvas.png().toBuffer();
    return { extension:'png', data };
  }
  return { extension, data, crop };
}

/** @param {Item} item @param {number} scale @param {Box} offset @param {number} id @param {string} rel @param {Media} media @param {string} [link] */
function picture(item, scale, offset, id, rel, media, link) {
  const crop = media.crop ? '<a:srcRect' + media.crop.map((n,i) => ' ' + 'ltrb'[i] + '="' + percent(n) + '"').join('') + '/>' : '';
  const alpha = item.opacity < 1 ? '<a:alphaModFix amt="' + percent(item.opacity) + '"/>' : '';
  return '<p:pic><p:nvPicPr>' + nv(id,item.name,link) + '<p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="' + rel + '">' +
    alpha + '</a:blip>' + crop + '<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>' +
    transform(item.box,item.rotation,scale,offset) + geometry(item) + noLine + '</p:spPr></p:pic>';
}

const group = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
const mapping = ' bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';
const override = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';
const slideMaster = '<p:sldMaster' + ns + '><p:cSld><p:spTree>' + group + '</p:spTree></p:cSld><p:clrMap' + mapping +
  '/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>';
const slideLayout = '<p:sldLayout' + ns + ' type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>' +
  group + '</p:spTree></p:cSld>' + override + '</p:sldLayout>';
const colors = { dk1:'000000',lt1:'FFFFFF',dk2:'222222',lt2:'EEEEEE',accent1:'4472C4',accent2:'ED7D31',accent3:'A5A5A5',
  accent4:'FFC000',accent5:'5B9BD5',accent6:'70AD47',hlink:'0563C1',folHlink:'954F72' };
const themeFont = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
const themeFill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const theme = '<a:theme xmlns:a="' + a + '" name="Singstalt"><a:themeElements><a:clrScheme name="Singstalt">' +
  Object.entries(colors).map(([name,hex]) => '<a:' + name + '><a:srgbClr val="' + hex + '"/></a:' + name + '>').join('') +
  '</a:clrScheme><a:fontScheme name="Singstalt"><a:majorFont>' + themeFont + '</a:majorFont><a:minorFont>' + themeFont +
  '</a:minorFont></a:fontScheme><a:fmtScheme name="Singstalt"><a:fillStyleLst>' + themeFill.repeat(3) +
  '</a:fillStyleLst><a:lnStyleLst>' + [9525,19050,28575].map(w => '<a:ln w="' + w + '">' + themeFill + '</a:ln>').join('') +
  '</a:lnStyleLst><a:effectStyleLst>' + '<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3) +
  '</a:effectStyleLst><a:bgFillStyleLst>' + themeFill.repeat(3) + '</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>';

/** @param {Array<[string,string,string]>} links */
function relations(links) {
  return '<Relationships xmlns="' + relNamespace + '">' + links.map(([id,type,target]) =>
    '<Relationship Id="' + id + '" Type="' + r + '/' + type + '" Target="' + textXml(target) + '"' +
    (type === 'hyperlink' ? ' TargetMode="External"' : '') + '/>').join('') + '</Relationships>';
}

/** @param {string} url @param {string} [origin] */
async function readPicture(url, origin) {
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    return url.slice(0, comma).endsWith(';base64') ? Buffer.from(url.slice(comma+1),'base64') :
      Buffer.from(decodeURIComponent(url.slice(comma+1)));
  }
  const source = new URL(url);
  if (source.protocol === 'file:') return readFile(fileURLToPath(source));
  if (!['https:','http:'].includes(source.protocol) || origin && source.origin !== origin) throw new Error('지원하지 않는 그림 주소입니다.');
  const response = await fetch(source, { signal:AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error('그림을 읽을 수 없습니다.');
  return Buffer.from(await response.arrayBuffer());
}

/** @param {Slide[]} slides @param {string} file @param {'natural'|'scale'} fit @param {string} [origin] */
export async function writePptx(slides, file, fit, origin) {
  if (!slides.length || slides.some(slide => slide.width <= 0 || slide.height <= 0)) throw new Error('내보낼 화면의 크기가 필요합니다.');
  const w = Math.max(...slides.map(slide => slide.width)), h = Math.max(...slides.map(slide => slide.height));
  /** @type {Record<string,Uint8Array>} */
  const parts = {};
  /** @param {string} key @param {string} value */
  const xml = (key,value) => { parts[key] = strToU8(declaration + value); };
  const faces = await installedFaces();
  const fonts = [...new Set(slides.flatMap(slide => slide.items.flatMap(item => item.text ? [item.text.font] : [])))];
  /** @type {Warning[]} */
  const warnings = fonts.filter(font => !matchingFaces(faces,font).length).map(font => ({ type:'font_not_installed',font }));
  /** @type {Map<string,Promise<Buffer>>} */
  const fetched = new Map();
  let mediaIndex = 0;
  /** @type {Array<[string,string,string]>} */
  const slideLinks = [];
  const frameSlides = new Map(slides.flatMap((slide, index) => slide.frame ? [[slide.frame, index + 1]] : []));
  for (const [i,slide] of slides.entries()) {
    const n = i + 1, scale = fit === 'scale' ? Math.min(w / slide.width,h / slide.height) : 1;
    const offset = { x:(w-slide.width*scale)/2,y:(h-slide.height*scale)/2,w,h };
    /** @type {Array<[string,string,string]>} */
    const links = [['rId1','slideLayout','../slideLayouts/slideLayout1.xml']];
    let shapeId = 1;
    const next = () => ++shapeId;
    const elements = [];
    for (const item of slide.items) {
      const link = item.node?.link;
      const targetSlide = link?.frame && frameSlides.get(link.frame);
      const target = link?.url ?? (targetSlide ? 'slide' + targetSlide + '.xml' : undefined);
      let click;
      if (target) {
        const type = targetSlide ? 'slide' : 'hyperlink';
        const existing = links.find(([, kind, path]) => kind === type && path === target);
        const rel = existing?.[0] ?? 'rId' + (links.length + 1);
        if (!existing) links.push([rel, type, target]);
        click = '<a:hlinkClick r:id="' + rel + '"' + (targetSlide ? ' action="ppaction://hlinksldjump"' : '') + '/>';
      } else if (link?.frame) warnings.push({ type:'link_target_not_exported',detail:link.frame });
      if (item.type === 'text') elements.push(textbox(item,scale,offset,next(),faces,click));
      else if (item.type === 'shape') elements.push(drawing(item,scale,offset,next,click));
      else {
        try {
          const media = await mediaFor(item, url => {
            if (!fetched.has(url)) fetched.set(url,readPicture(url,origin));
            return /** @type {Promise<Buffer>} */ (fetched.get(url));
          });
          const rel = 'rId' + (links.length+1), path = 'media/image' + ++mediaIndex + '.' + media.extension;
          parts['ppt/' + path] = media.data;
          links.push([rel,'image','../' + path]);
          elements.push(picture(item,scale,offset,next(),rel,media,click));
        } catch { warnings.push({ type:'picture_unavailable',detail:item.name }); }
      }
    }
    warnings.push(...slide.warnings.map(detail => ({ type:'picture_unavailable',detail })));
    const bg = color(slide.background);
    // The browser page underneath a translucent frame is white.
    const opaque = '#' + (bg.hex.match(/../g) ?? []).map(channel =>
      Math.round(parseInt(channel,16)*bg.alpha + 255*(1-bg.alpha)).toString(16).padStart(2,'0')).join('');
    xml('ppt/slides/slide' + n + '.xml', '<p:sld' + ns + '><p:cSld name="' + textXml(slide.name) + '"><p:bg><p:bgPr>' +
      solid(opaque,1) + '<a:effectLst/></p:bgPr></p:bg><p:spTree>' + group + elements.join('') + '</p:spTree></p:cSld>' + override + '</p:sld>');
    xml('ppt/slides/_rels/slide' + n + '.xml.rels',relations(links));
    slideLinks.push(['rId' + (n+1),'slide','slides/slide' + n + '.xml']);
  }
  xml('ppt/presentation.xml','<p:presentation' + ns + '><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>' +
    slideLinks.map(([id],i) => '<p:sldId id="' + (256+i) + '" r:id="' + id + '"/>').join('') +
    '</p:sldIdLst><p:sldSz cx="' + emu(w) + '" cy="' + emu(h) + '"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle/></p:presentation>');
  xml('_rels/.rels',relations([['rId1','officeDocument','ppt/presentation.xml']]));
  xml('ppt/_rels/presentation.xml.rels',relations([['rId1','slideMaster','slideMasters/slideMaster1.xml'],...slideLinks]));
  xml('ppt/slideMasters/slideMaster1.xml',slideMaster);
  xml('ppt/slideMasters/_rels/slideMaster1.xml.rels',relations([['rId1','slideLayout','../slideLayouts/slideLayout1.xml'],['rId2','theme','../theme/theme1.xml']]));
  xml('ppt/slideLayouts/slideLayout1.xml',slideLayout);
  xml('ppt/slideLayouts/_rels/slideLayout1.xml.rels',relations([['rId1','slideMaster','../slideMasters/slideMaster1.xml']]));
  xml('ppt/theme/theme1.xml',theme);
  xml('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>' +
    [['ppt/presentation.xml','presentation.main'],['ppt/slideMasters/slideMaster1.xml','slideMaster'],['ppt/slideLayouts/slideLayout1.xml','slideLayout'],
      ...slideLinks.map(([, ,path]) => ['ppt/' + path,'slide'])].map(([path,type]) => '<Override PartName="/' + path +
      '" ContentType="application/vnd.openxmlformats-officedocument.presentationml.' + type + '+xml"/>').join('') +
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>');
  const path = resolve(file);
  await mkdir(dirname(path),{ recursive:true });
  await replaceFile(dirname(path),basename(path),Buffer.from(zipSync(parts,{level:3})));
  return { path, slides:slides.length, fonts, warnings };
}

/** @param {string[]} files @param {string} [out] */
export function htmlPptxPath(files, out) {
  const path = resolve(out ?? join(dirname(files[0]),basename(files[0],extname(files[0])) + '.pptx'));
  if (extname(path).toLowerCase() !== '.pptx') throw new Error('내보내기 경로의 확장자는 .pptx여야 합니다.');
  return path;
}

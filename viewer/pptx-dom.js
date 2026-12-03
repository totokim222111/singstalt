/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
/** @typedef {{text:string,baseline:number,x:number,w:number}} TextLine */
/** @typedef {{font:string,size:number,weight:number,spacing:number,step:number,kerningDelta:number,color:string,align:string,
 *   decoration:string,italic:boolean,lines:TextLine[]}} SlideText */
/** @typedef {{src:string,width:number,height:number,fit:string,position:string[]}} SlidePicture */
/** @typedef {{width:number,color:string,style:string}} Border */
/** @typedef {{name:string,x:string,y:string,w:number,h:number,background:string,gradient:string,opacity:number,borders:Border[]}} Pseudo */
/** @typedef {{element:Element,style:Record<string,string>,node?:SceneNode,borders:Border[],pseudos:Pseudo[],
 *   children:DomEntry[],picture:Element|null}} DomEntry */
/** @typedef {{id?:string,name:string,box:Box,rotation:number,opacity:number,radii:number[][],
 *   background:string,gradient:string,borders:Border[],strokeColor?:string,
 *   node?:SceneNode,text?:SlideText,picture?:SlidePicture,type:'shape'|'text'|'picture'}} SlideItem */

// This function is evaluated as-is in the measurement page and in standalone HTML pages.
/** @param {{frame?:string,name?:string,nodes?:Record<string,SceneNode>,width?:number,height?:number}} input */
export async function extractSlide(input) {
  await document.fonts.ready;
  const root = input.frame ? document.querySelector('[data-node-id="' + CSS.escape(input.frame) + '"]') : document.body;
  if (!(root instanceof HTMLElement)) throw new Error('측정할 HTML 화면이 없습니다.');
  await Promise.allSettled([...root.querySelectorAll('img')].map(img => img.decode()));
  const properties = /** @type {const} */ ([
    'visibility', 'display', 'opacity', 'position', 'zIndex', 'order', 'transform', 'rotate', 'scale', 'translate', 'transformOrigin',
    'backgroundColor', 'backgroundImage', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius',
    'borderBottomLeftRadius', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontKerning', 'letterSpacing',
    'lineHeight', 'color', 'textAlign', 'direction', 'textTransform', 'textDecorationLine', 'whiteSpace', 'objectFit', 'objectPosition',
    'borderLeftWidth', 'borderRightWidth', 'borderTopWidth', 'borderBottomWidth', 'paddingLeft', 'paddingRight'
  ]);
  const sides = ['top', 'right', 'bottom', 'left'];
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const ink = document.createElement('canvas').getContext('2d');
  const px = (/** @type {string} */ value) => Number.parseFloat(value) || 0;
  const photoTags = new Set(['img', 'svg', 'canvas']);
  const skipTags = new Set(['script', 'style', 'template', 'noscript', 'link', 'br']);
  /** @type {Map<string,{ascent:number,firstBaseline:number,step:number}>} */
  const baselines = new Map();
  /** @type {Array<{element:HTMLElement,css:Map<string,string>}>} */
  const reset = [];
  /** @type {string[]} */
  const warnings = [];
  const htmlBackground = getComputedStyle(document.documentElement).backgroundColor;
  const transparent = 'rgba(0, 0, 0, 0)';

  /** @param {CSSStyleDeclaration} css */
  function readBorders(css) {
    return sides.map(side => ({
      width: px(css.getPropertyValue('border-' + side + '-width')),
      color: css.getPropertyValue('border-' + side + '-color'),
      style: css.getPropertyValue('border-' + side + '-style')
    }));
  }

  /** @param {Element} element @returns {DomEntry} */
  function inspect(element) {
    const css = getComputedStyle(element);
    const style = Object.fromEntries(properties.map(prop => [prop, css[prop]]));
    const node = input.nodes?.[/** @type {HTMLElement} */ (element).dataset?.nodeId ?? ''];
    const borders = readBorders(css);
    const pseudos = input.frame ? [] : ['::before', '::after'].flatMap(pseudo => {
      const s = getComputedStyle(element, pseudo);
      if (s.content !== '""' || s.position !== 'absolute' || s.display === 'none') return [];
      return [{ name: pseudo, x: s.left, y: s.top, w: px(s.width), h: px(s.height),
        background: s.backgroundColor, gradient: s.backgroundImage, opacity: Number(s.opacity), borders: readBorders(s) }];
    });
    const graphic = node?.type === 'icon' || node?.type === 'svg' ? element.querySelector('svg') : element;
    const picture = graphic && photoTags.has(graphic.localName) ? graphic : null;
    const atomic = picture || node?.segment;
    const children = style.display === 'none' || atomic ? [] : [...element.children]
      .filter(child => !skipTags.has(child.localName)).map(inspect);
    if (element instanceof HTMLElement) {
      const transforms = ['transform', 'rotate', 'scale', 'translate'].filter(key => style[key] !== 'none');
      if (transforms.length) reset.push({ element, css: new Map(transforms.map(key => [
        key, element.style.getPropertyValue(key) + '\n' + element.style.getPropertyPriority(key)
      ])) });
    }
    return { element, style, node, borders, pseudos, children, picture };
  }
  const tree = inspect(root);

  /** @param {SVGSVGElement} svg @param {number} width @param {number} height */
  async function rasterSvg(svg, width, height) {
    const copy = /** @type {SVGSVGElement} */ (svg.cloneNode(true));
    const originals = [svg, ...svg.querySelectorAll('*')];
    const clones = [copy, ...copy.querySelectorAll('*')];
    const svgProperties = ['color','fill','fill-opacity','fill-rule','stroke','stroke-opacity','stroke-width','stroke-linecap',
      'stroke-linejoin','stroke-dasharray','stroke-dashoffset','stroke-miterlimit','paint-order','opacity','display','visibility',
      'clip-path','clip-rule','mask','filter','stop-color','stop-opacity','font-family','font-size','font-weight','text-anchor','vector-effect'];
    for (const [index, original] of originals.entries()) {
      const target = /** @type {SVGElement} */ (clones[index]);
      const css = getComputedStyle(original);
      for (const property of svgProperties) {
        const value = css.getPropertyValue(property).replaceAll(/url\(["']?[^()"']+?(#[^()"']+)["']?\)/g, 'url($1)');
        if (value) target.style.setProperty(property, value);
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * 4)); canvas.height = Math.max(1, Math.round(height * 4));
    if (canvas.width * canvas.height > 80_000_000) throw new Error('SVG 픽셀 영역이 너무 큽니다.');
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.setAttribute('width', String(width)); copy.setAttribute('height', String(height));
    // The outer object carries its CSS transform and opacity in the slide.
    for (const key of ['width','height','transform','rotate','scale','translate','opacity','position','border-radius']) copy.style.removeProperty(key);
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type:'image/svg+xml' }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
      return { src: canvas.toDataURL(), width: canvas.width, height: canvas.height, fit: 'fill', position: ['50%', '50%'] };
    } finally { URL.revokeObjectURL(url); }
  }

  /** @param {Element} element @param {Record<string,string>} style @param {boolean} sceneText */
  function readText(element, style, sceneText) {
    const parts = [...element.childNodes].filter(child => child instanceof Text);
    if (!sceneText && !parts.some(child => child.textContent?.trim())) return;
    const fontSpec = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');
    const key = fontSpec + '/' + style.lineHeight;
    let metric = baselines.get(key);
    if (!metric) {
      const probe = document.createElement('div');
      probe.style.cssText = 'all:initial;position:fixed;visibility:hidden;white-space:pre;left:0;top:0';
      Object.assign(probe.style, { font: fontSpec, lineHeight: style.lineHeight });
      probe.append('M');
      const marker = document.createElement('span');
      marker.style.cssText = 'all:initial;display:inline-block;width:0;height:0';
      probe.append(marker, '\nM');
      const next = marker.cloneNode();
      probe.append(next);
      document.body.append(probe);
      const range = document.createRange();
      range.selectNodeContents(/** @type {Text} */ (probe.firstChild));
      const y = marker.getBoundingClientRect().top;
      metric = { ascent: y - range.getBoundingClientRect().top,
        firstBaseline:y - probe.getBoundingClientRect().top,
        step: /** @type {HTMLElement} */ (next).getBoundingClientRect().top - y };
      probe.remove();
      baselines.set(key, metric);
    }
    const { ascent, step } = metric;
    const range = document.createRange();
    /** @type {TextLine[]} */
    const lines = [];
    const pre = /^(pre|break-spaces)/.test(style.whiteSpace);
    for (const part of parts) {
      const text = /** @type {Text} */ (part);
      for (const { index, segment } of segmenter.segment(text.data)) {
        range.setStart(text, index);
        range.setEnd(text, index + segment.length);
        const rect = range.getBoundingClientRect();
        const whitespace = /^[\t\r\n ]+$/.test(segment);
        if (!rect.height || (!rect.width && whitespace && !pre) || (pre && /[\r\n]/.test(segment))) continue;
        const baseline = rect.top + ascent;
        const last = lines.at(-1);
        const shown = whitespace && !pre ? ' ' : segment;
        if (last && Math.abs(last.baseline - baseline) < 0.5) {
          last.text += shown;
          const left = Math.min(last.x, rect.left);
          last.w = Math.max(last.x + last.w, rect.right) - left;
          last.x = left;
        } else lines.push({ text: shown, baseline, x: rect.left, w: rect.width });
      }
    }
    if (!lines.length && !sceneText) return;
    // A measured vertical gap preserves blank lines, including those made by consecutive <br> tags.
    /** @type {TextLine[]} */
    const measured = [];
    if (sceneText) {
      const bounds = element.getBoundingClientRect();
      const first = bounds.top + metric.firstBaseline;
      if (step > 0 && lines.length) for (let y=first; y+step/2<lines[0].baseline; y+=step) {
        measured.push({ text:'',baseline:y,x:lines[0].x,w:0 });
      }
      if (!lines.length) measured.push({ text:'',baseline:first,x:bounds.left,w:0 });
    }
    for (const line of lines) {
      const last = measured.at(-1);
      if (last && step > 0) for (let y = last.baseline + step; y + step / 2 < line.baseline; y += step) {
        measured.push({ text: '', baseline: y, x: line.x, w: 0 });
      }
      measured.push(line);
    }
    if (style.textTransform !== 'none') for (const line of measured) {
      if (style.textTransform === 'uppercase') line.text = line.text.toLocaleUpperCase();
      if (style.textTransform === 'lowercase') line.text = line.text.toLocaleLowerCase();
      if (style.textTransform === 'capitalize') line.text = line.text.replace(/(^|\s)\p{L}/gu, s => s.toLocaleUpperCase());
    }
    let kerningDelta = 0;
    if (ink && style.fontKerning !== 'none' && Math.abs(px(style.letterSpacing)) < 0.001) {
      const longest = measured.reduce((a,b) => a.w >= b.w ? a : b).text;
      ink.font = fontSpec;
      ink.fontKerning = style.fontKerning === 'normal' ? 'normal' : 'auto';
      const kerned = ink.measureText(longest).width;
      ink.fontKerning = 'none';
      kerningDelta = ink.measureText(longest).width - kerned;
    }
    return {
      font: style.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, ''), size: px(style.fontSize),
      weight: px(style.fontWeight), spacing: px(style.letterSpacing), color: style.color, step, kerningDelta,
      align: style.textAlign === 'center' ? 'center' :
        (style.textAlign === 'right' || (style.textAlign === 'end' && style.direction === 'ltr') ||
          (style.textAlign === 'start' && style.direction === 'rtl')) ? 'right' : 'left',
      italic: style.fontStyle !== 'normal', decoration: style.textDecorationLine, lines: measured
    };
  }

  for (const { element, css } of reset) for (const key of css.keys()) element.style.setProperty(key, 'none', 'important');
  try {
    const main = root.getBoundingClientRect();
    const origin = input.frame ? { x: main.left, y: main.top } : { x: 0, y: 0 };
    const width = input.width ?? main.width, height = input.height ?? main.height;
    /** @type {Array<{item:SlideItem,order:number[]}>} */
    const painted = [];
    let sequence = 0;
    /** @param {SlideItem} item @param {number[]} order */
    function add(item, order) { painted.push({ item, order: [...order, 0, sequence++] }); }
    /** @param {ReturnType<typeof inspect>} entry @param {DOMMatrix} parentMatrix @param {number} alpha
     * @param {number[]} paintOrder @param {string} parentDisplay @param {number} parentDepth */
    async function visit(entry, parentMatrix, alpha, paintOrder, parentDisplay, parentDepth) {
      const { element, style, node, borders, picture, pseudos } = entry;
      if (style.display === 'none' || Number(style.opacity) === 0) return;
      const rect = element.getBoundingClientRect();
      const raw = { x: rect.left - origin.x, y: rect.top - origin.y, w: rect.width, h: rect.height };
      const visible = style.visibility === 'visible';
      const opacity = alpha * Number(style.opacity);
      const [ox, oy] = style.transformOrigin.split(' ').map(px);
      let matrix = parentMatrix;
      const transformed = ['transform', 'rotate', 'scale', 'translate'].some(key => style[key] !== 'none');
      if (transformed) {
        const translation = style.translate.split(' ').map((value, i) => value.endsWith('%') ? px(value) / 100 * (i ? raw.h : raw.w) : px(value));
        const scaling = style.scale === 'none' ? [1] : style.scale.split(' ').map(Number);
        matrix = matrix.translate(raw.x + ox, raw.y + oy).translate(translation[0], translation[1] ?? 0)
          .rotate(px(style.rotate)).scale(scaling[0], scaling[1] ?? scaling[0])
          .multiply(style.transform === 'none' ? new DOMMatrix() : new DOMMatrix(style.transform)).translate(-raw.x - ox, -raw.y - oy);
      }
      const sx = Math.hypot(matrix.a, matrix.b), sy = Math.hypot(matrix.c, matrix.d);
      const rotation = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
      if (!sx || !sy) return;
      /** @param {Box} b */
      function project(b) {
        const center = matrix.transformPoint({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
        return { x: center.x - b.w * sx / 2, y: center.y - b.h * sy / 2, w: b.w * sx, h: b.h * sy };
      }
      const radii = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius]
        .map(value => {
          const [x, y = x] = value.split(' ');
          return [(x.endsWith('%') ? px(x) * raw.w / 100 : px(x)) * sx, (y.endsWith('%') ? px(y) * raw.h / 100 : px(y)) * sy];
        });
      const border = borders.map((edge, i) => ({ ...edge, width: edge.width * (i % 2 ? sx : sy) }));
      let strokeColor;
      if (typeof node?.stroke?.color === 'string') {
        const authored = node.stroke.color;
        strokeColor = authored.startsWith('$') ? getComputedStyle(element).getPropertyValue('--' + authored.slice(1)).trim() : authored;
      }
      if (node?.segment && !strokeColor) {
        const SVGLine = element.querySelector('line');
        const resolved = SVGLine && getComputedStyle(SVGLine).stroke;
        if (resolved && !resolved.startsWith('url(')) strokeColor = resolved;
      }
      if (node?.stroke?.dash && node.stroke.sides && strokeColor) {
        for (const [i, side] of sides.entries()) if (node.stroke.sides.includes(/** @type {'top'|'right'|'bottom'|'left'} */ (side))) {
          border[i] = { width:node.stroke.width * (i % 2 ? sx : sy), color:strokeColor, style:'dashed' };
        }
      }
      const base = { id:node?.id, name:node?.name ?? (element.id || element.getAttribute('aria-label') || element.localName),
        node, box:project(raw), rotation, opacity, radii, background:style.backgroundColor, gradient:style.backgroundImage, borders:border,strokeColor };

      const index = sequence++;
      const positioned = style.position !== 'static' || /flex|grid/.test(parentDisplay);
      const z = positioned && style.zIndex !== 'auto' ? Number(style.zIndex) : 0;
      const depth = transformed || style.position !== 'static' || opacity < alpha ? 1 : parentDepth;
      const context = transformed || opacity < alpha || positioned && style.zIndex !== 'auto';
      const order = context ? [...paintOrder, z < 0 ? -1 : z > 0 ? 2 : 1, z, index] : paintOrder;
      const localOrder = [...order, context ? 0 : depth, 0, index];
      const backgroundOrder = context || element === root ? [...order, -2, 0, index] : localOrder;
      const corners = [{ x:raw.x,y:raw.y },{ x:raw.x+raw.w,y:raw.y },
        { x:raw.x,y:raw.y+raw.h },{ x:raw.x+raw.w,y:raw.y+raw.h }].map(corner => matrix.transformPoint(corner));
      const onSlide = corners.some(c => c.x >= 0) && corners.some(c => c.x < width) &&
        corners.some(c => c.y >= 0) && corners.some(c => c.y < height);
      if (visible && onSlide && (raw.w > 0 && raw.h > 0 || node?.type === 'text')) {
        if (node ? ['frame','rect','ellipse','line'].includes(node.type) :
            style.backgroundColor !== transparent || style.backgroundImage !== 'none' || border.some(b => b.width)) {
          // The slide background already carries the root's solid fill, including the fit margins.
          add({ ...base, background:element === root ? transparent : base.background, type:'shape' }, backgroundOrder);
        }
        /** @param {typeof pseudos[number]} pseudo */
        function addPseudo(pseudo) {
          if (!pseudo.w || !pseudo.h || pseudo.background === transparent && pseudo.gradient === 'none' && !pseudo.borders.some(b => b.width)) return;
          add({ ...base, name: base.name + pseudo.name, box: project({ x:raw.x + px(pseudo.x), y:raw.y + px(pseudo.y), w:pseudo.w, h:pseudo.h }),
            background:pseudo.background, gradient:pseudo.gradient, borders:pseudo.borders, opacity:opacity * pseudo.opacity, type:'shape' }, localOrder);
        }
        for (const pseudo of pseudos.filter(p => p.name === '::before')) addPseudo(pseudo);
        if (picture) {
          try {
            const image = picture instanceof HTMLImageElement ?
              { src:picture.currentSrc, width:picture.naturalWidth, height:picture.naturalHeight, fit:style.objectFit, position:style.objectPosition.split(' ') } :
              picture instanceof HTMLCanvasElement ?
                { src:picture.toDataURL(), width:picture.width, height:picture.height, fit:'fill', position:['50%', '50%'] } :
                await rasterSvg(/** @type {SVGSVGElement} */ (picture), raw.w, raw.h);
            if (!image.src || !image.width || !image.height) throw new Error('그림이 로드되지 않았습니다.');
            add({ ...base, type:'picture', picture:image }, localOrder);
          } catch { warnings.push('picture_unavailable: ' + base.name); }
        } else if (!node || node.type === 'text') {
          const text = readText(element, style, node?.type === 'text');
          if (text) {
            if (!node) {
              const left = Math.min(...text.lines.map(line => line.x)) - origin.x;
              const right = Math.max(...text.lines.map(line => line.x + line.w)) - origin.x;
              // Range positions include browser alignment, padding, and vertical centering of form controls.
              raw.x = left; raw.w = Math.max(1, right - left);
            }
            for (const line of text.lines) {
              line.x = (line.x - origin.x - raw.x) * sx;
              line.baseline = (line.baseline - origin.y - raw.y) * sy;
              line.w *= sx;
            }
            if (node) text.font = node.font ?? 'Pretendard';
            text.size *= sy; text.spacing *= sx; text.step *= sy; text.kerningDelta *= sx;
            add({ ...base, box:project(raw), type:'text', text }, localOrder);
          }
        }
        for (const pseudo of pseudos.filter(p => p.name === '::after')) addPseudo(pseudo);
      }
      for (const child of [...entry.children].sort((a, b) => Number(a.style.order) - Number(b.style.order))) {
        await visit(child, matrix, opacity, order, style.display, context ? 0 : depth);
      }
    }
    await visit(tree, new DOMMatrix(), 1, [], '', 0);
    painted.sort((a, b) => {
      for (let i = 0; i < Math.min(a.order.length, b.order.length); i++) {
        if (a.order[i] !== b.order[i]) return a.order[i] - b.order[i];
      }
      return a.order.length - b.order.length;
    });
    const background = tree.style.backgroundColor !== transparent ? tree.style.backgroundColor :
      !input.frame && htmlBackground !== transparent ? htmlBackground : '#ffffff';
    return { frame:input.frame, name:input.name ?? (document.title || 'HTML'), width, height, background,
      items:painted.map(({ item }) => item), warnings };
  } finally {
    for (const { element, css } of reset) for (const [key, saved] of css) {
      const [value, priority] = saved.split('\n');
      element.style.setProperty(key, value, priority);
    }
  }
}

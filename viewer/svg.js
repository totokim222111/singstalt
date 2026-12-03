const namespace = 'http://www.w3.org/2000/svg';
const elements = new Set('svg g path rect circle ellipse line polyline polygon defs clipPath linearGradient radialGradient stop'.split(' '));
const attributes = new Set(('id viewBox preserveAspectRatio width height x y x1 y1 x2 y2 d points rx ry cx cy r fx fy fr ' +
  'transform opacity fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin ' +
  'stroke-miterlimit stroke-dasharray stroke-dashoffset vector-effect clip-path clip-rule clipPathUnits ' +
  'gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity color href').split(' '));
const localId = /^[a-zA-Z_][\w.-]*$/;
const localUrl = /^url\(#([a-zA-Z_][\w.-]*)\)$/;

/** @param {string} markup */
export function validateSvg(markup) {
  const message = '허용된 SVG 요소, 속성 또는 내부 참조를 확인하세요.';
  if (/<!|<\?/i.test(markup)) throw new Error(message);
  const root = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
  if (root.localName !== 'svg') throw new Error(message);
  /** @param {Element} input @returns {Element} */
  function copy(input) {
    if (input.prefix || (input.namespaceURI && input.namespaceURI !== namespace) || !elements.has(input.localName)) throw new Error(message);
    const output = document.createElementNS(namespace, input.localName);
    for (const attribute of [...input.attributes]) {
      const { name, value } = attribute;
      if (name === 'xmlns' && value === namespace) continue;
      if (name === 'xmlns:xlink' && value === 'http://www.w3.org/1999/xlink') continue;
      if (name === 'style') {
        if (/url\s*\(|[\\@]/i.test(value)) throw new Error(message);
        const style = document.createElement('span').style;
        style.cssText = value;
        for (const property of [...style]) {
          if (!attributes.has(property) || /url\s*\(/i.test(style.getPropertyValue(property))) throw new Error(message);
          output.style.setProperty(property, style.getPropertyValue(property));
        }
        continue;
      }
      const key = name === 'xlink:href' && attribute.namespaceURI === 'http://www.w3.org/1999/xlink' ? 'href' : name;
      if (!attributes.has(key) || /[\\]/.test(value) ||
          (key === 'id' && !localId.test(value)) ||
          (key === 'href' && (!value.startsWith('#') || !localId.test(value.slice(1)))) ||
          (/url\s*\(/i.test(value) && !localUrl.test(value))) throw new Error(message);
      output.setAttribute(key, value);
    }
    for (const child of [...input.childNodes]) {
      if (child instanceof Element) output.append(copy(child));
      else if (child.nodeType !== Node.TEXT_NODE || child.textContent?.trim()) throw new Error(message);
    }
    return output;
  }
  return new XMLSerializer().serializeToString(copy(root));
}

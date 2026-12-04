import { cssColor, paintFill } from '../core/render.js';
import { fieldText, fieldValue, isControl, isField, roleOf, visibleName, withAppearance } from '../core/interaction.js';

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').SceneNode} Node */
/** @typedef {import('../core/scene.js').Appearance} Appearance */
/** @typedef {import('../core/scene.js').Geometry} Geometry */

const reset = `
[data-sg-element]{margin:0;border:0;padding:0;appearance:none;font:inherit;color:inherit;background:transparent;text-decoration:none;text-align:inherit;list-style:none}
[data-sg-element]:disabled,[data-sg-element][aria-disabled=true]{opacity:1;-webkit-text-fill-color:currentColor;cursor:default}
[data-sg-control]:not(:disabled):not([aria-disabled=true]){cursor:pointer}
input[data-sg-element]:not(:disabled),textarea[data-sg-element]:not(:disabled){cursor:text}
textarea[data-sg-element]{resize:none}
[data-sg-element]::placeholder{color:currentColor;opacity:1}
[data-sg-control]:focus-visible,[data-sg-field]:has([data-sg-control]:focus-visible){outline:2px solid #1759ca;outline-offset:-2px}
[data-sg-field] [data-sg-control]:focus-visible,[data-sg-focus]:focus-visible,[data-sg-field][data-sg-focus]:has([data-sg-control]:focus-visible){outline:none;outline-width:0}
[role=switch][aria-checked=true]>[data-sg-switch-track]{justify-content:flex-end!important}
`;

/** @param {HTMLButtonElement|HTMLInputElement|HTMLTextAreaElement} control @param {string} url @param {boolean} play */
function navigationForm(control, url, play) {
  const [route, fragment] = url.split(/#(.*)/su);
  const [path, query] = route.split(/\?(.*)/su);
  const form = document.createElement('form');
  form.hidden = true;
  form.noValidate = true;
  form.id = 'sg-go-' + (control.dataset.nodeId ?? '');
  form.action = path + (fragment === undefined ? '' : '#' + fragment);
  if (play) form.target = '_parent';
  for (const [name, value] of new URLSearchParams(query)) {
    const field = document.createElement('input');
    field.type = 'hidden';
    field.name = name;
    field.value = value;
    form.append(field);
  }
  control.setAttribute('form', form.id);
  if (control instanceof HTMLButtonElement) control.type = 'submit';
  else {
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.tabIndex = -1;
    form.append(submit);
  }
  return form;
}

/** @param {HTMLElement} source @param {string} tag */
function replaceElement(source, tag) {
  if (source.localName === tag) return source;
  const result = document.createElement(tag);
  for (const attr of source.attributes) result.setAttribute(attr.name, attr.value);
  if (tag === 'button') for (const child of [...source.children]) {
    if (child.localName !== 'div') continue;
    const span = document.createElement('span');
    for (const attr of child.attributes) span.setAttribute(attr.name, attr.value);
    span.append(...child.childNodes);
    // The scene renderer's map still references this element until the semantic pass ends.
    child.replaceWith(span);
  }
  result.append(...source.childNodes);
  source.replaceWith(result);
  return result;
}

/** @param {HTMLElement} original @param {string} tag */
function wrapLink(original, tag) {
  const link = document.createElement(tag);
  for (const attr of original.attributes) link.setAttribute(attr.name, attr.value);
  link.style.padding = '';
  link.style.display = 'block';
  original.removeAttribute('data-node-id');
  if (original.hasAttribute('data-motion')) {
    original.removeAttribute('data-motion');
    original.style.clipPath = '';
  }
  original.removeAttribute('class');
  Object.assign(original.style, { position: 'relative', left: '', right: '', top: '', bottom: '',
    width: '100%', height: '100%', background: '', boxShadow: '', border: '', rotate: '', opacity: '1' });
  original.replaceWith(link);
  link.append(original);
  return link;
}

/** @param {Node} node @param {Appearance} value @param {string} selector */
function stateRules(node, value, selector) {
  const declarations = document.createElement('span').style;
  const descendants = [];
  if (value.fill !== undefined) {
    declarations.backgroundImage = 'none';
    declarations.backgroundColor = 'transparent';
    paintFill(declarations, value.fill);
  }
  if (value.opacity !== undefined) declarations.opacity = String(value.opacity);
  if (value.color !== undefined) {
    const color = cssColor(value.color);
    declarations.color = color;
    if (node.type === 'icon' && !node.icon?.colored) {
      descendants.push(selector + '>svg{color:' + color + '!important;stroke:' + color + '!important}');
    }
  }
  if (value.stroke !== undefined) {
    const stroke = withAppearance(node, value).stroke;
    if (stroke) {
      const color = cssColor(stroke.color);
      if (node.type === 'line' && node.segment) {
        descendants.push(selector + '>svg>line{stroke:' + color + '!important;stroke-width:' + stroke.width + 'px}');
      } else if (node.stroke?.dash) {
        descendants.push(selector + '>span[aria-hidden=true]{border-color:' + color + '!important;border-width:' + stroke.width + 'px!important}');
      } else if (stroke.sides || node.stroke?.sides) {
        const sides = new Set(stroke.sides ?? ['top','right','bottom','left']);
        for (const side of ['top','right','bottom','left']) {
          declarations.setProperty('border-' + side, sides.has(/** @type {import('../core/scene.js').BorderSide} */ (side)) ?
            stroke.width + 'px solid ' + color : 'none');
        }
      } else {
        declarations.boxShadow = 'inset 0 0 0 ' + stroke.width + 'px ' + color;
      }
    }
  }
  if (declarations.length) descendants.unshift(selector + '{' + [...declarations].map(property =>
    property + ':' + declarations.getPropertyValue(property) + '!important').join(';') + '}');
  return descendants.join('\n');
}

// Serialized into standalone pages. Native buttons supply Enter and Space activation.
function enableToggles() {
  const tab = '[role=tab]';
  /** @param {Element} item */
  const tabs = item => [...(item.closest('[role=tablist]')?.querySelectorAll(tab) ?? [item])]
    .filter(other => other.closest('[role=tablist]') === item.closest('[role=tablist]'));
  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest('[role=switch],[role=checkbox],[role=tab]');
    if (!control || control.matches(':disabled,[aria-disabled=true]')) return;
    if (control.matches(tab)) {
      for (const other of tabs(control)) other.setAttribute('aria-selected', String(other === control));
    } else {
      control.setAttribute('aria-checked', String(control.getAttribute('aria-checked') !== 'true'));
    }
  });
  document.addEventListener('keydown', event => {
    if (!(event.target instanceof HTMLElement)) return;
    const item = event.target.closest(tab);
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (item && step) {
      const choices = tabs(item).filter(other => !other.matches(':disabled,[aria-disabled=true]'));
      const next = /** @type {HTMLElement|undefined} */ (choices[(choices.indexOf(item) + step + choices.length) % choices.length]);
      if (!next) return;
      event.preventDefault();
      next.focus();
      next.click();
    } else if (event.key === ' ' && event.target.matches('a[role=button],a[role=tab],a[role=switch],a[role=checkbox]')) {
      event.preventDefault();
      if (!event.repeat) event.target.click();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target instanceof HTMLTextAreaElement &&
        event.target.form?.id.startsWith('sg-go-')) {
      event.preventDefault();
      event.target.form.requestSubmit();
    }
  });
}

/** @param {Scene} scene @param {ReturnType<typeof import('../core/render.js').renderScene>} rendered
 * @param {Record<string, Geometry>} geometry @param {(link:import('../core/scene.js').NodeLink)=>string} href
 * @param {boolean} play */
export function addInteractions(scene, rendered, geometry, href, play) {
  const { elements } = rendered;
  const active = [...elements.keys()].filter(id => {
    const node = scene.nodes[id];
    return roleOf(node) || node.states || node.partDetail;
  });
  if (!active.length) return { css: '', script: '', forms: '' };
  /** @type {Array<{id:string,control:HTMLElement}>} */
  const controls = [];
  const rules = [reset];
  const forms = [];
  let script = '';
  // Work from leaves to roots so replacing a container never detaches a pending child.
  for (const id of [...active].reverse()) {
    const node = scene.nodes[id], role = roleOf(node);
    const source = /** @type {HTMLElement} */ (elements.get(id));
    if (node.partDetail === 'switch-track') source.dataset.sgSwitchTrack = '';
    if (!role) continue;
    const tag = role === 'heading' ? 'h' + (node.level ?? 1) :
      ({ button:'button', link:'a', nav:'nav', list:'ul', listitem:'li', img:'img',
        tab:'button', switch:'button', checkbox:'button', tablist:'div', input:'input', textarea:'textarea' })[role];
    let element = source;
    let control = source;
    if (isField(node)) {
      const text = fieldText(scene, node);
      const template = text ? /** @type {HTMLElement} */ (elements.get(text.id)) : source;
      if (text) {
        element = replaceElement(source, 'label');
        element.dataset.sgField = '';
        // Keep the label's intrinsic footprint in its stack and put the real control over the field.
        control = document.createElement(tag);
        for (const attr of template.attributes) control.setAttribute(attr.name, attr.value);
        template.removeAttribute('data-node-id');
        template.removeAttribute('data-motion');
        template.removeAttribute('class');
        template.style.visibility = 'hidden';
        template.setAttribute('aria-hidden', 'true');
        const fieldBox = geometry[id].box, textBox = geometry[text.id].box;
        const left = Math.max(0, textBox.x - fieldBox.x), top = Math.max(0, textBox.y - fieldBox.y);
        const right = Math.max(0, fieldBox.w - left - textBox.w);
        const bottom = Math.max(0, fieldBox.h - top - textBox.h);
        const border = ['Left', 'Top', 'Right', 'Bottom'].map(side =>
          parseFloat(element.style.getPropertyValue('border-' + side.toLowerCase() + '-width')) || 0);
        Object.assign(control.style, { position: 'absolute', left: -border[0] + 'px', top: -border[1] + 'px', right: 'auto', bottom: 'auto',
          width: 'calc(100% + ' + (border[0] + border[2]) + 'px)', height: 'calc(100% + ' + (border[1] + border[3]) + 'px)',
          padding: [top, right, role === 'textarea' ? Math.min(top, bottom) : bottom, left].map(value => value + 'px').join(' '),
          visibility: 'inherit', overflow: 'hidden', rotate: control.hasAttribute('data-motion') ? template.style.rotate : 'none' });
        element.append(control);
        elements.set(text.id, control);
      } else {
        element = control = replaceElement(source, tag);
        if (node.type === 'text' || node.sizing?.h === 'hug') control.style.height = geometry[id].box.h + 'px';
        if (node.w === 'auto' || node.sizing?.w === 'hug') control.style.width = geometry[id].box.w + 'px';
      }
      const input = /** @type {HTMLInputElement|HTMLTextAreaElement} */ (control);
      const value = fieldValue(node, text);
      input.placeholder = node.placeholder ?? '';
      if (input instanceof HTMLInputElement) {
        input.type = node.inputType ?? 'text';
        if (input.type !== 'file') input.setAttribute('value', value);
        input.replaceChildren();
      } else {
        input.textContent = value;
        input.rows = 1;
      }
      input.dataset.sgElement = '';
      input.disabled = Boolean(node.disabled);
      const name = node.label?.trim() || node.placeholder?.trim() || text?.text?.trim() || node.value?.trim();
      if (name) input.setAttribute('aria-label', name);
      if (node.link && !node.disabled) {
        forms.push(navigationForm(input, href(node.link), play));
        if (input instanceof HTMLTextAreaElement) script = '(' + enableToggles.toString() + ')();';
      }
    } else {
      const toggle = ['tab','checkbox','switch'].includes(role);
      const wraps = node.link && !['a','button'].includes(tag) || (source instanceof HTMLImageElement && tag !== 'img');
      if (wraps) {
        const visual = tag === 'a' || tag === 'button' ? source : replaceElement(source, tag);
        element = wrapLink(visual, node.link ? 'a' : tag);
        if (visual.localName === 'img') visual.setAttribute('alt', node.alt ?? visual.getAttribute('alt') ?? '');
        else visual.dataset.sgElement = '';
      } else {
        element = replaceElement(source, tag);
      }
      control = element;
      if (element instanceof HTMLButtonElement) {
        element.type = 'button';
        element.disabled = Boolean(node.disabled);
        if (node.link && !node.disabled) forms.push(navigationForm(element, href(node.link), play));
      }
      if (element instanceof HTMLAnchorElement) {
        if (node.link && !node.disabled) {
          element.setAttribute('href', href(node.link));
          if (play) element.target = '_parent';
        } else {
          element.setAttribute('role', 'link');
          if (node.disabled) element.setAttribute('aria-disabled', 'true');
        }
      }
      if (element instanceof HTMLImageElement) element.alt = node.alt ?? element.alt;
      if (toggle || role === 'tablist' || (role === 'button' && element instanceof HTMLAnchorElement)) {
        element.setAttribute('role', role);
      }
      if (role === 'tab') element.setAttribute('aria-selected', String(Boolean(node.selected)));
      if (role === 'switch' || role === 'checkbox') element.setAttribute('aria-checked', String(Boolean(node.checked)));
      if (role === 'link' && node.selected) element.setAttribute('aria-current', 'page');
      if (node.selected !== undefined && role !== 'tab') element.dataset.sgSelected = String(node.selected);
      if (node.checked !== undefined && !element.hasAttribute('aria-checked')) element.dataset.sgChecked = String(node.checked);
      if (node.disabled && !(element instanceof HTMLButtonElement)) element.setAttribute('aria-disabled', 'true');
      if (node.label && !visibleName(scene, node)) element.setAttribute('aria-label', node.label);
      if (toggle || (node.link && role === 'button' && element instanceof HTMLAnchorElement)) script = '(' + enableToggles.toString() + ')();';
    }
    element.dataset.sgElement = '';
    elements.set(id, element);
    if (source === rendered.root) rendered.root = element;
    if (isControl(node)) {
      control.dataset.sgControl = '';
      if (!node.disabled && geometry[id]?.visible) controls.push({ id, control });
      else control.tabIndex = -1;
    }
  }
  controls.sort((a, b) => geometry[a.id].bounds.y - geometry[b.id].bounds.y ||
    geometry[a.id].bounds.x - geometry[b.id].bounds.x);
  controls.forEach(({ control }, index) => { control.tabIndex = index + 1; });
  for (const id of active) {
    const node = scene.nodes[id], element = /** @type {HTMLElement} */ (elements.get(id));
    const selector = '[data-node-id="' + CSS.escape(id) + '"]';
    if (node.states?.focus) element.dataset.sgFocus = '';
    const delegated = element.hasAttribute('data-sg-field');
    const selectors = {
      checked: ':is([aria-checked=true],[data-sg-checked=true])',
      selected: ':is([aria-selected=true],[data-sg-selected=true])',
      hover: ':hover', pressed: ':active',
      focus: delegated ? ':has([data-sg-control]:focus-visible)' : ':focus-visible',
      disabled: delegated ? ':has(:disabled)' : ':is(:disabled,[aria-disabled=true])'
    };
    for (const key of /** @type {const} */ (['checked','selected','hover','pressed','focus','disabled'])) {
      const appearance = node.states?.[key];
      if (!appearance) continue;
      const state = selector + selectors[key];
      const condition = (key === 'hover' || key === 'pressed') && isControl(node) ?
        (delegated ? ':not(:has(:disabled))' : ':not(:disabled,[aria-disabled=true])') : '';
      rules.push(stateRules(node, appearance, state + condition));
      for (const childId of scene.children[id] ?? []) {
        const child = scene.nodes[childId];
        const override = appearance[`child:${child.name}`];
        const target = elements.get(childId);
        if (override && target) rules.push(stateRules(child, override,
          state + condition + ' [data-node-id="' + CSS.escape(childId) + '"]'));
      }
    }
  }
  return { css: '<style>\n' + rules.join('\n') + '\n</style>\n',
    forms: forms.map(form => form.outerHTML).join(''), script: script ? '<script>' + script + '</script>' : '' };
}

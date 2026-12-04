import { fitPreview } from './preview-layout.js';

/** @typedef {import('../server/library.js').Listing} Listing */

/** @template {keyof HTMLElementTagNameMap} T @param {T} tag @param {string} [className] @param {string} [text] */
export function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

/** @param {string} id */
export function find(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error('요소를 찾을 수 없습니다. ' + id);
  return element;
}

/** @param {HTMLElement} element @param {string} value */
export function write(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

const relative = new Intl.RelativeTimeFormat('ko', { numeric: 'auto' });
const fullDate = new Intl.DateTimeFormat('ko', { dateStyle: 'full', timeStyle: 'medium' });

/** @param {HTMLTimeElement} element @param {string} stamp */
export function setTime(element, stamp) {
  const seconds = Math.max(0, (Date.now() - Date.parse(stamp)) / 1000);
  /** @type {[Intl.RelativeTimeFormatUnit,number]} */
  const [unit, divisor] = seconds < 60 ? ['second', 1] : seconds < 3600 ? ['minute', 60] :
    seconds < 86400 ? ['hour', 3600] : ['day', 86400];
  if (element.dateTime !== stamp) {
    element.dateTime = stamp;
    element.title = fullDate.format(new Date(stamp));
  }
  write(element, seconds < 10 ? '방금' : relative.format(-Math.floor(seconds / divisor), unit));
}

/** @param {Listing} item */
export function sizeText(item) {
  return item.firstFrame ? item.firstFrame.w + '×' + item.firstFrame.h : '—';
}

/** @param {HTMLElement} element @param {HTMLElement[]} ordered */
export function reorder(element, ordered) {
  const keep = new Set(ordered);
  for (const child of [...element.children]) {
    if (!keep.has(/** @type {HTMLElement} */ (child))) child.remove();
  }
  let next = element.firstElementChild;
  for (const child of ordered) {
    if (child === next) next = next.nextElementSibling;
    else if (child.parentNode === element && element.moveBefore) element.moveBefore(child, next);
    else element.insertBefore(child, next);
  }
}

/** @param {HTMLElement} parent @param {Array<[string,string?]>} headings @param {string} className */
export function makeTable(parent, headings, className) {
  const table = make('table', 'sg-library-table ' + className);
  const head = table.createTHead();
  const row = head.insertRow();
  for (const [label, cls] of headings) {
    const th = make('th', cls, label);
    th.scope = 'col';
    row.append(th);
  }
  const body = table.createTBody();
  parent.replaceChildren(table);
  return { body, head: row };
}

/** @param {HTMLTableRowElement} row @param {string} [className] @param {HTMLElement} [content] */
export function cell(row, className, content) {
  const td = row.insertCell();
  if (className) td.className = className;
  if (content) td.append(content);
  return td;
}

/** @type {WeakMap<Element,{item:Listing,draw:()=>void}>} */
const previews = new WeakMap();
const resize = new ResizeObserver(entries => {
  for (const { target } of entries) previews.get(target)?.draw();
});

export function makePreview() {
  return make('span', 'sg-thumbnail');
}

/** @param {HTMLElement} preview */
export function discardPreview(preview) {
  resize.unobserve(preview);
  previews.delete(preview);
}

/** @param {HTMLImageElement} image @param {string} source */
function loadPreview(image, source) {
  if (image.getAttribute('src') === source) return;
  delete image.dataset.loaded;
  image.src = source;
  void image.decode().then(() => {
    if (image.getAttribute('src') === source) image.dataset.loaded = '';
  }, () => {});
}

/** @param {HTMLElement} preview @param {Listing} item */
export function setPreview(preview, item) {
  const saved = previews.get(preview);
  if (saved?.item.thumbnail === item.thumbnail) return;
  if (saved) { saved.item = item; saved.draw(); return; }
  const state = { item, draw() {
    const { width, height } = preview.getBoundingClientRect();
    if (!width || !height || !state.item.thumbnail) return;
    // An already running server can still supply its original composite thumbnail.
    if (!state.item.frames) {
      const existing = preview.querySelector('img');
      const image = existing?.classList.contains('sg-composite-preview') ? existing : make('img');
      image.className = 'sg-composite-preview';
      image.alt = '';
      loadPreview(image, state.item.thumbnail);
      reorder(preview, [image]);
      return;
    }
    const gap = parseFloat(getComputedStyle(preview).columnGap);
    const use = fitPreview(state.item.frames, width, height, gap);
    // 상자보다 넓은 한 장은 왼쪽을 기준으로 놓는다. 제목과 로고가 있는 왼쪽이 잘리지 않는다.
    preview.dataset.cover = String(use.length === 1 && use[0].w > width + 0.5);
    const images = new Map([...preview.querySelectorAll('img')].map(image => [image.dataset.frame, image]));
    reorder(preview, use.map(tile => {
      const image = images.get(tile.id) ?? make('img');
      image.dataset.frame = tile.id;
      image.alt = '';
      image.style.width = tile.w + 'px';
      image.style.height = tile.h + 'px';
      const source = state.item.thumbnail + '&frame=' + encodeURIComponent(tile.id);
      loadPreview(image, source);
      return image;
    }));
  } };
  previews.set(preview, state);
  resize.observe(preview);
}

/** @param {string} path @param {string[]} ids */
export async function postIds(path, ids) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids })
  });
  if (!response.ok) throw new Error((await response.json()).error);
}

/** @param {unknown} error */
export function report(error) {
  const target = find('library-error');
  target.hidden = !error;
  write(target, error instanceof Error ? error.message : String(error ?? ''));
}

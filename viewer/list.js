import { showLiveBadge } from './live-badge.js';
import { cell, discardPreview, find, make, makePreview, makeTable, postIds, reorder, report, setPreview, setTime, sizeText, write } from './library-ui.js';

/** @typedef {import('../server/library.js').Listing} Listing */
/** @typedef {{root:HTMLElement,preview:HTMLElement,link:HTMLAnchorElement,name:HTMLElement,check:HTMLInputElement,
 * toggle:HTMLButtonElement,badge:HTMLElement,stamp:HTMLTimeElement,update:(item:Listing)=>void}} Item */

const list = find('documents');
const empty = find('library-empty');
const search = /** @type {HTMLInputElement} */ (find('find-name'));
const sort = /** @type {HTMLSelectElement} */ (find('document-sort'));
const menu = find('document-menu');
const trashLink = find('trash-link');
const trashActions = find('document-trash-actions');
const remove = /** @type {HTMLButtonElement} */ (find('trash-document'));
const note = find('trash-live-note');
const toast = find('trash-toast');
const undo = /** @type {HTMLButtonElement} */ (find('undo-trash'));
const bulk = /** @type {HTMLButtonElement} */ (find('trash-selection'));
const collator = new Intl.Collator('ko');
const viewButtons = [...document.querySelectorAll(/** @type {'button'} */ ('button[data-view]'))];
const views = ['cards', 'grid', 'rows'];
const selected = new Set();
const items = new Map();
let rows = /** @type {Listing[]} */ ([]);
let visible = /** @type {Listing[]} */ ([]);
let container = list;
let activeView = '';
let canTrash = false;
let all = /** @type {HTMLInputElement|null} */ (null);
let openMenu = /** @type {{id:string,button:HTMLButtonElement}|null} */ (null);
let pending = false;
let toastTimer = 0;
let lastMove = /** @type {string[]} */ ([]);

const requested = new URLSearchParams(location.search).get('view');
let view = views.find(value => value === requested) ?? views.find(value => value === localStorage.getItem('sg-list-view')) ?? 'cards';
sort.value = localStorage.getItem('sg-list-sort') === 'name' ? 'name' : 'recent';
if (requested === view) localStorage.setItem('sg-list-view', view);

/** @param {string} label */
function checkbox(label) {
  const input = make('input', 'sg-document-check');
  input.type = 'checkbox';
  input.setAttribute('aria-label', label);
  return input;
}

/** @param {boolean} returnFocus */
function closeMenu(returnFocus) {
  if (!openMenu) return;
  const { button } = openMenu;
  openMenu = null;
  menu.inert = true;
  menu.hidePopover();
  button.setAttribute('aria-expanded', 'false');
  if (returnFocus && button.isConnected) button.focus({ preventScroll: true });
}

function positionMenu() {
  if (!openMenu) return;
  const rect = openMenu.button.getBoundingClientRect();
  const { width, height } = menu.getBoundingClientRect();
  const edge = parseFloat(getComputedStyle(menu).getPropertyValue('--menu-gap'));
  menu.style.left = Math.max(edge, Math.min(rect.right - width, innerWidth - width - edge)) + 'px';
  menu.style.top = Math.max(edge, rect.bottom + height + edge < innerHeight ? rect.bottom + edge : rect.top - height - edge) + 'px';
}

/** @param {Listing} item */
function updateMenu(item) {
  remove.disabled = !canTrash || item.state === 'live' || pending;
  trashActions.hidden = !canTrash;
  note.hidden = item.state !== 'live';
  if (note.hidden) remove.removeAttribute('aria-describedby');
  else remove.setAttribute('aria-describedby', note.id);
  positionMenu();
}

/** @param {string} id @param {HTMLButtonElement} button */
function showMenu(id, button) {
  const same = openMenu?.id === id;
  closeMenu(false);
  if (same) return;
  const item = rows.find(item => item.id === id);
  if (!item) return;
  openMenu = { id, button };
  for (const link of menu.querySelectorAll('a')) link.href = '/d/' + id + link.dataset.path;
  button.setAttribute('aria-expanded', 'true');
  menu.inert = false;
  menu.showPopover();
  updateMenu(item);
  menu.querySelector('a')?.focus({ preventScroll: true });
}

menu.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); return; }
  if (event.key === 'Tab') { closeMenu(true); return; }
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const options = [...menu.querySelectorAll(/** @type {'button'} */ ('[role="menuitem"]:not(:disabled)'))];
  const index = options.findIndex(option => option === document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
    (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
  options[next]?.focus({ preventScroll: true });
});
document.addEventListener('pointerdown', event => {
  const target = /** @type {Node} */ (event.target);
  if (openMenu && !menu.contains(target) && !openMenu.button.contains(target)) closeMenu(false);
});
window.addEventListener('scroll', positionMenu, { passive: true });
window.addEventListener('resize', positionMenu);
remove.addEventListener('click', () => { if (openMenu) void moveToTrash([openMenu.id]); });

/** @param {Listing} item @returns {Item} */
function createItem(item) {
  const row = activeView === 'rows';
  const preview = makePreview();
  const link = make('a', 'sg-document-link' + (row ? '' : ' sg-doc'));
  link.href = '/d/' + item.id;
  const name = make('strong', 'sg-document-name');
  const badge = make('span', 'sg-live-badge');
  badge.setAttribute('role', 'img');
  const stamp = make('time');
  const check = checkbox(item.name + ' 선택');
  const toggle = make('button', 'sg-document-toggle', '⋯');
  toggle.type = 'button';
  toggle.setAttribute('aria-label', '문서 메뉴');
  toggle.setAttribute('aria-haspopup', 'menu');
  toggle.setAttribute('aria-controls', menu.id);
  toggle.setAttribute('aria-expanded', 'false');
  toggle.addEventListener('click', () => showMenu(item.id, toggle));
  toggle.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' && !openMenu) { event.preventDefault(); showMenu(item.id, toggle); }
  });
  check.addEventListener('change', () => {
    if (check.checked) selected.add(item.id);
    else selected.delete(item.id);
    renderSelection();
  });

  const root = row ? make('tr', 'sg-library-row') : make('article', 'sg-library-card');
  root.dataset.id = item.id;
  let update;
  if (root instanceof HTMLTableRowElement) {
    link.append(name);
    cell(root, 'sg-check-col', check);
    cell(root, 'sg-preview-col', preview);
    cell(root, 'sg-name-col', link);
    const count = cell(root, 'sg-number sg-frame-col');
    const size = cell(root, 'sg-size-col');
    const operations = cell(root, 'sg-number sg-operations-col');
    cell(root, 'sg-state-col', badge);
    cell(root, 'sg-time-col', stamp);
    cell(root, 'sg-menu-col', toggle);
    root.addEventListener('click', event => {
      if (!(/** @type {Element} */ (event.target)).closest('a,button,input,.sg-check-col,.sg-menu-col')) link.click();
    });
    update = (/** @type {Listing} */ value) => {
      write(count, value.frameCount === undefined ? '—' : String(value.frameCount));
      write(size, sizeText(value));
      write(operations, String(value.operations));
    };
  } else {
    const meta = make('span', 'sg-doc-meta');
    const countAndSize = make('span');
    const request = make('span', 'sg-doc-request');
    const separator = make('span', 'sg-doc-separator', ' · ');
    const details = make('span', 'sg-doc-detail');
    meta.append(countAndSize, separator, stamp);
    details.append(name, meta, request);
    link.append(preview, details);
    root.append(link, toggle, check);
    update = (/** @type {Listing} */ value) => {
      const details = value.frameCount === undefined ? '' : value.frameCount + '장 · ' + sizeText(value);
      write(countAndSize, details);
      if (value.state === 'live') {
        if (badge.parentNode !== meta) meta.prepend(badge);
      } else badge.remove();
      stamp.hidden = value.state === 'live';
      separator.hidden = stamp.hidden || !details;
      request.hidden = !value.request?.text;
      write(request, value.request?.text ?? '');
      request.title = value.request?.text ?? '';
    };
  }
  return { root, preview, name, check, toggle, badge, stamp, link, update };
}

function renderSelection() {
  find('library-title').hidden = selected.size > 0;
  find('selection').hidden = !selected.size;
  write(find('selection-count'), selected.size + '개 선택');
  bulk.disabled = pending;
  list.dataset.trashAvailable = String(canTrash);
  list.dataset.selecting = String(Boolean(selected.size));
  for (const { id, state } of visible) {
    const item = /** @type {Item} */ (items.get(id));
    const picked = selected.has(id);
    item.check.checked = picked;
    item.check.disabled = state === 'live' || pending;
    item.root.dataset.selected = String(picked);
  }
  if (all) {
    const eligible = visible.filter(item => item.state !== 'live');
    const count = eligible.filter(item => selected.has(item.id)).length;
    all.checked = eligible.length > 0 && count === eligible.length;
    all.indeterminate = count > 0 && !all.checked;
    all.disabled = !eligible.length || pending;
  }
}

function prepareView() {
  if (view === activeView || view !== 'rows' && activeView && activeView !== 'rows') {
    activeView = view;
    return;
  }
  closeMenu(false);
  for (const item of items.values()) discardPreview(item.preview);
  items.clear();
  activeView = view;
  container = list;
  all = null;
  if (activeView !== 'rows') { list.replaceChildren(); return; }
  const { head, body } = makeTable(list, [
    ['', 'sg-check-col'], ['미리보기', 'sg-preview-col'], ['이름', 'sg-name-col'], ['프레임', 'sg-number sg-frame-col'],
    ['크기', 'sg-size-col'], ['조작', 'sg-number sg-operations-col'], ['상태', 'sg-state-col'],
    ['수정', 'sg-time-col'], ['', 'sg-menu-col']
  ], 'sg-document-table');
  container = body;
  const check = all = checkbox('보이는 문서 전체 선택');
  check.addEventListener('change', () => {
    for (const item of visible.filter(item => item.state !== 'live')) {
      if (check.checked) selected.add(item.id);
      else selected.delete(item.id);
    }
    renderSelection();
  });
  head.cells[0].append(check);
}

function render() {
  prepareView();
  list.dataset.view = view;
  for (const button of viewButtons) {
    const current = button.dataset.view === view;
    button.setAttribute('aria-pressed', String(current));
    button.tabIndex = current ? 0 : -1;
  }
  const query = search.value.toLocaleLowerCase('ko');
  visible = rows.filter(item => item.name.toLocaleLowerCase('ko').includes(query));
  visible.sort((a, b) => sort.value === 'name' ? collator.compare(a.name, b.name) : b.updatedAt.localeCompare(a.updatedAt));
  write(find('document-count'), rows.length + '개');
  empty.hidden = visible.length > 0;
  list.hidden = !visible.length;
  find('library-note').hidden = Boolean(rows.length || query);
  write(empty, query ? "이름에 '" + search.value + "'가 든 문서가 없습니다" : '아직 문서가 없습니다.');
  const keep = new Set(visible.map(item => item.id));
  if (openMenu && !keep.has(openMenu.id)) closeMenu(false);
  for (const [id, item] of items) {
    if (!keep.has(id)) { discardPreview(item.preview); items.delete(id); }
  }
  reorder(container, visible.map(value => {
    const item = /** @type {Item} */ (items.get(value.id) ?? createItem(value));
    items.set(value.id, item);
    write(item.name, value.name);
    item.check.setAttribute('aria-label', value.name + ' 선택');
    showLiveBadge(item.badge, value.state);
    setTime(item.stamp, value.updatedAt);
    setPreview(item.preview, value);
    item.update(value);
    if (openMenu?.id === value.id) updateMenu(value);
    return item.root;
  }));
  renderSelection();
  positionMenu();
}

for (const [index, button] of viewButtons.entries()) {
  button.addEventListener('click', () => {
    view = button.dataset.view ?? 'cards';
    localStorage.setItem('sg-list-view', view);
    const url = new URL(location.href);
    url.searchParams.delete('view');
    history.replaceState(null, '', url);
    render();
  });
  button.addEventListener('keydown', event => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const length = viewButtons.length;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? length - 1 :
      (index + (event.key === 'ArrowRight' ? 1 : -1) + length) % length;
    viewButtons[next].click();
    viewButtons[next].focus();
  });
}
sort.addEventListener('change', () => { localStorage.setItem('sg-list-sort', sort.value); render(); });
search.addEventListener('input', render);
find('clear-selection').addEventListener('click', () => { selected.clear(); renderSelection(); search.focus(); });
bulk.addEventListener('click', () => { void moveToTrash([...selected]); });

let refreshNumber = 0;
async function refresh() {
  const sequence = ++refreshNumber;
  const [response, trash] = await Promise.all([fetch('/api/documents'), fetch('/api/trash')]);
  if (!response.ok || (!trash.ok && trash.status !== 404)) throw new Error('문서 목록을 읽을 수 없습니다.');
  const [next, trashed] = await Promise.all([response.json(), trash.ok ? trash.json() : []]);
  if (sequence !== refreshNumber) return;
  rows = next;
  canTrash = trash.ok;
  const eligible = new Set(canTrash ? rows.filter(item => item.state !== 'live').map(item => item.id) : []);
  for (const id of selected) if (!eligible.has(id)) selected.delete(id);
  trashLink.hidden = !trashed.length;
  write(trashLink, '휴지통 ' + trashed.length);
  render();
}

async function poll() {
  try { if (!pending) await refresh(); } catch (error) { if (!rows.length) report(error); }
  setTimeout(poll, 1000);
}

/** @param {string[]} ids */
async function moveToTrash(ids) {
  if (pending || !ids.length) return;
  pending = true;
  renderSelection();
  report(null);
  try {
    await postIds('/api/documents/trash', ids);
    closeMenu(false);
    lastMove = ids;
    write(find('trash-notice'), '문서 ' + ids.length + '개를 휴지통으로 옮겼습니다');
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.hidden = true; lastMove = []; }, 8000);
    await refresh();
  } catch (error) { report(error); }
  finally { pending = false; renderSelection(); }
}

undo.addEventListener('click', async () => {
  if (pending || !lastMove.length) return;
  pending = undo.disabled = true;
  report(null);
  try {
    await postIds('/api/trash/restore', lastMove);
    clearTimeout(toastTimer);
    toast.hidden = true;
    lastMove = [];
    await refresh();
  } catch (error) { report(error); }
  finally { pending = undo.disabled = false; renderSelection(); }
});

void poll();


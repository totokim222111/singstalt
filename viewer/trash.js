import { cell, discardPreview, find, make, makePreview, makeTable, postIds, reorder, report, setPreview, setTime, sizeText, write } from './library-ui.js';

/** @typedef {import('../server/library.js').TrashedListing} TrashedListing */

document.title = '휴지통 · 싱스탈트';
document.body.classList.add('sg-trash-page');
const title = find('library-title');
write(/** @type {HTMLElement} */ (title.querySelector('h2')), '휴지통');
const tools = find('library-tools');
const back = make('a', '', '문서 목록');
back.href = '/';
const list = find('documents');
const empty = find('library-empty');
const { body } = makeTable(list, [
  ['미리보기', 'sg-preview-col'], ['이름', 'sg-name-col'], ['프레임', 'sg-number sg-frame-col'], ['크기', 'sg-size-col'],
  ['옮긴 시각', 'sg-time-col'], ['', 'sg-restore-col'], ['', 'sg-delete-col']
], 'sg-trash-table');

/** @type {TrashedListing[]} */
let rows = [];
let pending = false;

/** @param {string} label @param {()=>string[]} getIds */
function deleteControl(label, getIds) {
  const control = make('div', 'sg-delete-control');
  const initial = make('button', '', label);
  const confirmation = make('div', 'sg-delete-confirmation');
  const text = make('span', '', '완전히 지울까요? 되돌릴 수 없습니다');
  const del = make('button', '', '지우기');
  const cancel = make('button', '', '취소');
  confirmation.append(text, del, cancel);
  confirmation.hidden = true;
  control.append(initial, confirmation);
  /** @type {string[]} */
  let confirmedIds = [];
  initial.addEventListener('click', () => {
    if (pending) return;
    confirmedIds = getIds();
    initial.hidden = true;
    confirmation.hidden = false;
    del.focus();
  });
  cancel.addEventListener('click', () => {
    confirmation.hidden = true;
    initial.hidden = false;
    initial.focus();
  });
  del.addEventListener('click', async () => {
    if (await mutate('delete', confirmedIds)) {
      confirmation.hidden = true;
      initial.hidden = false;
      if (!control.isConnected || control.hidden) back.focus();
      else initial.focus();
    }
  });
  return control;
}

const deleteAll = deleteControl('모두 완전히 지우기', () => rows.map(item => item.id));
deleteAll.hidden = true;
tools.replaceChildren(deleteAll, back);

/** @param {TrashedListing} item */
function createItem(item) {
  const row = make('tr');
  row.dataset.id = item.id;
  const preview = makePreview();
  const name = make('strong', 'sg-document-name');
  const time = make('time');
  const restore = make('button', '', '되살리기');
  restore.addEventListener('click', async () => {
    if (await mutate('restore', [item.id])) back.focus();
  });
  cell(row, 'sg-preview-col', preview);
  cell(row, 'sg-name-col', name);
  const count = cell(row, 'sg-number sg-frame-col');
  const size = cell(row, 'sg-size-col');
  cell(row, 'sg-time-col', time);
  cell(row, 'sg-restore-col', restore);
  cell(row, 'sg-delete-col', deleteControl('완전히 지우기', () => [item.id]));
  return { row, preview, time, name, count, size };
}

/** @type {Map<string,ReturnType<typeof createItem>>} */
const items = new Map();

async function refresh() {
  const response = await fetch('/api/trash');
  if (!response.ok) throw new Error('휴지통을 읽을 수 없습니다.');
  rows = await response.json();
  const ids = new Set(rows.map(row => row.id));
  for (const [id, item] of items) {
    if (!ids.has(id)) { discardPreview(item.preview); items.delete(id); }
  }
  reorder(body, rows.map(value => {
    const item = items.get(value.id) ?? createItem(value);
    items.set(value.id, item);
    setPreview(item.preview, value);
    setTime(item.time, value.trashedAt);
    write(item.name, value.name);
    write(item.count, String(value.frameCount));
    write(item.size, sizeText(value));
    return item.row;
  }));
  write(find('document-count'), rows.length + '개');
  deleteAll.hidden = list.hidden = !rows.length;
  empty.hidden = Boolean(rows.length);
  write(empty, '휴지통이 비어 있습니다');
}

/** @param {'delete'|'restore'} action @param {string[]} ids */
async function mutate(action, ids) {
  if (pending) return false;
  pending = true;
  report(null);
  try {
    await postIds('/api/trash/' + action, ids);
    await refresh();
    return true;
  } catch (error) { report(error); return false; }
  finally { pending = false; }
}

async function poll() {
  try { if (!pending) await refresh(); } catch (error) { if (!rows.length) report(error); }
  setTimeout(poll, 1000);
}
void poll();

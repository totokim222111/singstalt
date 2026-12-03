/** @param {string} id */
export async function isTrashed(id) {
  try {
    return (await fetch('/api/documents/' + id + '/status')).status === 410;
  } catch {
    return false;
  }
}

export function showTrashed() {
  const main = document.createElement('main');
  const heading = document.createElement('h1');
  heading.textContent = '이 문서는 휴지통으로 옮겨졌습니다';
  const link = document.createElement('a');
  link.href = '/';
  link.textContent = '문서 목록';
  main.append(heading, link);
  document.title = heading.textContent + ' · 싱스탈트';
  document.body.className = 'sg-trashed';
  document.body.replaceChildren(main);
}

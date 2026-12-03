/** @param {string} family */
export function fontKey(family) {
  return family.toLowerCase().replaceAll(' ', '-');
}

/** @param {string} [font] */
export function fontFamily(font = 'Pretendard') {
  const family = ['Pretendard', 'Noto Serif KR', 'JetBrains Mono'].includes(font) ? font + ' Variable' : font;
  const fallback = font === 'JetBrains Mono' ? 'monospace' : font === 'Noto Serif KR' ? 'serif' : 'sans-serif';
  return JSON.stringify(family) + ', ' + fallback;
}

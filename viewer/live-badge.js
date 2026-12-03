/** @param {HTMLElement} badge @param {'live'|'done'} state */
export function showLiveBadge(badge, state) {
  if (badge.dataset.state === state) return;
  const live = state === 'live';
  badge.dataset.state = state;
  badge.setAttribute('aria-label', live ? '라이브 중' : '끝남');
  badge.textContent = live ? 'LIVE' : '끝남';
  if (live) {
    const dot = document.createElement('i');
    dot.setAttribute('aria-hidden', 'true');
    badge.prepend(dot);
  }
}

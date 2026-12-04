// Read before the initial render and before either document can snapshot a navigation.
if (new URLSearchParams(location.search).get('motion') === '0') {
  document.documentElement.dataset.motion = '0';
  window.addEventListener('pageswap', event => event.viewTransition?.skipTransition());
  window.addEventListener('pagereveal', event => event.viewTransition?.skipTransition());
}

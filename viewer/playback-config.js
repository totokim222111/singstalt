export const playback = Object.freeze({
  cursorMin: 80,
  cursorMax: 260,
  cursorDistance: 520,
  appear: 120,
  drag: 180,
  typePerGrapheme: 18,
  typeMax: 600,
  flight: 240,
  partReveal: 60,
  rest: 40,
  backlog: 60,
  catchUpFactor: 0.18,
  follow: 300,
  overviewIdle: 2000,
  liveBarIdle: 3000,
  toast: 4000
});

export const uiMotion = Object.freeze({
  fast: 120,
  base: 200,
  move: 360,
  exit: 100,
  wipe: 240,
  easeOut: 'cubic-bezier(.16, 1, .3, 1)',
  easeInOut: 'cubic-bezier(.65, 0, .35, 1)'
});

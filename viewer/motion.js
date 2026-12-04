// Serialized with toString() after the semantic HTML is assembled.
export async function enableMotion() {
  /** @typedef {import('../core/motion.js').Motion} Motion */
  if (Reflect.get(window, Symbol.for('singstalt.staticDocument'))) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches ||
    new URLSearchParams(location.search).get('motion') === '0';
  const fine = matchMedia('(pointer: fine)').matches;
  const easing = 'cubic-bezier(.16, 1, .3, 1)';
  /** @param {number} n @param {number} min @param {number} max */
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  /** @param {number} x @param {number} y */
  const translate = (x, y) => x + 'px ' + y + 'px';
  /** @param {number} value @param {number} target @param {number} dt @param {number} time */
  const smooth = (value, target, dt, time) => value + (target - value) * -Math.expm1(-dt / time);
  /** @param {HTMLElement} element */
  const angle = element => parseFloat(getComputedStyle(element).rotate) || 0;
  const entries = [...document.querySelectorAll('[data-motion]')].filter(element => element instanceof HTMLElement)
    .map(element => ({ element, motion: /** @type {Motion} */ (JSON.parse(element.dataset.motion ?? 'null')) }));
  if (!reduced && entries.some(({ motion }) => motion.type === 'marquee')) {
    // Start any pending font loads before measuring the width of a text strip.
    document.documentElement.getBoundingClientRect();
    if (document.fonts.status === 'loading') await document.fonts.ready;
  }

  /** @typedef {{animation:Animation,boost:number,period?:number,rate:number,onScreen:boolean}} Loop */
  /** @type {Map<Element,Loop>} */
  const loops = new Map();
  /** @type {Array<{element:HTMLElement,motion:Motion,rotate:number}>} */
  const scrollEffects = [];
  /** @type {Array<{element:HTMLElement,x:number,y:number}>} */
  const pointers = [];
  /** @type {Map<Element,() => void>} */
  const reveals = new Map();

  /** @param {Loop} loop */
  function syncLoop(loop) {
    if (loop.onScreen && !document.hidden) loop.animation.play();
    else loop.animation.pause();
  }

  const visibility = new IntersectionObserver(items => {
    for (const item of items) {
      const loop = loops.get(item.target);
      if (!loop) continue;
      loop.onScreen = item.isIntersecting && item.intersectionRatio > 0;
      // 빠르게 스크롤하다 화면 밖으로 나간 것은 가속된 속도로 굳지 않게 원래 속도로 되돌려 둔다.
      if (!loop.onScreen && loop.period === undefined && loop.rate !== 1) {
        loop.rate = 1;
        loop.animation.updatePlaybackRate(1);
      }
      syncLoop(loop);
    }
  }, { threshold: [0, 0.00001] });
  const revealObserver = new IntersectionObserver(items => {
    for (const item of items) {
      if (item.intersectionRatio < 0.2) continue;
      reveals.get(item.target)?.();
      revealObserver.unobserve(item.target);
      reveals.delete(item.target);
    }
  }, { threshold: 0.2 });

  /** @param {HTMLElement} element @param {HTMLElement} target @param {Keyframe[]} frames
   * @param {KeyframeAnimationOptions} options @param {number} boost @param {number} [period] */
  function loop(element, target, frames, options, boost, period) {
    const animation = target.animate(frames, { ...options, iterations: Infinity });
    animation.pause();
    animation.currentTime = period === undefined ? 0 : period * 2;
    loops.set(element, { animation, boost, period, rate: 1, onScreen: false });
    visibility.observe(element);
  }

  /** @param {HTMLElement} frame @param {Extract<Motion,{type:'marquee'}>} motion */
  function marquee(frame, motion) {
    // A semantic link can wrap the rendered frame's children in a visual element.
    const inner = frame.firstElementChild;
    const host = inner instanceof HTMLElement && inner.hasAttribute('data-sg-element') &&
      !inner.hasAttribute('data-node-id') ? inner : frame;
    const style = getComputedStyle(host);
    const width = style.width, height = style.height;
    const gap = parseFloat(style.columnGap) || 0;
    const children = [...host.children].filter(/** @returns {child is HTMLElement} */ child =>
      child instanceof HTMLElement && child.hasAttribute('data-node-id'));
    frame.style.overflow = 'hidden';
    host.style.overflow = 'hidden';
    let axisAligned = true;
    for (let ancestor = /** @type {HTMLElement|null} */ (host); ancestor; ancestor = ancestor.parentElement) {
      const css = getComputedStyle(ancestor);
      if (css.rotate !== 'none' || css.scale !== 'none') { axisAligned = false; break; }
    }
    const bounds = host.getBoundingClientRect();
    const left = bounds.left + (parseFloat(style.borderLeftWidth) || 0);
    const top = bounds.top + (parseFloat(style.borderTopWidth) || 0);
    const boxes = children.map(child => {
      const css = getComputedStyle(child);
      const box = axisAligned && css.rotate === 'none' ? child.getBoundingClientRect() : null;
      return { child, x: box ? box.left - left : child.offsetLeft, y: box ? box.top - top : child.offsetTop,
        w: box?.width ?? child.offsetWidth,
        width: css.width, height: css.height };
    });
    if (!boxes.length) return;
    const start = Math.min(...boxes.map(box => box.x));
    const span = Math.max(...boxes.map(box => box.x + box.w)) - start + gap;
    if (span <= 0) return;

    const track = document.createElement('div');
    track.dataset.motionTrack = '';
    Object.assign(track.style, { position: 'absolute', left: '0', top: '0', width: '0', height: '0' });
    const group = document.createElement('div');
    Object.assign(group.style, { position: 'absolute', left: start + 'px', top: '0', width: span + 'px', height: '100%' });
    track.append(group);
    host.append(track);
    for (const { child, x, y, width, height } of boxes) {
      Object.assign(child.style, { position: 'absolute', left: x - start + 'px', top: y + 'px',
        right: 'auto', bottom: 'auto', width, height });
      group.append(child);
    }
    if (style.width !== width) host.style.width = width;
    if (style.height !== height) host.style.height = height;

    const leftCopies = Math.max(0, Math.ceil(start / span));
    const rightCopies = Math.max(1, Math.ceil((2 * host.clientWidth - start) / span));
    for (let index = -leftCopies; index <= rightCopies; index++) {
      if (!index) continue;
      const copy = /** @type {HTMLElement} */ (group.cloneNode(true));
      copy.dataset.motionCopy = '';
      copy.setAttribute('aria-hidden', 'true');
      copy.inert = true;
      copy.style.left = start + index * span + 'px';
      // Preserve SVG paint references within each copy and avoid duplicate IDs.
      const ids = new Map([...copy.querySelectorAll('[id]')].map(item =>
        [item.id, item.id + '-motion-' + (frame.dataset.nodeId ?? '') + '-' + index]));
      for (const item of copy.querySelectorAll('*')) {
        item.removeAttribute('data-motion');
        for (const attr of [...item.attributes]) {
          const value = attr.name === 'id' ? ids.get(attr.value) :
            attr.name === 'href' || attr.name === 'xlink:href' ?
              (ids.has(attr.value.slice(1)) && attr.value.startsWith('#') ? '#' + ids.get(attr.value.slice(1)) : attr.value) :
              attr.value.replace(/url\((['"]?)#([\w.-]+)\1\)/g, (match, quote, id) =>
                ids.has(id) ? 'url(' + quote + '#' + ids.get(id) + quote + ')' : match);
          if (value !== undefined && value !== attr.value) attr.value = value;
        }
      }
      if (index < 0) track.prepend(copy);
      else track.append(copy);
    }
    const period = 1000 * span / motion.speed;
    const distance = translate(-span, 0);
    const frames = [{ translate: '0px' }, { translate: distance }];
    loop(frame, track, motion.reverse ? frames.reverse() : frames, { duration: period }, motion.boost, period);
  }

  /** @param {HTMLElement} element @param {HTMLElement} overlay @param {HTMLElement} host */
  function align(element, overlay, host) {
    function size() {
      const css = getComputedStyle(element);
      Object.assign(overlay.style, { left: element.offsetLeft + 'px', top: element.offsetTop + 'px',
        width: css.width, height: css.height, rotate: css.rotate });
    }
    if (element.parentElement === host) element.after(overlay);
    else host.append(overlay);
    size();
    const observer = new ResizeObserver(size);
    observer.observe(element);
    observer.observe(host);
    return observer;
  }

  /** @param {HTMLElement} element @param {Extract<Motion,{type:'reveal'}>} motion */
  function reveal(element, motion) {
    const insets = { bottom:'100% 0 0 0', top:'0 0 100% 0', left:'0 100% 0 0', right:'0 0 0 100%' };
    /** @type {Keyframe[]} */
    const frames = motion.from === 'center' ? [{ scale: '0.94', opacity: 0 }, { scale: '1', opacity: getComputedStyle(element).opacity }] :
      motion.from === 'fade' ? [{ opacity: 0 }, { opacity: getComputedStyle(element).opacity }] :
        [{ clipPath: 'inset(' + insets[motion.from] + ')' }, { clipPath: 'inset(0)' }];
    // A paused effect holds the first frame until the element enters the viewport.
    const animation = element.animate(frames, { duration: motion.duration * 1000, easing, fill: 'backwards' });
    animation.pause();
    animation.currentTime = 0;
    // The target's own clip changes its intersection area. Measure the unmasked box.
    const probe = document.createElement('span');
    probe.setAttribute('aria-hidden', 'true');
    const host = element.offsetParent;
    if (!(host instanceof HTMLElement)) { animation.cancel(); return; }
    Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', pointerEvents: 'none' });
    const observer = align(element, probe, host);
    reveals.set(probe, () => {
      observer.disconnect();
      probe.remove();
      animation.play();
    });
    revealObserver.observe(probe);
  }

  /** @param {HTMLElement} element @param {number} seconds */
  function swap(element, seconds) {
    const parent = element.parentElement;
    if (!parent) return;
    if (!parent.hasAttribute('tabindex') && !parent.querySelector('a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]')) {
      parent.tabIndex = 0;
    }
    if (!reduced) element.style.transition = 'opacity ' + seconds + 's ' + easing;
    let hovered = false, focused = false, tapped = false, touch = false;
    const update = () => element.style.setProperty('opacity', hovered || focused || tapped ? '1' : '0', 'important');
    parent.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch') { hovered = true; update(); }
    });
    parent.addEventListener('pointerleave', event => {
      if (event.pointerType !== 'touch') { hovered = false; update(); }
    });
    parent.addEventListener('pointerdown', event => { touch = event.pointerType === 'touch'; });
    parent.addEventListener('focusin', () => { focused = !touch; update(); });
    parent.addEventListener('focusout', event => {
      if (event.relatedTarget instanceof Node && parent.contains(event.relatedTarget)) return;
      focused = false;
      update();
    });
    parent.addEventListener('keydown', () => { touch = false; focused = true; update(); });
    parent.addEventListener('click', event => {
      if (event.pointerType !== 'touch') return;
      tapped = !tapped;
      update();
    });
    update();
  }

  /** @param {HTMLElement} element @param {number} initial */
  function compare(element, initial) {
    const host = element.offsetParent;
    if (!(host instanceof HTMLElement)) return;
    const overlay = document.createElement('div');
    overlay.dataset.motionCompare = '';
    Object.assign(overlay.style, { position: 'absolute', pointerEvents: 'none', visibility: getComputedStyle(element).visibility });
    const line = document.createElement('div');
    line.setAttribute('aria-hidden', 'true');
    Object.assign(line.style, { position: 'absolute', top: '0', height: '100%', width: '3px', boxSizing: 'border-box',
      borderInline: '1px solid #171717', background: '#fff', marginLeft: '-1px',
      pointerEvents: 'auto', touchAction: 'none', cursor: 'ew-resize' });
    const handle = document.createElement('div');
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', '전후 경계');
    handle.setAttribute('aria-valuemin', '0');
    handle.setAttribute('aria-valuemax', '100');
    handle.tabIndex = 0;
    handle.textContent = '←→';
    Object.assign(handle.style, { position: 'absolute', top: '50%', translate: '-50% -50%', width: '36px', height: '36px',
      border: '1px solid #171717', borderRadius: '50%', boxSizing: 'border-box', background: '#fff', color: '#171717',
      display: 'grid', placeItems: 'center', font: '14px system-ui', lineHeight: '1', userSelect: 'none',
      pointerEvents: 'auto', touchAction: 'none', cursor: 'ew-resize' });
    // The midpoint of each edge gives the drag axis even on a rotated frame.
    const edges = [0, 100].map(value => {
      const edge = document.createElement('span');
      Object.assign(edge.style, { position: 'absolute', left: value + '%', top: '50%' });
      return edge;
    });
    overlay.append(line, handle, ...edges);
    align(element, overlay, host);
    let value = initial;
    /** @param {number} next */
    function set(next) {
      value = clamp(next, 0, 100);
      const position = value + '%';
      line.style.left = handle.style.left = position;
      element.style.clipPath = 'inset(0 0 0 ' + position + ')';
      handle.setAttribute('aria-valuenow', String(value));
    }
    set(initial);
    handle.addEventListener('keydown', event => {
      const step = event.shiftKey ? 10 : 2;
      const next = { ArrowLeft: value - step, ArrowDown: value - step, ArrowRight: value + step,
        ArrowUp: value + step, Home: 0, End: 100 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      set(next);
    });
    /** @param {PointerEvent} event */
    function drag(event) {
      const [a, b] = edges.map(edge => edge.getBoundingClientRect());
      const dx = b.x - a.x, dy = b.y - a.y;
      if (dx || dy) set(Math.round(100 * ((event.clientX - a.x) * dx + (event.clientY - a.y) * dy) / (dx * dx + dy * dy)));
    }
    overlay.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag(event);
    });
    handle.addEventListener('pointermove', event => { if (handle.hasPointerCapture(event.pointerId)) drag(event); });
    handle.addEventListener('pointerup', event => { if (handle.hasPointerCapture(event.pointerId)) drag(event); });
  }

  for (const { element, motion } of entries) {
    if (motion.type === 'swap') swap(element, motion.duration);
    else if (motion.type === 'compare') compare(element, motion.value);
    else if (reduced) continue;
    else if (motion.type === 'spin') {
      const start = angle(element);
      loop(element, element, [{ rotate: start + 'deg' }, { rotate: start + (motion.reverse ? -360 : 360) + 'deg' }],
        { duration: motion.turn * 1000 }, motion.boost);
    } else if (motion.type === 'pump') {
      loop(element, element, [{ translate: '0px' }, { translate: translate(motion.x, motion.y) }],
        { duration: motion.beat * 1000, direction: 'alternate', easing: 'ease-in-out' }, motion.boost);
    } else if (motion.type === 'marquee') marquee(element, motion);
    else if (motion.type === 'reveal') reveal(element, motion);
    else if (motion.type === 'pointer') {
      if (fine) pointers.push({ element, x: motion.x, y: motion.y });
    } else scrollEffects.push({ element, motion, rotate: angle(element) });
  }

  if (!loops.size && !pointers.length && !scrollEffects.length) return;
  let time = performance.now(), lastX = scrollX, lastY = scrollY;
  let speed = 0, direction = 1, targetDirection = 1;
  let dirty = true;
  let mouseX = 0, mouseY = 0, targetX = 0, targetY = 0;
  let request = 0;

  function schedule() {
    if (!request && !document.hidden) request = requestAnimationFrame(tick);
  }

  function scrollPositions() {
    // Measure authored geometry without feeding the preceding frame's motion back into progress.
    for (const { element, motion, rotate } of scrollEffects) {
      if (motion.type === 'scrub' && motion.rotate !== undefined) element.style.rotate = rotate + 'deg';
      element.style.translate = '';
      element.style.scale = '';
    }
    const boxes = scrollEffects.map(({ element }) => element.getBoundingClientRect());
    for (const [index, { element, motion, rotate }] of scrollEffects.entries()) {
      const box = boxes[index];
      if (motion.type === 'parallax') {
        const p = clamp(1 - 2 * (box.top + box.height) / (innerHeight + box.height), -1, 1);
        element.style.translate = translate(-p * motion.x / 2, -p * motion.y / 2);
      } else if (motion.type === 'scrub') {
        const start = Math.max(0, box.top + scrollY - innerHeight);
        const end = box.bottom + scrollY;
        const q = clamp((scrollY - start) / Math.max(1, end - start), 0, 1);
        if (motion.rotate !== undefined) element.style.rotate = rotate + q * motion.rotate + 'deg';
        if (motion.x !== undefined || motion.y !== undefined) element.style.translate = translate(q * (motion.x ?? 0), q * (motion.y ?? 0));
        if (motion.scale !== undefined) element.style.scale = String(1 + q * (motion.scale - 1));
      }
    }
  }

  /** @param {number} now */
  function tick(now) {
    request = 0;
    const dt = clamp((now - time) / 1000, 0.001, 0.05);
    const dx = scrollX - lastX, dy = scrollY - lastY;
    const instantaneous = Math.hypot(dx, dy) / dt;
    speed = smooth(speed, instantaneous, dt, instantaneous > speed ? 0.06 : 0.23);
    if (dy) targetDirection = dy < 0 ? -1 : 1;
    direction = smooth(direction, targetDirection, dt, 0.08);
    if (Math.abs(direction) < 0.001) direction = 0;
    const boost = Math.min(1, speed / 1500);
    let settling = false;
    for (const item of loops.values()) {
      const { animation, period } = item;
      if (!item.onScreen) continue;
      const target = (1 + item.boost * boost) * (period === undefined ? 1 : direction);
      // A fast scroll event, or one delayed frame, cannot jerk the animation.
      const rate = item.rate + clamp(target - item.rate, -0.48, 0.48);
      if (period !== undefined && rate < 0 && Number(animation.currentTime) < period) {
        animation.currentTime = Number(animation.currentTime) + period * 2;
      }
      if (rate !== item.rate) animation.updatePlaybackRate(rate);
      item.rate = rate;
      settling ||= Math.abs(rate - target) > 0.001 || (period !== undefined && rate < 0);
    }
    if (dirty || dx || dy) {
      scrollPositions();
      dirty = false;
    }
    if (pointers.length) {
      mouseX = smooth(mouseX, targetX, dt, 0.065);
      mouseY = smooth(mouseY, targetY, dt, 0.065);
      for (const { element, x, y } of pointers) element.style.translate = translate(mouseX * x, mouseY * y);
      settling ||= Math.abs(mouseX - targetX) + Math.abs(mouseY - targetY) > 0.001;
    }
    time = now;
    lastX = scrollX;
    lastY = scrollY;
    if (settling || speed > 0.05 || Math.abs(direction - targetDirection) > 0.001) schedule();
  }

  if (pointers.length) {
    window.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      targetX = clamp(2 * event.clientX / innerWidth - 1, -1, 1);
      targetY = clamp(2 * event.clientY / innerHeight - 1, -1, 1);
      schedule();
    });
    const reset = () => { targetX = targetY = 0; schedule(); };
    window.addEventListener('pointerout', event => { if (!event.relatedTarget) reset(); });
    window.addEventListener('blur', reset);
  }
  window.addEventListener('scroll', schedule, { passive: true });
  const invalidateGeometry = () => { dirty = true; schedule(); };
  window.addEventListener('resize', invalidateGeometry);
  if (scrollEffects.length) {
    const resize = new ResizeObserver(invalidateGeometry);
    for (const { element } of scrollEffects) resize.observe(element);
    void document.fonts.ready.then(invalidateGeometry);
  }
  document.addEventListener('visibilitychange', () => {
    for (const item of loops.values()) syncLoop(item);
    time = performance.now();
    lastX = scrollX;
    lastY = scrollY;
    dirty = true;
    schedule();
  });
  schedule();
}

import { element } from './stage.js';

/** @typedef {{node:HTMLDivElement,label:HTMLSpanElement,ticks:HTMLDivElement,marks:HTMLElement[],offset:number}} Segment */

export class Timeline {
  marks = element('#marks');
  marker = document.createElement('i');
  /** @type {Segment[]} */
  segments = [];
  cursor = 0;
  live = false;

  /** @param {HTMLElement} track @param {HTMLInputElement} position */
  constructor(track, position) {
    this.marker.className = 'sg-playhead';
    this.marker.hidden = true;
    this.marks.after(this.marker);
    this.position = position;
    this.track = track;
    let pointer = -1;
    track.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !this.segments.length) return;
      pointer = event.pointerId;
      track.setPointerCapture(pointer);
      event.preventDefault();
      this.seekAt(event.clientX);
    });
    track.addEventListener('pointermove', event => {
      if (event.pointerId === pointer) this.seekAt(event.clientX);
    });
    track.addEventListener('lostpointercapture', () => { pointer = -1; });
    new ResizeObserver(() => this.layout()).observe(track);
    document.fonts.addEventListener('loadingdone', () => this.layout());
  }

  /** @param {import('../core/scene.js').Batch[]} batches */
  render(batches) {
    let offset = 0;
    this.segments = [];
    for (const { label: name, ops } of batches) {
      const count = ops.length;
      if (!count) continue;
      const node = document.createElement('div');
      node.className = 'sg-segment';
      node.style.flexGrow = String(count);
      const label = document.createElement('span');
      label.textContent = node.title = name ?? '';
      const ticks = document.createElement('div');
      ticks.className = 'sg-ticks';
      const marks = Array.from({ length: count }, () => document.createElement('i'));
      ticks.append(...marks);
      node.append(label, ticks);
      this.segments.push({ node, label, ticks, marks, offset });
      offset += count;
    }
    this.marks.replaceChildren(...this.segments.map(({ node }) => node));
    this.layout();
  }

  layout() {
    let naturalWidth = 0;
    let count = 0;
    const widths = this.segments.map(({ label, marks }) => {
      const width = label.textContent ? label.getBoundingClientRect().width : 0;
      naturalWidth += width + (width ? 12 : 0) + marks.length * 8;
      count += marks.length;
      return width;
    });
    const available = this.track.getBoundingClientRect().width;
    const gaps = Math.max(0, this.segments.length - 1);
    const dense = count > 0 && (available - 4 * gaps) / count < 4;
    // Keep room for the lines if the track is narrower than the gaps alone.
    const gap = !gaps ? 0 : dense ? (available > 4 * gaps ? 4 : available / (gaps * 2)) :
      Math.min(24, this.track.clientWidth / (gaps * 3));
    this.marks.dataset.mode = dense ? 'lines' : 'ticks';
    this.marks.style.setProperty('--segment-gap', gap + 'px');
    this.marks.style.width = dense ? '100%' : Math.ceil(naturalWidth + gap * gaps) + 'px';
    for (const [index, segment] of this.segments.entries()) {
      segment.label.toggleAttribute('data-fit', widths[index] > 0 && segment.node.clientWidth >= widths[index] + 24);
    }
    this.update(this.cursor, this.live);
  }

  /** @param {number} x */
  seekAt(x) {
    for (const { node, ticks, marks, offset } of this.segments) {
      if (x > node.getBoundingClientRect().right) continue;
      const area = ticks.getBoundingClientRect();
      const step = Math.floor((x - area.left) / area.width * marks.length) + 1;
      this.seek(offset + (x <= area.left ? 0 : Math.min(marks.length, step)));
      return;
    }
    this.seek(Number(this.position.max));
  }

  /** @param {number} index */
  seek(index) {
    if (index === Number(this.position.value)) return;
    this.position.value = String(index);
    this.position.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** @param {number} cursor @param {boolean} live */
  update(cursor, live) {
    this.cursor = cursor;
    this.live = live;
    const dense = this.marks.dataset.mode === 'lines';
    const current = this.segments.find(segment => cursor > segment.offset && cursor <= segment.offset + segment.marks.length);
    for (const segment of this.segments) {
      segment.node.classList.toggle('is-current', live && segment === current);
      if (dense) {
        const past = Math.max(0, Math.min(segment.marks.length, cursor - segment.offset));
        segment.ticks.style.setProperty('--segment-progress', past / segment.marks.length * 100 + '%');
        continue;
      }
      for (const [index, mark] of segment.marks.entries()) {
        const step = segment.offset + index + 1;
        mark.classList.toggle('is-past', step <= cursor);
        mark.classList.toggle('is-latest', live && step === cursor);
      }
    }
    this.marker.hidden = !this.segments.length || (live && (!dense || !current));
    this.marker.classList.toggle('is-latest', live && dense && Boolean(current));
    this.placeMarker();
  }

  placeMarker() {
    if (this.marker.hidden) return;
    const cursor = Number(this.position.value);
    const selected = this.segments.find(({ offset, marks }) => cursor > offset && cursor <= offset + marks.length);
    const track = this.track.getBoundingClientRect();
    let point = this.segments[0]?.ticks.getBoundingClientRect().left;
    if (selected && this.marks.dataset.mode === 'lines') {
      const area = selected.ticks.getBoundingClientRect();
      const step = cursor - selected.offset - (this.live ? .5 : 0);
      point = area.left + area.width * step / selected.marks.length - 1;
    } else if (selected) {
      const tick = selected.marks[cursor - selected.offset - 1].getBoundingClientRect();
      point = tick.x + (cursor === Number(this.position.max) ? 7 : .5);
    }
    if (point !== undefined) this.marker.style.left = Math.max(0, Math.min(track.width - 1, point - track.left)) + 'px';
  }
}

import './ui-motion.js';
import { isTrashed, showTrashed } from './document-status.js';

const stage = document.querySelector('.sg-prototype-stage');
const frame = stage?.querySelector('iframe');
if (stage && frame) {
  const width = Number(frame.width), height = Number(frame.height);
  const observer = new ResizeObserver(([{ contentRect }]) => {
    const scale = Math.max(0.01, Math.min((contentRect.width - 32) / width, (contentRect.height - 32) / height));
    frame.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
  });
  observer.observe(stage);
  const [, , id] = location.pathname.split('/');
  async function check() {
    if (await isTrashed(id)) { observer.disconnect(); showTrashed(); }
    else setTimeout(check, 1000);
  }
  void check();
}


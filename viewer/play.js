import './ui-motion.js';
import { isTrashed, showTrashed } from './document-status.js';

const stage = document.querySelector('.sg-prototype-stage');
const frame = stage?.querySelector('iframe');
if (stage && frame) {
  const width = Number(frame.width), height = Number(frame.height);
  const observer = new ResizeObserver(([{ contentRect }]) => {
    const { width: stageWidth, height: stageHeight } = contentRect;
    if (!stageWidth || !stageHeight) return;
    // 화면 한 장: 휴대폰 폭이면 휴대폰 한 화면, 그 밖에는 무대와 같은 비율.
    const screenH = Math.round(width * (width < 600 ? 2.165 : stageHeight / stageWidth));
    // 한 장보다 조금 긴 프레임(1.3배까지)은 전체를 줄여서 보여 준다. 그보다 긴 페이지만 한 장 높이로 잘라 스크롤한다.
    const visibleH = Math.max(1, height <= screenH * 1.3 ? height : screenH);
    const scale = Math.max(0.01, Math.min((stageWidth - 32) / width, (stageHeight - 32) / visibleH));
    frame.height = String(visibleH);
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


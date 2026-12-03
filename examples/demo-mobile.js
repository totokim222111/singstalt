import { fileURLToPath } from 'node:url';
import { startServer, closeOnSignal } from '../server/index.js';
import { roots } from '../core/scene.js';

const sample = fileURLToPath(new URL('../test/fixtures/coffee/sample.png', import.meta.url));
const cards = [
  { name: '이번 달 원두', tag: '12월의 브루레터', heading: '이번 달 원두는\n로스터가 고릅니다', link: '이번 달 원두 보기', accent: '#224cbf',
    region: { x: 1636, y: 140, w: 780, h: 1688 }, crop: { x: 0, y: 24, w: 390, h: 304 },
    notes: ['에티오피아 구지 함벨라', '살구 · 재스민 · 꿀', '별 로스터스 · 제주 서귀포'] },
  { name: '로스터리', tag: '로스터의 편지', heading: '로스팅한 날부터\n사흘 안에 도착', link: '참여 로스터리 보기', accent: '#315f50',
    region: { x: 2148, y: 260, w: 780, h: 1688 }, crop: { x: 0, y: 56, w: 390, h: 304 },
    notes: ['이번 달의 로스터', '별 로스터스', '제주 서귀포에서 굽습니다'] },
  { name: '구독', tag: '매달 한 봉지', heading: '나의 첫 원두\n지금 시작하기', link: '첫 달 9,900원으로 시작', accent: '#925738',
    region: { x: 2012, y: 340, w: 780, h: 1688 }, crop: { x: 0, y: 540, w: 390, h: 304 },
    notes: ['브루레터 원두 구독', '200g · 한 달 분량', '로스팅 뒤 3일 안에 배송'] }
];

/** @param {string} parent @param {typeof cards[number]} card */
function mobileOps(parent, card) {
  const { accent } = card;
  const ink = '#182522', muted = '#475650', paper = '#f5f4ef', line = '#d1d4cc';
  /** @param {string} type @param {string} name @param {Record<string,unknown>} props */
  const item = (type, name, props) => ({ op: 'create', node: { parent, type, name, ...props } });
  /** @param {string} content @param {number} x @param {number} y @param {number} size @param {number} weight @param {string} [color] @param {number} [lineHeight] */
  const text = (content, x, y, size, weight, color = ink, lineHeight = size * 1.2) =>
    item('text', content.split('\n')[0], { text: content, font: 'Pretendard', x, y, size, weight, color, lineHeight });
  /** @param {string} name @param {number} x @param {number} y @param {number} w @param {number} h @param {string} fill */
  const rect = (name, x, y, w, h, fill) => item('rect', name, { x, y, w, h, fill });
  return [
    { op: 'update', id: parent, props: { fill: paper } },
    text('브루레터', 24, 26, 20, 820),
    item('icon', 'menu', { x: 342, y: 26, w: 22, h: 22, color: ink }),
    rect('머리글 구분선', 24, 64, 342, 1, line),
    text(card.tag, 24, 89, 14, 720, accent),
    text(card.heading, 24, 119, 36, 820, ink, 42),
    rect('사진 바탕', 24, 222, 342, 276, '#dbded6'),
    text('산지에서 온 이달의 원두', 24, 504, 13, 650, muted),
    item('image', '원두 사진', { x: 24, y: 222, w: 342, h: 276, fromSample: card.crop }),
    rect('상세 구분선', 24, 547, 342, 1, line),
    text(card.notes[0], 24, 568, 22, 800),
    text(card.notes[1], 24, 601, 16, 660),
    text(card.notes[2], 24, 629, 14, 500, muted),
    rect('구독 바로가기', 24, 677, 342, 44, accent),
    text(card.link, 38, 690, 15, 720, '#ffffff'),
    item('icon', 'arrow-right', { x: 329, y: 690, w: 18, h: 18, color: '#ffffff' }),
    rect('탐색 구분선', 0, 759, 390, 1, line),
    item('icon', 'coffee', { x: 54, y: 777, w: 20, h: 20, color: accent }),
    item('icon', 'store', { x: 185, y: 777, w: 20, h: 20, color: muted }),
    item('icon', 'package', { x: 316, y: 777, w: 20, h: 20, color: muted }),
    text('이달의 원두', 35, 804, 12, 670, accent),
    text('로스터리', 174, 804, 12, 570, muted),
    text('구독 안내', 303, 804, 12, 570, muted)
  ];
}

/** @param {Parameters<typeof startServer>[0]} [options] */
export async function startMobileDemo(options = { port: 0 }) {
  const app = await startServer(options);
  try {
    const id = 'demo-mobile';
    const document = { preset: /** @type {const} */ ('mobile'), tokens: { unit: 1 } };
    if (!app.store.entries.has(id)) {
      await app.service.createDocument({ ...document, name: cards[0].name }, { id, speed: 2 });
    }
    const entry = app.store.get(id);
    if (entry.initial.frame.name !== cards[0].name || entry.initial.frame.w !== 390 || entry.initial.frame.h !== 844) {
      throw new Error('demo-mobile ID가 다른 문서에서 사용 중입니다.');
    }
    for (const [index, card] of cards.entries()) {
      if (!roots(entry.scene)[index]) await app.service.createFrame(entry, { name: card.name, preset: 'mobile' });
    }
    const frames = roots(entry.scene);
    for (const [index, card] of cards.entries()) {
      const frame = frames[index].id;
      if (!entry.samples[frame]) await app.service.setSample(entry, sample, frame, card.region);
      if (!entry.batches.some(batch => batch.label === card.name)) {
        await app.service.applyOps(entry, mobileOps(frame, card), card.name);
      }
    }
    app.service.setStatus(entry, '모바일 3화면 · 원두, 로스터리, 구독');
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const app = await startMobileDemo({ port: Number(process.env.SINGSTALT_PORT ?? 0) });
  closeOnSignal(app);
  console.log('싱스탈트 모바일 데모 ' + app.origin + '/d/demo-mobile');
}

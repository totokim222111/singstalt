import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { startServer, closeOnSignal } from '../server/index.js';

/** @typedef {{document:Parameters<ReturnType<typeof import('../server/service.js').makeService>['createDocument']>[0],
 * sample:string,status:string,batches:Array<{label:string,ops:Array<Record<string,unknown>>}>}} Demo */

export async function loadDemo() {
  const fixture = /** @type {Demo} */ (JSON.parse(await readFile(new URL('./demo.ops.json', import.meta.url), 'utf8')));
  return { ...fixture, sample: fileURLToPath(new URL('../' + fixture.sample, import.meta.url)) };
}

/** @param {Parameters<typeof startServer>[0]} [options] */
export async function startDemo(options) {
  const fixture = await loadDemo();
  const app = await startServer(options);
  try {
    if (!app.store.entries.has('demo')) await app.service.createDocument(fixture.document, { id: 'demo', speed: 2 });
    const entry = app.store.get('demo');
    if (entry.initial.speed !== 2 || entry.initial.document.name !== fixture.document.name) {
      throw new Error('demo ID가 다른 문서에서 사용 중입니다.');
    }
    if (!entry.samples[entry.scene.document.root]) await app.service.setSample(entry, fixture.sample);
    app.service.setStatus(entry, fixture.status);
    // Earlier fixture batches already resolved their local names to persistent node IDs.
    const refs = new Map();
    for (const [index, batch] of fixture.batches.entries()) {
      const ops = resolveEarlierRefs(batch.ops, refs);
      if (entry.batches.length <= index) await app.service.applyOps(entry, ops, batch.label);
      if (batch.label !== entry.batches[index].label || batch.ops.length !== entry.batches[index].ops.length) break;
      for (const [i, op] of batch.ops.entries()) {
        const stored = entry.batches[index].ops[i];
        if (typeof op.ref === 'string' && stored.op === 'create') refs.set('$' + op.ref, stored.node.id);
      }
    }
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}

/** @param {Demo['batches'][number]['ops']} ops @param {Map<string,string>} refs */
export function resolveEarlierRefs(ops, refs) {
  return ops.map(op => {
    if (op.op !== 'create' || !op.node || typeof op.node !== 'object') return op;
    const node = /** @type {{parent?:string}} */ (op.node);
    return { ...op, node: { ...node, parent: node.parent && (refs.get(node.parent) ?? node.parent) } };
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const app = await startDemo();
  closeOnSignal(app);
  console.log('싱스탈트 데모 ' + app.origin + '/d/demo');
}

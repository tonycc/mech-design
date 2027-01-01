// pnpm dev --demo 用的内容：本机的样板（有的话）加上虚构品类
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addTerms, applyChanges, buildLibrary, type Changes, contentAfter, editTerms, errorsIn, type Library, listErrors, readLibrary, samplesIn } from '@mech-design/wiki-compiler';
import type { PatentRecord } from '@mech-design/shared';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** choice 是两件只差“或”与“和”的虚构专利，用来演示比对，要和前一个叠在一起读 */
const DEMO = ['tests/fixtures/library', 'tests/fixtures/choice'].map((dir) => join(ROOT, dir));

/** 虚构品类另加一个零件的两个名称，用来演示标准用语和拆开 */
function withDemoTerm(library: Library): Library {
  const changes: Changes = new Map();
  addTerms(library, changes, 'demo-hinge', [{ id: 'conical_pin_tip', kind: '零件', name: '圆锥销尖', synonyms: [], includes: [], key: true }, { id: 'pin_cone', kind: '零件', name: '锥形销尖', synonyms: [], includes: [], key: true }]);
  editTerms(library, changes, 'demo-hinge', (terms) => terms.map((t) => (t.id === 'pin_cone' ? { ...t, same_as: 'conical_pin_tip' } : t)));
  const patent = contentAfter<PatentRecord>(changes, library, 'patent', 'US90000001')!;
  const independent_claims = patent.independent_claims.map((c) => ({ ...c, elements: c.elements.map((e) => ({ ...e, structure_terms: e.structure_terms.map((t) => (t === 'tapered_pin_end' && e.structure_terms.includes('pin_joins_leaves') ? 'conical_pin_tip' : t)) })) }));
  changes.set('patent/US90000001', { kind: 'patent', id: 'US90000001', domainId: 'demo-hinge', content: { ...patent, independent_claims } });
  return applyChanges(library, changes);
}

/** 每次启动都换成这一份，页面上的改动不保留。root 是原件所在的目录 */
export function demoLibrary(root: string): Library {
  const files = mkdtempSync(join(tmpdir(), 'mech-demo-'));
  try {
    for (const from of [samplesIn(ROOT), ...DEMO]) for (const part of ['common', 'domains']) {
      if (existsSync(join(from, part))) cpSync(join(from, part), join(files, part), { recursive: true, filter: (path) => !/[\\/]raw$/.test(path) });
    }
    const read = readLibrary(files);
    const library = withDemoTerm(buildLibrary(root, read.records.values()));
    const errors = [...read.issues, ...errorsIn(library)];
    if (errors.length) throw new Error(`演示内容不合格：\n${listErrors(errors)}`);
    return library;
  } finally {
    rmSync(files, { recursive: true, force: true });
  }
}

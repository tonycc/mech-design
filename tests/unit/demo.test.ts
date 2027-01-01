import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { demoLibrary } from '../../scripts/demo-library.ts';

it('演示内容合格：样板、虚构品类、两件比对用的专利和同一个零件的两个名称都在，不往原件目录写文件', () => {
  const root = mkdtempSync(join(tmpdir(), 'mech-demo-test-'));
  try {
    const { records, vocabularies } = demoLibrary(root);
    for (const id of ['US90000001', 'US90000011', 'GB9000012.3']) expect(records.has(`patent/${id}`)).toBe(true);
    expect(vocabularies.get('demo-hinge')!.terms.find((t) => t.id === 'pin_cone')?.same_as).toBe('conical_pin_tip');
    expect(readdirSync(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import type { Api } from '@mech-design/server';

/** “待处理”的各类连着排，合起来分页。at 是链接里用的编号：每条一个，补标的另有整个品类的，指到它的第一个家族 */
export const pendingOf = ({ kinds, slots, conclusions, split, missing, labels }: Api['review']) => [
  ...kinds.map((k) => ({ type: 'kinds' as const, at: [`kinds-${k.docId}`], item: k })),
  ...slots.map((u) => ({ type: 'slots' as const, at: [`slots-${u.familyId}`], item: u })),
  ...conclusions.map((c) => ({ type: 'conclusions' as const, at: [`conclusion-${c.id}`], item: c })),
  ...split.map((p) => ({ type: 'split' as const, at: [`split-${p.docId}`], item: p })),
  ...missing.map((m) => ({ type: 'missing' as const, at: [`missing-${m.docId}`], item: m })),
  ...labels.flatMap((l) => l.families.map((family) => ({ type: 'labels' as const, at: [`label-${l.domain}-${family.familyId}`, `labels-${l.domain}`], item: { label: l, family } }))),
];

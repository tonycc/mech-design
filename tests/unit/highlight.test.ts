import { expect, it } from 'vitest';
import { excerpt, markWords } from '@mech-design/shared';

const hits = (text: string, words: string[]) => markWords(text, words).filter((p) => p.hit).map((p) => p.text);

it('原文里的换行、横线写法和看不见的字符不影响标出命中', () => {
  expect(hits('a pivot\n pin and a pivot\u2010pin', ['pivot pin', 'pivot-pin'])).toEqual(['pivot\n pin', 'pivot\u2010pin']);
  expect(hits('销\u200b轴連接', ['销轴'])).toEqual(['销\u200b轴']);
});
it('全角与半角、合写与拆写的字算同一个字，标出的仍是原文', () => {
  expect(hits('前記第１軸受は', ['第1軸受'])).toEqual(['第１軸受']);
  expect(excerpt('ＰＩＮ', ['pin'])).toBe('ＰＩＮ');
  expect(hits('ﾍﾞｱﾘﾝｸﾞ', ['ベアリング'])).toEqual(['ﾍﾞｱﾘﾝｸﾞ']);
  expect(hits('핀'.normalize('NFD'), ['핀'])).toEqual(['핀'.normalize('NFD')]);
  expect(hits('厚さ5㎜', ['5mm'])).toEqual(['5㎜']);
});
it('长的叫法优先，不分大小写，特殊符号按原样找', () => {
  expect(hits('Pivot Pin', ['pin', 'pivot pin'])).toEqual(['Pivot Pin']);
  expect(hits('gap (0.05) x', ['(0.05)'])).toEqual(['(0.05)']);
});
it('分段拼起来等于原文；没有词时整段不标', () => {
  const text = 'two leaves and a pin';
  expect(markWords(text, ['pin', 'leaves']).map((p) => p.text).join('')).toBe(text);
  expect(markWords(text, [])).toEqual([{ text, hit: false }]);
});
it('截取命中处的前后文；对不上时返回 null', () => {
  expect(excerpt(`${'a'.repeat(80)}pin${'b'.repeat(200)}`, ['pin'])).toBe(`…${'a'.repeat(50)}pin${'b'.repeat(127)}…`);
  expect(excerpt('two leaves', ['pin'])).toBeNull();
});

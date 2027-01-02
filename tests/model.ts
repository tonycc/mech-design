/** 虚构的大模型：整条权利要求作一个要件，用语是新的 */
export class Model {
  /** 这些文字出现在提问里时答错 */
  wrong: string | undefined;
  /** 从第几次调用起连不上 */
  downFrom = Infinity;
  /** 按步骤和原文决定这一次怎么答，优先于正常回答 */
  special: ((step: string, prompt: string) => Response | undefined) | undefined;
  asked: { step: string; model: string; prompt: string }[] = [];
  readonly fetch = (async (_: unknown, init: RequestInit) => {
    const { model, messages } = JSON.parse(String(init.body)) as { model: string; messages: { content: string }[] };
    const [system, prompt] = [messages[0]!.content, messages[1]!.content];
    const step = /"groups"/.test(system) ? 'part_merge' : /"pairs"/.test(system) ? 'part_review' : /"reviews"/.test(system) ? 'knowledge_review' : /"arounds"/.test(system) ? 'arounds' : /"conclusions"/.test(system) ? 'knowledge' : /"claims"|"fixes"/.test(system) ? 'split' : /"summary":/.test(system) ? 'summary' : /一条中文摘要/.test(system) ? 'summary_review' : 'review';
    this.asked.push({ step, model, prompt });
    if (this.asked.length >= this.downFrom) return new Response('', { status: 500 });
    const special = this.special?.(step, prompt);
    if (special) return special;
    const answer = step === 'part_merge' ? { groups: [] } : step === 'part_review' ? { pairs: [] } : step === 'knowledge' ? { conclusions: [] } : step === 'knowledge_review' ? { reviews: [...prompt.matchAll(/"id": "(K\d+)"/g)].map((m) => ({ id: m[1], supported: true, problem: '' })) }
      : step === 'arounds' ? { arounds: [...prompt.matchAll(/"id": "(T\d+)"/g)].map((m) => ({ id: m[1], skip: true })) }
      : step === 'summary' ? { summary: '铰链的页板和销轴' } : step === 'summary_review' ? { ok: true, problem: '' }
      // 只改退回的几个要件：引文照抄提问里给出的
      : /"fixes"/.test(system) ? { fixes: (JSON.parse(prompt.slice(prompt.indexOf('['), prompt.lastIndexOf(']') + 1)) as { id: string; quote: string; problem?: string }[]).filter((x) => x.problem).map((x) => ({ id: x.id, elements: [{ quote: x.quote, feature: '铰链有两片页板和油杯', terms: ['two_leaves', 'cup'] }] })), new_terms: [{ id: 'cup', kind: '零件', name: '油杯' }] }
      : step === 'review' ? { elements: [...prompt.matchAll(/"id": "([^"]+)"/g)].map((m) => ({ id: m[1], ok: true })) }
      : {
          claims: this.wrong && prompt.includes(this.wrong) ? [] : [...prompt.matchAll(/【权利要求 (\d+)】\n(.+)/g)].map((m) => ({ claim_no: Number(m[1]), elements: [{ quote: m[2], feature: '铰链有两片页板和油杯', terms: ['two_leaves', 'cup'] }] })),
          new_terms: [{ id: 'cup', kind: '零件', name: '油杯' }],
        };
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] });
  }) as typeof fetch;
}

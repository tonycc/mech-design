// 从别处点进来时，滚动到要看的那一条

import { nextTick, type Ref, watch } from 'vue';
import { useRoute } from 'vue-router';

/** 表格要过几帧才画出各行，等页面高度连着几帧不变；最多等 30 帧 */
async function settled() {
  let height = -1;
  for (let frames = 0, same = 0; frames < 30 && same < 3; frames++) {
    await new Promise(requestAnimationFrame);
    const now = document.documentElement.scrollHeight;
    same = now === height ? same + 1 : 0;
    height = now;
  }
}
/** 地址里写明 at 的，内容读到后滚动到那一条，元素的 id 与它相同；同一条只滚动一次 */
export function useSought(data: Ref<unknown>) {
  const route = useRoute();
  let sought = '';
  watch([data, () => route.query.at], async () => {
    const at = String(route.query.at ?? '');
    if (!data.value || at === sought) return;
    sought = at;
    if (!at) return;
    await nextTick();
    await settled();
    document.getElementById(at)?.scrollIntoView({ block: 'center' });
  });
}

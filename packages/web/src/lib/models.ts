import { isSameModel, type ModelStep, REVIEW_OF } from '@mech-design/shared/model';
import type { Api } from './api.ts';

type Models = Api['models']['models'];
type Steps = Partial<Record<ModelStep, number | null>>;
export const chosenModel = (models: Models, steps: Steps, step: ModelStep) => models.find((m) => m.id === steps[step]);
/** 复核与它复核的步骤用了同一个模型 */
export const reviewsItself = (models: Models, steps: Steps, step: ModelStep) => {
  const own = chosenModel(models, steps, step);
  return Boolean(own && REVIEW_OF[step]?.some((s) => { const other = chosenModel(models, steps, s); return other && isSameModel(own, other); }));
};

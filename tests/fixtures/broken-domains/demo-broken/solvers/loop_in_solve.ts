import type { Solve } from '@mech-design/shared';

export const solve: Solve = () => {
  let gap = 1;
  while (gap !== 0.05) gap = 1 - gap;
  return { clearance: gap };
};

import type { Solve } from '@mech-design/shared';

export const solve: Solve = ({ pin_diameter, hole_diameter }) => ({ clearance: Number(hole_diameter) - Number(pin_diameter) });

/**
 * Product lines: the tabs on the Rankings page. A product belongs to the first
 * line whose code prefix its code starts with; anything new goes in "Other"
 * until it's added here.
 */
export const LINES = [
  { id: 'edible', label: 'Edible gold & silver', prefixes: ['EGLS', 'ESLS', 'EGF'] },
  { id: 'leaf', label: 'Craft leaf', prefixes: ['GLS', 'SLS', 'RGLS'] },
  { id: 'nail', label: 'Nail foil', prefixes: ['NFW'] },
  { id: 'garland', label: 'Garland', prefixes: ['SCG'] },
];
export const OTHER = { id: 'other', label: 'Other', prefixes: [] };

/** The line a product code belongs to. */
export function lineOf(code) {
  const c = String(code || '').toUpperCase();
  return LINES.find((l) => l.prefixes.some((p) => c.startsWith(p))) || OTHER;
}

export const lineById = (id) => [...LINES, OTHER].find((l) => l.id === id) || null;

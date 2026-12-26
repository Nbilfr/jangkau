import type { Op } from './scenario.ts';

/** Batas yang sama dipakai formulir di klien dan pemeriksaan di server. */
export const LIMITS = { points: 40, lines: 12, headway: [60, 7200], speed: [10, 120], title: 80, batch: 50, log: 2000 } as const;

export interface Envelope { id: string; op: Op }
export interface Logged extends Envelope { urut: number }

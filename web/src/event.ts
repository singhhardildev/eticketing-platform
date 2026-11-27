/**
 * The event this demo sells. Prices, quotas and stock always come from the ticket service;
 * this file only holds presentation: the event's name and the copy and colour for each tier.
 */
export const EVENT = {
  name: 'Mirage Nights',
  city: 'Dubai',
  date: 'Sat 19 Dec 2026',
  time: '20:00',
} as const;

export type TierStyle = { tone: string; perks: string[]; entry: string };

const TIERS: Record<string, TierStyle> = {
  GOLD: {
    tone: 'gold',
    perks: ['General admission', 'Standing floor', 'Mobile e-ticket'],
    entry: 'General admission · Floor',
  },
  PREMIUM: {
    tone: 'premium',
    perks: ['Reserved seat', 'Closer to the stage', 'Fast-track entry'],
    entry: 'Reserved seat · Fast track',
  },
  VIP: {
    tone: 'vip',
    perks: ['Front rows', 'Lounge access', 'Dedicated entrance'],
    entry: 'Front rows · Lounge',
  },
};

const FALLBACK: TierStyle = { tone: 'gold', perks: [], entry: 'Admission' };

export function tierStyle(code: string): TierStyle {
  return TIERS[code] ?? FALLBACK;
}

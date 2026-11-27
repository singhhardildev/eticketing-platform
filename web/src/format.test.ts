import { describe, expect, it } from 'vitest';
import { luhnValid, money, shortId } from './format';

describe('format helpers', () => {
  it('formats minor units as AED', () => {
    expect(money(70000)).toMatch(/AED\s?700\.00/);
    expect(money(5)).toMatch(/AED\s?0\.05/);
  });
  it('checks card numbers like the payment service', () => {
    expect(luhnValid('4242424242424242')).toBe(true);
    expect(luhnValid('4242424242424241')).toBe(false);
    expect(luhnValid('42')).toBe(false);
  });
  it('shortens long ids', () => {
    expect(shortId('0190f0f0-0000-7000-8000-000000000001')).toBe('0190f0f0…0001');
  });
});

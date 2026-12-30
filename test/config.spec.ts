import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config';

const ratesFile = (rates: object) => {
  const file = join(mkdtempSync(join(tmpdir(), 'rates-')), 'rates.json');
  writeFileSync(file, JSON.stringify(rates));
  return file;
};

test('empty variables mean the defaults', () => {
  expect(loadConfig({ PORT: '', TOURNAMENT_START: '', TOURNAMENT_END: '' })).toMatchObject({ port: 3000, start: '-infinity', end: 'infinity' });
});

test.each([
  ['a date without a time zone', { TOURNAMENT_END: '2026-06-01' }],
  ['a rate as a number', { RATES_FILE: ratesFile({ USD: 1 }) }],
  ['a zero rate', { RATES_FILE: ratesFile({ USD: '0.00' }) }],
])('a mistake stops the service at start: %s', (_, env) => {
  expect(() => loadConfig(env)).toThrow();
});

test('the currency in the rates file may be in small letters, like in events', () => {
  expect(loadConfig({ RATES_FILE: ratesFile({ usd: '1' }) }).rates).toEqual({ USD: '1' });
});

import { describe, expect, it } from 'vitest';
import { helloText } from '../client/src/hello';

describe('saying hello', () => {
  it('has a greeting ready, by name when it has one', () => {
    expect(helloText('Murmel')).toBe('Hello, Murmel!');
    expect(helloText('  Murmel ')).toBe('Hello, Murmel!');
    expect(helloText('')).toBe('Hello!');
    expect(helloText(undefined)).toBe('Hello!');
  });

  it('fits in a message', () => {
    expect(helloText('x'.repeat(40)).length).toBeLessThanOrEqual(280); // the message box's limit
  });
});

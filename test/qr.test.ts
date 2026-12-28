// The QR code of Ava's address (web/src/qr.ts). Codes of every size were read back by a real reader when it was written:
// the drawings are frozen here, so that a change that would make them unreadable is noticed.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { qrCode } from '../web/src/qr.ts';

const draw = (text: string) => qrCode(text).map((row) => row.map((dark) => (dark ? '#' : '.')).join(''));

test('a square with its three corner marks, the size following the text', () => {
  const lines = draw('https://ava.example.org/#/start/phone');
  assert.equal(lines.length, 29);
  assert.ok(lines.every((line) => line.length === 29));
  const mark = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];
  assert.deepEqual(lines.slice(0, 7).map((line) => line.slice(0, 7)), mark);
  assert.deepEqual(lines.slice(0, 7).map((line) => line.slice(-7)), mark);
  assert.deepEqual(lines.slice(-7).map((line) => line.slice(0, 7)), mark);
  // Version 1 (14 bytes) to version 10 (213 bytes): 21 to 57 cells wide.
  assert.equal(draw('x'.repeat(14)).length, 21);
  assert.equal(draw('x'.repeat(15)).length, 25);
  assert.equal(draw('x'.repeat(213)).length, 57);
  assert.throws(() => qrCode('x'.repeat(214)));
});

test('the drawings read back by a phone do not change', () => {
  const hash = (text: string) => crypto.createHash('sha256').update(draw(text).join('\n')).digest('hex').slice(0, 16);
  assert.deepEqual(['https://ava.example.org/#/start/phone', 'x'.repeat(100), 'é'.repeat(80)].map(hash), ['e95f96026002092e', '79076e2d3a0990ae', '4f60467ad87b3b00']);
});

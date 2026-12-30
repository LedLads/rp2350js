import { describe, expect, it } from 'vitest';
import { RP2350 } from '../rp2350';

const WORD = 0x400e0040;
const WRITE_ONCE0 = 0x400e0800;
const XOR = 0x1000;
const SET = 0x2000;
const CLR = 0x3000;

function setup(value: number) {
  const chip = new RP2350();
  chip.writeUint32(WORD, value);
  return { chip, word: () => chip.readUint32(WORD) >>> 0 };
}

// Boot RAM has byte strobes, unlike registers, which take narrow data in all byte lanes
describe('RP2350 boot RAM', () => {
  it.each([0, 1, 2, 3])('changes one byte through the atomic aliases (byte %i)', (byte) => {
    const { chip, word } = setup(0x3c3c3c3c);
    const lane = (value: number) =>
      ((0x3c3c3c3c & ~(0xff << (8 * byte))) | (value << (8 * byte))) >>> 0;
    chip.writeUint8(WORD + XOR + byte, 0xf0);
    expect(word()).toBe(lane(0xcc));
    chip.writeUint8(WORD + SET + byte, 0x03);
    expect(word()).toBe(lane(0xcf));
    chip.writeUint8(WORD + CLR + byte, 0xc1);
    expect(word()).toBe(lane(0x0e));
  });

  it.each([0, 2])('changes one halfword through the atomic aliases (byte %i)', (byte) => {
    const { chip, word } = setup(0x3c3c3c3c);
    const lane = (value: number) =>
      byte ? ((value << 16) | 0x3c3c) >>> 0 : (0x3c3c0000 | value) >>> 0;
    chip.writeUint16(WORD + XOR + byte, 0xff00);
    expect(word()).toBe(lane(0xc33c));
    chip.writeUint16(WORD + SET + byte, 0x0003);
    expect(word()).toBe(lane(0xc33f));
    chip.writeUint16(WORD + CLR + byte, 0x8001);
    expect(word()).toBe(lane(0x433e));
  });

  it('changes a whole word through the atomic aliases', () => {
    const { chip, word } = setup(0x3c3c3c3c);
    chip.writeUint32(WORD + XOR, 0xff0000ff);
    expect(word()).toBe(0xc33c3cc3);
    chip.writeUint32(WORD + SET, 0x00030000);
    expect(word()).toBe(0xc33f3cc3);
    chip.writeUint32(WORD + CLR, 0x80000001);
    expect(word()).toBe(0x433f3cc2);
  });

  it('changes one byte or halfword at the normal address', () => {
    const { chip, word } = setup(0x3c3c3c3c);
    chip.writeUint8(WORD + 1, 0x81);
    expect(word()).toBe(0x3c3c813c);
    chip.writeUint16(WORD + 2, 0x8765);
    expect(word()).toBe(0x8765813c);
  });

  it('sets bits of a write-once register with a narrow write to the SET alias', () => {
    const { chip } = setup(0);
    chip.writeUint8(WRITE_ONCE0 + SET + 3, 0x80);
    chip.writeUint16(WRITE_ONCE0 + SET, 0x0001);
    expect(chip.readUint32(WRITE_ONCE0) >>> 0).toBe(0x80000001);
  });
});

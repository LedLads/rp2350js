import { describe, expect, it } from 'vitest';
import { RP2350 } from '../rp2350';

// Expected values are from the RP2350 datasheet (sections 4.4.1, 5.1.19 and 12.14.4).

const QMI = 0x400d0000;
const QMI_DIRECT_CSR = QMI + 0x00;
const QMI_DIRECT_TX = QMI + 0x04;
const QMI_DIRECT_RX = QMI + 0x08;
const ATRANS0 = QMI + 0x34;
const STREAM_ADDR = 0x400c8014;
const STREAM_CTR = 0x400c8018;
const AUX_STREAM = 0x50500000;
const DMA = 0x50000000;
const RAM = 0x20000000;

const FLASH = 0x10000000;
const PSRAM = 0x11000000;
const UNCACHED = 0x04000000;
const MAINTENANCE = 0x08000000;
const UNTRANSLATED = 0x0c000000;
const KB = 1024;
const MB = 1024 * KB;

const NOP = 0x0001; // on both architectures
const BUS_ERROR = /outside of its ATRANS window/;

const atrans = (base: number, size: number) => ((size / (4 * KB)) << 16) | (base / (4 * KB));

function setup(coreArch: 'arm' | 'riscv' = 'arm', options = {}) {
  const chip = new RP2350({ coreArch, ...options });
  chip.logger.warn = () => undefined;
  chip.currentCore = 0;
  // Every flash and PSRAM word holds its own offset, the PSRAM's with the top bit set
  for (let i = 0; i < chip.flash32.length; i++) chip.flash32[i] = i * 4;
  for (let i = 0; i < chip.psram32.length; i++) chip.psram32[i] = 0x80000000 + i * 4;
  const map = (window: number, base: number, size: number) =>
    chip.writeUint32(ATRANS0 + window * 4, atrans(base, size));
  const run = (cycles: number) => {
    for (let i = 0; i < cycles; i++) {
      chip.core[0].addCycles(1);
      chip.stepThings(1);
    }
  };
  return { chip, map, run };
}

describe('RP2350 QMI address translation', () => {
  it('maps every window 1:1 after reset', () => {
    const { chip } = setup();
    const registers = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => chip.readUint32(ATRANS0 + i * 4));
    const oneToOne = [0x04000000, 0x04000400, 0x04000800, 0x04000c00];
    expect(registers).toEqual([...oneToOne, ...oneToOne]);
    for (const offset of [0, 4 * MB - 4, 4 * MB, 9 * MB, 16 * MB - 4]) {
      expect(chip.readUint32(FLASH + offset)).toBe(offset);
    }
    expect(chip.readUint32(PSRAM + 5 * MB)).toBe(0x80000000 + 5 * MB);
  });

  it('keeps only the bits of BASE and SIZE', () => {
    const { chip } = setup();
    chip.writeUint32(ATRANS0 + 8, 0xffffffff);
    expect(chip.readUint32(ATRANS0 + 8)).toBe(0x07ff0fff);
  });

  it('goes back to 1:1 when the chip is reset', () => {
    const { chip, map } = setup();
    map(0, 1 * MB, 1 * MB);
    chip.reset();
    expect(chip.readUint32(ATRANS0)).toBe(0x04000000);
    expect(chip.readUint32(FLASH + 0x100)).toBe(0x100);
  });

  it('maps a window to its base, for words, halfwords and bytes', () => {
    const { chip, map } = setup();
    map(0, 1 * MB, 4 * MB);
    expect(chip.readUint32(FLASH + 0x1234)).toBe(0x101234);
    expect(chip.readUint16(FLASH + 0x1236)).toBe(0x10);
    expect(chip.readUint8(FLASH + 0x1235)).toBe(0x12);
    expect(chip.readUint32(FLASH + 4 * MB - 4)).toBe(5 * MB - 4);
  });

  it('maps the windows independently, as the datasheet example of a 6 MB partition', () => {
    const { chip, map } = setup();
    map(0, 1 * MB, 4 * MB);
    map(1, 5 * MB, 2 * MB);
    map(2, 0, 0);
    map(3, 0, 0);
    expect(chip.readUint32(FLASH + 6 * MB - 4)).toBe(7 * MB - 4);
    expect(() => chip.readUint32(FLASH + 6 * MB)).toThrow(BUS_ERROR);
    expect(() => chip.readUint32(FLASH + 8 * MB)).toThrow(BUS_ERROR);
    expect(() => chip.readUint32(FLASH + 16 * MB - 4)).toThrow(BUS_ERROR);
  });

  it('wraps at 16 MB', () => {
    const { chip, map } = setup();
    map(3, 15 * MB, 4 * MB);
    expect(chip.readUint32(FLASH + 13 * MB - 4)).toBe(16 * MB - 4);
    expect(chip.readUint32(FLASH + 13 * MB)).toBe(0);
  });

  it('answers with a bus error from SIZE on, for every access size', () => {
    const { chip, map } = setup();
    map(0, 1 * MB, 4 * KB);
    expect(chip.readUint32(FLASH + 0xffc)).toBe(0x100ffc);
    expect(() => chip.readUint32(FLASH + 0x1000)).toThrow(BUS_ERROR);
    expect(() => chip.readUint16(FLASH + 0x1000)).toThrow(BUS_ERROR);
    expect(() => chip.readUint8(FLASH + 0x1000)).toThrow(BUS_ERROR);
    expect(() => chip.readUint8(FLASH + 4 * MB - 1)).toThrow(BUS_ERROR);
    expect(chip.readUint32(FLASH + 4 * MB)).toBe(4 * MB);
  });

  it('follows a change at run time', () => {
    const { chip, map } = setup();
    map(0, 1 * MB, 4 * MB);
    expect(chip.readUint32(FLASH)).toBe(1 * MB);
    map(0, 2 * MB, 4 * MB);
    expect(chip.readUint32(FLASH)).toBe(2 * MB);
    map(0, 0, 4 * MB);
    expect(chip.readUint32(FLASH)).toBe(0);
  });

  it('applies to the uncached alias, but not to the untranslated one', () => {
    const { chip, map } = setup();
    map(0, 1 * MB, 4 * KB);
    expect(chip.readUint32(FLASH + UNCACHED + 0x10)).toBe(0x100010);
    expect(() => chip.readUint32(FLASH + UNCACHED + 0x1000)).toThrow(BUS_ERROR);
    expect(chip.readUint32(FLASH + UNTRANSLATED + 0x10)).toBe(0x10);
    expect(chip.readUint32(FLASH + UNTRANSLATED + 0x1000)).toBe(0x1000);
  });

  it('does not refuse cache maintenance beyond SIZE', () => {
    const { chip, map } = setup();
    map(0, 0, 0);
    expect(() => chip.writeUint8(FLASH + MAINTENANCE + 0x2000 + 2, 0)).not.toThrow();
  });

  it('translates with the XIP latency model, too', () => {
    const { chip, map } = setup('arm', { xipTiming: true });
    map(0, 1 * MB, 4 * KB);
    expect(chip.readUint32(FLASH + 0x20)).toBe(0x100020);
    expect(() => chip.readUint32(FLASH + 0x1000)).toThrow(BUS_ERROR);
  });

  describe('chip select 1 (PSRAM)', () => {
    it('translates reads and writes with its own four windows', () => {
      const { chip, map } = setup();
      map(0, 1 * MB, 4 * MB);
      map(4, 4 * MB, 4 * MB);
      map(5, 0, 4 * MB);
      expect(chip.readUint32(PSRAM + 0x40)).toBe(0x80000000 + 4 * MB + 0x40);
      expect(chip.readUint32(PSRAM + 4 * MB)).toBe(0x80000000);
      chip.writeUint32(PSRAM + 0x100, 0x11223344);
      chip.writeUint16(PSRAM + 0x104, 0x5566);
      chip.writeUint8(PSRAM + 0x106, 0x77);
      expect(chip.psram32[(4 * MB + 0x100) / 4]).toBe(0x11223344);
      expect(chip.psram32[(4 * MB + 0x104) / 4]).toBe(0x80775566);
      expect(chip.psram32[0x100 / 4]).toBe(0x80000100);
      expect(chip.readUint32(PSRAM + UNTRANSLATED + 0x100)).toBe(0x80000100);
    });

    it('answers writes beyond SIZE with a bus error and leaves the memory alone', () => {
      const { chip, map } = setup();
      map(4, 0, 4 * KB);
      expect(() => chip.writeUint32(PSRAM + 0x1000, 0)).toThrow(BUS_ERROR);
      expect(() => chip.writeUint16(PSRAM + 0x1000, 0)).toThrow(BUS_ERROR);
      expect(() => chip.writeUint8(PSRAM + 0x1000, 0)).toThrow(BUS_ERROR);
      expect(chip.psram32[0x1000 / 4]).toBe(0x80001000);
    });
  });

  it.each(['arm', 'riscv'] as const)('fetches instructions through the windows (%s)', (arch) => {
    const { chip, map } = setup(arch);
    // An instruction that adds 1, 2 or 3 to r0/a0, at the same place of three sectors
    const ADD = arch === 'arm' ? [0x3001, 0x3002, 0x3003] : [0x0505, 0x0509, 0x050d];
    const R0 = arch === 'arm' ? 0 : 10;
    const register = () =>
      arch === 'arm' ? chip.armCore0.regs.r[R0] : chip.riscvCore0.getRegisterU(R0);
    ADD.forEach((opcode, i) => (chip.flash16[(i * 0x1000) / 2] = opcode));
    const execute = (address: number) => {
      const before = register();
      chip.core[0].PC = address;
      chip.core[0].executeInstruction();
      return (register() - before) >>> 0;
    };
    expect(execute(FLASH)).toBe(1);
    map(0, 0x1000, 4 * KB);
    expect(execute(FLASH)).toBe(2);
    expect(execute(FLASH + UNTRANSLATED)).toBe(1);
    map(0, 0x2000, 4 * KB);
    expect(execute(FLASH)).toBe(3);
    map(0, 0, 4 * MB);
    expect(execute(FLASH)).toBe(1);
    map(0, 0x1000, 4 * KB);
    expect(() => execute(FLASH + 0x1000)).toThrow(BUS_ERROR);
  });

  it('fetches both halves of a RISC-V instruction across two windows', () => {
    const { chip, map } = setup('riscv');
    // addi a0, x0, imm: imm is in the second halfword
    const LAST = 0x1ffe;
    chip.flash16[LAST / 2] = 0x0513;
    chip.flash16[LAST / 2 + 1] = 0x0110;
    chip.flash16[(8 * MB) / 2] = 0x0220;
    const execute = (address: number) => {
      chip.core[0].PC = address;
      chip.core[0].executeInstruction();
      return chip.riscvCore0.getRegisterU(10);
    };
    expect(execute(FLASH + LAST)).toBe(0x11);
    // Window 0 ends with that halfword, and window 1 starts 8 MB into the flash
    map(0, 0x2000 + 12 * MB, 4 * MB);
    map(1, 8 * MB, 4 * MB);
    expect(chip.readUint16(FLASH + 4 * MB - 2)).toBe(0x0513);
    expect(execute(FLASH + 4 * MB - 2)).toBe(0x22);
    map(0, 0, 8 * KB);
    expect(() => execute(FLASH + LAST)).toThrow(BUS_ERROR);
    map(0, 0, 4 * MB);
    expect(execute(FLASH + LAST)).toBe(0x11);
  });

  it('drops the decoded instruction when translated PSRAM is written', () => {
    const { chip, map } = setup('riscv');
    map(4, 4 * MB, 4 * MB);
    const execute = () => {
      chip.core[0].PC = PSRAM + 0x100;
      chip.core[0].executeInstruction();
      return chip.riscvCore0.getRegisterU(10);
    };
    chip.writeUint16(PSRAM + 0x100, 0x4505); // c.li a0, 1
    chip.writeUint16(PSRAM + 0x102, NOP);
    expect(execute()).toBe(1);
    chip.writeUint16(PSRAM + 0x100, 0x4509); // c.li a0, 2
    expect(execute()).toBe(2);
  });

  it('applies to the DMA', () => {
    const { chip, map, run } = setup();
    map(0, 1 * MB, 4 * MB);
    map(4, 4 * MB, 4 * MB);
    chip.writeUint32(DMA + 0x00, FLASH + 0x200);
    chip.writeUint32(DMA + 0x04, RAM + 0x100);
    chip.writeUint32(DMA + 0x08, 4);
    const UNPACED = 0x3f << 17;
    chip.writeUint32(DMA + 0x0c, 1 | (2 << 2) | (1 << 4) | (1 << 6) | UNPACED);
    run(100);
    expect([0, 4, 8, 12].map((i) => chip.readUint32(RAM + 0x100 + i))).toEqual([
      0x100200, 0x100204, 0x100208, 0x10020c,
    ]);
    chip.writeUint32(DMA + 0x00, RAM + 0x100);
    chip.writeUint32(DMA + 0x04, PSRAM + 0x300);
    chip.writeUint32(DMA + 0x08, 1);
    chip.writeUint32(DMA + 0x0c, 1 | (2 << 2) | (1 << 4) | (1 << 6) | UNPACED);
    run(100);
    expect(chip.psram32[(4 * MB + 0x300) / 4]).toBe(0x100200);
  });

  // STREAM_ADDR has no bits for the alias (it keeps bits 25:2), and the stream reader goes
  // through the QMI like the cache does
  it('applies to the XIP stream, which reads 0 beyond SIZE', () => {
    const { chip, map, run } = setup();
    map(0, 1 * MB, 4 * KB);
    map(4, 4 * MB, 4 * MB);
    const stream = (address: number, words: number) => {
      chip.writeUint32(STREAM_ADDR, address);
      chip.writeUint32(STREAM_CTR, words);
      const result = [];
      for (let i = 0; i < words; i++) {
        run(1000);
        result.push(chip.readUint32(AUX_STREAM));
      }
      return result;
    };
    expect(stream(FLASH + 0xff8, 3)).toEqual([0x100ff8, 0x100ffc, 0]);
    expect(stream(FLASH + UNTRANSLATED, 1)).toEqual([1 * MB]);
    expect(stream(PSRAM + 0x80, 1)).toEqual([0x80000000 + 4 * MB + 0x80]);
  });

  it('does not apply to direct mode', () => {
    const { chip, map, run } = setup();
    map(0, 1 * MB, 4 * KB);
    const ASSERT_CS0N = 1 << 2;
    chip.writeUint32(QMI_DIRECT_CSR, 1 | ASSERT_CS0N | (4 << 22));
    const bytes = [0x03, 0x20, 0x00, 0x04, 0, 0, 0, 0].map((byte) => {
      chip.writeUint32(QMI_DIRECT_TX, byte);
      run(100);
      return chip.readUint32(QMI_DIRECT_RX);
    });
    chip.writeUint32(QMI_DIRECT_CSR, 0);
    expect(bytes.slice(4)).toEqual([0x04, 0x00, 0x20, 0x00]);
  });

  it('lets the bootrom start an image in a flash partition', () => {
    const chip = new RP2350({ coreArch: 'arm' });
    chip.logger = { ...chip.logger, debug() {}, warn() {}, info() {}, error() {} };
    const partition = 0x42000;
    const partitionTable = [
      0xffffded3,
      0x0100040a, // PARTITION_TABLE with one partition, 4 words
      0xcc008000, // unpartitioned space
      0xcc000000 | (0xc1 << 13) | 0x42, // from sector 0x42 to 0xc1
      0xcc020000, // for rp2350-arm-s images
      0x000004ff, // LAST, 4 words before it
      0,
      0xab123579,
    ];
    const image = [
      0x20001000, // stack pointer
      0x10000021, // entry
      0xffffded3,
      0x10210142, // IMAGE_TYPE: secure Arm executable for the RP2350
      0x000001ff, // LAST, 1 word before it
      0,
      0xab123579,
      0,
      0x48014902, // entry: ldr r1, [pc, #8]; ldr r0, [pc, #4]
      0xe7fe6008, // str r0, [r1]; b .
      0x600dc0de,
      0x20000100,
    ];
    chip.flash32.set(partitionTable, 0);
    chip.flash32.set(image, partition / 4);
    chip.reset();
    for (let i = 0; i < 300_000 && chip.sram32[0x100 / 4] !== 0x600dc0de; i++) chip.step();
    expect(chip.sram32[0x100 / 4]).toBe(0x600dc0de);
    expect(chip.readUint32(ATRANS0)).toBe(0x00800042);
    expect(chip.readUint32(ATRANS0 + 4) >>> 16).toBe(0);
  });

  it('is part of a save state', () => {
    const { chip, map } = setup();
    map(0, 1 * MB, 4 * KB);
    const data = new Uint8Array(chip.serializeSize());
    expect(chip.serialize(data, data.length)).toBe(true);
    map(0, 0, 4 * MB);
    expect(chip.readUint32(FLASH + 0x1000)).toBe(0x1000);
    expect(chip.unserialize(data, data.length)).toBe(true);
    expect(chip.readUint32(FLASH + 0x10)).toBe(0x100010);
    expect(() => chip.readUint32(FLASH + 0x1000)).toThrow(BUS_ERROR);

    const other = setup().chip;
    expect(other.unserialize(data, data.length)).toBe(true);
    expect(other.readUint32(FLASH + 0x10)).toBe(0x100010);
    // And a state without translation switches it off
    const plain = setup().chip;
    expect(plain.serialize(data, data.length)).toBe(true);
    expect(other.unserialize(data, data.length)).toBe(true);
    expect(other.readUint32(FLASH + 0x1000)).toBe(0x1000);
  });
});

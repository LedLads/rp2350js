/**
 * Exclusive monitors: what LDREX/STREX (and the B/H and LDAEX/STLEX variants) guarantee
 * when the other core or the DMA stores in between.
 *
 * All encodings verified against `arm-none-eabi-as -mcpu=cortex-m33`. Register use:
 * r0 = lock address, r1 = another address, r3 = value to store, r4 = loaded value or status.
 */

import { describe, expect, it } from 'vitest';
import { RP2350 } from '../rp2350';

const SRAM = 0x20000000;
const CODE = SRAM + 0x1000;
const LOCK = SRAM + 0x304; // not at the start of its 16-byte granule
const OTHER = SRAM + 0x340;
const COUNTER = SRAM + 0x400;
const DMA = 0x50000000;

const LDREX = [0xe850, 0x4f00]; // ldrex r4, [r0]
const STREX = [0xe840, 0x3400]; // strex r4, r3, [r0]
const STREX_R1 = [0xe841, 0x3400]; // strex r4, r3, [r1]
const LDAEXB = [0xe8d0, 0x4fcf]; // ldaexb r4, [r0]
const STREXB = [0xe8c0, 0x3f44]; // strexb r4, r3, [r0]
const CLREX = [0xf3bf, 0x8f2f];
const STR = [0x6003]; // str r3, [r0]
const STR_R1 = [0x600b]; // str r3, [r1]

const PAIRS: [string, number[], number[]][] = [
  ['LDREX/STREX', LDREX, STREX],
  ['LDREXB/STREXB', [0xe8d0, 0x4f4f], STREXB],
  ['LDREXH/STREXH', [0xe8d0, 0x4f5f], [0xe8c0, 0x3f54]],
  ['LDAEX/STLEX', [0xe8d0, 0x4fef], [0xe8c0, 0x3fe4]],
  ['LDAEXB/STLEXB', LDAEXB, [0xe8c0, 0x3fc4]],
  ['LDAEXH/STLEXH', [0xe8d0, 0x4fdf], [0xe8c0, 0x3fd4]],
];

const STORES: [string, number[]][] = [
  ['STR', STR],
  ['STRH', [0x8003]],
  ['STRB', [0x7003]],
  ['STL', [0xe8c0, 0x3faf]],
  ['STRD', [0xe9c0, 0x3500]], // strd r3, r5, [r0]
  ['STM', [0xe880, 0x0028]], // stmia.w r0, {r3, r5}
];

function put(chip: RP2350, address: number, halfwords: number[]) {
  halfwords.forEach((hw, i) => chip.writeUint16(address + 2 * i, hw));
}

function setup() {
  const chip = new RP2350({ coreArch: 'arm' });
  for (const core of [chip.armCore0, chip.armCore1]) {
    core.waiting = false;
    core.regs.r[0] = LOCK;
    core.regs.r[1] = OTHER;
    core.regs.r[3] = 1;
  }
  return chip;
}

/** Executes one instruction on one core, the way RP2350.stepCores() does. */
function run(chip: RP2350, coreIndex: number, instruction: number[]): number {
  const core = coreIndex ? chip.armCore1 : chip.armCore0;
  chip.currentCore = coreIndex;
  put(chip, CODE, instruction);
  core.PC = CODE;
  core.executeInstruction();
  return core.regs.r[4];
}

describe('Cortex-M33 exclusive monitors', () => {
  it.each(PAIRS)('%s: only one core can take a free lock', (_, load, store) => {
    for (const first of [0, 1]) {
      const chip = setup();
      expect(run(chip, 0, load)).toBe(0);
      expect(run(chip, 1, load)).toBe(0);
      expect(run(chip, first, store)).toBe(0);
      expect(run(chip, 1 - first, store)).toBe(1);
    }
  });

  it.each(PAIRS)('%s: a pair without interference succeeds once', (_, load, store) => {
    const chip = setup();
    run(chip, 0, load);
    chip.armCore0.regs.r[3] = 0x5a;
    expect(run(chip, 0, store)).toBe(0);
    expect(chip.readUint8(LOCK)).toBe(0x5a);
    chip.armCore0.regs.r[3] = 0xa5;
    expect(run(chip, 0, store)).toBe(1);
    expect(chip.readUint8(LOCK)).toBe(0x5a);
  });

  it.each(STORES)('%s of the other core makes the store-exclusive fail', (_, store) => {
    for (const core of [0, 1]) {
      const chip = setup();
      run(chip, core, LDREX);
      (core ? chip.armCore0 : chip.armCore1).regs.r[3] = 0x77;
      run(chip, 1 - core, store);
      expect(run(chip, core, STREX)).toBe(1);
      expect(chip.readUint8(LOCK)).toBe(0x77);
    }
  });

  it('a store of the other core counts even if it does not change the value', () => {
    const chip = setup();
    run(chip, 0, LDREX);
    chip.armCore1.regs.r[3] = 0;
    run(chip, 1, STR);
    expect(run(chip, 0, STREX)).toBe(1);
  });

  it('accesses of the other core elsewhere, and its loads, do not matter', () => {
    const chip = setup();
    run(chip, 0, LDREX);
    run(chip, 1, STR_R1);
    run(chip, 1, LDREX);
    run(chip, 1, STREX_R1);
    expect(run(chip, 0, STREX)).toBe(0);
  });

  it('a store-exclusive to another address fails, and clears the monitor', () => {
    const chip = setup();
    run(chip, 0, LDREX);
    expect(run(chip, 0, STREX_R1)).toBe(1);
    expect(chip.readUint32(OTHER)).toBe(0);
    expect(run(chip, 0, STREX)).toBe(1);
  });

  it('CLREX clears the monitor of its own core only', () => {
    const chip = setup();
    run(chip, 0, LDREX);
    run(chip, 1, CLREX);
    expect(run(chip, 0, STREX)).toBe(0);
    run(chip, 0, LDREX);
    run(chip, 0, CLREX);
    expect(run(chip, 0, STREX)).toBe(1);
  });

  it('a DMA write makes the store-exclusive of either core fail', () => {
    for (const core of [0, 1]) {
      const chip = setup();
      chip.writeUint32(OTHER, 0x1234);
      run(chip, core, LDREX);
      chip.writeUint32(DMA + 0x00, OTHER); // CH0_READ_ADDR
      chip.writeUint32(DMA + 0x04, LOCK); // CH0_WRITE_ADDR
      chip.writeUint32(DMA + 0x08, 1); // CH0_TRANS_COUNT
      chip.writeUint32(DMA + 0x0c, (0x3f << 17) | (2 << 2) | 1); // CH0_CTRL_TRIG: words, unpaced
      chip.stepThings(100);
      expect(chip.readUint32(LOCK)).toBe(0x1234);
      expect(run(chip, core, STREX)).toBe(1);
    }
  });

  it('exception entry and exception return clear the monitor', () => {
    const HANDLER = SRAM + 0x200;
    for (const loadInHandler of [false, true]) {
      const chip = setup();
      const core = chip.armCore0;
      chip.currentCore = 0;
      chip.writeUint32(SRAM + 16 * 4, HANDLER | 1); // IRQ 0
      chip.writeUint32(0xe000ed08, SRAM); // VTOR
      chip.writeUint32(0xe000e100, 1); // ISER0
      core.regs.sp = SRAM + 0x2000;
      core.regs.msp = SRAM + 0x2000;
      put(chip, CODE, [...LDREX, ...STREX]);
      put(chip, HANDLER, loadInHandler ? [...LDREX, 0x4770] : [0x4770]); // bx lr
      core.PC = CODE;
      if (loadInHandler) core.PC = CODE + 4;
      else core.executeInstruction();
      chip.writeUint32(0xe000e200, 1); // ISPR0
      core.executeInstruction();
      expect(core.regs.ipsr).toBe(16);
      if (loadInHandler) core.executeInstruction();
      core.executeInstruction();
      expect(core.PC).toBe(CODE + 4);
      core.executeInstruction();
      expect(core.regs.r[4]).toBe(1);
    }
  });

  it('two cores incrementing a counter under a Pico SDK spin lock lose no update', () => {
    // SW_SPIN_LOCK_LOCK / SW_SPIN_LOCK_UNLOCK of hardware/sync/spin_lock.h, r2 times
    const program = [
      ...LDAEXB, // 1: ldaexb r4, [r0]
      0x2301, // movs r3, #1
      0x2c00, // cmp r4, #0
      0xd1fa, // bne 1b
      ...STREXB, // strexb r4, r3, [r0]
      0x2c00, // cmp r4, #0
      0xd1f6, // bne 1b
      ...[0xf3bf, 0x8f5f], // dmb
      0x680d, // ldr r5, [r1]
      0x3501, // adds r5, #1
      0x600d, // str r5, [r1]
      0x2300, // movs r3, #0
      ...[0xe8c0, 0x3f8f], // stlb r3, [r0]
      0x3a01, // subs r2, #1
      0xd1ec, // bne 1b
      0xe7fe, // b .
    ];
    const ROUNDS = 500;
    const chip = setup();
    put(chip, CODE, program);
    for (const core of [chip.armCore0, chip.armCore1]) {
      core.regs.r[1] = COUNTER;
      core.regs.r[2] = ROUNDS;
      core.PC = CODE;
    }
    const end = CODE + 0x26;
    for (let i = 0; i < 200000 && !(chip.armCore0.PC === end && chip.armCore1.PC === end); i++) {
      chip.step();
    }
    expect(chip.armCore0.PC).toBe(end);
    expect(chip.armCore1.PC).toBe(end);
    expect(chip.readUint32(COUNTER)).toBe(2 * ROUNDS);
  });
});

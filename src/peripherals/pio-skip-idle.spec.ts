import { describe, expect, it } from 'vitest';
import { FUNCTION_PIO0, GPIOPinState } from '../gpio-pin';
import { RP2350 } from '../rp2350';

// RP2350Options.pioSkipIdle only saves work: a chip with it has to do the same as one without.
const PIO0 = 0x50200000;
const PIO_STRIDE = 0x100000;
const CTRL = 0x000;
const FDEBUG = 0x008;
const TXF0 = 0x010;
const RXF0 = 0x020;
const IRQ = 0x030;
const IRQ_FORCE = 0x034;
const SM0_CLKDIV = 0x0c8;
const SM0_EXECCTRL = 0x0cc;
const SM0_SHIFTCTRL = 0x0d0;
const SM0_ADDR = 0x0d4;
const SM0_INSTR = 0x0d8;
const SM0_PINCTRL = 0x0dc;
const SM_STRIDE = 0x18;
const GPIOBASE = 0x168;
const IRQ0_INTE = 0x170;
const AUTOPULL = 1 << 17;
const OUT_RIGHT = 1 << 19;

const PULL = 0x80a0;
const JMP_X_DEC = (to: number, delay = 0) => 0x0040 | (delay << 8) | to;
const SET_X = (value: number) => 0xe020 | value;
const SET_PINS = (value: number, delay = 0) => 0xe000 | (delay << 8) | value;
const WAIT_IRQ = (irq: number, delay = 0) => 0x20c0 | (delay << 8) | irq;
const IRQ_SET = (irq: number) => 0xc000 | irq;
const OUT_X = (bits: number) => 0x6020 | (bits & 31);
const OUT_PINS = (bits: number) => 0x6000 | (bits & 31);

/** Two chips that get the same, and have to be the same. */
class Pair {
  readonly chips = [new RP2350(), new RP2350({ pioSkipIdle: true })];
  readonly changes: string[][] = [[], []];
  private readonly states = this.chips.map((chip) => new Uint8Array(chip.serializeSize()));

  constructor() {
    this.chips.forEach((chip, i) => {
      chip.gpio.forEach((pin, n) => {
        pin.ctrl = FUNCTION_PIO0 + (n % 3);
        pin.addListener((state) => {
          this.changes[i].push(`${chip.clock.nanos} ${n} ${GPIOPinState[state]}`);
        });
      });
    });
  }

  write(address: number, value: number) {
    for (const chip of this.chips) chip.writeUint32(address, value);
  }

  read(address: number) {
    const [plain, skipping] = this.chips.map((chip) => chip.readUint32(address));
    expect(skipping).toBe(plain);
    return plain;
  }

  input(pin: number, value: boolean) {
    for (const chip of this.chips) chip.gpio[pin].setInputValue(value);
  }

  step(cycles: number) {
    for (const chip of this.chips) chip.stepThings(cycles);
  }

  /** Everything that a save state has. */
  compare() {
    expect(this.changes[1]).toEqual(this.changes[0]);
    const [plain, skipping] = this.chips.map((chip, i) => {
      expect(chip.serialize(this.states[i], this.states[i].length)).toBe(true);
      return Buffer.from(this.states[i].buffer);
    });
    expect(skipping.equals(plain)).toBe(true);
  }
}

describe('PIO: skipping the idle cycles of state machines', () => {
  /** Loads a program into SM0 of PIO0 and starts it. */
  function start(pair: Pair, program: number[], shiftCtrl = 0) {
    program.forEach((code, i) => pair.write(PIO0 + 0x48 + i * 4, code));
    pair.write(PIO0 + SM0_EXECCTRL, (program.length - 1) << 12);
    pair.write(PIO0 + SM0_SHIFTCTRL, shiftCtrl);
    pair.write(PIO0 + SM0_PINCTRL, (1 << 26) | (1 << 20));
    for (const chip of pair.chips) chip.pio[0].pinDirectionsChanged(1, 0, 1);
    pair.write(PIO0 + CTRL, 1);
  }

  it('leaves the fields behind until something looks at them', () => {
    const pair = new Pair();
    start(pair, [SET_X(20), JMP_X_DEC(1), SET_PINS(1, 7), SET_PINS(0)]);
    pair.step(12);
    const [plain, skipping] = pair.chips.map((chip) => chip.pio[0].machines[0]);
    expect(plain.x).toBe(9);
    expect(skipping.x).toBe(20);
    pair.chips[1].catchUpPios();
    expect(skipping.x).toBe(9);
    expect(skipping.cycles).toBe(12);
    pair.compare();
  });

  it.each([1, 2, 3, 100])('counts loops and delays, %i cycles per step', (cycles) => {
    const pair = new Pair();
    start(pair, [SET_X(20), JMP_X_DEC(1), SET_PINS(1, 7), SET_X(3), JMP_X_DEC(4, 2), SET_PINS(0)]);
    for (let i = 0; i < 200; i++) {
      pair.step(cycles);
      if (i % 37 === 0) pair.compare();
    }
    expect(pair.changes[0].length).toBeGreaterThan(cycles);
    pair.compare();
  });

  it('wakes a machine that waits for data', () => {
    const pair = new Pair();
    start(pair, [PULL, OUT_PINS(1)], OUT_RIGHT);
    pair.step(50);
    expect(pair.read(PIO0 + FDEBUG)).toBe(1 << 24);
    pair.write(PIO0 + FDEBUG, 1 << 24);
    pair.step(1);
    expect(pair.read(PIO0 + FDEBUG)).toBe(1 << 24);
    pair.write(PIO0 + TXF0, 1);
    pair.step(3);
    pair.write(PIO0 + TXF0, 0);
    pair.step(3);
    expect(pair.changes[0].map((change) => change.split(' ')[2])).toEqual(['Low', 'High', 'Low']);
    pair.compare();
  });

  it('refills the OSR while the machine loops', () => {
    const pair = new Pair();
    start(pair, [OUT_X(32), JMP_X_DEC(1), OUT_PINS(32)], AUTOPULL | OUT_RIGHT);
    pair.write(PIO0 + TXF0, 40);
    pair.step(5);
    for (const value of [1, 7, 0, 9, 1]) {
      pair.write(PIO0 + TXF0, value);
      pair.step(4);
      pair.compare();
    }
    pair.step(60);
    pair.compare();
  });

  it('passes flags between machines and blocks in the same cycle', () => {
    const pair = new Pair();
    // SM0 of PIO0 loops, then sets flags 0 here and 1 of the next block
    start(pair, [SET_X(9), JMP_X_DEC(1), IRQ_SET(0), IRQ_SET(0x18 | 1), WAIT_IRQ(2, 1)]);
    for (const [base, sm, code] of [
      [PIO0, 1, [WAIT_IRQ(0, 3), IRQ_SET(2)]],
      [PIO0 + PIO_STRIDE, 0, [WAIT_IRQ(1), SET_X(5), JMP_X_DEC(30)]],
    ] as [number, number, number[]][]) {
      const first = 32 - code.length - 1;
      code.forEach((c, i) => pair.write(base + 0x48 + (first + i) * 4, c));
      pair.write(
        base + SM0_EXECCTRL + sm * SM_STRIDE,
        ((first + code.length - 1) << 12) | (first << 7)
      );
      pair.write(base + SM0_INSTR + sm * SM_STRIDE, first);
      pair.write(base + CTRL, base === PIO0 ? 3 : 1);
    }
    for (let i = 0; i < 100; i++) {
      pair.step(1 + (i % 4));
      pair.read(PIO0 + IRQ);
      pair.compare();
    }
  });

  it('takes a state while machines are skipped, and goes on from it', () => {
    const pair = new Pair();
    start(pair, [SET_X(31), JMP_X_DEC(1), SET_PINS(1, 7), SET_PINS(0, 7)]);
    pair.step(10);
    const chip = pair.chips[1];
    const state = new Uint8Array(chip.serializeSize());
    expect(chip.serialize(state, state.length)).toBe(true);
    pair.step(1234);
    const later = new Uint8Array(state.length);
    chip.serialize(later, later.length);
    expect(chip.unserialize(state, state.length)).toBe(true);
    chip.stepThings(1234);
    const again = new Uint8Array(state.length);
    chip.serialize(again, again.length);
    expect(Buffer.from(again.buffer).equals(Buffer.from(later.buffer))).toBe(true);
    pair.step(0);
  });

  // Machines with random programs in all blocks, and a processor that disturbs them.
  it.each(Array.from({ length: 60 }, (_, seed) => seed))('does the same with noise %i', (seed) => {
    let state = seed * 7919 + 1;
    const random = (n: number) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) % n;
    };
    const instruction = () => {
      const at = random(32);
      switch (random(8)) {
        case 0:
        case 1:
          return JMP_X_DEC(at);
        case 2:
          return WAIT_IRQ(random(32), random(8));
        case 3:
          return IRQ_SET(random(64));
        case 4:
          return SET_X(random(32));
        case 5:
          return random(2) ? PULL : OUT_X(random(32));
        default:
          return random(0x10000);
      }
    };
    const pair = new Pair();
    for (let block = 0; block < 3; block++) {
      const base = PIO0 + block * PIO_STRIDE;
      if (block === 2) pair.write(base + GPIOBASE, 16);
      for (let i = 0; i < 32; i++) {
        // Some loops to themselves, which is what gets skipped
        pair.write(base + 0x48 + i * 4, random(4) ? instruction() : JMP_X_DEC(i));
      }
      for (let sm = 0; sm < 4; sm++) {
        const at = base + sm * SM_STRIDE;
        const top = random(32);
        // Without INLINE_OUT_EN and OUT_STICKY, except at times
        const sticky = random(8) ? 0 : 1 << 17;
        pair.write(at + SM0_EXECCTRL, (top << 12) | (random(top + 1) << 7) | sticky | random(128));
        pair.write(at + SM0_SHIFTCTRL, (random(0x4000) << 16) | (random(4) ? 0 : random(32)));
        pair.write(at + SM0_PINCTRL, random(4) ? random(1 << 29) : random(0x100000));
        if (!random(6)) pair.write(at + SM0_CLKDIV, (random(3) << 16) | (random(256) << 8));
      }
      pair.write(base + IRQ0_INTE, random(0x10000));
      pair.write(base + CTRL, 1 + random(15));
    }
    for (let i = 0; i < 400; i++) {
      const base = PIO0 + random(3) * PIO_STRIDE;
      const sm = random(4);
      switch (random(16)) {
        case 0:
          pair.write(base + CTRL, random(0x1000));
          break;
        case 1:
          pair.write(base + IRQ_FORCE, random(256));
          break;
        case 2:
          pair.write(base + IRQ, random(256));
          break;
        case 3:
          pair.write(base + SM0_INSTR + sm * SM_STRIDE, instruction());
          break;
        case 4:
          pair.read(base + RXF0 + sm * 4);
          break;
        case 5:
          pair.read(base + SM0_ADDR + sm * SM_STRIDE);
          break;
        case 6:
          pair.write(base + FDEBUG, 0xffffffff);
          break;
        case 7:
          pair.input(random(48), random(2) === 1);
          break;
        case 8:
          pair.write(base + 0x48 + random(32) * 4, instruction());
          break;
        case 9:
        case 10:
        case 11:
          pair.write(base + TXF0 + sm * 4, random(2) ? random(64) : random(1 << 24) * 256);
          break;
      }
      pair.step(1 + random(random(4) ? 6 : 200));
      if (i % 80 === 79) pair.compare();
    }
  });
});

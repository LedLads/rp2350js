import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FUNCTION_PIO0, FUNCTION_PIO1, FUNCTION_SIO, GPIOPinState } from '../gpio-pin';
import { RP2040 } from '../rp2040';
import { RP2350 } from '../rp2350';

// An instruction can take many cycles, and the state machines catch up after it. GPIO
// listeners need to know in which of these cycles a pin has changed.
const SM0_EXECCTRL = 0x0cc;
const SM0_PINCTRL = 0x0dc;
const CTRL = 0x000;
const PIO_STRIDE = 0x100000;
const PIO0 = 0x50200000;

const SET_PINS = (value: number, delay = 0) => 0xe000 | (delay << 8) | value;

describe.each([
  ['RP2350', () => new RP2350(), 0x10, 0x30],
  ['RP2350 with pioSkipIdle', () => new RP2350({ pioSkipIdle: true }), 0x10, 0x30],
  ['RP2040', () => new RP2040(), 0x10, 0x20],
] as const)('time of pin changes on the %s', (_name, create, sioOut, sioOe) => {
  let chip: RP2350 | RP2040;
  let changes: { pin: number; high: boolean; nanos: number }[];

  beforeEach(() => {
    chip = create();
    changes = [];
    for (const pin of [0, 1, 2]) {
      chip.gpio[pin].addListener((state) => {
        changes.push({ pin, high: state === GPIOPinState.High, nanos: chip.pinNanos });
      });
    }
  });

  afterEach(() => {
    for (const pio of chip.pio) pio.stop();
  });

  /** Runs the program, which sets one pin, on SM0 of a PIO block. */
  function start(block: number, pin: number, program: number[]) {
    const base = PIO0 + block * PIO_STRIDE;
    program.forEach((code, i) => (chip.pio[block].instructions[i] = code));
    chip.writeUint32(base + SM0_EXECCTRL, (program.length - 1) << 12);
    chip.writeUint32(base + SM0_PINCTRL, (1 << 26) | (pin << 5));
    chip.pio[block].pinDirectionsChanged(1, pin, 1);
    chip.gpio[pin].ctrl = block === 0 ? FUNCTION_PIO0 : FUNCTION_PIO1;
    chip.writeUint32(base + CTRL, 1);
  }

  /** The changes of a pin as cycles after `from`. */
  const cycles = (pin: number, from: number) =>
    changes
      .filter((change) => change.pin === pin)
      .map((change) => Math.round(((change.nanos - from) * chip.clkSys) / 1e9));

  it('tells the changes within one step apart', () => {
    start(0, 0, [SET_PINS(1), SET_PINS(0, 2)]);
    const from = chip.clock.nanos;
    chip.stepThings(10);
    expect(cycles(0, from)).toEqual([0, 1, 4, 5, 8, 9]);
    expect(changes.map((change) => change.high)).toEqual([true, false, true, false, true, false]);
  });

  it('goes on evenly from one step to the next', () => {
    start(0, 0, [SET_PINS(1), SET_PINS(0)]);
    const from = chip.clock.nanos;
    for (const count of [1, 3, 2, 7]) chip.stepThings(count);
    expect(cycles(0, from)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('gives changes of two PIO blocks in one cycle the same time', () => {
    start(0, 0, [SET_PINS(1), SET_PINS(0, 2)]);
    start(1, 1, [SET_PINS(1, 1), SET_PINS(0, 1)]);
    const from = chip.clock.nanos;
    chip.stepThings(8);
    expect(cycles(0, from)).toEqual([0, 1, 4, 5]);
    expect(cycles(1, from)).toEqual([0, 2, 4, 6]);
    const at = (pin: number) => changes.filter((c) => c.pin === pin && c.high).map((c) => c.nanos);
    expect(at(0)).toEqual(at(1));
  });

  it('is the time of the clock outside of the PIO cycles', () => {
    start(0, 0, [SET_PINS(1), SET_PINS(0)]);
    chip.stepThings(5);
    expect(chip.pinNanos).toBe(chip.clock.nanos);
    chip.gpio[2].ctrl = FUNCTION_SIO;
    chip.writeUint32(0xd0000000 + sioOe, 1 << 2);
    chip.writeUint32(0xd0000000 + sioOut, 1 << 2);
    expect(changes[changes.length - 1]).toEqual({ pin: 2, high: true, nanos: chip.clock.nanos });
  });
});

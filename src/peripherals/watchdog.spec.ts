import { describe, expect, it } from 'vitest';
import { RP2040 } from '../rp2040';
import { RP2350 } from '../rp2350';
import { RPWatchdog } from './watchdog';

// Offsets from WATCHDOG_BASE
const CTRL = 0x00;
const LOAD = 0x04;
const REASON = 0x08;
const ENABLE = 1 << 30;
const TIME_MASK = 0xffffff;
const REASON_TIMER = 1 << 0;

const RP2040_WATCHDOG = 0x40058000;
const RP2350_WATCHDOG = 0x400d8000;

const MICROS = 1000; // in nanoseconds

/** Counts the resets instead of carrying them out, and starts the watchdog. */
function start(chip: RP2040 | RP2350, watchdog: RPWatchdog<any>, base: number, load: number) {
  const fired = { times: 0 };
  watchdog.onWatchdogTrigger = () => {
    fired.times++;
  };
  chip.writeUint32(base + LOAD, load);
  chip.writeUint32(base + CTRL, ENABLE);
  return fired;
}

function rp2040(load: number) {
  const chip = new RP2040();
  const watchdog = (chip as unknown as { watchdog: RPWatchdog<any> }).watchdog;
  return { chip, fired: start(chip, watchdog, RP2040_WATCHDOG, load) };
}

function rp2350(load: number) {
  const chip = new RP2350({ coreArch: 'arm' });
  return { chip, fired: start(chip, chip.watchdog, RP2350_WATCHDOG, load) };
}

describe('watchdog', () => {
  it('RP2040 counts down twice per tick (RP2040-E1)', () => {
    const { chip, fired } = rp2040(1000);
    chip.clock.tick(499 * MICROS);
    expect(fired.times).toBe(0);
    chip.clock.tick(2 * MICROS);
    expect(fired.times).toBe(1);
  });

  it('RP2350 counts down once per tick', () => {
    const { chip, fired } = rp2350(1000);
    chip.clock.tick(501 * MICROS);
    expect(chip.readUint32(RP2350_WATCHDOG + CTRL) & TIME_MASK).toBe(499);
    chip.clock.tick(498 * MICROS);
    expect(fired.times).toBe(0);
    chip.clock.tick(2 * MICROS);
    expect(fired.times).toBe(1);
    expect(chip.readUint32(RP2350_WATCHDOG + REASON)).toBe(REASON_TIMER);
  });

  it('RP2350 lasts 16.7 s at most', () => {
    const { chip, fired } = rp2350(0xffffff);
    chip.clock.tick(16_777_000 * MICROS);
    expect(fired.times).toBe(0);
    chip.clock.tick(1000 * MICROS);
    expect(fired.times).toBe(1);
  });

  it('RP2350 starts over when LOAD is written', () => {
    const { chip, fired } = rp2350(1000);
    chip.clock.tick(900 * MICROS);
    chip.writeUint32(RP2350_WATCHDOG + LOAD, 1000);
    chip.clock.tick(900 * MICROS);
    expect(fired.times).toBe(0);
    chip.clock.tick(101 * MICROS);
    expect(fired.times).toBe(1);
  });
});

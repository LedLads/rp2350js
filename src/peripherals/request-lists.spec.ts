import { describe, expect, it } from 'vitest';
import { IRQ2350 } from '../irq_rp2350';
import { RP2350 } from '../rp2350';
import { DREQChannel2350 } from './dma_rp2350';
import { TREQ_PERMANENT } from './dma_timer';

// The chip keeps lists of the DMA channels by source and by whether they wait, and knows that no
// GPIO interrupt is in use, so that it need not search on every request and every edge.

const DMA_BASE = 0x50000000;
const CTRL = 0x10; // CH0_AL1_CTRL, which does not trigger
const IO_BANK0_BASE = 0x40028000;
const PROC0_INTE0 = 0x248;
const PROC1_INTF0 = 0x2a8;
const CHANNELS = 16;
const SOURCES = 64;

function random(seed: number) {
  let state = seed + 1;
  return (limit: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % limit;
  };
}

function expectLists(chip: RP2350) {
  const selectedBy = new Uint32Array(SOURCES);
  let pending = 0;
  for (const channel of chip.dma.channels) {
    selectedBy[channel.treq] |= 1 << channel.index;
    if (channel['pending']) pending |= 1 << channel.index;
  }
  expect(chip.dma.selectedBy).toEqual(selectedBy);
  expect(chip.dma.pendingChannels).toBe(pending);
}

const pended = (chip: RP2350, core: number) =>
  !!(chip.ppb.coreState[core].nvicPending[0] & (1 << IRQ2350.IO_IRQ_BANK0));

describe('RP2350: lists of the DMA channels', () => {
  it.each([0, 1, 2, 3])('are those of a search, noise %i', (seed) => {
    const chip = new RP2350({ coreArch: 'arm' });
    const next = random(seed);
    expectLists(chip);
    for (let step = 0; step < 400; step++) {
      const channel = DMA_BASE + 0x40 * next(CHANNELS);
      switch (next(8)) {
        case 0:
          chip.writeUint32(DMA_BASE + 0x464, 1 << next(CHANNELS)); // CHAN_ABORT
          break;
        case 1:
          chip.dma.requestDREQ(next(DREQChannel2350.DREQ_SPI1_RX + 1), 1 + next(4));
          break;
        case 2:
          if (!next(20)) chip.dma.reset();
          break;
        case 3:
          if (!next(20)) expect(chip.unserialize(...saved(chip))).toBe(true);
          break;
        default: {
          const treq = next(3) ? next(4) : next(2) ? TREQ_PERMANENT : next(SOURCES);
          chip.writeUint32(channel, 0x20000000 + 4 * next(100));
          chip.writeUint32(channel + 4, 0x20001000 + 4 * next(100));
          chip.writeUint32(channel + 8, next(6));
          const ctrl = next(2) | (next(2) << 1) | (2 << 2) | (next(CHANNELS) << 13) | (treq << 17);
          chip.writeUint32(channel + (next(4) ? 0xc : CTRL), ctrl);
        }
      }
      chip.clock.tick(next(60));
      expectLists(chip);
    }
  });

  it('are made again from a saved state', () => {
    const chip = new RP2350({ coreArch: 'arm' });
    chip.writeUint32(DMA_BASE + 0x40 * 5 + 8, 3);
    chip.writeUint32(DMA_BASE + 0x40 * 5 + 0xc, 1 | (2 << 2) | (TREQ_PERMANENT << 17));
    chip.writeUint32(DMA_BASE + 0x40 * 6 + CTRL, 1 | (7 << 17));
    const [data, length] = saved(chip);
    const other = new RP2350({ coreArch: 'arm' });
    expect(other.unserialize(data, length)).toBe(true);
    expect(other.dma.selectedBy[7]).toBe(1 << 6);
    expect(other.dma.pendingChannels).toBe(1 << 5);
    expectLists(other);
  });
});

function saved(chip: RP2350): [Uint8Array, number] {
  const data = new Uint8Array(chip.serializeSize());
  chip.serialize(data, data.length);
  return [data, data.length];
}

describe('RP2350: GPIO interrupts', () => {
  const edge = (chip: RP2350, value: boolean) => {
    chip.gpio[3].padValue = 0x40;
    chip.gpio[3].setInputValue(value);
  };

  it('come once one is enabled, for an edge from before that, too', () => {
    const chip = new RP2350({ coreArch: 'arm' });
    edge(chip, true);
    expect(pended(chip, 0)).toBe(false);
    chip.writeUint32(IO_BANK0_BASE + PROC0_INTE0, 8 << 12);
    expect([pended(chip, 0), pended(chip, 1)]).toEqual([true, false]);
    chip.writeUint32(IO_BANK0_BASE + PROC0_INTE0, 0);
    expect(pended(chip, 0)).toBe(false);
  });

  it('are forced for core 1', () => {
    const chip = new RP2350({ coreArch: 'arm' });
    chip.writeUint32(IO_BANK0_BASE + PROC1_INTF0, 1);
    edge(chip, true);
    expect([pended(chip, 0), pended(chip, 1)]).toEqual([false, true]);
  });

  it('come in a chip that is restored from a state with one enabled', () => {
    const chip = new RP2350({ coreArch: 'arm' });
    chip.gpio[3].padValue = 0x40;
    chip.writeUint32(IO_BANK0_BASE + PROC0_INTE0, 8 << 12);
    const other = new RP2350({ coreArch: 'arm' });
    expect(other.unserialize(...saved(chip))).toBe(true);
    edge(other, true);
    expect(pended(other, 0)).toBe(true);
  });
});

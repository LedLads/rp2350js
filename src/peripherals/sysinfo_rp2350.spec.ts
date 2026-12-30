import { describe, expect, it } from 'vitest';
import { RP2350 } from '../rp2350';

const CHIP_ID = 0x40000000;
const BOOTROM_MAGIC = 0x10; // 'M', 'u', 2 and the version of the bootrom

const revisionOf = (chipId: number) => chipId >>> 28;

describe('RP2350 SYSINFO', () => {
  it('reports the revision that belongs to the bundled bootrom', () => {
    const chip = new RP2350();
    const magic = chip.readUint32(BOOTROM_MAGIC);
    expect(magic & 0xffffff).toBe(0x02754d);
    // Version 2 is of stepping A2, 3 of A3 and 4 of A4. A3 and A4 both have revision 3, as they
    // differ only in the bootrom.
    const bootromVersion = magic >>> 24;
    expect(revisionOf(chip.readUint32(CHIP_ID))).toBe(Math.min(bootromVersion, 3));
  });

  it('has the CHIP_ID reset value of the datasheet', () => {
    expect(new RP2350().readUint32(CHIP_ID) >>> 0).toBe(0x30004927);
  });

  it('can be another revision, also after a reset', () => {
    const chip = new RP2350();
    chip.sysInfo.revision = 2;
    expect(chip.readUint32(CHIP_ID) >>> 0).toBe(0x20004927);
    chip.reset();
    expect(chip.readUint32(CHIP_ID) >>> 0).toBe(0x20004927);
  });
});

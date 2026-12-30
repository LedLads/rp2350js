import { IRPChip } from '../rpchip';
import { BasePeripheral, Peripheral } from './peripheral';

const CHIP_ID = 0;
const PACKAGE_SEL = 0x4;
const PLATFORM = 0x8;
const GITREF_RP2350 = 0x14;

export class RP2350SysInfo<ChipType extends IRPChip = IRPChip>
  extends BasePeripheral<ChipType>
  implements Peripheral
{
  /** Of CHIP_ID: 2 for stepping A2, 3 for A3 and A4 (which only differ in the bootrom). */
  revision = 3;

  readUint32(offset: number) {
    // All the values here were verified against the silicon, of an A2 except for the revision
    switch (offset) {
      case CHIP_ID:
        return (this.revision << 28) | 0x4927;

      case PACKAGE_SEL:
        return 0x00000000; // QFN80

      case PLATFORM:
        return 0x00000000;

      case GITREF_RP2350:
        return 0x5a09d5a2;
    }
    return super.readUint32(offset);
  }
}

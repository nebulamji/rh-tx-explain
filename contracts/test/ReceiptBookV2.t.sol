// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {ReceiptBookV2} from "../src/ReceiptBookV2.sol";
interface Vm { function prank(address) external; function expectRevert(bytes4) external; }
contract ReceiptBookV2Unit {
  Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
  address constant ROTATOR = address(0x2906);
  address constant V1 = address(0xB00C);

  function test_continuesTheOldBook() public {
    ReceiptBookV2 b = new ReceiptBookV2(address(this), ROTATOR, V1, 242);
    require(b.previousBook() == V1 && b.previousLastRow() == 242 && b.rotator() == ROTATOR && b.writer() == address(this), "pointers");
  }

  function test_writerRecordsInSequence_othersCannot() public {
    ReceiptBookV2 b = new ReceiptBookV2(address(this), ROTATOR, V1, 242);
    require(b.record(address(1), 1e6, address(2), 4663, bytes32(uint256(3)), bytes32(uint256(4)), "trail") == 1, "seq 1");
    require(b.record(address(1), 3e6, address(2), 4663, bytes32(uint256(5)), bytes32(uint256(6)), "audit") == 2, "seq 2");
    vm.prank(address(0xBAD)); vm.expectRevert(ReceiptBookV2.NotWriter.selector); b.record(address(1), 1, address(2), 1, 0, 0, "x");
    vm.prank(ROTATOR); vm.expectRevert(ReceiptBookV2.NotWriter.selector); b.record(address(1), 1, address(2), 1, 0, 0, "x");
    require(b.count() == 2, "count");
  }

  function test_rotatorReplacesALeakedWriter() public {
    ReceiptBookV2 b = new ReceiptBookV2(address(this), ROTATOR, V1, 242);
    b.record(address(1), 1, address(2), 4663, 0, 0, "before");
    vm.prank(ROTATOR); b.setWriter(address(0xBEEF));
    require(b.writer() == address(0xBEEF), "rotated");
    vm.expectRevert(ReceiptBookV2.NotWriter.selector); b.record(address(1), 1, address(2), 4663, 0, 0, "old key");
    vm.prank(address(0xBEEF)); require(b.record(address(1), 1, address(2), 4663, 0, 0, "after") == 2, "new writer continues the sequence");
  }

  function test_onlyTheRotatorRotates() public {
    ReceiptBookV2 b = new ReceiptBookV2(address(this), ROTATOR, V1, 242);
    vm.expectRevert(ReceiptBookV2.NotRotator.selector); b.setWriter(address(0xBEEF));
    vm.prank(ROTATOR); vm.expectRevert(ReceiptBookV2.ZeroWriter.selector); b.setWriter(address(0));
  }
}

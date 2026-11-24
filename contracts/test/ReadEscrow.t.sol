// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {ReadEscrow, IERC20} from "../src/ReadEscrow.sol";
interface Vm { function expectRevert(bytes4) external; }

/// ReadEscrow is retired (review 2026-11-24): it paid a reader for any claimed read with no proof the read happened. It
/// can no longer be deployed; the earlier line tests live in git history.
contract ReadEscrowUnit {
  Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
  function test_cannotBeDeployed() public {
    vm.expectRevert(ReadEscrow.Unsafe.selector);
    new ReadEscrow(IERC20(address(1)));
  }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {JazzBurner} from "../src/JazzBurner.sol";
interface Vm { function expectRevert(bytes4) external; }

/// JazzBurner is retired (review 2026-11-24): any caller chose the route and minOut, so its USDG could be spent with zero
/// $JAZZ burned. It can no longer be deployed; the earlier swap tests live in git history (0d53741).
contract JazzBurnerTest {
  Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
  function test_cannotBeDeployed() public {
    vm.expectRevert(JazzBurner.Unsafe.selector);
    new JazzBurner(address(1), address(2), address(3), address(this), address(4), 25e6, 3600);
  }
}

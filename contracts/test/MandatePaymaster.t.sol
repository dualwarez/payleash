// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandatePaymaster} from "../src/MandatePaymaster.sol";
import {PayeeDirectory} from "../src/PayeeDirectory.sol";
import {TestToken} from "./mocks/TestToken.sol";

contract MandatePaymasterTest is Test {
    MandatePaymaster paymaster;
    PayeeDirectory directory;
    TestToken token;

    address agent = makeAddr("agent");
    address vendor = makeAddr("vendor");
    address stranger = makeAddr("stranger");

    uint128 constant CAP = 500e6;
    uint128 constant AUTO = 100e6;
    uint128 constant BUDGET = 1_000e6;

    bytes32 vendorName;

    function setUp() public {
        token = new TestToken("Test USD8", "tUSD8", 6);
        directory = new PayeeDirectory();
        paymaster = new MandatePaymaster(address(token), address(directory));

        vm.prank(agent);
        directory.register("PayLeash Assistant", "https://payleash.example/agent.json");
        vm.prank(vendor);
        directory.register("Northwind Supplies Ltd", "https://northwind.example/profile.json");
        vendorName = directory.nameHashOf("  NORTHWIND supplies ltd ");

        paymaster.setApprover(address(this), true);
        token.mint(address(this), 10_000e6);
        token.approve(address(paymaster), type(uint256).max);
        paymaster.deposit(10_000e6);

        _grantMandate(CAP, AUTO, BUDGET, uint64(block.timestamp + 30 days), 20, false, true);
    }

    function _grantMandate(
        uint128 cap,
        uint128 autoLimit,
        uint128 budget,
        uint64 until,
        uint64 maxPayments,
        bool restrictPayees,
        bool requireKnownPayee
    ) internal {
        paymaster.setMandate(agent, cap, autoLimit, budget, until, maxPayments, restrictPayees, requireKnownPayee);
    }

    function _propose(address payee, uint128 amount, bytes32 invoiceId) internal returns (uint256 id) {
        vm.prank(agent);
        id = paymaster.propose(payee, amount, invoiceId, vendorName, keccak256("evidence"), false);
    }

    function _paid() internal view returns (uint256) {
        return token.balanceOf(vendor);
    }

    // ---------------------------------------------------------------- happy paths

    function test_AutoLanePaysImmediately() public {
        vm.expectEmit(true, true, true, true);
        emit MandatePaymaster.ProposalPaid(1, vendor, 42e6, keccak256("INV-1"), agent, true);
        uint256 id = _propose(vendor, 42e6, keccak256("INV-1"));

        MandatePaymaster.Proposal memory p = paymaster.proposal(id);
        assertEq(uint8(p.status), uint8(MandatePaymaster.Status.Paid));
        assertEq(_paid(), 42e6);
        assertEq(paymaster.remainingBudget(agent), BUDGET - 42e6);
    }

    function test_AboveAutoLimitWaitsForApproval() public {
        uint256 id = _propose(vendor, AUTO + 1, keccak256("INV-2"));
        assertEq(uint8(paymaster.proposal(id).status), uint8(MandatePaymaster.Status.Pending));
        assertEq(_paid(), 0);
        assertEq(paymaster.remainingBudget(agent), BUDGET, "pending proposals do not consume budget");

        paymaster.approve(id);
        assertEq(_paid(), AUTO + 1);
        assertEq(paymaster.proposal(id).decidedBy, address(this));
    }

    function test_RejectLeavesFundsUntouched() public {
        uint256 id = _propose(vendor, AUTO + 1, keccak256("INV-3"));
        paymaster.reject(id);
        assertEq(uint8(paymaster.proposal(id).status), uint8(MandatePaymaster.Status.Rejected));
        assertEq(_paid(), 0);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.NotPending.selector, id));
        paymaster.approve(id);
    }

    // ---------------------------------------------------------------- confirmation of payee

    function test_NameBoundToAnotherAddressNeedsApproval() public {
        uint256 id = _propose(stranger, 10e6, keccak256("INV-4"));
        assertEq(uint8(paymaster.proposal(id).status), uint8(MandatePaymaster.Status.Pending));
        assertEq(_paid(), 0);
    }

    function test_UnknownPayeeNeedsApprovalWhenRequired() public {
        // the invoice names a vendor nobody has registered
        bytes32 ghost = directory.nameHashOf("Ghost Vendor Ltd");
        vm.prank(agent);
        uint256 id = paymaster.propose(stranger, 10e6, keccak256("INV-5"), ghost, bytes32(0), false);
        assertEq(uint8(paymaster.proposal(id).status), uint8(MandatePaymaster.Status.Pending));
    }

    function test_UnknownPayeePaysWhenNotRequired() public {
        _grantMandate(CAP, AUTO, BUDGET, uint64(block.timestamp + 30 days), 20, false, false);
        vm.prank(stranger);
        directory.register("New Vendor GmbH", "");
        bytes32 newName = directory.nameHashOf("New Vendor GmbH");
        vm.prank(agent);
        uint256 id = paymaster.propose(stranger, 10e6, keccak256("INV-6"), newName, bytes32(0), false);
        assertEq(uint8(paymaster.proposal(id).status), uint8(MandatePaymaster.Status.Paid));
    }

    function test_DirectoryCheck() public view {
        assertEq(uint8(directory.check(vendorName, vendor)), uint8(PayeeDirectory.CoP.Match));
        assertEq(uint8(directory.check(vendorName, stranger)), uint8(PayeeDirectory.CoP.Mismatch));
        assertEq(uint8(directory.check(keccak256("nobody"), vendor)), uint8(PayeeDirectory.CoP.Unknown));
    }

    function test_RegistrarCanOnboardAVendorAndVerifyIt() public {
        address lateVendor = makeAddr("lateVendor");
        uint64 id = directory.registerFor(lateVendor, "Acme Cloud Services", "https://acme.example");
        assertEq(uint8(directory.check(directory.nameHashOf("ACME CLOUD SERVICES"), lateVendor)), uint8(PayeeDirectory.CoP.Match));
        assertFalse(directory.isVerified(id));

        directory.verify(id);
        assertTrue(directory.isVerified(id));

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(PayeeDirectory.NotRegistrar.selector, stranger));
        directory.registerFor(stranger, "Evil Corp", "");
    }

    // ---------------------------------------------------------------- limits

    function test_CapIsHardEvenWithApproval() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.CapExceeded.selector, CAP + 1, CAP));
        paymaster.propose(vendor, CAP + 1, keccak256("INV-7"), vendorName, bytes32(0), false);
    }

    function test_DailyBudgetRollsOverAfterWindow() public {
        _propose(vendor, 400e6, keccak256("A")); // pending -> approve
        paymaster.approve(1);
        _propose(vendor, 400e6, keccak256("B"));
        paymaster.approve(2);
        _propose(vendor, 200e6, keccak256("C"));
        paymaster.approve(3);
        assertEq(_paid(), 1_000e6);

        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.BudgetExceeded.selector, 1, 0));
        _propose(vendor, 1, keccak256("D"));

        vm.warp(block.timestamp + 1 days - 1);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.BudgetExceeded.selector, 1, 0));
        _propose(vendor, 1, keccak256("D"));

        vm.warp(block.timestamp + 1);
        _propose(vendor, 50e6, keccak256("D"));
        assertEq(_paid(), 1_050e6);
    }

    function test_MandateExpires() public {
        vm.warp(block.timestamp + 31 days);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.MandateExpired.selector, agent, uint64(block.timestamp - 1 days)));
        paymaster.propose(vendor, 1, keccak256("INV-8"), vendorName, bytes32(0), false);
    }

    function test_PaymentCountIsLimited() public {
        _grantMandate(CAP, AUTO, BUDGET, uint64(block.timestamp + 30 days), 3, false, true);
        for (uint256 i = 0; i < 3; i++) {
            _propose(vendor, 1, keccak256(abi.encode("n", i)));
        }
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.PaymentCountExhausted.selector, uint64(3)));
        paymaster.propose(vendor, 1, keccak256("n3"), vendorName, bytes32(0), false);
    }

    function test_InvoiceCanOnlyBePaidOnce() public {
        _propose(vendor, 5, keccak256("INV-9"));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.InvoiceAlreadyUsed.selector, keccak256("INV-9")));
        paymaster.propose(vendor, 5, keccak256("INV-9"), vendorName, bytes32(0), false);
    }

    function test_PayeeAllowlist() public {
        _grantMandate(CAP, AUTO, BUDGET, uint64(block.timestamp + 30 days), 20, true, true);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.PayeeNotAllowed.selector, vendor));
        paymaster.propose(vendor, 1, keccak256("INV-10"), vendorName, bytes32(0), false);

        paymaster.setPayeeAllowed(vendor, true);
        _propose(vendor, 1, keccak256("INV-10"));
        assertEq(_paid(), 1);
    }

    // ---------------------------------------------------------------- control

    function test_RevokeBlocksNewProposalsAndPendingApprovals() public {
        uint256 id = _propose(vendor, 200e6, keccak256("INV-11"));
        paymaster.revokeMandate(agent);

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.MandateInactive.selector, agent));
        paymaster.propose(vendor, 1, keccak256("INV-12"), vendorName, bytes32(0), false);

        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.MandateInactive.selector, agent));
        paymaster.approve(id);
        assertEq(_paid(), 0);
    }

    function test_PauseStopsEverything() public {
        paymaster.pause();
        vm.prank(agent);
        vm.expectRevert(MandatePaymaster.EnforcedPause.selector);
        paymaster.propose(vendor, 1, keccak256("INV-13"), vendorName, bytes32(0), false);
        vm.expectRevert(MandatePaymaster.EnforcedPause.selector);
        paymaster.deposit(1);

        paymaster.unpause();
        _propose(vendor, 1, keccak256("INV-13"));
        assertEq(_paid(), 1);
    }

    function test_PendingProposalLapses() public {
        uint256 id = _propose(vendor, 200e6, keccak256("INV-14"));
        vm.warp(block.timestamp + paymaster.pendingTtl() + 1);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.ProposalExpired.selector, id, paymaster.proposal(id).expiresAt));
        paymaster.approve(id);
    }

    function test_AgentCanCancelOwnPendingProposal() public {
        uint256 id = _propose(vendor, 200e6, keccak256("INV-15"));
        vm.prank(agent);
        paymaster.cancel(id);
        assertEq(uint8(paymaster.proposal(id).status), uint8(MandatePaymaster.Status.Cancelled));
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.NotPending.selector, id));
        paymaster.approve(id);
    }

    // ---------------------------------------------------------------- access control

    function test_OnlyAgentCanPropose() public {
        vm.prank(vendor);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.MandateInactive.selector, vendor));
        paymaster.propose(vendor, 1, keccak256("INV-16"), vendorName, bytes32(0), false);
    }

    function test_OnlyApproverCanApprove() public {
        uint256 id = _propose(vendor, 200e6, keccak256("INV-17"));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.NotApprover.selector, agent));
        paymaster.approve(id);
    }

    function test_OnlyOwnerCanGrantMandates() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.NotOwner.selector, agent));
        paymaster.setMandate(agent, 1, 1, 1, uint64(block.timestamp + 1), 1, false, false);
    }

    function test_MandateNeedsRegisteredAgentAndSaneLimits() public {
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.AgentNotRegistered.selector, stranger));
        paymaster.setMandate(stranger, 1, 1, 1, uint64(block.timestamp + 1 days), 1, false, false);

        vm.expectRevert(MandatePaymaster.InvalidMandate.selector);
        paymaster.setMandate(agent, 10, 11, 10, uint64(block.timestamp + 1 days), 1, false, false); // auto > cap

        vm.expectRevert(MandatePaymaster.InvalidMandate.selector);
        paymaster.setMandate(agent, 10, 1, 5, uint64(block.timestamp + 1 days), 1, false, false); // cap > budget
    }

    function test_OnlyOwnerWithdraws() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.NotOwner.selector, agent));
        paymaster.withdraw(agent, 1);
        paymaster.withdraw(address(this), 1);
        assertEq(paymaster.treasuryBalance(), 10_000e6 - 1);
    }

    // ---------------------------------------------------------------- self-restraint

    function test_AssistantCanAskForApprovalInsideTheAutoLane() public {
        vm.prank(agent);
        uint256 id = paymaster.propose(vendor, 42e6, keccak256("INV-18"), vendorName, bytes32(0), true);
        assertEq(uint8(paymaster.proposal(id).status), uint8(MandatePaymaster.Status.Pending));
        assertEq(_paid(), 0);

        paymaster.approve(id);
        assertEq(_paid(), 42e6);
    }

    function test_NotAskingCannotRelaxTheContractRules() public {
        // Above the auto-pay limit: leaving the flag off changes nothing.
        vm.prank(agent);
        uint256 id = paymaster.propose(vendor, AUTO + 1, keccak256("INV-19"), vendorName, bytes32(0), false);
        assertEq(uint8(paymaster.proposal(id).status), uint8(MandatePaymaster.Status.Pending));
        assertEq(_paid(), 0);
    }

    function test_NewMandateResetsThePaymentCount() public {
        _grantMandate(CAP, AUTO, BUDGET, uint64(block.timestamp + 30 days), 1, false, true);
        _propose(vendor, 1, keccak256("only"));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandatePaymaster.PaymentCountExhausted.selector, uint64(1)));
        paymaster.propose(vendor, 1, keccak256("one-too-many"), vendorName, bytes32(0), false);

        _grantMandate(CAP, AUTO, BUDGET, uint64(block.timestamp + 30 days), 1, false, true);
        _propose(vendor, 1, keccak256("fresh"));
        assertEq(_paid(), 2);
    }

    // ---------------------------------------------------------------- invariants

    function testFuzz_SpendNeverExceedsBudget(uint64 a, uint64 b) public {
        // Tight budget so the second payment can cross the line.
        _grantMandate(100e6, 100e6, 150e6, uint64(block.timestamp + 30 days), 20, false, true);
        uint128 first = uint128(bound(a, 1, 100e6));
        uint128 second = uint128(bound(b, 1, 100e6));

        _propose(vendor, first, keccak256("f1"));
        vm.prank(agent);
        try paymaster.propose(vendor, second, keccak256("f2"), vendorName, bytes32(0), false) {
            assertTrue(uint256(first) + second <= 150e6);
        } catch {
            assertTrue(uint256(first) + second > 150e6);
        }
        assertLe(paymaster.remainingBudget(agent), 150e6);
        assertLe(token.balanceOf(vendor), 150e6);
    }
}

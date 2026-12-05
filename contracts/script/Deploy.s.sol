// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";

import {MockUSD8} from "../mocks/MockUSD8.sol";
import {MandatePaymaster} from "../src/MandatePaymaster.sol";
import {PayeeDirectory} from "../src/PayeeDirectory.sol";

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
}

/// @notice Deploys PayLeash and seeds the demo.
///
///         Everything the demo needs ends up in `deployments/<out>.json`:
///         the two contracts, the token, the owner, the assistant and the sample vendors.
///
///         Local chain, one command (Anvil's first account is the owner, its second the assistant):
///           anvil &
///           DEPLOY_TEST_TOKEN=true AGENT_ADDRESS=0x70997970C51812dc3A010C7d01b50e0d17dc79C8 \
///           forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 \
///             --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 --broadcast
///
///         QDay Aevum testnet, once the owner wallet holds tQDAY for gas and some tUSD8:
///           DEPLOYER_PRIVATE_KEY=0x… AGENT_ADDRESS=0x… \
///           forge script script/Deploy.s.sol --rpc-url https://rpc-test.qday.info --broadcast --slow
contract Deploy is Script {
    /// @dev tUSD8 on the QDay Aevum testnet (chain 44005), 6 decimals.
    address constant DEFAULT_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    string constant AGENT_NAME = "PayLeash Assistant";
    string constant AGENT_URI = "https://github.com/dualwarez/payleash#assistant-identity";
    string constant VENDOR_A_NAME = "Northwind Supplies Ltd";
    string constant VENDOR_B_NAME = "Acme Cloud Services";

    /// @notice Deploy both contracts and seed the demo in the same run.
    function run() external {
        uint256 deployerKey = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        if (deployerKey == 0) revert("set DEPLOYER_PRIVATE_KEY");

        address token = vm.envOr("TUSD8_ADDRESS", DEFAULT_TUSD8);
        uint256 seedAmount = vm.envOr("SEED_AMOUNT", uint256(5_000e6));

        vm.startBroadcast(deployerKey);
        if (vm.envOr("DEPLOY_TEST_TOKEN", false)) {
            MockUSD8 mock = new MockUSD8();
            mock.mint(vm.addr(deployerKey), seedAmount * 4);
            token = address(mock);
        }
        PayeeDirectory directory = new PayeeDirectory();
        MandatePaymaster paymaster = new MandatePaymaster(token, address(directory));
        vm.stopBroadcast();

        _seed(directory, paymaster, token, deployerKey);
        _write(token, address(directory), address(paymaster), deployerKey);
    }

    /// @notice Seed an existing deployment again (top up the vault, restore the mandate, add vendors).
    function seed() external {
        uint256 deployerKey = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        if (deployerKey == 0) revert("set DEPLOYER_PRIVATE_KEY");
        address token = vm.envOr("TUSD8_ADDRESS", DEFAULT_TUSD8);
        PayeeDirectory directory = PayeeDirectory(vm.envAddress("DIRECTORY_ADDRESS"));
        MandatePaymaster paymaster = MandatePaymaster(vm.envAddress("PAYMASTER_ADDRESS"));
        _seed(directory, paymaster, token, deployerKey);
        _write(token, address(directory), address(paymaster), deployerKey);
    }

    /// @dev Registers the assistant and the sample vendors, funds the vault and grants the mandate.
    function _seed(PayeeDirectory directory, MandatePaymaster paymaster, address token, uint256 deployerKey) internal {
        address owner = vm.addr(deployerKey);
        address agent = vm.envOr("AGENT_ADDRESS", address(0));
        address vendorA = vm.envOr("VENDOR_A_ADDRESS", address(0));
        address vendorB = vm.envOr("VENDOR_B_ADDRESS", address(0));
        uint256 seedAmount = vm.envOr("SEED_AMOUNT", uint256(5_000e6));
        uint128 cap = uint128(vm.envOr("MANDATE_CAP", uint256(1_000e6)));
        uint128 autoLimit = uint128(vm.envOr("MANDATE_AUTO", uint256(150e6)));
        uint128 budget = uint128(vm.envOr("MANDATE_BUDGET", uint256(3_000e6)));
        uint64 maxPayments = uint64(vm.envOr("MANDATE_MAX_PAYMENTS", uint256(50)));
        uint64 validDays = uint64(vm.envOr("MANDATE_DAYS", uint256(30)));

        vm.startBroadcast(deployerKey);
        // The deployer is the directory's registrar: it onboards identities on behalf of others.
        if (agent != address(0) && directory.idOfOwner(agent) == 0) {
            directory.registerFor(agent, AGENT_NAME, AGENT_URI);
            directory.verify(directory.idOfOwner(agent));
        }
        if (vendorA != address(0) && directory.idOfOwner(vendorA) == 0) {
            directory.registerFor(vendorA, VENDOR_A_NAME, "");
            directory.verify(directory.idOfOwner(vendorA));
        }
        if (vendorB != address(0) && directory.idOfOwner(vendorB) == 0) {
            directory.registerFor(vendorB, VENDOR_B_NAME, "");
            directory.verify(directory.idOfOwner(vendorB));
        }

        paymaster.setApprover(owner, true);
        uint256 held = IERC20Like(token).balanceOf(owner);
        if (seedAmount > 0 && held >= seedAmount) {
            // Low-level on purpose: ERC-20 tokens may return nothing from approve.
            (bool ok,) = token.call(abi.encodeWithSignature("approve(address,uint256)", address(paymaster), seedAmount));
            require(ok, "token approve failed");
            paymaster.deposit(seedAmount);
        } else {
            console2.log("vault NOT funded: owner holds", held, "tokens, SEED_AMOUNT is", seedAmount);
        }
        if (agent != address(0)) {
            paymaster.setMandate(agent, cap, autoLimit, budget, uint64(block.timestamp + validDays * 1 days), maxPayments, false, true);
        }
        vm.stopBroadcast();
    }

    function _write(address token, address directory, address paymaster, uint256 deployerKey) internal {
        string memory json = string.concat(
            '{"chainId":',
            vm.toString(block.chainid),
            ',"token":"',
            vm.toString(token),
            '","directory":"',
            vm.toString(directory),
            '","paymaster":"',
            vm.toString(paymaster),
            '","owner":"',
            vm.toString(vm.addr(deployerKey)),
            '","agent":"',
            vm.toString(vm.envOr("AGENT_ADDRESS", address(0))),
            '","vendorA":"',
            vm.toString(vm.envOr("VENDOR_A_ADDRESS", address(0))),
            '","vendorB":"',
            vm.toString(vm.envOr("VENDOR_B_ADDRESS", address(0))),
            '","deployBlock":',
            vm.toString(block.number),
            "}"
        );
        vm.writeFile(vm.envOr("OUT_FILE", string("deployments/latest.json")), json);

        console2.log("token     ", token);
        console2.log("directory ", directory);
        console2.log("paymaster ", paymaster);
        console2.log("owner     ", vm.addr(deployerKey));
        console2.log("agent     ", vm.envOr("AGENT_ADDRESS", address(0)));
        console2.log("block     ", block.number);
    }
}

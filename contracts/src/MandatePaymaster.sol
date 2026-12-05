// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Like {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

interface IPayeeDirectory {
    function check(bytes32 nameHash, address account) external view returns (uint8);
    function idOfOwner(address owner) external view returns (uint64);
}

/// @title MandatePaymaster
/// @author PayLeash
/// @notice Bounded spending authority for AI payment agents.
///
///         The treasury keeps its keys. An AI assistant never receives them. Instead it is
///         given a *mandate* stored in this contract: a cap per payment, an auto-pay limit,
///         a budget per rolling 24h window, an expiry, a payment count limit and an optional
///         payee allowlist. Every payment the assistant makes is a call into this contract,
///         so a confused or compromised assistant cannot spend beyond its mandate no matter
///         what it was prompted to do.
///
///         Payments above the auto-pay limit, or whose payee name does not match its
///         registered address (Confirmation of Payee), wait for a human approver.
/// @dev Single-tenant: one treasury (owner), many agents, one approver set.
contract MandatePaymaster {
    enum Status {
        Pending,
        Paid,
        Rejected,
        Cancelled
    }

    /// @notice Spending authority granted to one AI assistant.
    struct Mandate {
        /// @dev Hard ceiling for a single payment, in token units.
        uint128 perPaymentCap;
        /// @dev Payments at or below this limit execute without approval.
        uint128 autoLimit;
        /// @dev Maximum total spend in any rolling 24h window.
        uint128 dailyBudget;
        /// @dev Amount already spent inside the current window.
        uint128 spentInWindow;
        /// @dev Timestamp at which the current 24h window started.
        uint64 windowStart;
        /// @dev Unix time after which the mandate is dead.
        uint64 validUntil;
        /// @dev Maximum number of payments under the current mandate.
        uint64 maxPayments;
        /// @dev Payments executed under the current mandate.
        uint64 paidCount;
        /// @dev When true the payee must be on the allowlist.
        bool restrictPayees;
        /// @dev When true a payee name unknown to the directory always needs approval.
        bool requireKnownPayee;
        bool active;
    }

    /// @notice One payment proposal, paid or waiting.
    struct Proposal {
        address agent;
        address payee;
        uint128 amount;
        /// @dev Idempotency key derived from the invoice (payee + invoice number).
        bytes32 invoiceId;
        /// @dev Hash of the assistant's analysis bundle, verifiable off-chain.
        bytes32 evidenceHash;
        /// @dev Normalized payee name as written on the invoice.
        bytes32 payeeNameHash;
        uint64 createdAt;
        uint64 expiresAt;
        address decidedBy;
        Status status;
    }

    uint256 public constant WINDOW = 1 days;

    IERC20Like public immutable token;
    IPayeeDirectory public immutable directory;

    address public owner;
    bool public paused;
    uint64 public pendingTtl = 3 days;
    uint256 public proposalCount;

    mapping(address => bool) public approvers;
    mapping(address => Mandate) public mandates;
    mapping(address => bool) public allowedPayees;
    mapping(uint256 => Proposal) private _proposals;
    /// @dev invoiceId => proposal id (0 means the invoice has never been proposed).
    mapping(bytes32 => uint256) public proposalOfInvoice;

    event OwnerTransferred(address indexed previousOwner, address indexed newOwner);
    event ApproverSet(address indexed approver, bool allowed);
    event Paused(bool paused);
    event PendingTtlSet(uint64 ttl);
    event PayeeAllowed(address indexed payee, bool allowed);
    event MandateSet(address indexed agent, uint128 perPaymentCap, uint128 autoLimit, uint128 dailyBudget, uint64 validUntil, uint64 maxPayments);
    event MandateRevoked(address indexed agent);
    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event ProposalCreated(
        uint256 indexed id,
        address indexed agent,
        address indexed payee,
        uint128 amount,
        bytes32 invoiceId,
        bytes32 payeeNameHash,
        bytes32 evidenceHash,
        uint8 confirmationOfPayee,
        bool needsApproval
    );
    event ProposalPaid(uint256 indexed id, address indexed payee, uint128 amount, bytes32 invoiceId, address decidedBy, bool autoApproved);
    event ProposalRejected(uint256 indexed id, address indexed decidedBy);
    event ProposalCancelled(uint256 indexed id);

    error NotOwner(address caller);
    error NotApprover(address caller);
    error EnforcedPause();
    error NotPending(uint256 id);
    error NotProposalAgent(uint256 id, address caller);
    error ProposalExpired(uint256 id, uint64 expiresAt);
    error MandateInactive(address agent);
    error MandateExpired(address agent, uint64 validUntil);
    error ZeroAmount();
    error CapExceeded(uint128 amount, uint128 cap);
    error BudgetExceeded(uint128 requested, uint128 remaining);
    error PaymentCountExhausted(uint64 maxPayments);
    error PayeeNotAllowed(address payee);
    error InvoiceAlreadyUsed(bytes32 invoiceId);
    error AgentNotRegistered(address agent);
    error InvalidMandate();
    error Reentrancy();
    error TransferFailed();

    uint256 private _locked = 1;

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner(msg.sender);
        _;
    }

    modifier onlyApprover() {
        if (!approvers[msg.sender]) revert NotApprover(msg.sender);
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert EnforcedPause();
        _;
    }

    constructor(address token_, address directory_) {
        token = IERC20Like(token_);
        directory = IPayeeDirectory(directory_);
        owner = msg.sender;
        emit OwnerTransferred(address(0), msg.sender);
    }

    // ================================================================== treasury

    /// @notice Move `amount` tokens from the caller into the treasury.
    function deposit(uint256 amount) external nonReentrant whenNotPaused {
        _safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(msg.sender, amount);
    }

    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        _safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    function treasuryBalance() external view returns (uint256) {
        return token.balanceOf(address(this));
    }

    // ================================================================== mandates

    /// @notice Grant or replace the mandate of `agent`. Zero values disable nothing implicitly:
    ///         every field is written as given.
    function setMandate(
        address agent,
        uint128 perPaymentCap,
        uint128 autoLimit,
        uint128 dailyBudget,
        uint64 validUntil,
        uint64 maxPayments,
        bool restrictPayees,
        bool requireKnownPayee
    ) external onlyOwner {
        if (agent == address(0) || directory.idOfOwner(agent) == 0) revert AgentNotRegistered(agent);
        if (perPaymentCap == 0 || perPaymentCap > dailyBudget || autoLimit > perPaymentCap) revert InvalidMandate();
        if (validUntil <= block.timestamp) revert InvalidMandate();

        Mandate storage m = mandates[agent];
        m.perPaymentCap = perPaymentCap;
        m.autoLimit = autoLimit;
        m.dailyBudget = dailyBudget;
        m.validUntil = validUntil;
        m.maxPayments = maxPayments;
        m.restrictPayees = restrictPayees;
        m.requireKnownPayee = requireKnownPayee;
        m.active = true;
        // A (re)granted mandate starts a fresh budget window and a fresh payment count.
        m.windowStart = uint64(block.timestamp);
        m.spentInWindow = 0;
        m.paidCount = 0;
        emit MandateSet(agent, perPaymentCap, autoLimit, dailyBudget, validUntil, maxPayments);
    }

    /// @notice Kill an assistant's spending authority immediately. Pending proposals become unpayable.
    function revokeMandate(address agent) external onlyOwner {
        mandates[agent].active = false;
        emit MandateRevoked(agent);
    }

    function setPayeeAllowed(address payee, bool allowed) external onlyOwner {
        allowedPayees[payee] = allowed;
        emit PayeeAllowed(payee, allowed);
    }

    function setApprover(address approver, bool allowed) external onlyOwner {
        approvers[approver] = allowed;
        emit ApproverSet(approver, allowed);
    }

    function setPendingTtl(uint64 ttl) external onlyOwner {
        pendingTtl = ttl;
        emit PendingTtlSet(ttl);
    }

    function pause() external onlyOwner {
        paused = true;
        emit Paused(true);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Paused(false);
    }

    function transferOwner(address newOwner) external onlyOwner {
        emit OwnerTransferred(owner, newOwner);
        owner = newOwner;
    }

    // ================================================================== assistant

    /// @notice Propose a payment extracted from an invoice. Called by the assistant.
    /// @param payee Address the invoice asks to be paid.
    /// @param amount Token units to pay (tUSD8 has 6 decimals).
    /// @param invoiceId Idempotency key: each invoice can only ever be paid once.
    /// @param payeeNameHash Normalized payee name as printed on the invoice.
    /// @param evidenceHash Hash of the analysis bundle (extraction, shield checks), kept off-chain.
    /// @param askApproval The assistant may hold a payment back for a human (for example when its own
    ///        checks found something it cannot judge). It can only make itself more cautious, never less:
    ///        everything the contract requires an approval for still does.
    /// @return id The proposal id. Paid immediately when inside the auto-pay lane.
    function propose(
        address payee,
        uint128 amount,
        bytes32 invoiceId,
        bytes32 payeeNameHash,
        bytes32 evidenceHash,
        bool askApproval
    ) external nonReentrant whenNotPaused returns (uint256 id) {
        Mandate storage m = mandates[msg.sender];
        _assertWithinMandate(m, msg.sender, payee, amount);
        if (proposalOfInvoice[invoiceId] != 0) revert InvoiceAlreadyUsed(invoiceId);

        uint8 cop = directory.check(payeeNameHash, payee);
        bool needsApproval = askApproval || amount > m.autoLimit || cop == 2 || (m.requireKnownPayee && cop == 0);

        id = ++proposalCount;
        _proposals[id] = Proposal({
            agent: msg.sender,
            payee: payee,
            amount: amount,
            invoiceId: invoiceId,
            evidenceHash: evidenceHash,
            payeeNameHash: payeeNameHash,
            createdAt: uint64(block.timestamp),
            expiresAt: uint64(block.timestamp) + pendingTtl,
            decidedBy: needsApproval ? address(0) : msg.sender,
            status: needsApproval ? Status.Pending : Status.Paid
        });
        proposalOfInvoice[invoiceId] = id;
        emit ProposalCreated(id, msg.sender, payee, amount, invoiceId, payeeNameHash, evidenceHash, cop, needsApproval);

        if (!needsApproval) {
            _execute(id, m);
            emit ProposalPaid(id, payee, amount, invoiceId, msg.sender, true);
        }
    }

    /// @notice Withdraw one of the caller's own pending proposals.
    function cancel(uint256 id) external {
        Proposal storage p = _proposals[id];
        if (p.agent != msg.sender) revert NotProposalAgent(id, msg.sender);
        if (p.status != Status.Pending) revert NotPending(id);
        p.status = Status.Cancelled;
        emit ProposalCancelled(id);
    }

    // ================================================================== approval

    /// @notice Pay a pending proposal after a human check. The mandate is re-validated here.
    function approve(uint256 id) external onlyApprover nonReentrant whenNotPaused {
        Proposal storage p = _proposals[id];
        if (p.status != Status.Pending) revert NotPending(id);
        if (block.timestamp > p.expiresAt) revert ProposalExpired(id, p.expiresAt);

        Mandate storage m = mandates[p.agent];
        _assertWithinMandate(m, p.agent, p.payee, p.amount);

        p.status = Status.Paid;
        p.decidedBy = msg.sender;
        _execute(id, m);
        emit ProposalPaid(id, p.payee, p.amount, p.invoiceId, msg.sender, false);
    }

    function reject(uint256 id) external onlyApprover {
        Proposal storage p = _proposals[id];
        if (p.status != Status.Pending) revert NotPending(id);
        p.status = Status.Rejected;
        p.decidedBy = msg.sender;
        emit ProposalRejected(id, msg.sender);
    }

    // ================================================================== views

    function proposal(uint256 id) external view returns (Proposal memory) {
        return _proposals[id];
    }

    /// @notice Budget still available to `agent` right now.
    function remainingBudget(address agent) external view returns (uint128) {
        Mandate storage m = mandates[agent];
        uint128 spent = block.timestamp >= m.windowStart + WINDOW ? 0 : m.spentInWindow;
        return m.dailyBudget - spent;
    }

    // ================================================================== internals

    /// @dev Reverts unless `agent` may pay `amount` to `payee` at this moment. Does not charge.
    function _assertWithinMandate(Mandate storage m, address agent, address payee, uint128 amount) private view {
        if (!m.active) revert MandateInactive(agent);
        if (block.timestamp > m.validUntil) revert MandateExpired(agent, m.validUntil);
        if (amount == 0) revert ZeroAmount();
        if (amount > m.perPaymentCap) revert CapExceeded(amount, m.perPaymentCap);
        if (m.paidCount >= m.maxPayments) revert PaymentCountExhausted(m.maxPayments);
        if (m.restrictPayees && !allowedPayees[payee]) revert PayeeNotAllowed(payee);

        uint128 spent = block.timestamp >= m.windowStart + WINDOW ? 0 : m.spentInWindow;
        if (amount > m.dailyBudget - spent) revert BudgetExceeded(amount, m.dailyBudget - spent);
    }

    /// @dev Transfer the tokens and charge the mandate's budget and payment count.
    function _execute(uint256 id, Mandate storage m) private {
        Proposal storage p = _proposals[id];
        _safeTransfer(p.payee, p.amount);

        if (block.timestamp >= m.windowStart + WINDOW) {
            m.windowStart = uint64(block.timestamp);
            m.spentInWindow = 0;
        }
        m.spentInWindow += p.amount;
        m.paidCount += 1;
    }

    function _safeTransfer(address to, uint256 amount) private {
        (bool ok, bytes memory ret) = address(token).call(abi.encodeCall(IERC20Like.transfer, (to, amount)));
        _requireSuccess(ok, ret);
    }

    function _safeTransferFrom(address from, address to, uint256 amount) private {
        (bool ok, bytes memory ret) = address(token).call(abi.encodeCall(IERC20Like.transferFrom, (from, to, amount)));
        _requireSuccess(ok, ret);
    }

    /// @dev Accepts tokens that return nothing, as allowed by the ERC-20 specification.
    function _requireSuccess(bool ok, bytes memory ret) private pure {
        if (!ok) revert TransferFailed();
        if (ret.length != 0 && !abi.decode(ret, (bool))) revert TransferFailed();
    }
}

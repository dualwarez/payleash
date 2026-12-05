// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PayeeDirectory
/// @notice On-chain "Confirmation of Payee" registry plus identity registry.
///
///         A vendor claims a display name by binding it to a payment address.
///         When an invoice names a payee, the paymaster asks this directory whether
///         that name really belongs to the address the invoice wants to pay.
///         A mismatch is the classic "our bank details have changed" fraud signal.
///
///         AI assistants register the same way, so every actor PayLeash deals with
///         (vendor or agent) has an on-chain identity: one id, one owning address,
///         a name and a metadata URI. The layout follows the ERC-8004 idea of an
///         identity-to-address registry; it is a minimal, self-contained version.
contract PayeeDirectory {
    /// @notice Result of matching an invoice's payee name against an address.
    enum CoP {
        /// @dev The name was never registered.
        Unknown,
        /// @dev The name is registered to this exact address.
        Match,
        /// @dev The name is registered to a different address.
        Mismatch
    }

    struct Identity {
        uint64 id;
        address owner;
        bytes32 nameHash;
        string name;
        string metadataURI;
        bool verified;
    }

    uint64 public nextId = 1;
    address public registrar;

    mapping(bytes32 nameHash => uint64 id) public idOfName;
    mapping(address owner => uint64 id) public idOfOwner;
    mapping(uint64 id => Identity) private _identities;

    event Registered(uint64 indexed id, address indexed owner, bytes32 indexed nameHash, string name, string metadataURI);
    event MetadataUpdated(uint64 indexed id, string metadataURI);
    event Verified(uint64 indexed id, address indexed registrar);
    event RegistrarTransferred(address indexed previousRegistrar, address indexed newRegistrar);

    error NameTaken(bytes32 nameHash);
    error AlreadyRegistered(address owner);
    error NameEmpty();
    error NotIdentityOwner(uint64 id, address caller);
    error NotRegistrar(address caller);

    constructor() {
        registrar = msg.sender;
    }

    // ------------------------------------------------------------------ registration

    /// @notice Claim a name for the caller. One name per address, one address per name.
    /// @param name Display name, e.g. "Northwind Supplies Ltd". Matched case- and whitespace-insensitively.
    /// @param metadataURI Optional link to a profile document (can be empty).
    function register(string calldata name, string calldata metadataURI) external returns (uint64 id) {
        id = _register(msg.sender, name, metadataURI);
    }

    /// @notice Register on behalf of `owner`. Used by the registrar to onboard vendors that
    ///         signed up off-chain, and to seed the directory on a fresh deployment.
    function registerFor(address owner, string calldata name, string calldata metadataURI) external returns (uint64 id) {
        if (msg.sender != registrar) revert NotRegistrar(msg.sender);
        id = _register(owner, name, metadataURI);
    }

    function _register(address owner, string calldata name, string calldata metadataURI) private returns (uint64 id) {
        bytes32 nameHash = nameHashOf(name);
        if (nameHash == bytes32(0)) revert NameEmpty();
        if (idOfName[nameHash] != 0) revert NameTaken(nameHash);
        if (idOfOwner[owner] != 0) revert AlreadyRegistered(owner);

        id = nextId++;
        _identities[id] = Identity({
            id: id,
            owner: owner,
            nameHash: nameHash,
            name: name,
            metadataURI: metadataURI,
            verified: false
        });
        idOfName[nameHash] = id;
        idOfOwner[owner] = id;
        emit Registered(id, owner, nameHash, name, metadataURI);
    }

    /// @notice Update the metadata document of an identity you own.
    function updateMetadata(uint64 id, string calldata metadataURI) external {
        if (_identities[id].owner != msg.sender) revert NotIdentityOwner(id, msg.sender);
        _identities[id].metadataURI = metadataURI;
        emit MetadataUpdated(id, metadataURI);
    }

    // ------------------------------------------------------------------ matching

    /// @notice Confirmation of Payee: does `nameHash` belong to `account`?
    function check(bytes32 nameHash, address account) public view returns (CoP) {
        uint64 id = idOfName[nameHash];
        if (id == 0) return CoP.Unknown;
        return _identities[id].owner == account ? CoP.Match : CoP.Mismatch;
    }

    /// @notice Hash a display name the way the registry stores it: ASCII-lowercased, trimmed.
    function nameHashOf(string calldata name) public pure returns (bytes32) {
        bytes memory raw = bytes(name);
        uint256 start = 0;
        uint256 end = raw.length;
        while (start < end && _isSpace(raw[start])) start++;
        while (end > start && _isSpace(raw[end - 1])) end--;
        bytes memory normalized = new bytes(end - start);
        uint256 j = 0;
        for (uint256 i = start; i < end; i++) {
            bytes1 c = raw[i];
            if (c >= 0x41 && c <= 0x5A) c = bytes1(uint8(c) + 32); // A-Z -> a-z
            normalized[j++] = c;
        }
        return keccak256(normalized);
    }

    function _isSpace(bytes1 c) private pure returns (bool) {
        return c == 0x20 || c == 0x09 || c == 0x0A || c == 0x0D;
    }

    // ------------------------------------------------------------------ registrar

    /// @notice Mark an identity as checked by the registrar (e.g. vendor vetted off-chain).
    function verify(uint64 id) external {
        if (msg.sender != registrar) revert NotRegistrar(msg.sender);
        _identities[id].verified = true;
        emit Verified(id, msg.sender);
    }

    function transferRegistrar(address newRegistrar) external {
        if (msg.sender != registrar) revert NotRegistrar(msg.sender);
        emit RegistrarTransferred(registrar, newRegistrar);
        registrar = newRegistrar;
    }

    // ------------------------------------------------------------------ views

    function get(uint64 id) external view returns (Identity memory) {
        return _identities[id];
    }

    function isVerified(uint64 id) external view returns (bool) {
        return _identities[id].verified;
    }
}

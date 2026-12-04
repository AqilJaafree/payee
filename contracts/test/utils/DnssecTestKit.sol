// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {IDNSSEC, DnssecProof} from "../../src/dnssec/DnssecProof.sol";

/// @notice Stands in for ENS's DNSSECImpl: checks each step's validity window against `block.timestamp`
/// and returns the last step's RRs, but does not check signatures.
contract MockDNSSEC is IDNSSEC {
    error SignatureExpired();
    error SignatureNotValidYet();

    function verifyRRSet(RRSetWithSignature[] calldata input)
        external
        view
        returns (bytes memory rrs, uint32 inception)
    {
        for (uint256 i; i < input.length; ++i) {
            bytes calldata r = input[i].rrset;
            uint32 exp = uint32(bytes4(r[8:12]));
            uint32 inc = uint32(bytes4(r[12:16]));
            if (exp < block.timestamp) revert SignatureExpired();
            if (inc > block.timestamp) revert SignatureNotValidYet();
            inception = inc;
            if (i == input.length - 1) {
                uint256 o = 18;
                while (uint8(r[o]) != 0) o += uint8(r[o]) + 1;
                rrs = r[o + 1:];
            }
        }
    }
}

/// @notice Exposes the library's calldata functions to tests.
contract DnssecProofHarness {
    function freshness(IDNSSEC.RRSetWithSignature[] calldata proof)
        external
        pure
        returns (DnssecProof.Freshness memory)
    {
        return DnssecProof.freshness(proof);
    }

    function payeeFromTxt(bytes memory rrs, bytes memory name) external pure returns (address) {
        return DnssecProof.payeeFromTxt(rrs, name);
    }

    function payeeRecordName(bytes memory host) external pure returns (bytes memory) {
        return DnssecProof.payeeRecordName(host);
    }
}

/// @notice Builds synthetic proofs shaped like real ones (root → com → example.com → TXT).
library DnssecTestKit {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    bytes internal constant ROOT = hex"00";
    bytes internal constant COM = hex"03636f6d00";

    function rrsig(uint16 typeCovered, bytes memory signer, uint32 inception, uint32 expiration)
        internal
        pure
        returns (bytes memory)
    {
        uint8 labels;
        for (uint256 o; signer[o] != 0; o += uint8(signer[o]) + 1) {
            ++labels;
        }
        return abi.encodePacked(
            typeCovered, uint8(13), labels, uint32(3600), expiration, inception, uint16(1), signer
        );
    }

    function dnsName(string memory host) internal pure returns (bytes memory out) {
        bytes memory h = bytes(host);
        uint256 start;
        for (uint256 i; i <= h.length; ++i) {
            if (i == h.length || h[i] == ".") {
                bytes memory label = new bytes(i - start);
                for (uint256 j; j < label.length; ++j) {
                    label[j] = h[start + j];
                }
                out = abi.encodePacked(out, uint8(label.length), label);
                start = i + 1;
            }
        }
        out = abi.encodePacked(out, uint8(0));
    }

    function txtRR(bytes memory name, string[] memory strings) internal pure returns (bytes memory) {
        bytes memory rdata;
        for (uint256 i; i < strings.length; ++i) {
            rdata = abi.encodePacked(rdata, uint8(bytes(strings[i]).length), strings[i]);
        }
        return abi.encodePacked(name, uint16(16), uint16(1), uint32(300), uint16(rdata.length), rdata);
    }

    function payeeString(address a) internal pure returns (string memory) {
        return string.concat("payee=", vm.toString(a));
    }

    /// @param dsInception when `com` signed the host's DS record; it is valid for `dsValidity`.
    /// @param txtInception when the host signed its `_payee` TXT record.
    function proof(
        string memory host,
        address payee,
        uint32 dsInception,
        uint32 dsValidity,
        uint32 txtInception
    ) internal pure returns (IDNSSEC.RRSetWithSignature[] memory p) {
        bytes memory zone = dnsName(host);
        bytes memory name = abi.encodePacked(hex"065f7061796565", zone); // _payee.<host>
        string[] memory s = new string[](1);
        s[0] = payeeString(payee);
        uint32 longAgo = dsInception - 30 days;
        uint32 farAhead = dsInception + 60 days;

        p = new IDNSSEC.RRSetWithSignature[](6);
        p[0].rrset = rrsig(48, ROOT, longAgo, farAhead); // DNSKEY .
        p[1].rrset = rrsig(43, ROOT, longAgo, farAhead); // DS com, signed by the root
        p[2].rrset = rrsig(48, COM, longAgo, farAhead); // DNSKEY com
        p[3].rrset = rrsig(43, COM, dsInception, dsInception + dsValidity); // DS <host>, signed by com
        p[4].rrset = rrsig(48, zone, longAgo, farAhead); // DNSKEY <host>
        p[5].rrset = abi.encodePacked(rrsig(16, zone, txtInception, txtInception + 2 days), txtRR(name, s));
        for (uint256 i; i < 6; ++i) {
            p[i].sig = hex"00";
        }
    }
}

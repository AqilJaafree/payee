// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice ENS's DNSSEC oracle (`DNSSECImpl`). Verifies a chain of signed RRsets from the root
/// trust anchors and returns the last RRset. Every signature must be unexpired at `block.timestamp`.
interface IDNSSEC {
    struct RRSetWithSignature {
        bytes rrset; // RRSIG rdata without the signature, then the RRs it signs (canonical wire format)
        bytes sig;
    }

    function verifyRRSet(RRSetWithSignature[] calldata input)
        external
        view
        returns (bytes memory rrs, uint32 inception);
}

/// @title DnssecProof
/// @notice Reads what Payee needs from a DNSSEC proof that ENS's oracle has verified:
/// the `payee=<address>` TXT record at `_payee.<host>` (FAC-4), and the proof's freshness (FAC-5).
library DnssecProof {
    uint16 internal constant TYPE_TXT = 16;
    uint16 internal constant TYPE_DS = 43;

    // RRSIG rdata: typeCovered(2) algorithm(1) labels(1) originalTTL(4) expiration(4) inception(4) keyTag(2) signerName
    uint256 internal constant RRSIG_SIGNER = 18;

    error MalformedProof();
    error NoTldSignedDS();
    error NoPayeeRecord();
    error AmbiguousPayeeRecord();
    error WrongName();

    struct Freshness {
        uint32 dsInception; // when the TLD signed the domain's DS record: the clock a domain holder can't forge
        uint32 dsValidity; // `V`: that signature's expiration − inception
        uint32 txtInception; // when the TXT RRset was signed: tie-break
    }

    /// @notice Packs freshness so that comparing two values compares (DS inception, then TXT inception).
    function packed(Freshness memory f) internal pure returns (uint64) {
        return (uint64(f.dsInception) << 32) | f.txtInception;
    }

    /// @notice FAC-5. The DS step used is the last one signed by a top-level domain (signer name with one
    /// label), i.e. the TLD's signature on the registered domain's DS record. Neither the domain owner nor a
    /// hijacker holding the domain's own keys can produce that signature.
    /// @dev Multi-label public suffixes (e.g. `co.uk`) aren't handled in the hackathon build.
    function freshness(IDNSSEC.RRSetWithSignature[] calldata proof)
        internal
        pure
        returns (Freshness memory f)
    {
        if (proof.length == 0) revert MalformedProof();
        bool found;
        for (uint256 i; i < proof.length; ++i) {
            bytes calldata r = proof[i].rrset;
            if (r.length <= RRSIG_SIGNER) revert MalformedProof();
            if (_u16(r, 0) == TYPE_DS && _labelCount(r, RRSIG_SIGNER) == 1) {
                uint32 expiration = _u32(r, 8);
                uint32 inception = _u32(r, 12);
                f.dsInception = inception;
                f.dsValidity = expiration - inception;
                found = true;
            }
        }
        if (!found) revert NoTldSignedDS();
        bytes calldata last = proof[proof.length - 1].rrset;
        if (_u16(last, 0) != TYPE_TXT) revert MalformedProof();
        f.txtInception = _u32(last, 12);
    }

    /// @notice FAC-4. In the RRset returned by the oracle, finds the TXT records named `name` and returns the
    /// address in the single `payee=0x…` string. Reverts if there is none, or more than one.
    function payeeFromTxt(bytes memory rrs, bytes memory name) internal pure returns (address payee) {
        uint256 o;
        bool found;
        while (o < rrs.length) {
            uint256 nameEnd = _nameEnd(rrs, o);
            if (nameEnd + 10 > rrs.length) revert MalformedProof();
            uint16 rtype = _mu16(rrs, nameEnd);
            uint256 rdlen = _mu16(rrs, nameEnd + 8);
            uint256 rdata = nameEnd + 10;
            if (rdata + rdlen > rrs.length) revert MalformedProof();
            if (rtype == TYPE_TXT) {
                if (!_eqSlice(rrs, o, nameEnd, name)) revert WrongName();
                // character-strings: <len><bytes>…
                uint256 p = rdata;
                while (p < rdata + rdlen) {
                    uint256 sl = uint8(rrs[p]);
                    if (p + 1 + sl > rdata + rdlen) revert MalformedProof();
                    (bool ok, address a) = _parsePayee(rrs, p + 1, sl);
                    if (ok) {
                        if (found && a != payee) revert AmbiguousPayeeRecord();
                        payee = a;
                        found = true;
                    }
                    p += 1 + sl;
                }
            }
            o = rdata + rdlen;
        }
        if (!found) revert NoPayeeRecord();
    }

    /// @notice `_payee.<host>` in DNS wire format. `host` must already be normalised (lowercase, dotted).
    function payeeRecordName(bytes memory host) internal pure returns (bytes memory out) {
        out = abi.encodePacked(uint8(6), "_payee");
        uint256 start;
        for (uint256 i; i <= host.length; ++i) {
            if (i == host.length || host[i] == ".") {
                out = abi.encodePacked(out, uint8(i - start), _slice(host, start, i));
                start = i + 1;
            }
        }
        out = abi.encodePacked(out, uint8(0));
    }

    // ------------------------------------------------------------------ helpers

    function _parsePayee(bytes memory b, uint256 p, uint256 len) private pure returns (bool, address) {
        // "payee=0x" + 40 hex digits
        if (len != 48) return (false, address(0));
        bytes8 prefix;
        assembly {
            prefix := mload(add(add(b, 0x20), p))
        }
        if (prefix != bytes8("payee=0x")) return (false, address(0));
        uint160 v;
        for (uint256 i = p + 8; i < p + 48; ++i) {
            uint8 c = uint8(b[i]);
            uint8 d;
            if (c >= 48 && c <= 57) d = c - 48;
            else if (c >= 97 && c <= 102) d = c - 87;
            else if (c >= 65 && c <= 70) d = c - 55;
            else return (false, address(0));
            v = (v << 4) | d;
        }
        return (true, address(v));
    }

    function _labelCount(bytes calldata b, uint256 o) private pure returns (uint256 n) {
        while (true) {
            if (o >= b.length) revert MalformedProof();
            uint256 l = uint8(b[o]);
            if (l == 0) return n;
            ++n;
            o += l + 1;
        }
    }

    function _nameEnd(bytes memory b, uint256 o) private pure returns (uint256) {
        while (true) {
            if (o >= b.length) revert MalformedProof();
            uint256 l = uint8(b[o]);
            if (l == 0) return o + 1;
            if (l > 63) revert MalformedProof(); // no compression in canonical form
            o += l + 1;
        }
    }

    function _eqSlice(bytes memory b, uint256 start, uint256 end, bytes memory other)
        private
        pure
        returns (bool)
    {
        if (end - start != other.length) return false;
        bytes32 h;
        assembly {
            h := keccak256(add(add(b, 0x20), start), sub(end, start))
        }
        return h == keccak256(other);
    }

    function _slice(bytes memory b, uint256 start, uint256 end) private pure returns (bytes memory out) {
        out = new bytes(end - start);
        for (uint256 i; i < out.length; ++i) {
            out[i] = b[start + i];
        }
    }

    function _u16(bytes calldata b, uint256 o) private pure returns (uint16) {
        return (uint16(uint8(b[o])) << 8) | uint8(b[o + 1]);
    }

    function _u32(bytes calldata b, uint256 o) private pure returns (uint32) {
        return (uint32(uint8(b[o])) << 24) | (uint32(uint8(b[o + 1])) << 16) | (uint32(uint8(b[o + 2])) << 8)
            | uint8(b[o + 3]);
    }

    function _mu16(bytes memory b, uint256 o) private pure returns (uint16) {
        return (uint16(uint8(b[o])) << 8) | uint8(b[o + 1]);
    }
}

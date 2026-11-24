// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ReceiptBookV2
/// @notice New Jazz City's sequenced receipts, continued. One row per paid job or anchored record, in order: who paid,
///         how much, the payment transaction, what was delivered (the hash of the published work) and a short label.
///         Rows are never edited or deleted. Same `record` call and `Recorded` event as ReceiptBook v1, so readers and
///         writers only swap the address.
///
///         What changed from v1: v1's writer was fixed for good, so a leaked writer key could never be retired. Here a
///         separate rotator (the City wallet) can replace the writer. The rotator cannot write, edit or delete rows; it
///         can only name who writes the next ones, and every change is an event at a known row. The book also names the
///         book it continues and the last row of that book that is ours, so the whole sequence reads end to end.
contract ReceiptBookV2 {
    /// @notice The book this one continues (ReceiptBook v1) and the last row of it that New Jazz City wrote.
    address public immutable previousBook;
    uint64 public immutable previousLastRow;
    /// @notice The only address that can replace the writer.
    address public immutable rotator;

    address public writer;
    uint64 public count;

    event Recorded(uint64 indexed seq, address indexed buyer, address indexed token, uint256 amount, uint256 chainId, bytes32 payTx, bytes32 workHash, string label);
    /// @notice From row `fromSeq` on, rows are written by `writer`.
    event WriterSet(address indexed writer, uint64 fromSeq);

    error NotWriter();
    error NotRotator();
    error ZeroWriter();

    constructor(address writer_, address rotator_, address previousBook_, uint64 previousLastRow_) {
        if (writer_ == address(0) || rotator_ == address(0)) revert ZeroWriter();
        writer = writer_;
        rotator = rotator_;
        previousBook = previousBook_;
        previousLastRow = previousLastRow_;
        emit WriterSet(writer_, 1);
    }

    function record(address buyer, uint256 amount, address token, uint256 chainId, bytes32 payTx, bytes32 workHash, string calldata label) external returns (uint64 seq) {
        if (msg.sender != writer) revert NotWriter();
        seq = ++count;
        emit Recorded(seq, buyer, token, amount, chainId, payTx, workHash, label);
    }

    /// @notice Names a new writer for every row from the next one on (for a leaked or retired writer key).
    function setWriter(address writer_) external {
        if (msg.sender != rotator) revert NotRotator();
        if (writer_ == address(0)) revert ZeroWriter();
        writer = writer_;
        emit WriterSet(writer_, count + 1);
    }
}

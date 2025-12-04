pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract EscapeRoomFHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public isProvider;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;
    uint256 public cooldownSeconds = 30;
    bool public paused = false;
    uint256 public currentBatchId = 1;
    bool public batchOpen = false;

    struct Clue {
        euint32 encryptedValue;
        address provider;
        uint256 batchId;
    }
    mapping(uint256 => Clue) public clues; // clueId -> Clue
    uint256 public numClues = 0;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event CooldownSecondsSet(uint256 oldCooldownSeconds, uint256 newCooldownSeconds);
    event ContractPaused(address indexed account);
    event ContractUnpaused(address indexed account);
    event BatchOpened(uint256 batchId);
    event BatchClosed(uint256 batchId);
    event ClueSubmitted(uint256 indexed clueId, address indexed provider, uint256 batchId);
    event DecryptionRequested(uint256 indexed requestId, uint256 batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 batchId, uint256[] decryptedValues);

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchNotOpen();
    error InvalidBatchId();
    error ReplayAttempt();
    error StateMismatch();
    error InvalidProof();
    error NoCluesToDecrypt();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier checkSubmissionCooldown() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    modifier checkDecryptionCooldown() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
        isProvider[owner] = true;
        emit ProviderAdded(owner);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address previousOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(previousOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        if (!isProvider[provider]) {
            isProvider[provider] = true;
            emit ProviderAdded(provider);
        }
    }

    function removeProvider(address provider) external onlyOwner {
        if (isProvider[provider]) {
            isProvider[provider] = false;
            emit ProviderRemoved(provider);
        }
    }

    function setCooldownSeconds(uint256 newCooldownSeconds) external onlyOwner {
        uint256 oldCooldownSeconds = cooldownSeconds;
        cooldownSeconds = newCooldownSeconds;
        emit CooldownSecondsSet(oldCooldownSeconds, newCooldownSeconds);
    }

    function pause() external onlyOwner whenNotPaused {
        paused = true;
        emit ContractPaused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit ContractUnpaused(msg.sender);
    }

    function openBatch() external onlyOwner whenNotPaused {
        currentBatchId++;
        batchOpen = true;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch() external onlyOwner whenNotPaused {
        batchOpen = false;
        emit BatchClosed(currentBatchId);
    }

    function submitClue(euint32 encryptedValue) external onlyProvider whenNotPaused checkSubmissionCooldown {
        if (!batchOpen) revert BatchNotOpen();
        numClues++;
        clues[numClues] = Clue(encryptedValue, msg.sender, currentBatchId);
        lastSubmissionTime[msg.sender] = block.timestamp;
        emit ClueSubmitted(numClues, msg.sender, currentBatchId);
    }

    function requestPuzzleSolution(uint256 batchIdToSolve) external whenNotPaused checkDecryptionCooldown {
        if (batchIdToSolve == 0 || batchIdToSolve >= currentBatchId) revert InvalidBatchId();

        uint256[] memory clueIdsToSolve = new uint256[](numClues);
        uint256 count = 0;
        for (uint256 i = 1; i <= numClues; i++) {
            if (clues[i].batchId == batchIdToSolve) {
                clueIdsToSolve[count] = i;
                count++;
            }
        }

        if (count == 0) revert NoCluesToDecrypt();

        euint32[] memory encryptedClues = new euint32[](count);
        for (uint256 i = 0; i < count; i++) {
            encryptedClues[i] = clues[clueIdsToSolve[i]].encryptedValue;
        }

        euint32 sumEncrypted = FHE.asEuint32(0);
        for (uint256 i = 0; i < count; i++) {
            sumEncrypted = sumEncrypted.add(encryptedClues[i]);
        }

        bytes32[] memory cts = new bytes32[](1);
        cts[0] = sumEncrypted.toBytes32();

        bytes32 stateHash = keccak256(abi.encode(cts, address(this)));
        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);
        decryptionContexts[requestId] = DecryptionContext(batchIdToSolve, stateHash, false);
        lastDecryptionRequestTime[msg.sender] = block.timestamp;
        emit DecryptionRequested(requestId, batchIdToSolve);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        if (decryptionContexts[requestId].processed) revert ReplayAttempt();

        // Rebuild cts array in the exact same order as in requestPuzzleSolution
        // This involves re-calculating the sum of clues for the batch associated with this requestId
        uint256 batchIdForRequest = decryptionContexts[requestId].batchId;
        uint256 count = 0;
        for (uint256 i = 1; i <= numClues; i++) {
            if (clues[i].batchId == batchIdForRequest) {
                count++;
            }
        }

        if (count == 0) {
            decryptionContexts[requestId].processed = true; // Mark as processed to prevent replay
            revert NoCluesToDecrypt(); // Should not happen if requestPuzzleSolution was called correctly
        }

        euint32[] memory encryptedCluesForVerification = new euint32[](count);
        uint256 idx = 0;
        for (uint256 i = 1; i <= numClues; i++) {
            if (clues[i].batchId == batchIdForRequest) {
                encryptedCluesForVerification[idx] = clues[i].encryptedValue;
                idx++;
            }
        }
        
        euint32 sumEncryptedForVerification = FHE.asEuint32(0);
        for (uint256 i = 0; i < count; i++) {
            sumEncryptedForVerification = sumEncryptedForVerification.add(encryptedCluesForVerification[i]);
        }
        
        bytes32[] memory ctsForVerification = new bytes32[](1);
        ctsForVerification[0] = sumEncryptedForVerification.toBytes32();
        bytes32 currentHash = keccak256(abi.encode(ctsForVerification, address(this)));

        if (currentHash != decryptionContexts[requestId].stateHash) {
            decryptionContexts[requestId].processed = true; // Mark as processed to prevent replay
            revert StateMismatch();
        }

        if (!FHE.checkSignatures(requestId, cleartexts, proof)) {
            decryptionContexts[requestId].processed = true; // Mark as processed to prevent replay
            revert InvalidProof();
        }

        uint256[] memory decryptedValues = abi.decode(cleartexts, (uint256[]));
        if (decryptedValues.length != 1) {
            decryptionContexts[requestId].processed = true; // Mark as processed to prevent replay
            revert InvalidProof(); // Or a more specific error
        }

        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, batchIdForRequest, decryptedValues);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 value) internal view {
        if (!value.isInitialized()) {
            revert("FHE: euint32 not initialized");
        }
    }

    function _requireInitialized(euint32 value) internal view {
        if (!value.isInitialized()) {
            revert("FHE: euint32 not initialized");
        }
    }
}
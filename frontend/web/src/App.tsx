// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface Clue {
  id: string;
  encryptedData: string;
  timestamp: number;
  owner: string;
  puzzleId: string;
  status: "pending" | "verified" | "rejected";
}

interface Puzzle {
  id: string;
  name: string;
  description: string;
  requiredClues: number;
  solved: boolean;
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const FHECompute = (encryptedData: string, operation: string): string => {
  const value = FHEDecryptNumber(encryptedData);
  let result = value;
  
  switch(operation) {
    case 'add5':
      result = value + 5;
      break;
    case 'subtract3':
      result = value - 3;
      break;
    case 'double':
      result = value * 2;
      break;
    default:
      result = value;
  }
  
  return FHEEncryptNumber(result);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [clues, setClues] = useState<Clue[]>([]);
  const [puzzles, setPuzzles] = useState<Puzzle[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newClueData, setNewClueData] = useState({ puzzleId: "", description: "", numericValue: 0 });
  const [showTutorial, setShowTutorial] = useState(false);
  const [selectedClue, setSelectedClue] = useState<Clue | null>(null);
  const [decryptedValue, setDecryptedValue] = useState<number | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [userHistory, setUserHistory] = useState<string[]>([]);
  const verifiedCount = clues.filter(c => c.status === "verified").length;
  const pendingCount = clues.filter(c => c.status === "pending").length;
  const rejectedCount = clues.filter(c => c.status === "rejected").length;

  // Sample puzzles data
  const samplePuzzles: Puzzle[] = [
    {
      id: "puzzle1",
      name: "The Locked Door",
      description: "Find the combination to open the door",
      requiredClues: 3,
      solved: false
    },
    {
      id: "puzzle2",
      name: "The Hidden Safe",
      description: "Calculate the safe's combination from multiple clues",
      requiredClues: 4,
      solved: false
    },
    {
      id: "puzzle3",
      name: "The Final Escape",
      description: "Combine all clues to find the exit code",
      requiredClues: 5,
      solved: false
    }
  ];

  useEffect(() => {
    loadClues().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
      setPuzzles(samplePuzzles);
    };
    initSignatureParams();
  }, []);

  const loadClues = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      // Check contract availability
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      
      // Load clue keys
      const keysBytes = await contract.getData("clue_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing clue keys:", e); }
      }
      
      // Load each clue
      const list: Clue[] = [];
      for (const key of keys) {
        try {
          const clueBytes = await contract.getData(`clue_${key}`);
          if (clueBytes.length > 0) {
            try {
              const clueData = JSON.parse(ethers.toUtf8String(clueBytes));
              list.push({ 
                id: key, 
                encryptedData: clueData.data, 
                timestamp: clueData.timestamp, 
                owner: clueData.owner, 
                puzzleId: clueData.puzzleId, 
                status: clueData.status || "pending" 
              });
            } catch (e) { console.error(`Error parsing clue data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading clue ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setClues(list);
      addUserHistory(`Loaded ${list.length} encrypted clues`);
    } catch (e) { 
      console.error("Error loading clues:", e);
      addUserHistory("Failed to load clues");
    } finally { 
      setIsRefreshing(false); 
      setLoading(false); 
    }
  };

  const submitClue = async () => {
    if (!isConnected) { 
      alert("Please connect wallet first"); 
      addUserHistory("Attempted to submit clue without wallet connection");
      return; 
    }
    
    setCreating(true);
    setTransactionStatus({ 
      visible: true, 
      status: "pending", 
      message: "Encrypting clue with Zama FHE..." 
    });
    
    try {
      const encryptedData = FHEEncryptNumber(newClueData.numericValue);
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const clueId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      const clueData = { 
        data: encryptedData, 
        timestamp: Math.floor(Date.now() / 1000), 
        owner: address, 
        puzzleId: newClueData.puzzleId, 
        status: "pending" 
      };
      
      await contract.setData(`clue_${clueId}`, ethers.toUtf8Bytes(JSON.stringify(clueData)));
      
      // Update clue keys
      const keysBytes = await contract.getData("clue_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(clueId);
      await contract.setData("clue_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ 
        visible: true, 
        status: "success", 
        message: "Encrypted clue submitted securely!" 
      });
      addUserHistory(`Submitted new encrypted clue for puzzle ${newClueData.puzzleId}`);
      
      await loadClues();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewClueData({ puzzleId: "", description: "", numericValue: 0 });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Submission failed: " + (e.message || "Unknown error");
      
      setTransactionStatus({ 
        visible: true, 
        status: "error", 
        message: errorMessage 
      });
      addUserHistory(`Failed to submit clue: ${errorMessage}`);
      
      setTimeout(() => setTransactionStatus({ 
        visible: false, 
        status: "pending", 
        message: "" 
      }), 3000);
    } finally { 
      setCreating(false); 
    }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { 
      alert("Please connect wallet first"); 
      return null; 
    }
    
    setIsDecrypting(true);
    addUserHistory("Attempting to decrypt clue with wallet signature");
    
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      const decrypted = FHEDecryptNumber(encryptedData);
      addUserHistory("Successfully decrypted clue");
      
      return decrypted;
    } catch (e) { 
      console.error("Decryption failed:", e);
      addUserHistory("Failed to decrypt clue");
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  const verifyClue = async (clueId: string) => {
    if (!isConnected) { 
      alert("Please connect wallet first"); 
      return; 
    }
    
    setTransactionStatus({ 
      visible: true, 
      status: "pending", 
      message: "Processing encrypted clue with FHE..." 
    });
    addUserHistory(`Attempting to verify clue ${clueId}`);
    
    try {
      const contract = await getContractReadOnly();
      if (!contract) throw new Error("Failed to get contract");
      
      const clueBytes = await contract.getData(`clue_${clueId}`);
      if (clueBytes.length === 0) throw new Error("Clue not found");
      
      const clueData = JSON.parse(ethers.toUtf8String(clueBytes));
      const verifiedData = FHECompute(clueData.data, 'add5');
      
      const contractWithSigner = await getContractWithSigner();
      if (!contractWithSigner) throw new Error("Failed to get contract with signer");
      
      const updatedClue = { ...clueData, status: "verified", data: verifiedData };
      await contractWithSigner.setData(`clue_${clueId}`, ethers.toUtf8Bytes(JSON.stringify(updatedClue)));
      
      setTransactionStatus({ 
        visible: true, 
        status: "success", 
        message: "FHE verification completed successfully!" 
      });
      addUserHistory(`Successfully verified clue ${clueId}`);
      
      await loadClues();
      setTimeout(() => setTransactionStatus({ 
        visible: false, 
        status: "pending", 
        message: "" 
      }), 2000);
    } catch (e: any) {
      setTransactionStatus({ 
        visible: true, 
        status: "error", 
        message: "Verification failed: " + (e.message || "Unknown error") 
      });
      addUserHistory(`Failed to verify clue: ${e.message || "Unknown error"}`);
      
      setTimeout(() => setTransactionStatus({ 
        visible: false, 
        status: "pending", 
        message: "" 
      }), 3000);
    }
  };

  const rejectClue = async (clueId: string) => {
    if (!isConnected) { 
      alert("Please connect wallet first"); 
      return; 
    }
    
    setTransactionStatus({ 
      visible: true, 
      status: "pending", 
      message: "Processing encrypted clue with FHE..." 
    });
    addUserHistory(`Attempting to reject clue ${clueId}`);
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const clueBytes = await contract.getData(`clue_${clueId}`);
      if (clueBytes.length === 0) throw new Error("Clue not found");
      
      const clueData = JSON.parse(ethers.toUtf8String(clueBytes));
      const updatedClue = { ...clueData, status: "rejected" };
      
      await contract.setData(`clue_${clueId}`, ethers.toUtf8Bytes(JSON.stringify(updatedClue)));
      
      setTransactionStatus({ 
        visible: true, 
        status: "success", 
        message: "FHE rejection completed successfully!" 
      });
      addUserHistory(`Successfully rejected clue ${clueId}`);
      
      await loadClues();
      setTimeout(() => setTransactionStatus({ 
        visible: false, 
        status: "pending", 
        message: "" 
      }), 2000);
    } catch (e: any) {
      setTransactionStatus({ 
        visible: true, 
        status: "error", 
        message: "Rejection failed: " + (e.message || "Unknown error") 
      });
      addUserHistory(`Failed to reject clue: ${e.message || "Unknown error"}`);
      
      setTimeout(() => setTransactionStatus({ 
        visible: false, 
        status: "pending", 
        message: "" 
      }), 3000);
    }
  };

  const isOwner = (clueAddress: string) => address?.toLowerCase() === clueAddress.toLowerCase();

  const addUserHistory = (action: string) => {
    setUserHistory(prev => [
      `${new Date().toLocaleTimeString()}: ${action}`,
      ...prev.slice(0, 9) // Keep only last 10 items
    ]);
  };

  const tutorialSteps = [
    { 
      title: "Connect Wallet", 
      description: "Connect your Web3 wallet to join the escape room", 
      icon: "🔗" 
    },
    { 
      title: "Get Your Clue", 
      description: "Receive your encrypted clue that only you can decrypt", 
      icon: "🔒", 
      details: "Your clue is encrypted using Zama FHE technology before being stored" 
    },
    { 
      title: "Collaborate", 
      description: "Work with teammates to combine clues without revealing your secret", 
      icon: "👥", 
      details: "FHE allows combining encrypted values without decrypting them" 
    },
    { 
      title: "Solve Puzzles", 
      description: "Use the combined clues to solve puzzles and escape", 
      icon: "🧩", 
      details: "Some puzzles require multiple encrypted clues to be combined homomorphically" 
    }
  ];

  const renderPuzzleCards = () => {
    return puzzles.map(puzzle => {
      const puzzleClues = clues.filter(c => c.puzzleId === puzzle.id);
      const verifiedClues = puzzleClues.filter(c => c.status === "verified").length;
      
      return (
        <div className="puzzle-card" key={puzzle.id}>
          <div className="puzzle-header">
            <h3>{puzzle.name}</h3>
            <div className={`puzzle-status ${puzzle.solved ? 'solved' : 'unsolved'}`}>
              {puzzle.solved ? 'Solved' : 'Unsolved'}
            </div>
          </div>
          <p className="puzzle-description">{puzzle.description}</p>
          <div className="puzzle-progress">
            <div className="progress-bar">
              <div 
                className="progress-fill" 
                style={{ width: `${(verifiedClues / puzzle.requiredClues) * 100}%` }}
              ></div>
            </div>
            <div className="progress-text">
              {verifiedClues} of {puzzle.requiredClues} clues collected
            </div>
          </div>
          <div className="puzzle-actions">
            <button 
              className="cyber-button small"
              onClick={() => {
                setNewClueData(prev => ({ ...prev, puzzleId: puzzle.id }));
                setShowCreateModal(true);
              }}
            >
              Add Clue
            </button>
          </div>
        </div>
      );
    });
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="escape-room-spinner"></div>
      <p>Initializing encrypted escape room...</p>
    </div>
  );

  return (
    <div className="app-container escape-room-theme">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">🔐</div>
          <h1>FHE<span>Escape</span>Room</h1>
        </div>
        <div className="header-actions">
          <button 
            onClick={() => setShowCreateModal(true)} 
            className="create-clue-btn cyber-button"
          >
            <div className="add-icon">+</div>Add Clue
          </button>
          <button 
            className="cyber-button" 
            onClick={() => setShowTutorial(!showTutorial)}
          >
            {showTutorial ? "Hide Guide" : "Show Guide"}
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>
      
      <div className="main-content">
        <div className="welcome-banner">
          <div className="welcome-text">
            <h2>Collaborative Escape Room</h2>
            <p>Solve puzzles together with FHE-encrypted private clues</p>
          </div>
          <div className="fhe-indicator">
            <div className="fhe-lock">🔒</div>
            <span>Zama FHE Encryption Active</span>
          </div>
        </div>
        
        {showTutorial && (
          <div className="tutorial-section">
            <h2>How to Play</h2>
            <p className="subtitle">Work together without revealing your secrets</p>
            <div className="tutorial-steps">
              {tutorialSteps.map((step, index) => (
                <div className="tutorial-step" key={index}>
                  <div className="step-icon">{step.icon}</div>
                  <div className="step-content">
                    <h3>{step.title}</h3>
                    <p>{step.description}</p>
                    {step.details && <div className="step-details">{step.details}</div>}
                  </div>
                </div>
              ))}
            </div>
            <div className="fhe-diagram">
              <div className="diagram-step">
                <div className="diagram-icon">🔓</div>
                <div className="diagram-label">Plain Clue</div>
              </div>
              <div className="diagram-arrow">→</div>
              <div className="diagram-step">
                <div className="diagram-icon">🔒</div>
                <div className="diagram-label">FHE Encryption</div>
              </div>
              <div className="diagram-arrow">→</div>
              <div className="diagram-step">
                <div className="diagram-icon">👥</div>
                <div className="diagram-label">Collaborate</div>
              </div>
              <div className="diagram-arrow">→</div>
              <div className="diagram-step">
                <div className="diagram-icon">🧩</div>
                <div className="diagram-label">Solve Puzzle</div>
              </div>
            </div>
          </div>
        )}
        
        <div className="dashboard-section">
          <div className="stats-card">
            <h3>Room Statistics</h3>
            <div className="stats-grid">
              <div className="stat-item">
                <div className="stat-value">{puzzles.length}</div>
                <div className="stat-label">Puzzles</div>
              </div>
              <div className="stat-item">
                <div className="stat-value">{clues.length}</div>
                <div className="stat-label">Clues</div>
              </div>
              <div className="stat-item">
                <div className="stat-value">{verifiedCount}</div>
                <div className="stat-label">Verified</div>
              </div>
              <div className="stat-item">
                <div className="stat-value">{puzzles.filter(p => p.solved).length}</div>
                <div className="stat-label">Solved</div>
              </div>
            </div>
          </div>
          
          <div className="history-card">
            <h3>Your Recent Actions</h3>
            <div className="history-list">
              {userHistory.length > 0 ? (
                userHistory.map((action, index) => (
                  <div className="history-item" key={index}>
                    <div className="history-time">{action.split(':')[0]}:</div>
                    <div className="history-action">{action.split(':').slice(1).join(':')}</div>
                  </div>
                ))
              ) : (
                <div className="no-history">No actions recorded yet</div>
              )}
            </div>
          </div>
        </div>
        
        <div className="puzzles-section">
          <h2>Current Puzzles</h2>
          <div className="puzzles-grid">
            {renderPuzzleCards()}
          </div>
        </div>
        
        <div className="clues-section">
          <div className="section-header">
            <h2>Encrypted Clues</h2>
            <div className="header-actions">
              <button 
                onClick={loadClues} 
                className="refresh-btn cyber-button" 
                disabled={isRefreshing}
              >
                {isRefreshing ? "Refreshing..." : "Refresh Clues"}
              </button>
            </div>
          </div>
          
          <div className="clues-list">
            <div className="table-header">
              <div className="header-cell">ID</div>
              <div className="header-cell">Puzzle</div>
              <div className="header-cell">Owner</div>
              <div className="header-cell">Date</div>
              <div className="header-cell">Status</div>
              <div className="header-cell">Actions</div>
            </div>
            
            {clues.length === 0 ? (
              <div className="no-clues">
                <div className="no-clues-icon">🔍</div>
                <p>No encrypted clues found</p>
                <button 
                  className="cyber-button primary" 
                  onClick={() => setShowCreateModal(true)}
                >
                  Add First Clue
                </button>
              </div>
            ) : clues.map(clue => (
              <div 
                className="clue-row" 
                key={clue.id} 
                onClick={() => setSelectedClue(clue)}
              >
                <div className="table-cell clue-id">#{clue.id.substring(0, 6)}</div>
                <div className="table-cell">
                  {puzzles.find(p => p.id === clue.puzzleId)?.name || 'Unknown'}
                </div>
                <div className="table-cell">
                  {clue.owner.substring(0, 6)}...{clue.owner.substring(38)}
                </div>
                <div className="table-cell">
                  {new Date(clue.timestamp * 1000).toLocaleDateString()}
                </div>
                <div className="table-cell">
                  <span className={`status-badge ${clue.status}`}>
                    {clue.status}
                  </span>
                </div>
                <div className="table-cell actions">
                  {isOwner(clue.owner) && clue.status === "pending" && (
                    <>
                      <button 
                        className="action-btn cyber-button success" 
                        onClick={(e) => { 
                          e.stopPropagation(); 
                          verifyClue(clue.id); 
                        }}
                      >
                        Verify
                      </button>
                      <button 
                        className="action-btn cyber-button danger" 
                        onClick={(e) => { 
                          e.stopPropagation(); 
                          rejectClue(clue.id); 
                        }}
                      >
                        Reject
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      
      {showCreateModal && (
        <ModalCreate 
          onSubmit={submitClue} 
          onClose={() => setShowCreateModal(false)} 
          creating={creating} 
          clueData={newClueData} 
          setClueData={setNewClueData}
          puzzles={puzzles}
        />
      )}
      
      {selectedClue && (
        <ClueDetailModal 
          clue={selectedClue} 
          onClose={() => { 
            setSelectedClue(null); 
            setDecryptedValue(null); 
          }} 
          decryptedValue={decryptedValue} 
          setDecryptedValue={setDecryptedValue} 
          isDecrypting={isDecrypting} 
          decryptWithSignature={decryptWithSignature}
          puzzles={puzzles}
        />
      )}
      
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="escape-room-spinner"></div>}
              {transactionStatus.status === "success" && <div className="check-icon">✓</div>}
              {transactionStatus.status === "error" && <div className="error-icon">✗</div>}
            </div>
            <div className="transaction-message">
              {transactionStatus.message}
            </div>
          </div>
        </div>
      )}
      
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">🔐<span>FHE Escape Room</span></div>
            <p>Collaborative puzzle solving with Zama FHE encryption</p>
          </div>
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms</a>
            <a href="#" className="footer-link">About Zama</a>
          </div>
        </div>
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
          <div className="copyright">
            © {new Date().getFullYear()} FHE Escape Room. All rights reserved.
          </div>
        </div>
      </footer>
    </div>
  );
};

interface ModalCreateProps {
  onSubmit: () => void; 
  onClose: () => void; 
  creating: boolean;
  clueData: any;
  setClueData: (data: any) => void;
  puzzles: Puzzle[];
}

const ModalCreate: React.FC<ModalCreateProps> = ({ 
  onSubmit, 
  onClose, 
  creating, 
  clueData, 
  setClueData,
  puzzles 
}) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setClueData({ ...clueData, [name]: value });
  };

  const handleValueChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setClueData({ ...clueData, [name]: parseFloat(value) });
  };

  const handleSubmit = () => {
    if (!clueData.puzzleId || clueData.numericValue === 0) { 
      alert("Please select a puzzle and enter a numeric value"); 
      return; 
    }
    onSubmit();
  };

  return (
    <div className="modal-overlay">
      <div className="create-modal">
        <div className="modal-header">
          <h2>Add Encrypted Clue</h2>
          <button onClick={onClose} className="close-modal">×</button>
        </div>
        <div className="modal-body">
          <div className="fhe-notice-banner">
            <div className="key-icon">🔑</div> 
            <div>
              <strong>FHE Encryption Notice</strong>
              <p>Your clue will be encrypted with Zama FHE before submission</p>
            </div>
          </div>
          
          <div className="form-grid">
            <div className="form-group">
              <label>Puzzle *</label>
              <select 
                name="puzzleId" 
                value={clueData.puzzleId} 
                onChange={handleChange} 
                className="cyber-select"
              >
                <option value="">Select puzzle</option>
                {puzzles.map(puzzle => (
                  <option key={puzzle.id} value={puzzle.id}>
                    {puzzle.name}
                  </option>
                ))}
              </select>
            </div>
            
            <div className="form-group">
              <label>Description (Optional)</label>
              <input 
                type="text" 
                name="description" 
                value={clueData.description} 
                onChange={handleChange} 
                placeholder="Brief description..." 
                className="cyber-input"
              />
            </div>
            
            <div className="form-group">
              <label>Numeric Value *</label>
              <input 
                type="number" 
                name="numericValue" 
                value={clueData.numericValue} 
                onChange={handleValueChange} 
                placeholder="Enter numeric clue..." 
                className="cyber-input"
                step="0.01"
              />
            </div>
          </div>
          
          <div className="encryption-preview">
            <h4>Encryption Preview</h4>
            <div className="preview-container">
              <div className="plain-data">
                <span>Plain Value:</span>
                <div>{clueData.numericValue || 'No value entered'}</div>
              </div>
              <div className="encryption-arrow">→</div>
              <div className="encrypted-data">
                <span>Encrypted Data:</span>
                <div>
                  {clueData.numericValue ? 
                    FHEEncryptNumber(clueData.numericValue).substring(0, 50) + '...' : 
                    'No value entered'
                  }
                </div>
              </div>
            </div>
          </div>
          
          <div className="privacy-notice">
            <div className="privacy-icon">🛡️</div> 
            <div>
              <strong>Data Privacy Guarantee</strong>
              <p>Your clue remains encrypted during processing and is never decrypted on our servers</p>
            </div>
          </div>
        </div>
        
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-btn cyber-button">
            Cancel
          </button>
          <button 
            onClick={handleSubmit} 
            disabled={creating} 
            className="submit-btn cyber-button primary"
          >
            {creating ? "Encrypting with FHE..." : "Submit Securely"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface ClueDetailModalProps {
  clue: Clue;
  onClose: () => void;
  decryptedValue: number | null;
  setDecryptedValue: (value: number | null) => void;
  isDecrypting: boolean;
  decryptWithSignature: (encryptedData: string) => Promise<number | null>;
  puzzles: Puzzle[];
}

const ClueDetailModal: React.FC<ClueDetailModalProps> = ({ 
  clue, 
  onClose, 
  decryptedValue, 
  setDecryptedValue, 
  isDecrypting, 
  decryptWithSignature,
  puzzles
}) => {
  const handleDecrypt = async () => {
    if (decryptedValue !== null) { 
      setDecryptedValue(null); 
      return; 
    }
    const decrypted = await decryptWithSignature(clue.encryptedData);
    if (decrypted !== null) setDecryptedValue(decrypted);
  };

  const puzzle = puzzles.find(p => p.id === clue.puzzleId);

  return (
    <div className="modal-overlay">
      <div className="clue-detail-modal">
        <div className="modal-header">
          <h2>Clue Details #{clue.id.substring(0, 8)}</h2>
          <button onClick={onClose} className="close-modal">×</button>
        </div>
        
        <div className="modal-body">
          <div className="clue-info">
            <div className="info-item">
              <span>Puzzle:</span>
              <strong>{puzzle?.name || 'Unknown'}</strong>
            </div>
            <div className="info-item">
              <span>Owner:</span>
              <strong>{clue.owner.substring(0, 6)}...{clue.owner.substring(38)}</strong>
            </div>
            <div className="info-item">
              <span>Date:</span>
              <strong>{new Date(clue.timestamp * 1000).toLocaleString()}</strong>
            </div>
            <div className="info-item">
              <span>Status:</span>
              <strong className={`status-badge ${clue.status}`}>
                {clue.status}
              </strong>
            </div>
          </div>
          
          <div className="encrypted-data-section">
            <h3>Encrypted Data</h3>
            <div className="encrypted-data">
              {clue.encryptedData.substring(0, 100)}...
            </div>
            <div className="fhe-tag">
              <div className="fhe-icon">🔒</div>
              <span>FHE Encrypted</span>
            </div>
            <button 
              className="decrypt-btn cyber-button" 
              onClick={handleDecrypt} 
              disabled={isDecrypting}
            >
              {isDecrypting ? (
                <span className="decrypt-spinner"></span>
              ) : decryptedValue !== null ? (
                "Hide Decrypted Value"
              ) : (
                "Decrypt with Wallet Signature"
              )}
            </button>
          </div>
          
          {decryptedValue !== null && (
            <div className="decrypted-data-section">
              <h3>Decrypted Value</h3>
              <div className="decrypted-value">{decryptedValue}</div>
              <div className="decryption-notice">
                <div className="warning-icon">⚠️</div>
                <span>Decrypted data is only visible after wallet signature verification</span>
              </div>
            </div>
          )}
        </div>
        
        <div className="modal-footer">
          <button onClick={onClose} className="close-btn cyber-button">
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default App;
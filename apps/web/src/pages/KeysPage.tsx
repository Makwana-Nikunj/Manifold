import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { ApiKey } from '../types.js';

export function KeysPage() {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create Key modal state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // One-time key reveal modal
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Revoke modal state
  const [keyToRevoke, setKeyToRevoke] = useState<ApiKey | null>(null);
  const [revoking, setRevoking] = useState(false);

  // Rotate modal state
  const [keyToRotate, setKeyToRotate] = useState<ApiKey | null>(null);
  const [gracePeriod, setGracePeriod] = useState<number>(0);
  const [rotating, setRotating] = useState(false);

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.getKeys();
      setKeys(list);
    } catch (err: any) {
      setError(err.message || 'Failed to load gateway keys');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData();
  }, []);

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) {
      setFormError('Key label is required.');
      return;
    }

    setSaving(true);
    setFormError(null);

    try {
      const res = await api.createKey({ label: label.trim() });
      setIsCreateModalOpen(false);
      setLabel('');
      setRevealedKey(res.rawKey);
      setCopied(false);
      await fetchData();
    } catch (err: any) {
      setFormError(err.message || 'Failed to generate key');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!keyToRevoke) return;
    setRevoking(true);
    try {
      const res = await api.revokeKey(keyToRevoke.id);
      setKeyToRevoke(null);
      await fetchData();
      if (res.abortedRequests > 0) {
        alert(`Key revoked. Aborted ${res.abortedRequests} active in-flight request(s).`);
      }
    } catch (err: any) {
      alert(`Failed to revoke key: ${err.message}`);
    } finally {
      setRevoking(false);
    }
  };

  const handleConfirmRotate = async () => {
    if (!keyToRotate) return;
    setRotating(true);
    try {
      const res = await api.rotateKey(keyToRotate.id, gracePeriod);
      setKeyToRotate(null);
      setRevealedKey(res.rawKey);
      setCopied(false);
      await fetchData();
    } catch (err: any) {
      alert(`Failed to rotate key: ${err.message}`);
    } finally {
      setRotating(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to permanently delete this key?')) return;
    try {
      await api.deleteKey(id);
      setKeys((prev) => prev.filter((k) => k.id !== id));
    } catch (err: any) {
      alert(`Failed to delete key: ${err.message}`);
    }
  };

  const handleCopy = () => {
    if (!revealedKey) return;
    navigator.clipboard.writeText(revealedKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  if (loading) return <LoadingSpinner text="Loading gateway keys..." />;
  if (error) return <ErrorState message={error} onRetry={fetchData} />;

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>Gateway API Keys</h2>
          <p className="page-subtitle">
            Authenticated Bearer tokens (<code>gw_&lt;env&gt;_&lt;id&gt;_&lt;secret&gt;</code>) for
            OpenAI-compatible clients
          </p>
        </div>
        <button className="btn btn-primary" onClick={() => setIsCreateModalOpen(true)}>
          + Create API Key
        </button>
      </div>

      {keys.length === 0 ? (
        <EmptyState
          title="No gateway keys created"
          message="Generate an API key to authenticate requests from the OpenAI SDK, Cursor, or Open WebUI."
          actionLabel="Create Key"
          onAction={() => setIsCreateModalOpen(true)}
        />
      ) : (
        <div className="table-card">
          <table className="data-table">
            <thead>
              <tr>
                <th>Label</th>
                <th>Key ID</th>
                <th>Status</th>
                <th>Created</th>
                <th>Last Used</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => {
                const isRevoked = Boolean(k.revokedAt);
                const isExpired = k.expiresAt && new Date(k.expiresAt).getTime() <= Date.now();
                const status = isRevoked ? 'Revoked' : isExpired ? 'Expired' : 'Active';

                return (
                  <tr key={k.id}>
                    <td>
                      <strong>{k.label}</strong>
                    </td>
                    <td>
                      <code>{k.id}</code>
                    </td>
                    <td>
                      <span className={`status-pill status-${status.toLowerCase()}`}>{status}</span>
                    </td>
                    <td>{new Date(k.createdAt).toLocaleDateString()}</td>
                    <td>{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : 'Never'}</td>
                    <td>
                      <div className="btn-group">
                        {!isRevoked && (
                          <>
                            <button
                              className="btn btn-secondary btn-xs"
                              onClick={() => {
                                setKeyToRotate(k);
                                setGracePeriod(0);
                              }}
                            >
                              Rotate
                            </button>
                            <button
                              className="btn btn-danger btn-xs"
                              onClick={() => setKeyToRevoke(k)}
                            >
                              Revoke
                            </button>
                          </>
                        )}
                        <button
                          className="btn btn-ghost btn-xs text-danger"
                          onClick={() => handleDelete(k.id)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Create Key Modal */}
      {isCreateModalOpen && (
        <Modal title="Create Gateway API Key" onClose={() => setIsCreateModalOpen(false)}>
          <form onSubmit={handleCreateKey} className="modal-form">
            <div className="form-group">
              <label>Key Label</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. Cursor IDE, Open WebUI, CI Pipeline"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                required
                autoFocus
              />
              <span className="form-help">
                Use a descriptive label to identify this client application.
              </span>
            </div>

            {formError && <div className="alert alert-error">{formError}</div>}

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setIsCreateModalOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Generating...' : 'Create Key'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* One-Time Raw Key Reveal Modal */}
      {revealedKey && (
        <Modal title="Save Your API Key" onClose={() => setRevealedKey(null)}>
          <div className="reveal-container">
            <div className="alert alert-warning">
              ⚠️ <strong>Copy this key now.</strong> You will not be able to see it again! Only its
              SHA-256 hash is saved.
            </div>

            <div className="key-code-box">
              <code>{revealedKey}</code>
              <button className="btn btn-secondary btn-sm" onClick={handleCopy}>
                {copied ? '✓ Copied!' : 'Copy'}
              </button>
            </div>

            <p className="modal-instruction">
              Use this key in your client headers as:
              <br />
              <code>Authorization: Bearer {revealedKey}</code>
            </p>

            <div className="modal-actions">
              <button className="btn btn-primary" onClick={() => setRevealedKey(null)}>
                I Have Saved My Key
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Revoke Confirmation Modal */}
      {keyToRevoke && (
        <Modal title="Confirm Key Revocation" onClose={() => setKeyToRevoke(null)}>
          <div className="modal-body-content">
            <p>
              Are you sure you want to revoke key <strong>"{keyToRevoke.label}"</strong>?
            </p>
            <div className="alert alert-error">
              <strong>Immediate effect:</strong> Any currently active in-flight streaming or
              completion requests for this key will be instantly aborted, and all future requests
              will be rejected.
            </div>

            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setKeyToRevoke(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleConfirmRevoke}
                disabled={revoking}
              >
                {revoking ? 'Revoking...' : 'Revoke Key Now'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Rotate Modal */}
      {keyToRotate && (
        <Modal title="Rotate API Key" onClose={() => setKeyToRotate(null)}>
          <div className="modal-body-content">
            <p>
              Rotating key <strong>"{keyToRotate.label}"</strong> generates a new secret while
              keeping the old key operational for an optional grace period.
            </p>

            <div className="form-group">
              <label>Grace Period for Old Key</label>
              <select
                className="form-control"
                value={gracePeriod}
                onChange={(e) => setGracePeriod(Number(e.target.value))}
              >
                <option value={0}>Immediate (0s — revoke old key now)</option>
                <option value={3600}>1 Hour</option>
                <option value={86400}>24 Hours (1 Day)</option>
                <option value={604800}>7 Days</option>
              </select>
            </div>

            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setKeyToRotate(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleConfirmRotate}
                disabled={rotating}
              >
                {rotating ? 'Rotating...' : 'Rotate Key'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

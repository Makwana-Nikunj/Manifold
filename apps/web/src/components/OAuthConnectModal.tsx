import React, { useEffect, useState, useRef } from 'react';
import { api } from '../api.js';
import { LoadingSpinner } from './StateViews.js';

interface OAuthConnectModalProps {
  isOpen: boolean;
  onClose: () => void;
  presetId: string;
  presetName: string;
  authType: 'oauth2_pkce' | 'oauth2_device';
  reconnectAccountId?: string;
  onSuccess: () => void;
}

export function OAuthConnectModal({
  isOpen,
  onClose,
  presetId,
  presetName,
  authType,
  reconnectAccountId,
  onSuccess,
}: OAuthConnectModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flowId, setFlowId] = useState<string | null>(null);

  // PKCE state
  const [authUrl, setAuthUrl] = useState<string | null>(null);

  // Device state
  const [userCode, setUserCode] = useState<string | null>(null);
  const [verificationUri, setVerificationUri] = useState<string | null>(null);
  const [deviceStatus, setDeviceStatus] = useState<string>('pending');
  const [copied, setCopied] = useState(false);

  const pollTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Start flow on open
  useEffect(() => {
    if (!isOpen) {
      setFlowId(null);
      setAuthUrl(null);
      setUserCode(null);
      setVerificationUri(null);
      setDeviceStatus('pending');
      setError(null);
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    let active = true;

    async function initiate() {
      setLoading(true);
      setError(null);
      try {
        const res = reconnectAccountId
          ? await api.reconnectAccount(reconnectAccountId)
          : await api.startOAuth(presetId);

        if (!active) return;
        setFlowId(res.flowId);

        if (res.flowType === 'pkce' && res.authorizationUrl) {
          setAuthUrl(res.authorizationUrl);
        } else if (res.flowType === 'device') {
          setUserCode(res.userCode ?? null);
          setVerificationUri(res.verificationUri ?? null);
          startDevicePolling(res.flowId);
        }
      } catch (err: unknown) {
        if (!active) return;
        setError((err as Error).message || 'Failed to start OAuth authorization');
      } finally {
        if (active) setLoading(false);
      }
    }

    void initiate();

    return () => {
      active = false;
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [isOpen, presetId, reconnectAccountId]);

  // Polling for device flow: Rule R-63 scoped exception (5s polling cadence while connect dialog is open)
  const startDevicePolling = (id: string) => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current);

    pollTimerRef.current = setInterval(async () => {
      try {
        const flow = await api.getOAuthFlow(id);
        setDeviceStatus(flow.status);

        if (flow.status === 'connected') {
          if (pollTimerRef.current) clearInterval(pollTimerRef.current);
          setTimeout(() => {
            onSuccess();
            onClose();
          }, 1200);
        } else if (
          flow.status === 'denied' ||
          flow.status === 'expired' ||
          flow.status === 'failed' ||
          flow.status === 'cancelled'
        ) {
          if (pollTimerRef.current) clearInterval(pollTimerRef.current);
          if (flow.status === 'denied') setError('Access was denied on the verification page.');
          if (flow.status === 'expired') setError('The user verification code expired.');
          if (flow.status === 'failed') setError('Device authorization failed.');
        }
      } catch {
        // Continue polling until terminal status or dialog closed
      }
    }, 5000);
  };

  const handleCancel = async () => {
    if (flowId) {
      try {
        await api.cancelOAuthFlow(flowId);
      } catch {
        // Ignore cancel errors
      }
    }
    onClose();
  };

  const handleCopyCode = () => {
    if (userCode) {
      void navigator.clipboard.writeText(userCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="modal-backdrop" onClick={handleCancel}>
      <div
        className="modal-content"
        style={{ maxWidth: 500, padding: '28px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 600 }}>
            {reconnectAccountId ? 'Reconnect' : 'Connect'} {presetName}
          </h2>
          <button className="btn-icon" onClick={handleCancel} title="Close">
            ✕
          </button>
        </div>

        {loading && (
          <div style={{ padding: '40px 0', textAlign: 'center' }}>
            <LoadingSpinner text="Starting OAuth authorization flow..." />
          </div>
        )}

        {error && (
          <div
            style={{
              padding: '16px',
              backgroundColor: 'rgba(239, 68, 68, 0.1)',
              border: '1px solid var(--error, #ef4444)',
              borderRadius: '8px',
              color: 'var(--error, #f87171)',
              marginBottom: 20,
              fontSize: '0.9rem',
            }}
          >
            {error}
          </div>
        )}

        {!loading && !error && authType === 'oauth2_pkce' && authUrl && (
          <div>
            <p style={{ color: 'var(--text-muted, #aaa)', fontSize: '0.95rem', marginBottom: 24, lineHeight: 1.5 }}>
              Click the button below to authorize Manifold with <strong>{presetName}</strong>. You will be redirected to their login page.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <a
                href={authUrl}
                className="btn btn-primary"
                style={{ textAlign: 'center', padding: '12px', fontSize: '1rem' }}
                target="_blank"
                rel="noreferrer"
              >
                Sign in with {presetName} ↗
              </a>
              <button className="btn btn-secondary" onClick={handleCancel}>
                Cancel
              </button>
            </div>
            <p style={{ marginTop: 20, fontSize: '0.8rem', color: 'var(--text-secondary, #777)', textAlign: 'center' }}>
              Tokens are stored encrypted with AES-256-GCM. Refresh tokens never enter browser memory.
            </p>
          </div>
        )}

        {!loading && !error && authType === 'oauth2_device' && (
          <div>
            <p style={{ color: 'var(--text-muted, #aaa)', fontSize: '0.95rem', marginBottom: 20 }}>
              To connect <strong>{presetName}</strong> using device authorization, open the verification link and enter the code below:
            </p>

            <div
              style={{
                backgroundColor: 'var(--bg-secondary, #1a1a24)',
                border: '1px solid var(--border-color, #333)',
                borderRadius: '8px',
                padding: '20px',
                textAlign: 'center',
                marginBottom: 24,
              }}
            >
              <div style={{ fontSize: '0.8rem', textTransform: 'uppercase', color: 'var(--text-secondary, #888)', marginBottom: 6 }}>
                User Verification Code
              </div>
              <div
                style={{
                  fontSize: '2rem',
                  fontWeight: 700,
                  letterSpacing: '4px',
                  fontFamily: 'monospace',
                  color: 'var(--accent, #6366f1)',
                  marginBottom: 12,
                }}
              >
                {userCode || '----'}
              </div>
              <button
                className="btn btn-sm btn-secondary"
                onClick={handleCopyCode}
                style={{ minWidth: 100 }}
              >
                {copied ? 'Copied! ✓' : 'Copy Code'}
              </button>
            </div>

            {verificationUri && (
              <div style={{ marginBottom: 24, textAlign: 'center' }}>
                <a
                  href={verificationUri}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-primary"
                  style={{ width: '100%', padding: '10px' }}
                >
                  Open Verification Page ↗
                </a>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: 'var(--text-muted, #aaa)', fontSize: '0.85rem' }}>
              {deviceStatus === 'connected' ? (
                <span style={{ color: 'var(--success, #10b981)' }}>✓ Authorization Approved! Saving...</span>
              ) : (
                <>
                  <span className="pulsing-dot" /> Waiting for your approval in the browser...
                </>
              )}
            </div>

            <div style={{ marginTop: 24, display: 'flex', justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={handleCancel}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

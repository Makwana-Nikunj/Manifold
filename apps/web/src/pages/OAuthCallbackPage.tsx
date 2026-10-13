import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { LoadingSpinner } from '../components/StateViews.js';

interface OAuthCallbackPageProps {
  onSuccess: (result: { accountId: string; maskedIdentity: string }) => void;
  onCancel: () => void;
}

export function OAuthCallbackPage({ onSuccess, onCancel }: OAuthCallbackPageProps) {
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [resultData, setResultData] = useState<{ accountId: string; maskedIdentity: string } | null>(null);
  const attemptedRef = React.useRef(false);
  const onSuccessRef = React.useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  useEffect(() => {
    if (attemptedRef.current) return;
    attemptedRef.current = true;

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const error = params.get('error');
    const errorDescription = params.get('error_description');

    if (error) {
      setStatus('error');
      setErrorMessage(
        error === 'access_denied'
          ? 'Access was denied by the authorization server.'
          : `Authorization error: ${errorDescription || error}`,
      );
      return;
    }

    if (!code || !state) {
      setStatus('error');
      setErrorMessage('Missing required authorization code or state parameter.');
      return;
    }

    let active = true;

    async function completeFlow() {
      try {
        const res = await api.completeOAuth(code!, state!);
        if (!active) return;
        setResultData({ accountId: res.accountId, maskedIdentity: res.maskedIdentity });
        setStatus('success');
        // Clean query parameters from URL without reloading
        window.history.replaceState({}, document.title, window.location.pathname.replace(/\/oauth\/callback.*$/, ''));
        setTimeout(() => {
          if (active) {
            onSuccessRef.current({ accountId: res.accountId, maskedIdentity: res.maskedIdentity });
          }
        }, 1500);
      } catch (err: unknown) {
        if (!active) return;
        setStatus('error');
        const msg = (err as Error).message || 'Failed to complete OAuth flow';
        setErrorMessage(msg);
      }
    }

    void completeFlow();

    return () => {
      active = false;
    };
  }, []);

  return (
    <div style={{ maxWidth: 540, margin: '80px auto', padding: '32px', textAlign: 'center' }}>
      <div className="card" style={{ padding: '40px 32px' }}>
        {status === 'loading' && (
          <div>
            <LoadingSpinner text="Completing OAuth authorization..." />
            <p style={{ marginTop: 16, color: 'var(--text-muted, #888)', fontSize: '0.9rem' }}>
              Exchanging authorization code and saving connection...
            </p>
          </div>
        )}

        {status === 'success' && (
          <div>
            <div style={{ fontSize: '3rem', marginBottom: 16 }}>✅</div>
            <h2 style={{ fontSize: '1.4rem', fontWeight: 600, marginBottom: 8 }}>Connected Successfully!</h2>
            <p style={{ color: 'var(--text-muted, #888)', marginBottom: 20 }}>
              Identity: <strong>{resultData?.maskedIdentity}</strong>
            </p>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary, #aaa)' }}>
              Redirecting to provider dashboard...
            </p>
          </div>
        )}

        {status === 'error' && (
          <div>
            <div style={{ fontSize: '3rem', marginBottom: 16 }}>❌</div>
            <h2 style={{ fontSize: '1.4rem', fontWeight: 600, marginBottom: 8, color: 'var(--error, #f87171)' }}>
              OAuth Connection Failed
            </h2>
            <p style={{ color: 'var(--text-muted, #888)', marginBottom: 24, fontSize: '0.95rem' }}>
              {errorMessage}
            </p>
            <button
              className="btn btn-primary"
              onClick={() => {
                window.history.replaceState({}, document.title, window.location.pathname.replace(/\/oauth\/callback.*$/, ''));
                onCancel();
              }}
            >
              Return to Providers
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

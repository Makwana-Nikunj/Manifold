import React, { useState, useEffect } from 'react';
import { api } from '../api.js';

interface LoginPageProps {
  onLoginSuccess: () => void;
}

export function LoginPage({ onLoginSuccess }: LoginPageProps) {
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockoutSeconds, setLockoutSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (lockoutSeconds === null || lockoutSeconds <= 0) return;
    const interval = setInterval(() => {
      setLockoutSeconds((prev) => {
        if (prev === null || prev <= 1) return null;
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [lockoutSeconds]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;

    setLoading(true);
    setError(null);

    try {
      await api.login(password);
      onLoginSuccess();
    } catch (err: any) {
      if (err.status === 429 && err.retryAfter) {
        setLockoutSeconds(err.retryAfter);
        setError(`Too many failed attempts. Locked out for ${err.retryAfter}s.`);
      } else {
        setError(err.message || 'Login failed');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-card">
      <div className="logo-section">
        <div className="logo-icon">
          <svg width="48" height="48" viewBox="0 0 48 48" fill="none">
            <rect width="48" height="48" rx="12" fill="url(#login-grad)" />
            <path d="M14 24L20 18L26 24L20 30Z" fill="white" opacity="0.9" />
            <path d="M22 24L28 18L34 24L28 30Z" fill="white" opacity="0.7" />
            <defs>
              <linearGradient id="login-grad" x1="0" y1="0" x2="48" y2="48">
                <stop stopColor="#6366f1" />
                <stop offset="1" stopColor="#8b5cf6" />
              </linearGradient>
            </defs>
          </svg>
        </div>
        <h1>Manifold</h1>
        <p className="subtitle">Administrator Gateway Login</p>
      </div>

      <form onSubmit={handleSubmit} className="login-form">
        <div className="form-group">
          <label htmlFor="admin-password">Admin Password</label>
          <input
            id="admin-password"
            type="password"
            className="form-control"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter gateway admin password"
            autoFocus
            disabled={loading || (lockoutSeconds !== null && lockoutSeconds > 0)}
          />
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {lockoutSeconds !== null && lockoutSeconds > 0 && (
          <div className="alert alert-warning">
            Rate limited: Retry available in <strong>{lockoutSeconds}s</strong>
          </div>
        )}

        <button
          type="submit"
          className="btn btn-primary btn-block"
          disabled={loading || !password || (lockoutSeconds !== null && lockoutSeconds > 0)}
        >
          {loading ? 'Authenticating...' : 'Sign In'}
        </button>
      </form>
    </div>
  );
}

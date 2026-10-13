import React from 'react';
import { Modal } from './Modal.js';
import type { Notice } from '../types.js';

interface NoticesModalProps {
  isOpen: boolean;
  onClose: () => void;
  providerName: string;
  notices: Notice[];
  docsUrl?: string;
}

export function NoticesModal({
  isOpen,
  onClose,
  providerName,
  notices,
  docsUrl,
}: NoticesModalProps) {
  if (!isOpen) return null;

  return (
    <Modal title={`${providerName} — Provider Notices & Policies`} onClose={onClose}>
      <div className="notices-modal-body">
        {notices.length === 0 ? (
          <p className="text-muted">No special notices or policies registered for this provider.</p>
        ) : (
          <div className="notices-list">
            {notices.map((n, i) => (
              <div key={i} className={`notice-card notice-type-${n.type}`}>
                <div className="notice-header">
                  <span className="notice-icon">
                    {n.type === 'data_policy' && '🛡️'}
                    {n.type === 'terms' && '📜'}
                    {n.type === 'quirk' && '⚙️'}
                    {n.type === 'info' && 'ℹ️'}
                  </span>
                  <span className="notice-title">{n.title}</span>
                  <span className="notice-tag badge badge-xs">{n.type.replace('_', ' ')}</span>
                </div>
                <p className="notice-message">{n.message}</p>
              </div>
            ))}
          </div>
        )}

        {docsUrl && (
          <div className="notices-docs-footer" style={{ marginTop: '1.25rem' }}>
            <a
              href={docsUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="btn btn-outline btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
            >
              <span>View Official Provider Documentation</span>
              <span>↗</span>
            </a>
          </div>
        )}
      </div>
    </Modal>
  );
}

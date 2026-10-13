import React, { useEffect } from 'react';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  maxWidth?: string | number;
  className?: string;
}

export function Modal({ title, onClose, children, size = 'md', maxWidth, className }: ModalProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const sizeClass =
    size === 'xl' ? 'modal-dialog-xl' :
    size === 'lg' ? 'modal-dialog-lg' :
    size === 'sm' ? 'modal-dialog-sm' : '';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={`modal-dialog ${sizeClass} ${className || ''}`}
        style={maxWidth ? { maxWidth } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3>{title}</h3>
          <button className="modal-close-btn" onClick={onClose} aria-label="Close modal">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

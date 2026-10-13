import React, { useEffect, useState } from 'react';
import type { ProviderSummaryItem } from '../types.js';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  providers: ProviderSummaryItem[];
  onSelectProvider: (id: string) => void;
  onSelectTab: (tab: any) => void;
}

export function CommandPalette({
  isOpen,
  onClose,
  providers,
  onSelectProvider,
  onSelectTab,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        if (isOpen) {
          onClose();
        } else {
          setQuery('');
        }
      }
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const q = query.trim().toLowerCase();

  const filteredProviders = providers.filter(
    (p) =>
      p.displayName.toLowerCase().includes(q) ||
      p.id.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q),
  );

  const tabs = [
    { key: 'overview', label: 'Overview' },
    { key: 'providers', label: 'Providers' },
    { key: 'combos', label: 'Combos & Fallback Chains' },
    { key: 'keys', label: 'Gateway API Keys' },
    { key: 'usage', label: 'Usage & Latency Analytics' },
    { key: 'settings', label: 'Settings' },
  ].filter((t) => t.label.toLowerCase().includes(q) || t.key.includes(q));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="command-palette-modal" onClick={(e) => e.stopPropagation()}>
        <div className="command-palette-input-wrap">
          <span className="command-palette-search-icon">🔍</span>
          <input
            type="text"
            className="command-palette-input"
            placeholder="Search providers, models, or navigation tabs... (ESC to close)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
          <span className="kbd-badge">ESC</span>
        </div>

        <div className="command-palette-results">
          {filteredProviders.length > 0 && (
            <div className="command-palette-section">
              <div className="command-palette-section-title">Providers</div>
              {filteredProviders.slice(0, 8).map((p) => (
                <div
                  key={p.id}
                  className="command-palette-item"
                  onClick={() => {
                    onSelectProvider(p.id);
                    onClose();
                  }}
                >
                  <div className="command-palette-item-icon">
                    {p.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="command-palette-item-text">
                    <span className="command-palette-item-title">{p.displayName}</span>
                    <span className="command-palette-item-subtitle">
                      {p.category.toUpperCase()} · {p.connectionCount} connections
                    </span>
                  </div>
                  <span className="badge badge-sm badge-outline">{p.status}</span>
                </div>
              ))}
            </div>
          )}

          {tabs.length > 0 && (
            <div className="command-palette-section">
              <div className="command-palette-section-title">Navigation</div>
              {tabs.map((t) => (
                <div
                  key={t.key}
                  className="command-palette-item"
                  onClick={() => {
                    onSelectTab(t.key);
                    onClose();
                  }}
                >
                  <span className="command-palette-item-icon">⌘</span>
                  <div className="command-palette-item-text">
                    <span className="command-palette-item-title">{t.label}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {filteredProviders.length === 0 && tabs.length === 0 && (
            <div className="command-palette-empty">No results matching "{query}"</div>
          )}
        </div>
      </div>
    </div>
  );
}

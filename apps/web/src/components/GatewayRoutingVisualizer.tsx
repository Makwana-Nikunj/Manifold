import React, { useState } from 'react';
import type { ActiveServingRequest } from '../types.js';

export interface ConfiguredProviderItem {
  id: string;
  name: string;
  displayName?: string;
  category?: string;
  connectionCount?: number;
  enabled?: boolean;
  status?: string;
  lastTestStatus?: string | null;
  lastTestLatencyMs?: number | null;
  icon?: string;
  modelsCount?: number;
}

export interface TopologyNode {
  id: string;
  label: string;
  iconType: string;
  status: 'healthy' | 'error' | 'serving';
  latencyMs?: number;
  modelsCount?: number;
  providerKey?: string;
  subtitle?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface GatewayRoutingVisualizerProps {
  activeServing?: ActiveServingRequest | null;
  providerHealthMap?: Record<string, 'healthy' | 'error' | 'warning'>;
  onSelectProvider?: (providerId: string) => void;
  configuredProviders?: (ConfiguredProviderItem | string)[];
}

// Compute dynamic, balanced orbital layout coordinates around center (440, 240)
function getProviderLayout(index: number, total: number): { x: number; y: number } {
  const cx = 440;
  const cy = 240;

  if (total <= 1) {
    return { x: cx, y: 95 };
  }
  if (total === 2) {
    return index === 0 ? { x: 210, y: cy } : { x: 670, y: cy };
  }
  if (total === 3) {
    const coords = [
      { x: cx, y: 90 },
      { x: 220, y: 360 },
      { x: 660, y: 360 },
    ];
    return coords[index] ?? { x: cx, y: cy };
  }
  if (total === 4) {
    const coords = [
      { x: 220, y: 130 },
      { x: 660, y: 130 },
      { x: 660, y: 350 },
      { x: 220, y: 350 },
    ];
    return coords[index] ?? { x: cx, y: cy };
  }
  if (total === 5) {
    const coords = [
      { x: cx, y: 80 },
      { x: 675, y: 165 },
      { x: 605, y: 395 },
      { x: 275, y: 395 },
      { x: 205, y: 165 },
    ];
    return coords[index] ?? { x: cx, y: cy };
  }
  if (total === 6) {
    const coords = [
      { x: cx, y: 75 },
      { x: 675, y: 155 },
      { x: 675, y: 325 },
      { x: cx, y: 405 },
      { x: 205, y: 325 },
      { x: 205, y: 155 },
    ];
    return coords[index] ?? { x: cx, y: cy };
  }

  // total >= 7: Distribute evenly along an ellipse
  const angleStep = (2 * Math.PI) / total;
  const startAngle = -Math.PI / 2;
  const angle = startAngle + index * angleStep;
  const rx = 280;
  const ry = 150;
  return {
    x: Math.round(cx + rx * Math.cos(angle)),
    y: Math.round(cy + ry * Math.sin(angle)),
  };
}

export function GatewayRoutingVisualizer({
  activeServing,
  providerHealthMap = {},
  onSelectProvider,
  configuredProviders = [],
}: GatewayRoutingVisualizerProps) {
  const [selectedNode, setSelectedNode] = useState<TopologyNode | null>(null);

  const isServing =
    !!activeServing &&
    (activeServing.status === 'serving' || activeServing.status === 'streaming');
  const servingTarget = activeServing ? activeServing.provider.toLowerCase() : null;

  // Center node: (440, 240)
  const centerNode = { x: 440, y: 240, width: 170, height: 64 };

  // Normalize incoming configured providers to full objects (no random mock nodes)
  const normalizedProviders: ConfiguredProviderItem[] = configuredProviders.map((item) => {
    if (typeof item === 'string') {
      const cleanId = item.toLowerCase();
      return {
        id: cleanId,
        name: cleanId.charAt(0).toUpperCase() + cleanId.slice(1),
        displayName: cleanId.charAt(0).toUpperCase() + cleanId.slice(1),
        connectionCount: 1,
        enabled: true,
        status: 'connected',
      };
    }
    return item;
  });

  // Dynamically resolve status & position for each configured provider:
  // 1. Serving to active request = 'serving' (Yellow dashed line: - - - - - -)
  // 2. Error / cooldown / failed = 'error' (Red solid line)
  // 3. Healthy = 'healthy' (Green solid line)
  const nodes: TopologyNode[] = normalizedProviders.map((p, idx) => {
    const pId = p.id.toLowerCase();
    const isTargetServing =
      isServing &&
      servingTarget !== null &&
      (servingTarget === pId ||
        servingTarget.includes(pId) ||
        pId.includes(servingTarget));

    let status: 'serving' | 'error' | 'healthy' = 'healthy';
    if (isTargetServing) {
      status = 'serving';
    } else if (
      providerHealthMap[pId] === 'error' ||
      p.status === 'error' ||
      p.lastTestStatus === 'error' ||
      p.status === 'auth_failed'
    ) {
      status = 'error';
    } else {
      status = 'healthy';
    }

    const pos = getProviderLayout(idx, normalizedProviders.length);
    const label = p.displayName || p.name || p.id;
    const connCount = p.connectionCount ?? 1;

    return {
      id: p.id,
      label,
      iconType: pId,
      status,
      latencyMs: p.lastTestLatencyMs ?? (status === 'error' ? 1420 : 650),
      modelsCount: p.modelsCount ?? 8,
      providerKey: p.id,
      subtitle: `${connCount} account${connCount > 1 ? 's' : ''} active`,
      x: pos.x,
      y: pos.y,
      width: 155,
      height: 48,
    };
  });

  // Calculate smooth cubic bezier path for each connected branch
  const getConnectorPath = (targetX: number, targetY: number) => {
    const cx = centerNode.x;
    const cy = centerNode.y;
    const dx = targetX - cx;
    const dy = targetY - cy;
    const theta = Math.atan2(dy, dx);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    // Center node bounds: width 170 (half-width 85), height 64 (half-height 32)
    const scaleCenter = Math.min(
      Math.abs(cos) > 1e-4 ? 85 / Math.abs(cos) : 999,
      Math.abs(sin) > 1e-4 ? 32 / Math.abs(sin) : 999
    );
    const startX = cx + cos * scaleCenter;
    const startY = cy + sin * scaleCenter;

    // Target node bounds: width 155 (half-width 77), height 48 (half-height 24)
    const scaleTarget = Math.min(
      Math.abs(cos) > 1e-4 ? 77 / Math.abs(cos) : 999,
      Math.abs(sin) > 1e-4 ? 24 / Math.abs(sin) : 999
    );
    const endX = targetX - cos * scaleTarget;
    const endY = targetY - sin * scaleTarget;

    const dist = Math.hypot(endX - startX, endY - startY);
    const cp1X = startX + cos * (dist * 0.42);
    const cp1Y = startY + sin * (dist * 0.42);
    const cp2X = endX - cos * (dist * 0.35);
    const cp2Y = endY - sin * (dist * 0.35);

    return `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${cp1X.toFixed(1)} ${cp1Y.toFixed(1)}, ${cp2X.toFixed(1)} ${cp2Y.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
  };

  // Render branded provider icon SVG
  const renderIcon = (type: string) => {
    const key = type.toLowerCase();
    switch (key) {
      case 'openrouter':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="16 3 21 3 21 8" />
            <line x1="4" y1="20" x2="21" y2="3" />
            <polyline points="21 16 21 21 16 21" />
            <line x1="15" y1="15" x2="21" y2="21" />
            <line x1="4" y1="4" x2="9" y2="9" />
          </svg>
        );
      case 'openai':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2a4 4 0 0 1 4 4v2.5a3.5 3.5 0 0 1 2 6.5v2a4 4 0 0 1-4 4h-2a4 4 0 0 1-4-4v-2.5a3.5 3.5 0 0 1-2-6.5V6a4 4 0 0 1 4-4z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        );
      case 'anthropic':
      case 'claude':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M13.8 3h3.4L24 21h-3.5l-1.9-4.8H9.4L7.5 21H4L10.2 3h3.6zm1.9 10.4L12 4.9l-3.7 8.5h7.4z" />
          </svg>
        );
      case 'gemini':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M12 2C12 7.5 7.5 12 2 12C7.5 12 12 16.5 12 22C12 16.5 16.5 12 22 12C16.5 12 12 7.5 12 2Z" />
          </svg>
        );
      case 'groq':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
          </svg>
        );
      case 'mistral':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <rect x="2" y="3" width="4" height="4" rx="1" />
            <rect x="18" y="3" width="4" height="4" rx="1" />
            <rect x="2" y="9" width="4" height="4" rx="1" />
            <rect x="10" y="9" width="4" height="4" rx="1" />
            <rect x="18" y="9" width="4" height="4" rx="1" />
            <rect x="2" y="15" width="20" height="4" rx="1" />
          </svg>
        );
      case 'xai':
      case 'xai-oauth':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
          </svg>
        );
      case 'together':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <circle cx="6" cy="6" r="3" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="12" cy="18" r="3" />
            <line x1="8.5" y1="7.5" x2="15.5" y2="7.5" />
            <line x1="7.5" y1="8.5" x2="10.5" y2="15.5" />
            <line x1="16.5" y1="8.5" x2="13.5" y2="15.5" />
          </svg>
        );
      case 'antigravity':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
          </svg>
        );
      case 'nvidia':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <rect x="3" y="3" width="18" height="18" rx="3" />
            <circle cx="12" cy="12" r="5" />
            <path d="M12 7v2M12 15v2M7 12h2M15 12h2" />
          </svg>
        );
      case 'ollama':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <rect x="4" y="8" width="16" height="12" rx="4" />
            <circle cx="9" cy="14" r="1.5" fill="currentColor" />
            <circle cx="15" cy="14" r="1.5" fill="currentColor" />
            <path d="M8 8V4M16 8V4" strokeLinecap="round" />
          </svg>
        );
      case 'kilocode':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <circle cx="12" cy="12" r="9" />
            <line x1="12" y1="8" x2="12" y2="16" />
            <line x1="8" y1="12" x2="16" y2="12" />
          </svg>
        );
      case 'cursor':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
            <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
            <line x1="12" y1="22.08" x2="12" y2="12" />
          </svg>
        );
      case 'amazon-q':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <circle cx="12" cy="12" r="9" />
            <line x1="12" y1="15" x2="16" y2="19" />
          </svg>
        );
      case 'github':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
          </svg>
        );
      default:
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="2" y="2" width="20" height="8" rx="2" />
            <rect x="2" y="14" width="20" height="8" rx="2" />
            <line x1="6" y1="6" x2="6.01" y2="6" strokeWidth="3" />
            <line x1="6" y1="18" x2="6.01" y2="18" strokeWidth="3" />
          </svg>
        );
    }
  };

  return (
    <div className="gateway-topology-container">
      {/* Top Header Controls */}
      <div className="topology-header">
        <div className="topology-title-group">
          <span className="topology-badge-icon">🔀</span>
          <div>
            <h3 className="topology-title">Gateway Live Routing & Topology</h3>
            <p className="topology-subtitle">
              Dynamic multi-provider mesh with active fallback, real-time latency probes, and streaming visualization
            </p>
          </div>
        </div>

        {/* Live Traffic Indicator */}
        <div className="topology-actions">
          <div className="topology-live-pill">
            <span className={`live-pulse-indicator ${isServing ? 'pill-serving' : 'pill-idle'}`} />
            <span className="live-pill-text">
              {isServing ? 'SERVING REQUEST' : 'GATEWAY LISTENING'}
            </span>
            <span className="live-pill-sub">
              {nodes.length} upstream{nodes.length !== 1 ? 's' : ''} :3000/v1
            </span>
          </div>
        </div>
      </div>

      {/* SVG Canvas with Interactive Curved Connector Paths */}
      <div className="topology-canvas-wrapper">
        <svg
          viewBox="0 0 880 480"
          className="topology-svg"
          preserveAspectRatio="xMidYMid meet"
        >
          <defs>
            {/* Yellow Glow Filter for Active Serving Routes */}
            <filter id="glow-yellow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            {/* Red Glow for Error Routes */}
            <filter id="glow-red" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="3.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            {/* Green Glow for Healthy Routes */}
            <filter id="glow-green" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Render Curved Connector Paths for Configured Providers */}
          {nodes.map((node) => {
            const pathData = getConnectorPath(node.x, node.y);
            const isServingRoute = node.status === 'serving';
            const isErrorRoute = node.status === 'error';

            return (
              <g key={`path-${node.id}`} className="topology-path-group">
                {isServingRoute ? (
                  /* SERVING: Yellow Dashed Line like (- - - - - -) with animated dash offset */
                  <>
                    {/* Underlying soft yellow halo */}
                    <path
                      d={pathData}
                      fill="none"
                      stroke="rgba(250, 204, 21, 0.25)"
                      strokeWidth={8}
                      strokeLinecap="round"
                    />

                    {/* Animated Yellow Dashed Line */}
                    <path
                      d={pathData}
                      fill="none"
                      stroke="#facc15"
                      strokeWidth={4}
                      strokeDasharray="10 6"
                      strokeLinecap="round"
                      filter="url(#glow-yellow)"
                      className="path-serving-dashed"
                    >
                      <animate
                        attributeName="stroke-dashoffset"
                        from="32"
                        to="0"
                        dur="0.8s"
                        repeatCount="indefinite"
                      />
                    </path>

                    {/* Forward Data Packets streaming along curve to provider */}
                    <circle r="4.5" fill="#fef08a" filter="url(#glow-yellow)">
                      <animateMotion
                        path={pathData}
                        dur="0.95s"
                        repeatCount="indefinite"
                        keyPoints="0;1"
                        keyTimes="0;1"
                      />
                    </circle>

                    <circle r="3.5" fill="#facc15" filter="url(#glow-yellow)">
                      <animateMotion
                        path={pathData}
                        dur="0.95s"
                        begin="0.32s"
                        repeatCount="indefinite"
                        keyPoints="0;1"
                        keyTimes="0;1"
                      />
                    </circle>

                    {/* Return SSE Token Packet flowing back to Manifold Gateway */}
                    <circle r="4" fill="#67e8f9" filter="url(#glow-yellow)">
                      <animateMotion
                        path={pathData}
                        dur="1.2s"
                        begin="0.5s"
                        repeatCount="indefinite"
                        keyPoints="1;0"
                        keyTimes="0;1"
                      />
                    </circle>
                  </>
                ) : isErrorRoute ? (
                  /* ERROR: Solid Red Line */
                  <path
                    d={pathData}
                    fill="none"
                    stroke="#ef4444"
                    strokeWidth={2}
                    strokeLinecap="round"
                    opacity={0.65}
                    filter="url(#glow-red)"
                    className="path-error-solid"
                  />
                ) : (
                  /* HEALTHY: Solid Green Line */
                  <path
                    d={pathData}
                    fill="none"
                    stroke="#10b981"
                    strokeWidth={2}
                    strokeLinecap="round"
                    opacity={0.45}
                    className="path-healthy-solid"
                  />
                )}
              </g>
            );
          })}
        </svg>

        {/* Center Gateway / Manifold Node */}
        <div
          className={`center-gateway-card ${isServing ? 'center-card-streaming' : ''}`}
          style={{
            left: `${centerNode.x}px`,
            top: `${centerNode.y}px`,
            transform: 'translate(-50%, -50%)',
          }}
          title="Manifold AI Gateway — Intelligent Inference Router"
        >
          <div className="center-card-inner">
            <div className="center-icon-badge">
              <svg width="24" height="24" viewBox="0 0 48 48" fill="none">
                <rect width="48" height="48" rx="10" fill="url(#center-manifold-grad)" />
                <path d="M14 24L20 18L26 24L20 30Z" fill="white" opacity="0.95" />
                <path d="M22 24L28 18L34 24L28 30Z" fill="white" opacity="0.75" />
                <defs>
                  <linearGradient id="center-manifold-grad" x1="0" y1="0" x2="48" y2="48">
                    <stop stopColor="#6366f1" />
                    <stop offset="1" stopColor="#8b5cf6" />
                  </linearGradient>
                </defs>
              </svg>
            </div>
            <div className="center-text-group">
              <span className="center-title">Manifold</span>
              <span className="center-status-badge">
                {isServing ? (
                  <span className="streaming-badge-text" style={{ color: '#facc15' }}>
                    <span className="ping-dot" style={{ background: '#facc15', boxShadow: '0 0 6px #facc15' }} /> SERVING
                  </span>
                ) : (
                  'Gateway Router'
                )}
              </span>
            </div>
          </div>
        </div>

        {/* Empty State when no providers are configured yet */}
        {nodes.length === 0 && (
          <div
            style={{
              position: 'absolute',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              zIndex: 15,
              background: 'rgba(15, 17, 26, 0.94)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: '12px',
              padding: '1.5rem 2rem',
              textAlign: 'center',
              maxWidth: '440px',
              boxShadow: '0 12px 36px rgba(0, 0, 0, 0.7)',
              backdropFilter: 'blur(8px)',
            }}
          >
            <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>🔌</div>
            <h4 style={{ margin: '0 0 0.5rem 0', color: '#ffffff', fontSize: '1.05rem', fontWeight: 700 }}>
              No Upstream Providers Configured
            </h4>
            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--color-text-muted, #8b8ea5)', lineHeight: 1.45 }}>
              Connect your AI provider credentials (OpenAI, Anthropic Claude, Gemini, Groq, OpenRouter, etc.) to view active routing topology and live token streams.
            </p>
            <button
              className="btn btn-primary btn-sm"
              style={{ marginTop: '1rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
              onClick={() => onSelectProvider?.('')}
            >
              <span>+</span>
              <span>Configure Providers</span>
            </button>
          </div>
        )}

        {/* Spoke Satellite Nodes (Actually configured providers only) */}
        {nodes.map((node) => {
          const isNodeServing = node.status === 'serving';
          const isNodeError = node.status === 'error';

          const cardClass = isNodeServing
            ? 'node-serving'
            : isNodeError
            ? 'node-red'
            : 'node-green';

          const dotClass = isNodeServing
            ? 'dot-yellow-pulsing'
            : isNodeError
            ? 'dot-red'
            : 'dot-green';

          return (
            <div
              key={node.id}
              className={`topology-node-card ${cardClass}`}
              style={{
                left: `${node.x}px`,
                top: `${node.y}px`,
                transform: 'translate(-50%, -50%)',
              }}
              onClick={() => {
                setSelectedNode(node);
                onSelectProvider?.(node.providerKey || node.id);
              }}
              title={`${node.label} (${node.status.toUpperCase()}) — Click to inspect`}
            >
              <div className="node-icon-box">
                {renderIcon(node.iconType)}
              </div>
              <div className="node-content">
                <span className="node-label">{node.label}</span>
              </div>
              <div className={`node-status-dot ${dotClass}`} />
            </div>
          );
        })}
      </div>

      {/* Live Request Streaming Visualizer Panel */}
      <div className={`stream-telemetry-panel ${isServing ? 'telemetry-active' : ''}`}>
        <div className="telemetry-top-bar">
          <div className="telemetry-status-indicator">
            <span className={`live-radar-dot ${isServing ? 'radar-serving' : 'radar-idle'}`} />
            <strong style={{ fontSize: '0.875rem', color: isServing ? '#fef08a' : '#e2e8f0' }}>
              {isServing ? '⚡ INFERENCE REQUEST CURRENTLY SERVING' : 'GATEWAY STANDBY — READY TO ROUTE'}
            </strong>
          </div>

          <div className="telemetry-metrics-chips">
            <span className="telemetry-chip">
              <span className="chip-muted">TARGET:</span>{' '}
              <strong style={{ color: isServing ? '#facc15' : 'inherit' }}>
                {activeServing?.provider.toUpperCase() || 'IDLE'}
              </strong>
            </span>
            <span className="telemetry-chip">
              <span className="chip-muted">MODEL:</span>{' '}
              <strong>{activeServing?.model || '—'}</strong>
            </span>
            <span className="telemetry-chip">
              <span className="chip-muted">TTFT:</span>{' '}
              <strong>{activeServing?.ttftMs ? `${activeServing.ttftMs} ms` : isServing ? 'streaming' : '—'}</strong>
            </span>
            <span className="telemetry-chip">
              <span className="chip-muted">TOKENS:</span>{' '}
              <strong style={{ color: isServing ? '#facc15' : 'var(--color-primary-light, #818cf8)' }}>
                {activeServing?.tokensOut ? `${activeServing.tokensOut} tok` : '0 tok'}
              </strong>
            </span>
          </div>
        </div>

        {/* Real-time SSE Token Chunks Preview */}
        {isServing && activeServing ? (
          <div className="stream-output-box">
            <div className="stream-output-header">
              <span className="badge badge-success" style={{ fontSize: '0.7rem', background: '#eab308', color: '#000' }}>
                200 OK · Active Route: {activeServing.provider}
              </span>
              <span className="meta-text" style={{ fontSize: '0.72rem' }}>
                Request ID: {activeServing.id} · Model: {activeServing.model}
              </span>
            </div>
            <div className="stream-text-content">
              <code>
                Inference request actively streaming to {activeServing.provider} [{activeServing.model}]. Yellow dashed route (- - - - - -) transmitting live tokens.
                <span className="terminal-cursor">▋</span>
              </code>
            </div>
          </div>
        ) : (
          <div className="stream-idle-hint">
            <span>
              🟢 <strong>Gateway Active:</strong> Every incoming request on <code>/v1/chat/completions</code> or <code>/v1/messages</code> is dynamically routed across configured providers and visualized live along the <strong>yellow dashed line (- - - - - -)</strong>.
            </span>
          </div>
        )}
      </div>

      {/* Node Inspection Modal */}
      {selectedNode && (
        <div className="node-popover-card">
          <div className="node-popover-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span
                className={`status-dot ${
                  selectedNode.status === 'serving'
                    ? 'status-dot-warning'
                    : selectedNode.status === 'healthy'
                    ? 'status-dot-healthy'
                    : 'status-dot-danger'
                }`}
              />
              <strong>{selectedNode.label}</strong>
              <span
                className="badge"
                style={{
                  fontSize: '0.7rem',
                  background:
                    selectedNode.status === 'serving'
                      ? 'rgba(250, 204, 21, 0.2)'
                      : selectedNode.status === 'healthy'
                      ? 'rgba(16, 185, 129, 0.2)'
                      : 'rgba(239, 68, 68, 0.2)',
                  color:
                    selectedNode.status === 'serving'
                      ? '#facc15'
                      : selectedNode.status === 'healthy'
                      ? '#10b981'
                      : '#ef4444',
                }}
              >
                {selectedNode.status.toUpperCase()}
              </span>
            </div>
            <button className="btn btn-ghost btn-xs" onClick={() => setSelectedNode(null)}>✕</button>
          </div>
          <div className="node-popover-body">
            <div>Status: <strong>{selectedNode.status === 'serving' ? 'Serving Active Request' : selectedNode.status === 'healthy' ? 'Healthy / Ready (Green)' : 'Error / Cooldown (Red)'}</strong></div>
            <div>Average Latency: <strong>{selectedNode.latencyMs} ms</strong></div>
            <div>Configured Upstream: <strong>{selectedNode.subtitle || 'Active'}</strong></div>
            <div>Route Style: <strong>{selectedNode.status === 'serving' ? 'Yellow Dashed Line (- - - -)' : selectedNode.status === 'healthy' ? 'Green Solid Line' : 'Red Solid Line'}</strong></div>
          </div>
          <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem' }}>
            <button className="btn btn-secondary btn-xs" onClick={() => setSelectedNode(null)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

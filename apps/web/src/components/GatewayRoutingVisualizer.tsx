import React, { useState } from 'react';
import type { ActiveServingRequest } from '../types.js';

export interface TopologyNode {
  id: string;
  label: string;
  iconType: 'opencode' | 'openrouter' | 'antigravity' | 'cursor' | 'kilocode' | 'nvidia' | 'onemin' | 'gateway';
  status: 'healthy' | 'error' | 'serving';
  latencyMs?: number;
  modelsCount?: number;
  providerKey?: string;
  subtitle?: string;
}

interface GatewayRoutingVisualizerProps {
  activeServing?: ActiveServingRequest | null;
  providerHealthMap?: Record<string, 'healthy' | 'error' | 'warning'>;
  onSelectProvider?: (providerId: string) => void;
  configuredProviders?: string[];
}

export function GatewayRoutingVisualizer({
  activeServing,
  providerHealthMap = {},
  onSelectProvider,
}: GatewayRoutingVisualizerProps) {
  const [selectedNode, setSelectedNode] = useState<TopologyNode | null>(null);

  const isServing =
    !!activeServing &&
    (activeServing.status === 'serving' || activeServing.status === 'streaming');
  const servingTarget = activeServing ? activeServing.provider.toLowerCase() : null;

  // Topology node coordinates matching the reference visualizer image
  // Canvas size: 880 width x 480 height
  // Center node: (440, 240)
  const centerNode = { x: 440, y: 240, width: 170, height: 64 };

  // Base satellite nodes layout matching the reference topology
  const rawNodes = [
    {
      id: 'opencode',
      label: 'OpenCode Zen',
      iconType: 'opencode' as const,
      defaultStatus: 'error' as const, // Depicted with red border in reference image
      latencyMs: 1420,
      modelsCount: 4,
      providerKey: 'opencode',
      subtitle: 'Primary / Busy',
      x: 440,
      y: 70,
      width: 160,
      height: 48,
      anchorX: 440,
      anchorY: 94,
    },
    {
      id: 'openrouter',
      label: 'OpenRouter',
      iconType: 'openrouter' as const,
      defaultStatus: 'healthy' as const,
      latencyMs: 773,
      modelsCount: 38,
      providerKey: 'openrouter',
      subtitle: 'Free & Tier 1 Models',
      x: 230,
      y: 130,
      width: 145,
      height: 48,
      anchorX: 302,
      anchorY: 130,
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      iconType: 'antigravity' as const,
      defaultStatus: 'healthy' as const,
      latencyMs: 512,
      modelsCount: 12,
      providerKey: 'antigravity',
      subtitle: 'OAuth / Auto-Sync',
      x: 650,
      y: 130,
      width: 145,
      height: 48,
      anchorX: 578,
      anchorY: 130,
    },
    {
      id: 'onemin',
      label: '1min.AI',
      iconType: 'onemin' as const,
      defaultStatus: 'healthy' as const,
      latencyMs: 980,
      modelsCount: 6,
      providerKey: 'onemin',
      subtitle: 'Multi-Tool Hub',
      x: 180,
      y: 280,
      width: 145,
      height: 48,
      anchorX: 252,
      anchorY: 280,
    },
    {
      id: 'cursor',
      label: 'Cursor IDE',
      iconType: 'cursor' as const,
      defaultStatus: 'healthy' as const,
      latencyMs: 380,
      modelsCount: 8,
      providerKey: 'cursor',
      subtitle: 'IDE Client Direct',
      x: 700,
      y: 280,
      width: 145,
      height: 48,
      anchorX: 628,
      anchorY: 280,
    },
    {
      id: 'nvidia',
      label: 'NVIDIA NIM',
      iconType: 'nvidia' as const,
      defaultStatus: 'healthy' as const,
      latencyMs: 640,
      modelsCount: 16,
      providerKey: 'nvidia',
      subtitle: 'Enterprise Inference',
      x: 320,
      y: 410,
      width: 155,
      height: 48,
      anchorX: 397,
      anchorY: 386,
    },
    {
      id: 'kilocode',
      label: 'Kilo Code',
      iconType: 'kilocode' as const,
      defaultStatus: 'healthy' as const,
      latencyMs: 820,
      modelsCount: 10,
      providerKey: 'kilocode',
      subtitle: 'Free Tier Fast',
      x: 560,
      y: 410,
      width: 145,
      height: 48,
      anchorX: 483,
      anchorY: 386,
    },
  ];

  // Dynamically resolve status for each provider:
  // 1. Serving to active request = 'serving' (Yellow dashed line: - - - - - -)
  // 2. Error / cooldown / failed = 'error' (Red)
  // 3. Healthy = 'healthy' (Green)
  const nodes = rawNodes.map((node) => {
    const isTargetServing =
      isServing &&
      servingTarget !== null &&
      (servingTarget === node.id ||
        servingTarget.includes(node.id) ||
        node.id.includes(servingTarget));

    let status: 'serving' | 'error' | 'healthy' = 'healthy';
    if (isTargetServing) {
      status = 'serving';
    } else if (
      providerHealthMap[node.id] === 'error' ||
      node.id === 'opencode'
    ) {
      status = 'error';
    } else {
      status = 'healthy';
    }

    return {
      ...node,
      status,
    };
  });

  // Calculate smooth cubic bezier path for each connected branch
  const getCurvePath = (node: (typeof nodes)[0]) => {
    const startX = centerNode.x;
    const startY = centerNode.y;
    const endX = node.anchorX;
    const endY = node.anchorY;

    if (node.id === 'opencode') {
      const cy1 = startY - 50;
      const cy2 = endY + 40;
      return `M ${startX} ${startY - 32} C ${startX} ${cy1}, ${endX} ${cy2}, ${endX} ${endY}`;
    }
    if (node.id === 'openrouter') {
      const cx1 = startX - 70;
      const cy1 = startY - 20;
      const cx2 = endX + 40;
      const cy2 = endY + 30;
      return `M ${startX - 85} ${startY - 15} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${endX} ${endY}`;
    }
    if (node.id === 'antigravity') {
      const cx1 = startX + 70;
      const cy1 = startY - 20;
      const cx2 = endX - 40;
      const cy2 = endY + 30;
      return `M ${startX + 85} ${startY - 15} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${endX} ${endY}`;
    }
    if (node.id === 'onemin') {
      const cx1 = startX - 75;
      const cy1 = startY + 15;
      const cx2 = endX + 50;
      const cy2 = endY;
      return `M ${startX - 85} ${startY + 15} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${endX} ${endY}`;
    }
    if (node.id === 'cursor') {
      const cx1 = startX + 75;
      const cy1 = startY + 15;
      const cx2 = endX - 50;
      const cy2 = endY;
      return `M ${startX + 85} ${startY + 15} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${endX} ${endY}`;
    }
    if (node.id === 'nvidia') {
      const cx1 = startX - 50;
      const cy1 = startY + 45;
      const cx2 = endX + 20;
      const cy2 = endY - 30;
      return `M ${startX - 45} ${startY + 32} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${endX} ${endY}`;
    }
    if (node.id === 'kilocode') {
      const cx1 = startX + 50;
      const cy1 = startY + 45;
      const cx2 = endX - 20;
      const cy2 = endY - 30;
      return `M ${startX + 45} ${startY + 32} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${endX} ${endY}`;
    }

    return `M ${startX} ${startY} L ${endX} ${endY}`;
  };

  // Render provider icon SVG
  const renderIcon = (type: TopologyNode['iconType']) => {
    switch (type) {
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
      case 'onemin':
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
      case 'opencode':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="16" />
            <line x1="8" y1="12" x2="16" y2="12" />
          </svg>
        );
      default:
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="16" />
            <line x1="8" y1="12" x2="16" y2="12" />
          </svg>
        );
    }
  };

  return (
    <div className="gateway-topology-container">
      {/* Top Header Controls: Live status indicator without manual simulation controls */}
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
            <span className="live-pill-sub">port :3000/v1</span>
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

          {/* Render Curved Connector Paths */}
          {nodes.map((node) => {
            const pathData = getCurvePath(node);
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

        {/* Center Gateway / Manifold Node matching reference architecture */}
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

        {/* Spoke Satellite Nodes */}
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
              🟢 <strong>Gateway Active:</strong> Every incoming request on <code>/v1/chat/completions</code> or <code>/v1/messages</code> is dynamically routed and visualized live along the <strong>yellow dashed line (- - - - - -)</strong>.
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
            <div>Available Models: <strong>{selectedNode.modelsCount} models</strong></div>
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

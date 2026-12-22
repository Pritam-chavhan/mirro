import type { BoardProvider } from '../sync/provider';
import { Icon } from './Icon';

/**
 * Connection status, plus a "work offline" switch. The switch exists so a demo
 * (or a reviewer) can show offline merge without pulling a network cable.
 */
export function StatusPill({ provider }: { provider: BoardProvider }) {
  if (provider.status === 'no-access') {
    return <span className="status status-offline">You no longer have access to this board</span>;
  }
  const label = provider.forcedOffline
    ? 'Offline (by you)'
    : provider.status === 'online' ? 'Live' : provider.status === 'connecting' ? 'Connecting…' : 'Offline, saving locally';
  return (
    <button
      className={`status status-${provider.forcedOffline ? 'offline' : provider.status}`}
      onClick={() => provider.setForcedOffline(!provider.forcedOffline)}
      title={provider.forcedOffline ? 'Reconnect and merge your offline edits' : 'Simulate going offline'}
    >
      {provider.status === 'online' && !provider.forcedOffline ? <span className="dot" /> : <Icon name="wifiOff" size={14} />}
      {label}
    </button>
  );
}

import { Navigate, Outlet, useLocation, type Location } from 'react-router-dom';

import { webDevice, webDeviceRoute } from '@/features/device-link/webDevice';
import { useAuth } from '@/contexts/AuthContext';

function settingsReturnState({ pathname, state }: Location): { returnTo: string } | undefined {
  if (pathname !== '/add-account') return undefined;
  const returnTo = (state as { returnTo?: unknown } | null)?.returnTo;
  const settings = typeof returnTo === 'string' ? /^\/settings(?:\?([^#]*))?(?:#.*)?$/.exec(returnTo) : null;
  if (!settings) return undefined;
  const tab = new URLSearchParams(settings[1]).get('tab');
  return { returnTo: tab ? `/settings?${new URLSearchParams({ tab })}` : '/settings' };
}

export function ProtectedRoute() {
  const { canEnterApp, isInitializing, dataOwnerId } = useAuth();
  const location = useLocation();

  if (isInitializing) return null;
  if (!canEnterApp) return <Navigate to="/login" state={settingsReturnState(location)} replace />;

  const target = webDevice();
  if (target && !location.pathname.startsWith('/cc-agent/') && !location.pathname.startsWith('/bots/')) {
    const destination = webDeviceRoute(location.pathname, location.search, target.deviceId);
    if (destination) return <Navigate to={destination} state={location.state} replace />;
  }

  return <Outlet key={dataOwnerId ?? 'signed-out'} />;
}

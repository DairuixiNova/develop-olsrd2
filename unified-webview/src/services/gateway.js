const API_PREFIX = {
  broadband: "/api/broadband",
  narrowband: "/api/narrowband"
};

const WS_PREFIX = {
  broadband: "/ws/broadband",
  narrowband: "/ws/narrowband"
};

export function buildApiUrl(scope, path) {
  return `${API_PREFIX[scope]}${path.startsWith("/") ? path : `/${path}`}`;
}

export function buildWsUrl(scope, path) {
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  const wsPath = `${WS_PREFIX[scope]}${path.startsWith("/") ? path : `/${path}`}`;
  return `${proto}://${window.location.host}${wsPath}`;
}

export async function checkHealth(scope) {
  const path = scope === "broadband" ? "/health" : "/health";
  const response = await fetch(buildApiUrl(scope, path));
  if (!response.ok) {
    throw new Error(`health request failed: ${response.status}`);
  }
  return response.json();
}

export const gatewayConfig = {
  broadband: {
    apiPrefix: API_PREFIX.broadband,
    wsPrefix: WS_PREFIX.broadband
  },
  narrowband: {
    apiPrefix: API_PREFIX.narrowband,
    wsPrefix: WS_PREFIX.narrowband
  }
};

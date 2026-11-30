const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3001;
const DEFAULT_CORS_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173'];

function parsePort(value) {
  if (value === undefined) return DEFAULT_PORT;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  return port;
}

function parseHost(value) {
  if (value === undefined) return DEFAULT_HOST;
  if (typeof value !== 'string' || value.trim() === '' || /[\s/?#]/.test(value)) {
    throw new Error('HOST must be a non-empty hostname or IP address.');
  }
  return value;
}

function parseHttpOrigin(value, variableName) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${variableName} must contain valid HTTP or HTTPS origins.`);
  }

  if (!['http:', 'https:'].includes(url.protocol)
    || url.origin !== value
    || url.username
    || url.password) {
    throw new Error(`${variableName} must contain valid HTTP or HTTPS origins.`);
  }
  return url.origin;
}

function parseCorsOrigins(value) {
  if (value === undefined) return DEFAULT_CORS_ORIGINS;
  if (typeof value !== 'string') {
    throw new Error('CORS_ORIGINS must be a comma-separated list of HTTP or HTTPS origins.');
  }

  const origins = value.split(',').map((origin) => origin.trim());
  if (origins.some((origin) => origin === '')) {
    throw new Error('CORS_ORIGINS must be a comma-separated list of HTTP or HTTPS origins.');
  }
  return [...new Set(origins.map((origin) => parseHttpOrigin(origin, 'CORS_ORIGINS')))];
}

function formatHostForUrl(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function parseSocketProxyTarget(value, host, port) {
  const target = value === undefined
    ? `http://${formatHostForUrl(host)}:${port}`
    : value.trim();

  let url;
  try {
    url = new URL(target);
  } catch {
    throw new Error('SOCKET_PROXY_TARGET must be a valid HTTP or HTTPS origin.');
  }

  if (!['http:', 'https:'].includes(url.protocol)
    || url.pathname !== '/'
    || url.search
    || url.hash
    || url.username
    || url.password) {
    throw new Error('SOCKET_PROXY_TARGET must be a valid HTTP or HTTPS origin.');
  }
  return url.origin;
}

function parseMongoUri(value) {
  if (value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error('MONGODB_URI must be a valid MongoDB connection string.');
  }
  if (value.trim() === '') return null;

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('MONGODB_URI must be a valid MongoDB connection string.');
  }
  if (!['mongodb:', 'mongodb+srv:'].includes(url.protocol) || !url.hostname) {
    throw new Error('MONGODB_URI must be a valid MongoDB connection string.');
  }
  return value.trim();
}

function parseMongoDatabase(value) {
  const database = value === undefined ? 'dice_around' : value.trim();
  if (!/^[A-Za-z0-9_-]{1,63}$/.test(database)) {
    throw new Error('MONGODB_DATABASE must be 1–63 letters, numbers, underscores, or hyphens.');
  }
  return database;
}

export function readServerConfig(environment = process.env) {
  const host = parseHost(environment.HOST);
  const port = parsePort(environment.PORT);

  return {
    host,
    port,
    corsOrigins: parseCorsOrigins(environment.CORS_ORIGINS),
    socketProxyTarget: parseSocketProxyTarget(environment.SOCKET_PROXY_TARGET, host, port),
    mongodbUri: parseMongoUri(environment.MONGODB_URI),
    mongodbDatabase: parseMongoDatabase(environment.MONGODB_DATABASE),
  };
}

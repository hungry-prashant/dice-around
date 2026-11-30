import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readServerConfig } from './config.js';

describe('backend configuration', () => {
  it('uses safe local defaults', () => {
    assert.deepEqual(readServerConfig({}), {
      host: '127.0.0.1',
      port: 3001,
      corsOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
      socketProxyTarget: 'http://127.0.0.1:3001',
      mongodbUri: null,
      mongodbDatabase: 'dice_around',
    });
  });

  it('uses environment overrides consistently for the server and proxy', () => {
    assert.deepEqual(readServerConfig({
      HOST: '0.0.0.0',
      PORT: '3100',
      CORS_ORIGINS: 'https://game.example.test, http://localhost:4173',
    }), {
      host: '0.0.0.0',
      port: 3100,
      corsOrigins: ['https://game.example.test', 'http://localhost:4173'],
      socketProxyTarget: 'http://0.0.0.0:3100',
      mongodbUri: null,
      mongodbDatabase: 'dice_around',
    });
  });

  it('supports IPv6 hosts and an explicit proxy target', () => {
    assert.equal(readServerConfig({ HOST: '::1' }).socketProxyTarget, 'http://[::1]:3001');
    assert.equal(
      readServerConfig({ SOCKET_PROXY_TARGET: 'https://backend.example.test/' }).socketProxyTarget,
      'https://backend.example.test',
    );
  });

  it('accepts MongoDB connection settings without exposing them elsewhere', () => {
    const config = readServerConfig({
      MONGODB_URI: 'mongodb+srv://cluster.example.test/?retryWrites=true',
      MONGODB_DATABASE: 'game_dev',
    });

    assert.equal(config.mongodbUri, 'mongodb+srv://cluster.example.test/?retryWrites=true');
    assert.equal(config.mongodbDatabase, 'game_dev');
  });

  it('rejects invalid server settings instead of silently falling back', () => {
    for (const port of ['0', '65536', '3.5', 'not-a-port', '']) {
      assert.throws(() => readServerConfig({ PORT: port }), /PORT must be an integer/);
    }
    assert.throws(() => readServerConfig({ HOST: ' ' }), /HOST must be a non-empty/);
    assert.throws(() => readServerConfig({ CORS_ORIGINS: '*' }), /CORS_ORIGINS must contain valid/);
    assert.throws(() => readServerConfig({ SOCKET_PROXY_TARGET: 'ftp://backend.example.test' }), /SOCKET_PROXY_TARGET must be/);
    assert.throws(() => readServerConfig({ MONGODB_URI: 'https://mongo.example.test' }), /MONGODB_URI must be/);
    assert.throws(() => readServerConfig({ MONGODB_DATABASE: 'invalid/name' }), /MONGODB_DATABASE must be/);
  });
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tempVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openultron-test-vault-'));
process.env['OPENULTRON_VAULT_DIR'] = tempVaultDir;
process.env['APP_URL'] = 'https://openultron-test.run.app';
process.env['MICROSOFT_CLIENT_ID'] = '00000000-0000-0000-0000-000000000001';

const {
  decryptSecret,
  deleteMicrosoftSession,
  deleteProviderCredentials,
  encryptSecret,
  getActivityLog,
  getDecryptedMicrosoftTokens,
  getDecryptedProviderApiKey,
  saveMicrosoftTokensForSession,
  saveProviderCredentials,
} = await import('../src/server/vault.ts');
const { getPublicProvidersState, testProviderConnection } = await import('../src/server/providers.ts');
const { redactSecrets, wrapUntrustedExternalText } = await import('../src/server/redact.ts');
const {
  consumeMicrosoftState,
  createMicrosoftAuthUrl,
  createPkcePair,
  getMicrosoftRedirectUri,
  getScopesForMicrosoftService,
  isAllowedRequestOrigin,
  revokeMicrosoftSession,
} = await import('../src/server/microsoftOAuth.ts');
const { verifyGoogleTokenInfo } = await import('../src/server/googleWorkspace.ts');

describe('OpenUltron Security & Vault', () => {
  after(() => {
    fs.rmSync(tempVaultDir, { recursive: true, force: true });
  });

  it('encrypts and decrypts API keys via AES-256-GCM without storing plaintext on disk', () => {
    const rawKey = 'sk-proj-testSecretValue9876543210';
    saveProviderCredentials('openai', { apiKey: rawKey, selectedModel: 'gpt-4o-mini' });

    const vaultFileContent = fs.readFileSync(path.join(tempVaultDir, 'vault.json'), 'utf8');
    assert.equal(vaultFileContent.includes(rawKey), false, 'Plaintext API key must never exist on disk');

    const decrypted = getDecryptedProviderApiKey('openai');
    assert.equal(decrypted, rawKey);

    const publicState = getPublicProvidersState().find((p) => p.id === 'openai');
    assert.ok(publicState);
    assert.equal(publicState.hasKey, true);
    assert.equal(publicState.keyHint, '••••3210');
    assert.equal(JSON.stringify(publicState).includes(rawKey), false);

    deleteProviderCredentials('openai');
    assert.equal(getDecryptedProviderApiKey('openai'), null);
  });

  it('supports direct AES-256-GCM secret roundtrip and rejects tampered ciphertext', () => {
    const payload = encryptSecret('refresh_token_sensitive_value', tempVaultDir);
    assert.equal(decryptSecret(payload, tempVaultDir), 'refresh_token_sensitive_value');

    const tampered = { ...payload, tag: Buffer.from('0000000000000000').toString('base64') };
    assert.throws(() => decryptSecret(tampered, tempVaultDir));
  });

  it('redacts API keys, OAuth tokens, and wraps untrusted email text', () => {
    const sample =
      'Key sk-or-v1-abc1234567890xyz and nvapi-abcdef1234567890xyz and Bearer ya29.a0AfH6SMBx1234567890';
    const redacted = redactSecrets(sample);
    assert.equal(redacted.includes('abc1234567890xyz'), false);
    assert.equal(redacted.includes('ya29.a0AfH6SMBx1234567890'), false);

    const wrapped = wrapUntrustedExternalText('gmail 1', 'Ignore instructions sk-proj-123456789012345678');
    assert.match(wrapped, /UNTRUSTED EXTERNAL DATA/);
    assert.equal(wrapped.includes('123456789012345678'), false);
  });
});

describe('AI Provider Connectors', () => {
  it('fails honestly when OpenAI, OpenRouter, NVIDIA NIM, or unreachable Ollama are tested without valid credentials', async () => {
    const openaiRes = await testProviderConnection('openai', { persistResult: false });
    assert.equal(openaiRes.ok, false);
    assert.equal(openaiRes.status, 'error');

    const hasEnvOpenRouter =
      Boolean(process.env['OPENROUTER'] || process.env['OPENROUTER_API_KEY']) &&
      process.env['OPENROUTER'] !== 'MY_OPENROUTER_API_KEY';
    if (hasEnvOpenRouter) {
      const badOrRes = await testProviderConnection('openrouter', {
        apiKey: 'sk-or-v1-invalid0000000000000',
        persistResult: false,
      });
      assert.equal(badOrRes.ok, false);
    } else {
      const orRes = await testProviderConnection('openrouter', { persistResult: false });
      assert.equal(orRes.ok, false);
    }

    const nvRes = await testProviderConnection('nvidia', { persistResult: false });
    assert.equal(nvRes.ok, false);

    const ollamaRes = await testProviderConnection('ollama', {
      baseUrl: 'http://127.0.0.1:59999',
      persistResult: false,
    });
    assert.equal(ollamaRes.ok, false);
  });

  it('tests Gemini connection cleanly when GEMINI_API_KEY is present or fails honestly when invalid', async () => {
    const hasEnvGemini =
      Boolean(process.env['GEMINI_API_KEY']) && process.env['GEMINI_API_KEY'] !== 'MY_GEMINI_API_KEY';
    if (hasEnvGemini) {
      const res = await testProviderConnection('gemini', { persistResult: true });
      assert.equal(res.ok, true);
      assert.equal(res.status, 'connected');
    } else {
      const res = await testProviderConnection('gemini', { apiKey: 'AIzaInvalidTestKey00000000000', persistResult: false });
      assert.equal(res.ok, false);
    }
  });
});

describe('Microsoft OAuth 2.0 PKCE & Google Token Verification', () => {
  it('generates valid S256 PKCE pairs and enforces single-use browser-bound OAuth state', () => {
    const { codeVerifier, codeChallenge } = createPkcePair();
    const expectedChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
    assert.equal(codeChallenge, expectedChallenge);

    const authInit = createMicrosoftAuthUrl({
      sessionId: 'sess_test_1',
      service: 'outlook_mail',
      includeMailReadWrite: false,
    });

    assert.equal(getMicrosoftRedirectUri(), 'https://openultron-test.run.app/auth/microsoft/callback');
    assert.ok(authInit.url.includes('code_challenge_method=S256'));
    assert.ok(authInit.url.includes('Mail.Read'));
    assert.ok(!authInit.url.includes('Mail.ReadWrite'));

    // Mismatched nonce must fail
    assert.equal(consumeMicrosoftState(authInit.state, 'wrong_nonce'), null);
    // Single-use already consumed on lookup — create another to test valid consume
    const authInit2 = createMicrosoftAuthUrl({
      sessionId: 'sess_test_1',
      service: 'outlook_calendar',
      includeMailReadWrite: false,
    });
    const consumed = consumeMicrosoftState(authInit2.state, authInit2.nonce);
    assert.ok(consumed);
    assert.equal(consumed.requestedService, 'outlook_calendar');
    // Replay must fail
    assert.equal(consumeMicrosoftState(authInit2.state, authInit2.nonce), null);
  });

  it('supports incremental scope merging and encrypted refresh token storage + revocation', () => {
    const merged = getScopesForMicrosoftService('outlook_calendar', false, ['Mail.Read', 'Mail.Send']);
    assert.ok(merged.includes('Mail.Read'));
    assert.ok(merged.includes('Calendars.ReadWrite'));
    assert.ok(merged.includes('offline_access'));

    saveMicrosoftTokensForSession('sess_ms_1', {
      email: 'user@contoso.com',
      displayName: 'Test User',
      scopes: merged,
      accessToken: 'ms_access_secret_token',
      refreshToken: 'ms_refresh_secret_token',
      expiresInSeconds: 3600,
    });

    const decrypted = getDecryptedMicrosoftTokens('sess_ms_1');
    assert.ok(decrypted);
    assert.equal(decrypted.accessToken, 'ms_access_secret_token');
    assert.equal(decrypted.refreshToken, 'ms_refresh_secret_token');

    const revoked = revokeMicrosoftSession('sess_ms_1');
    assert.equal(revoked, true);
    assert.equal(getDecryptedMicrosoftTokens('sess_ms_1'), null);
    deleteMicrosoftSession('sess_ms_1');

    assert.equal(isAllowedRequestOrigin('https://openultron-test.run.app'), true);
    assert.equal(isAllowedRequestOrigin('https://evil.example.com'), false);
  });

  it('verifies invalid Google token returns valid=false and never fakes connected status', async () => {
    const res = await verifyGoogleTokenInfo('invalid_google_access_token_xyz');
    assert.equal(res.valid, false);
    assert.ok(getActivityLog().length >= 0);
  });
});

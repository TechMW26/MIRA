import test from 'node:test';
import assert from 'node:assert/strict';
import { issueVoiceToken, voiceAgentConfiguration, VOICE_LANGUAGES } from './_voiceAgent.js';
import { MIRA_SELF_REFERENCE } from '../src/config/miraPersonality.js';

test('multilingual speech can switch throughout a conversation and supports Hinglish', () => {
  const config = voiceAgentConfiguration().conversation_config;
  assert.equal(config.agent.hinglish_mode, true);
  assert.equal(config.tts.model_id, 'eleven_v4_turbo');
  assert.equal(config.agent.prompt.built_in_tools.language_detection.params.only_at_conversation_start, false);
  for (const code of VOICE_LANGUAGES.filter(code => code !== 'en')) assert.equal(config.language_presets[code].overrides.agent.language, code);
  for (const code of ['hi', 'ta', 'te', 'bn', 'mr', 'gu', 'kn', 'ml', 'pa', 'ur', 'es', 'ar', 'zh']) assert.ok(config.language_presets[code]);
});
import { POST } from './voice-agent.js';

test('voice sessions require authentication before provider access', async () => {
  const result = await POST(new Request('https://itsmira.cloud/api/voice-agent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  assert.equal(result.status, 401);
  assert.match(result.headers.get('Cache-Control'), /no-store/);
});
test('private voice configuration has MIRA identity and honest capability limits', () => {
  const config = voiceAgentConfiguration();
  assert.equal(config.platform_settings.auth.enable_auth, true);
  assert.equal(config.platform_settings.privacy.record_voice, false);
  assert.ok(config.conversation_config.agent.prompt.prompt.includes(MIRA_SELF_REFERENCE));
  for (const preset of Object.values(config.conversation_config.language_presets)) {
    const override = preset.overrides?.agent?.prompt?.prompt;
    assert.ok(!override || override.includes(MIRA_SELF_REFERENCE));
  }
  assert.match(config.conversation_config.agent.prompt.prompt, /MW FutureTech/);
  assert.match(config.conversation_config.agent.prompt.prompt, /receive no camera images/);
});
test('only scoped conversation token leaves the server; provider errors are sanitized', async () => {
  const env = { ELEVENLABS_API_KEY: 'test-private-key', ELEVENLABS_VOICE_AGENT_ID: 'agent_test' };
  assert.equal(await issueVoiceToken({ env, fetchImpl: async (url, options) => {
    assert.equal(url.searchParams.get('agent_id'), 'agent_test');
    assert.equal(options.headers['xi-api-key'], env.ELEVENLABS_API_KEY);
    return Response.json({ token: 'short-lived-session' });
  } }), 'short-lived-session');
  await assert.rejects(issueVoiceToken({ env, fetchImpl: async () => new Response('sensitive upstream error', { status: 401 }) }), /temporarily unavailable/);
  await assert.rejects(issueVoiceToken({ env: {} }), /not configured/);
  await assert.rejects(issueVoiceToken({ env, fetchImpl: async () => Response.json({}) }), /Could not start/);
});

test('Scribe tokens are specific to recognition and provider errors stay private', async () => {
  const { issueRecognitionToken } = await import('./_voiceAgent.js');
  const env = { ELEVENLABS_API_KEY: 'fixture' };
  assert.equal(await issueRecognitionToken({ env, fetchImpl: async (url, opts) => {
    assert.equal(url, 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe');
    assert.equal(opts.headers['xi-api-key'], env.ELEVENLABS_API_KEY);
    return Response.json({ token: 'one-use' });
  } }), 'one-use');
  await assert.rejects(issueRecognitionToken({ env, fetchImpl: async () => new Response('provider account details', { status: 403 }) }), /temporarily unavailable/);
});

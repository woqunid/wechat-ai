import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiRequestOptions, loadAIPreferences, saveAIPreferences, selectedAIIsReady } from '../src/ai-preferences.js';

const persistent = new Map();
const session = new Map();
const storage = values => ({ getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) });
globalThis.localStorage = storage(persistent);
globalThis.sessionStorage = storage(session);
const key = 'weave-ai-preferences';
const personalConfig = { baseUrl: 'https://api.example.com/v1', apiKey: 'user-key', model: 'model-a', models: ['model-a'] };

test('个人 AI 密钥默认只在当前标签页保存，请求仍使用完整配置', () => {
  persistent.clear(); session.clear();
  const preferences = { provider: 'personal', personalConfig, rememberKey: false };
  saveAIPreferences(preferences);
  assert.deepEqual(loadAIPreferences(), preferences);
  assert.deepEqual(aiRequestOptions(preferences), { aiProvider: 'personal', aiConfig: { baseUrl: personalConfig.baseUrl, apiKey: personalConfig.apiKey, model: personalConfig.model } });
  assert.equal(selectedAIIsReady(preferences, { aiConfigured: false }), true);
  assert.deepEqual(aiRequestOptions({ provider: 'platform', personalConfig }), { aiProvider: 'platform' });
  assert.equal(persistent.get(key).includes(personalConfig.apiKey), false);
  session.clear();
  const reopened = loadAIPreferences();
  assert.equal(reopened.personalConfig.apiKey, '');
  assert.equal(reopened.personalConfig.baseUrl, personalConfig.baseUrl);
  assert.equal(selectedAIIsReady(reopened, { aiConfigured: false }), false);
});

test('主动记住密钥可跨会话使用，取消记住和删除配置会移除长期保存的密钥', () => {
  persistent.clear(); session.clear();
  const preferences = { provider: 'personal', personalConfig, rememberKey: true };
  saveAIPreferences(preferences);
  session.clear();
  assert.deepEqual(loadAIPreferences(), preferences);
  saveAIPreferences({ ...preferences, rememberKey: false });
  assert.equal(persistent.get(key).includes(personalConfig.apiKey), false);
  assert.equal(loadAIPreferences().personalConfig.apiKey, personalConfig.apiKey);
  saveAIPreferences({ provider: 'platform', personalConfig: null });
  assert.equal(persistent.get(key).includes(personalConfig.apiKey), false);
  assert.equal(session.get(key).includes(personalConfig.apiKey), false);
});

test('旧版长期保存的密钥迁入当前会话，不继续默认记住', () => {
  persistent.clear(); session.clear();
  persistent.set(key, JSON.stringify({ provider: 'personal', personalConfig }));
  assert.equal(loadAIPreferences().personalConfig.apiKey, personalConfig.apiKey);
  assert.equal(persistent.get(key).includes(personalConfig.apiKey), false);
  session.clear();
  assert.equal(loadAIPreferences().personalConfig.apiKey, '');
});

test('忽略格式错误或不完整的本机个人配置', () => {
  persistent.clear(); session.clear();
  persistent.set(key, JSON.stringify({ provider: 'personal', personalConfig: { baseUrl: 'https://api.example.com', apiKey: 42, model: 'model-a' } }));
  assert.deepEqual(loadAIPreferences(), { provider: 'platform', personalConfig: null, rememberKey: false });
});

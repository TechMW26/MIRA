import test from 'node:test';
import assert from 'node:assert/strict';
import { fitScriptNinjaRequest } from '../../api/_scriptNinjaContext.js';

const request = messages => ({ model: 'ninja-pro', messages, stream: false, max_tokens: 8192 });
const system = { role: 'system', content: 'Use relevant history.' };
const user = content => ({ role: 'user', content });
const assistant = content => ({ role: 'assistant', content });

test('an existing conversation at the boundary is sent verbatim', () => {
  const messages = [system, ...Array.from({ length: 29 }, (_, i) => i % 2 ? assistant('reply') : user('ask'))];
  const input = request(messages);
  assert.deepEqual(fitScriptNinjaRequest(input), input);
});

test('a long chat retains its first exchange, question, and matching native call and receipt', () => {
  const history = Array.from({ length: 18 }, (_, i) => [user('Topic ' + i), assistant('Answer ' + i)]).flat();
  const current = [user('Apply the answer to Topic 0'), {
    role: 'assistant', content: null,
    tool_calls: [{ id: 'math', type: 'function', function: { name: 'calculator__evaluate', arguments: '{"expression":"2+2"}' } }],
  }, { role: 'tool', tool_call_id: 'math', content: '{"result":4}' }];
  const original = request([system, ...history, ...current]);
  const packed = fitScriptNinjaRequest(original);
  assert.ok(packed.messages.length <= 30);
  assert.equal(original.messages.length, 40);
  assert.deepEqual(packed.messages.slice(-3), current);
  assert.equal(packed.messages[1].role, 'user');
  assert.match(packed.messages[1].content, /"content":"Topic 0"/);
  assert.deepEqual(packed.messages.filter(m => m.role === 'system'), [system]);
});

test('quoted history respects the byte ceiling with multilingual text, JSON escaping and tools', () => {
  const oldAnswer = 'Opening topic ' + 'हेलो"🌙'.repeat(6000) + ' final checkpoint';
  const input = { ...request([system, user('Explain'), assistant(oldAnswer), user('Continue from that checkpoint')]),
    tools: [{ type: 'function', function: { name: 'inspect', description: 'lookup', parameters: { type: 'object' } } }] };
  const packed = fitScriptNinjaRequest(input);
  assert.ok(Buffer.byteLength(JSON.stringify(packed)) <= 60000);
  assert.ok(packed.messages.every(m => m.content.length <= 30000));
  assert.ok(packed.messages.every(m => m.content.isWellFormed()));
  assert.equal(packed.messages.at(-1).content, 'Continue from that checkpoint');
  assert.match(packed.messages[1].content, /omitted/);
  assert.match(packed.messages[1].content, /final checkpoint/);
});

test('long current text preserves every character, or fails before dispatch if it cannot fit', () => {
  const content = 'x'.repeat(29999) + '🌙 full question';
  const packed = fitScriptNinjaRequest(request([system, user(content)]));
  const parts = packed.messages.at(-1).content;
  assert.equal(parts.map(part => part.text).join(''), content);
  assert.ok(parts.every(part => part.text.isWellFormed() && part.text.length <= 30000));
  const instructions = fitScriptNinjaRequest(request([{ role: 'system', content }, user('Proceed')]));
  assert.equal(instructions.messages.filter(m => m.role === 'system').map(m => m.content).join(''), content);
  assert.throws(() => fitScriptNinjaRequest(request([system, user('あ'.repeat(22000))])), {
    code: 'mira_context_length', status: 413,
  });
});

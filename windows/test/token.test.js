'use strict';

// Tests for pasted-token normalisation and credential rejection.
//
// Every failure mode here looks identical from the outside: DeepSeek answers
// "Authorization Failed (invalid token)" whether the token is expired,
// truncated, JSON-wrapped or percent-encoded. Ported from the macOS suite.

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeToken, envelopeError, DeepSeekError } = require('../src/client');

const JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJzdWIiOiIxMjM0NTY3ODkwIn0.' +
  'dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk=';
const PERCENT_ENCODED = JWT.replace(/=$/, '%3D');

test('plain and whitespace-padded tokens pass through', () => {
  assert.equal(normalizeToken(JWT), JWT);
  assert.equal(normalizeToken(`  ${JWT}\n`), JWT);
});

test('percent-encoded padding is decoded', () => {
  assert.equal(normalizeToken(PERCENT_ENCODED), JWT);
});

test('Bearer prefixes are stripped, in either case', () => {
  assert.equal(normalizeToken(`Bearer ${JWT}`), JWT);
  assert.equal(normalizeToken(`bearer ${JWT}`), JWT);
});

test('JSON wrappers and quoted literals are unwrapped', () => {
  assert.equal(normalizeToken(`{"value":"${JWT}"}`), JWT);
  assert.equal(normalizeToken(`{"userToken":"${JWT}"}`), JWT);
  assert.equal(normalizeToken(`"${JWT}"`), JWT);
});

test('combined wrappers unwrap to the bare token', () => {
  assert.equal(
    normalizeToken(`Bearer {"value":"${PERCENT_ENCODED}"}`),
    JWT,
  );
});

test('unrecognised input is not damaged', () => {
  assert.equal(normalizeToken(''), '');
  assert.equal(normalizeToken('not-a-token'), 'not-a-token');
  assert.equal(
    normalizeToken('sk-00000000000000000000000000000000'),
    'sk-00000000000000000000000000000000',
  );
  assert.equal(normalizeToken('abc='), 'abc=');
});

function rejection(error) {
  if (!error) return 'no error';
  return error.isTokenRejection ? 'drop the token' : 'keep the token';
}

test('dashboard rejection codes drop the token', () => {
  assert.equal(rejection(envelopeError(40003, 'Authorization Failed')), 'drop the token');
  assert.equal(rejection(envelopeError(40002)), 'drop the token');
  assert.equal(rejection(envelopeError(0, '', 40003)), 'drop the token');
});

test('other failures keep the token', () => {
  assert.equal(rejection(envelopeError(1, 'INVALID_PARAM')), 'keep the token');
  assert.equal(rejection(envelopeError(0)), 'no error');
  assert.equal(rejection(envelopeError(0, '', 0)), 'no error');
  assert.equal(rejection(new DeepSeekError('rateLimited', '429')), 'keep the token');
  assert.equal(rejection(new DeepSeekError('http', '500')), 'keep the token');
  assert.equal(rejection(new DeepSeekError('unauthorized', '401')), 'drop the token');
});

test('the server message reaches the user', () => {
  const described = envelopeError(40003, 'Authorization Failed').message;
  assert.match(described, /40003/);
  assert.match(described, /Authorization Failed/);
  assert.match(described, /fresh one/);
});

test('the outer code wins over biz_code', () => {
  assert.equal(
    rejection(envelopeError(1, 'INVALID_PARAM', 40003)),
    'keep the token',
  );
});

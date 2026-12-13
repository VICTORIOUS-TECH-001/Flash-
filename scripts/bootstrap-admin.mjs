#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

// Override BOOTSTRAP_URL to target another deployment, e.g. a preview Worker or a
// local `npm run dev:worker`:
//   BOOTSTRAP_URL=http://127.0.0.1:8787/api/auth/bootstrap npm run bootstrap:admin
const BOOTSTRAP_URL = process.env.BOOTSTRAP_URL || 'https://flash.firecounselpdf.workers.dev/api/auth/bootstrap';

async function promptLine(question) {
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    return (await terminal.question(question)).trim();
  } finally {
    terminal.close();
  }
}

function promptSecret(question) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    throw new Error('Run this script in an interactive terminal so secrets can be entered without echo.');
  }
  return new Promise((resolve, reject) => {
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    let value = '';
    const finish = (error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (buffer) => {
      for (const character of buffer.toString('utf8')) {
        if (character === '\u0003') return finish(new Error('Cancelled.'));
        if (character === '\r' || character === '\n') return finish();
        if (character === '\u007f' || character === '\b') value = value.slice(0, -1);
        else value += character;
      }
    };
    stdin.on('data', onData);
  });
}

try {
  const displayName = await promptLine('Administrator full name: ');
  const email = await promptLine('Administrator email: ');
  const password = await promptSecret('New password (12+ characters; input hidden): ');
  const bootstrapToken = await promptSecret('BOOTSTRAP_TOKEN (input hidden): ');

  if (displayName.length < 2 || displayName.length > 100) throw new Error('Name must be between 2 and 100 characters.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Enter a valid email address.');
  if (password.length < 12 || password.length > 200) throw new Error('Password must be between 12 and 200 characters.');
  if (bootstrapToken.length < 20) throw new Error('Bootstrap secret must be at least 20 characters.');

  const response = await fetch(BOOTSTRAP_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bootstrapToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, email, password }),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const apiError = result?.error;
    const code = typeof apiError?.code === 'string' ? apiError.code : `http_${response.status}`;
    const message = typeof apiError?.message === 'string' ? apiError.message : 'Bootstrap request failed.';
    const requestId = typeof result?.requestId === 'string' ? ` Request reference: ${result.requestId}` : '';
    throw new Error(`${code}: ${message}.${requestId}`);
  }

  console.log('Administrator created. Open the engine and sign in with the email and new password you entered.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Bootstrap failed.');
  process.exitCode = 1;
}

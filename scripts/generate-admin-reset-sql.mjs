#!/usr/bin/env node
/**
 * Generate a one-time SQL UPDATE for an existing engine administrator.
 * Password input is read in raw TTY mode so it is never echoed or saved.
 * Run the resulting SQL manually in the intended Neon database; this script
 * does not connect to Neon or write credentials into the repository.
 */
import { randomBytes, pbkdf2Sync } from 'node:crypto';
import { stdin, stdout } from 'node:process';

const ITERATIONS = 310_000;
const KEY_BYTES = 32;

function readHidden(prompt) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    throw new Error('Run this script in a local interactive terminal; password input must not be echoed.');
  }
  return new Promise((resolve, reject) => {
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    const chunks = [];
    const cleanup = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
    };
    const onData = (chunk) => {
      for (const byte of chunk) {
        if (byte === 3) { cleanup(); reject(new Error('Cancelled.')); return; }
        if (byte === 13 || byte === 10) {
          cleanup();
          resolve(Buffer.concat(chunks).toString('utf8'));
          return;
        }
        if (byte === 8 || byte === 127) {
          if (chunks.length) chunks.pop();
          continue;
        }
        if (byte >= 32) chunks.push(Buffer.from([byte]));
      }
    };
    stdin.on('data', onData);
  });
}

try {
  const email = (await readHidden('Admin email to reset: ')).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error('Enter a valid administrator email.');
  }
  const password = await readHidden('New password (12–200 characters; input hidden): ');
  if (password.length < 12 || password.length > 200) {
    throw new Error('Password must be 12–200 characters.');
  }
  const salt = randomBytes(16).toString('hex');
  const hash = pbkdf2Sync(password, Buffer.from(salt, 'hex'), ITERATIONS, KEY_BYTES, 'sha256').toString('hex');
  const sqlEmail = email.replaceAll("'", "''");
  console.log('\nCopy this SQL into the Neon SQL Editor for the same database used by the Worker. It updates only the matching active engine administrator:');
  console.log(`UPDATE public.engine_users\nSET password_salt = '${salt}',\n    password_hash = '${hash}',\n    updated_at = now()\nWHERE email = '${sqlEmail}'\n  AND role = 'engine_admin'\n  AND active = true;`);
  console.log('\nCheck that Neon reports exactly 1 row updated. Keep the generated SQL private; it contains password-verifier material.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not generate reset SQL.');
  process.exitCode = 1;
}

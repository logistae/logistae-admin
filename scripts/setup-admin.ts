/**
 * Makes the portal's sign-in settings for R13: the password's hash, the authenticator secret and the
 * session secret.
 *   npm run setup:admin
 * Run it on your own computer. On a Mac the settings go to the clipboard, ready to paste into the
 * host's environment variables, and are never shown. The password itself is not kept anywhere.
 */
import bcrypt from 'bcryptjs';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { authenticator } from 'otplib';
import qrcode from 'qrcode-terminal';

let hidden = false;
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!hidden) process.stdout.write(chunk);
    done();
  },
});
const rl = createInterface({ input: process.stdin, output, terminal: true });
async function secretQuestion(text: string) {
  process.stdout.write(text);
  hidden = true;
  const answer = await rl.question('');
  hidden = false;
  process.stdout.write('\n');
  return answer;
}

const email = (await rl.question('Admin email [admin@complao.com]: ')).trim() || 'admin@complao.com';
let password = '';
while (!password) {
  const first = await secretQuestion('Choose a password, 14 characters or more (it stays hidden): ');
  if (first.length < 14) console.log('That is too short.');
  else if ((await secretQuestion('Type it once more: ')) !== first) console.log('Those two are different. Try again.');
  else password = first;
}

const secret = authenticator.generateSecret(20);
console.log('\nScan this with an authenticator app:\n');
qrcode.generate(authenticator.keyuri(email, 'Logistae admin', secret), { small: true });
authenticator.options = { window: 1 };
while (!authenticator.check((await rl.question('Type the 6-digit code it shows: ')).replace(/\s/g, ''), secret)) {
  console.log('That code does not match. Try the next one.');
}
rl.close();

const settings = [
  `ADMIN_EMAIL=${email}`,
  `ADMIN_PASSWORD_HASH='${await bcrypt.hash(password, 12)}'`,
  `ADMIN_TOTP_SECRET=${secret}`,
  `SESSION_SECRET=${randomBytes(32).toString('base64url')}`,
].join('\n');

if (process.platform === 'darwin' && spawnSync('pbcopy', { input: settings }).status === 0) {
  console.log('\nDone. The four settings are on your clipboard. Paste them into the host\'s environment variables now,');
  console.log('then copy something else so they do not stay there.');
} else {
  console.log(`\nAdd these to the host's environment variables, and nowhere else:\n\n${settings}`);
}

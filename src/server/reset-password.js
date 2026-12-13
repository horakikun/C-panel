#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';

const password = process.env.HOREKI_INITIAL_PASSWORD;
const dataDir = process.env.HOREKI_DATA_DIR || '/opt/horeki/data';
if (!password || password.length < 12) {
  console.error('Set HOREKI_INITIAL_PASSWORD to a password of at least 12 characters.');
  process.exit(1);
}
const stateFile = `${dataDir}/state.json`;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const salt = crypto.randomBytes(16).toString('hex');
state.admin.passwordHash = `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
state.sessions = {};
fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
console.log('Administrator password reset; existing sessions were revoked.');

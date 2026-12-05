'use strict';

// Local connection preferences and Windows current-user DPAPI credentials.
// Hou-lm compatibility is read-only and needs no Houdini or sibling checkout.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {normalizeBaseUrl} = require('./transport');
const MAX_BLOB = 128 * 1024;
// Cold PowerShell/.NET startup can exceed five seconds on managed workstations.
// Keep the helper bounded without treating that startup delay as a lost login.
const CRYPT_TIMEOUT_MS = 15000;
const OWN_LOGIN_ERROR = 'The saved Ae-lm login could not be accessed securely. Enter your Open WebUI key again.';
const SAVE_ERROR = 'The login could not be saved securely on this workstation. It is still available for this session.';
const FORGET_ERROR = 'The saved Ae-lm login could not be removed. Try again before closing the panel.';
const OWN_MAGIC = Buffer.from('AELM-DPAPI\x01\x00', 'binary');
const credentialRevisions = new Map();
const LOGIN_ERROR = 'The saved Hou-lm login could not be read securely. Enter your Open WebUI key here, or save the login again in Hou-lm.';

function readBounded(file, maximum) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maximum) throw new Error('Invalid settings file.');
    const buffer = Buffer.alloc(maximum + 1);
    const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (count > maximum) throw new Error('Invalid settings file.');
    return buffer.subarray(0, count);
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function readJson(file, maximum) {
  try {
    const value = JSON.parse(readBounded(file, maximum).toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (_) { return {}; }
}

function model(value) { return typeof value === 'string' && value.length <= 512 ? value : ''; }
function url(value) {
  try { return normalizeBaseUrl(value.trim()); } catch (_) { return ''; }
}

function houServer(value) {
  // Match Hou-lm's saved URL spelling for its hash/entropy, before WHATWG URL
  // canonicalizes host case, default ports, Unicode or path encoding for HTTP.
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  const match = /^(https?):\/\/([^/]+)(.*)$/i.exec(raw);
  if (!match || /[\s\\?#]/.test(raw) || /[@%]/.test(match[2]) ||
      match[3].split('/').some(part => part === '.' || part === '..') ||
      new URL(url(raw) || 'http://invalid').port === '0' || !url(raw)) return '';
  return match[1].toLowerCase() + '://' + match[2] + match[3].replace(/\/+$/, '');
}

function readSettings(options = {}) {
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  const own = readJson(path.join(home, '.aelm-settings.json'), 8192);
  const houDirectory = env.HOULM_CONFIG_DIR || (env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Hou-lm') : path.join(home, '.config', 'hou-lm'));
  const saved = readJson(path.join(houDirectory, 'preferences.json'), 16384);
  const credentialServer = houServer(saved.server_url);
  const houlm = credentialServer ? {baseUrl:url(credentialServer), model:model(saved.model_id), credentialServer} : null;
  const ownUrl = url(own.baseUrl);
  const maxCaptures = Number.isInteger(own.maxCaptures) && own.maxCaptures >= 1 && own.maxCaptures <= 50 ? own.maxCaptures : 12;
  const rememberLogin = own.rememberLogin !== false;
  if (ownUrl) return {baseUrl:ownUrl, model:model(own.model) || (houlm && houlm.baseUrl === ownUrl ? houlm.model : ''), source:'aelm', houlm, maxCaptures, rememberLogin};
  if (houlm) return {baseUrl:houlm.baseUrl, model:houlm.model, source:'houlm', houlm, maxCaptures, rememberLogin};
  return {baseUrl:'', model:'', source:'', houlm:null, maxCaptures, rememberLogin};
}

// Fixed code only: neither URL nor credential data is interpolated into a
// command. Ciphertext and entropy go through stdin; plaintext returns through
// a private pipe, never argv, temporary files, diagnostics or project history.
const UNPROTECT = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $cipher = [Convert]::FromBase64String($payload.data)
  $entropy = [Convert]::FromBase64String($payload.entropy)
  $plain = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($plain))
} catch { exit 1 }
finally { if ($plain) { [Array]::Clear($plain, 0, $plain.Length) } }
`;

const PROTECT = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $plain = [Convert]::FromBase64String($payload.data)
  $entropy = [Convert]::FromBase64String($payload.entropy)
  $cipher = [Security.Cryptography.ProtectedData]::Protect($plain, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($cipher))
} catch { exit 1 }
finally { if ($plain) { [Array]::Clear($plain, 0, $plain.Length) } }
`;

function windowsCrypt(data, entropy, script, message, options = {}) {
  return new Promise((resolve, reject) => {
    const env = options.env || process.env;
    if ((options.platform || process.platform) !== 'win32' || !env.SystemRoot || !path.isAbsolute(env.SystemRoot) ||
        !Buffer.isBuffer(data) || !data.length || data.length > MAX_BLOB || !Buffer.isBuffer(entropy) || entropy.length !== 32) {
      reject(new Error(message)); return;
    }
    const executable = path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    try {
      const child = require('child_process').execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
        {windowsHide:true, timeout:CRYPT_TIMEOUT_MS, maxBuffer:MAX_BLOB * 2, encoding:'utf8'}, (error, stdout) => {
          if (error || !/^[A-Za-z0-9+/]+={0,2}$/.test(stdout) || stdout.length > MAX_BLOB * 2) {
            reject(new Error(message)); return;
          }
          const result = Buffer.from(stdout, 'base64');
          if (!result.length || result.length > MAX_BLOB) { result.fill(0); reject(new Error(message)); return; }
          resolve(result);
        });
      child.stdin.on('error', () => { /* Completion reports failure without echoing input. */ });
      child.stdin.end(JSON.stringify({data:data.toString('base64'), entropy:entropy.toString('base64')}));
    } catch (_) { reject(new Error(message)); }
  });
}

function unprotectWindows(data, entropy, options = {}) {
  return windowsCrypt(data, entropy, UNPROTECT, LOGIN_ERROR, options);
}

function protectWindows(data, entropy, options = {}) {
  return windowsCrypt(data, entropy, PROTECT, SAVE_ERROR, options);
}

function ownCredential(baseUrl, options) {
  const env = options.env || process.env;
  const server = url(baseUrl);
  if (!server || (options.platform || process.platform) !== 'win32' || !env.LOCALAPPDATA || !path.isAbsolute(env.LOCALAPPDATA)) {
    throw new Error(OWN_LOGIN_ERROR);
  }
  const directory = path.join(env.LOCALAPPDATA, 'Ae-lm', 'credentials');
  return {server, directory,
    file:path.join(directory, crypto.createHash('sha256').update(server, 'utf8').digest('hex') + '.dpapi'),
    entropy:crypto.createHash('sha256').update('Ae-lm credential v1\0', 'utf8').update(server, 'utf8').digest()};
}

function validToken(value) {
  return typeof value === 'string' && /^[\x21-\x7e]{1,16384}$/.test(value);
}

function assertUnlinked(file) {
  // Credential storage must not be redirected into a project or shared folder
  // through symlink/junction components. Missing descendants are allowed.
  for (let current = file; current; ) {
    let stat;
    try { stat = fs.lstatSync(current); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (stat && stat.isSymbolicLink()) throw new Error(OWN_LOGIN_ERROR);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

async function loadToken(baseUrl, options = {}) {
  if ((options.platform || process.platform) !== 'win32') return '';
  let plaintext;
  try {
    const target = ownCredential(baseUrl, options);
    assertUnlinked(target.file);
    let blob;
    try { blob = readBounded(target.file, MAX_BLOB); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
    if (blob.length <= OWN_MAGIC.length || !blob.subarray(0, OWN_MAGIC.length).equals(OWN_MAGIC)) throw new Error(OWN_LOGIN_ERROR);
    plaintext = await (options.decrypt || unprotectWindows)(blob.subarray(OWN_MAGIC.length), target.entropy, options);
    if (!Buffer.isBuffer(plaintext) || !plaintext.length || plaintext.length > MAX_BLOB) throw new Error(OWN_LOGIN_ERROR);
    const envelope = JSON.parse(plaintext.toString('utf8'));
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
        Object.keys(envelope).sort().join(',') !== 'key,server,version' || envelope.version !== 1 ||
        envelope.server !== target.server || !validToken(envelope.key)) throw new Error(OWN_LOGIN_ERROR);
    return envelope.key;
  } catch (_) { throw new Error(OWN_LOGIN_ERROR); }
  finally { if (Buffer.isBuffer(plaintext)) plaintext.fill(0); }
}

async function saveToken(baseUrl, token, options = {}) {
  let plaintext, temporary, descriptor;
  try {
    if (options.signal && options.signal.aborted) return false;
    const target = ownCredential(baseUrl, options);
    if (!validToken(token)) throw new Error(SAVE_ERROR);
    const revision = (credentialRevisions.get(target.file) || 0) + 1;
    credentialRevisions.set(target.file, revision);
    plaintext = Buffer.from(JSON.stringify({version:1, server:target.server, key:token}), 'utf8');
    const ciphertext = await (options.encrypt || protectWindows)(plaintext, target.entropy, options);
    if (!Buffer.isBuffer(ciphertext) || !ciphertext.length || ciphertext.length + OWN_MAGIC.length > MAX_BLOB) throw new Error(SAVE_ERROR);
    // Forget or a newer save wins over an earlier asynchronous DPAPI operation.
    if ((options.signal && options.signal.aborted) || credentialRevisions.get(target.file) !== revision) return false;
    assertUnlinked(target.file);
    fs.mkdirSync(target.directory, {recursive:true, mode:0o700});
    assertUnlinked(target.file);
    temporary = path.join(target.directory, 'login-' + crypto.randomBytes(16).toString('hex') + '.tmp');
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, Buffer.concat([OWN_MAGIC, ciphertext]));
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor); descriptor = undefined;
    fs.renameSync(temporary, target.file); temporary = undefined;
    return true;
  } catch (_) { throw new Error(SAVE_ERROR); }
  finally {
    if (Buffer.isBuffer(plaintext)) plaintext.fill(0);
    if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch (_) { /* Ciphertext only. */ } }
    if (temporary) { try { fs.unlinkSync(temporary); } catch (_) { /* A failed cleanup leaves only encrypted data. */ } }
  }
}

function forgetToken(baseUrl, options = {}) {
  try {
    const target = ownCredential(baseUrl, options);
    credentialRevisions.set(target.file, (credentialRevisions.get(target.file) || 0) + 1);
    assertUnlinked(target.file);
    try { fs.unlinkSync(target.file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  } catch (_) { throw new Error(FORGET_ERROR); }
}

function saveSettings(preferences, options = {}) {
  let temporary, descriptor;
  try {
    if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) throw new Error('Invalid settings.');
    const baseUrl = preferences.baseUrl ? url(preferences.baseUrl) : '';
    if ((preferences.baseUrl && !baseUrl) || (preferences.model !== undefined && model(preferences.model) !== preferences.model) ||
        (preferences.maxCaptures !== undefined && (!Number.isInteger(preferences.maxCaptures) || preferences.maxCaptures < 1 || preferences.maxCaptures > 50)) ||
        (preferences.rememberLogin !== undefined && typeof preferences.rememberLogin !== 'boolean')) throw new Error('Invalid settings.');
    const allowed = {baseUrl, model:model(preferences.model), maxCaptures:preferences.maxCaptures === undefined ? 12 : preferences.maxCaptures,
      rememberLogin:preferences.rememberLogin !== false};
    const home = options.home || os.homedir();
    if (!path.isAbsolute(home)) throw new Error('Invalid settings directory.');
    const file = path.join(home, '.aelm-settings.json');
    assertUnlinked(file);
    fs.mkdirSync(home, {recursive:true});
    temporary = path.join(home, '.aelm-settings-' + crypto.randomBytes(16).toString('hex') + '.tmp');
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, JSON.stringify(allowed) + '\n', 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor); descriptor = undefined;
    fs.renameSync(temporary, file); temporary = undefined;
    return allowed;
  } catch (_) { throw new Error('Connection preferences could not be saved on this workstation.'); }
  finally {
    if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch (_) { /* Cleanup only. */ } }
    if (temporary) { try { fs.unlinkSync(temporary); } catch (_) { /* No credentials enter preferences. */ } }
  }
}

async function loadHouToken(houlm, selectedUrl, options = {}) {
  const env = options.env || process.env;
  if (!houlm || !houlm.baseUrl || url(selectedUrl) !== houlm.baseUrl) return '';
  if ((options.platform || process.platform) !== 'win32') return '';
  let plaintext;
  try {
    const server = houServer(houlm.credentialServer);
    if (!server || url(server) !== houlm.baseUrl || !env.LOCALAPPDATA || !path.isAbsolute(env.LOCALAPPDATA)) throw new Error(LOGIN_ERROR);
    const filename = crypto.createHash('sha256').update(server, 'utf8').digest('hex') + '.dpapi';
    const file = path.join(env.LOCALAPPDATA, 'Hou-lm', 'credentials', filename);
    let blob;
    try { blob = readBounded(file, MAX_BLOB); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
    const magic = Buffer.from('HOULM-DPAPI\x01\x00', 'binary');
    if (blob.length <= magic.length || !blob.subarray(0, magic.length).equals(magic)) throw new Error(LOGIN_ERROR);
    const entropy = crypto.createHash('sha256').update('Hou-lm credential v1\0', 'utf8').update(server, 'utf8').digest();
    const decrypt = options.decrypt || unprotectWindows;
    plaintext = await decrypt(blob.subarray(magic.length), entropy, options);
    if (!Buffer.isBuffer(plaintext) || plaintext.length > MAX_BLOB) throw new Error(LOGIN_ERROR);
    const envelope = JSON.parse(plaintext.toString('utf8'));
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
        Object.keys(envelope).sort().join(',') !== 'key,server,version' || envelope.version !== 1 ||
        envelope.server !== server || typeof envelope.key !== 'string' ||
        !/^[\x21-\x7e]{1,8192}$/.test(envelope.key)) throw new Error(LOGIN_ERROR);
    return envelope.key;
  } catch (_) { throw new Error(LOGIN_ERROR); }
  finally { if (Buffer.isBuffer(plaintext)) plaintext.fill(0); }
}

module.exports = {readSettings, loadHouToken, loadToken, saveToken, forgetToken, saveSettings, unprotectWindows, protectWindows};

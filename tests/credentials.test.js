'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {readSettings, saveSettings, loadToken, saveToken, forgetToken, protectWindows} = require('../extension/lib/settings');

const SERVER = 'https://studio.example/webui';
const TOKEN = 'synthetic-only-token-not-a-real-login';
const MAGIC = Buffer.from('AELM-DPAPI\x01\x00', 'binary');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aelm-credential-test-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const home = path.join(root, 'home'), local = path.join(root, 'local');
  fs.mkdirSync(home); fs.mkdirSync(local);
  const env = {LOCALAPPDATA:local, SystemRoot:process.env.SystemRoot};
  // Deterministic test key never leaves this synthetic fixture. Native DPAPI is
  // exercised separately below; these adapters test persistence and binding.
  const key = crypto.randomBytes(32);
  const encrypt = async (plain, entropy) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(entropy);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  };
  const decrypt = async (blob, entropy) => {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, blob.subarray(0,12));
    decipher.setAAD(entropy); decipher.setAuthTag(blob.subarray(12,28));
    return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
  };
  const options = {home, env, platform:'win32', encrypt, decrypt};
  const file = (server = SERVER) => path.join(local, 'Ae-lm', 'credentials', crypto.createHash('sha256').update(server).digest('hex') + '.dpapi');
  return {root, home, local, env, options, file};
}

function safeError(error) {
  assert.ok(error instanceof Error);
  assert.ok(error.message.length < 200);
  assert.ok(!error.message.includes(TOKEN));
  assert.ok(!error.message.includes('PRIVATE-UPSTREAM'));
  return true;
}

test('own login round trip persists only encrypted data and replaces one endpoint', async t => {
  const f = fixture(t);
  assert.equal(await loadToken(SERVER, f.options), '');
  assert.equal(fs.existsSync(path.dirname(f.file())), false);
  assert.equal(await saveToken('https://STUDIO.example:443/webui/', TOKEN, f.options), true);
  const bytes = fs.readFileSync(f.file());
  assert.equal(bytes.subarray(0,MAGIC.length).equals(MAGIC), true);
  for (const plain of [TOKEN, SERVER, Buffer.from(TOKEN).toString('base64')]) assert.equal(bytes.includes(Buffer.from(plain)), false);
  assert.equal(await loadToken(SERVER, f.options), TOKEN);
  assert.equal(await saveToken(SERVER, 'synthetic-replacement-token', f.options), true);
  assert.equal(await loadToken(SERVER, f.options), 'synthetic-replacement-token');
  assert.deepEqual(fs.readdirSync(path.dirname(f.file())), [path.basename(f.file())]);
  assert.equal(fs.existsSync(path.join(f.home,'.aelm-settings.json')), false);
});

test('URL scheme, host, port and path isolate own saved logins', async t => {
  const f=fixture(t); await saveToken(SERVER,TOKEN,f.options);
  for (const other of ['http://studio.example/webui','https://other.example/webui','https://studio.example:444/webui','https://studio.example/other']) {
    assert.equal(await loadToken(other,f.options),'');
    assert.equal(forgetToken(other,f.options),false);
  }
  assert.equal(await loadToken(SERVER,f.options),TOKEN);
  const other='https://other.example/webui';
  fs.copyFileSync(f.file(),f.file(other));
  await assert.rejects(loadToken(other,f.options),safeError);
  // Validate the envelope even if an injected decryptor returns a foreign key.
  await assert.rejects(loadToken(other,{...f.options,decrypt:async()=>Buffer.from(JSON.stringify({version:1,server:SERVER,key:TOKEN}))}),safeError);
});

test('forget removes only own endpoint and is idempotent', async t => {
  const f=fixture(t), other='https://other.example';
  const hou=path.join(f.local,'Hou-lm','credentials','untouched.dpapi');
  fs.mkdirSync(path.dirname(hou),{recursive:true});fs.writeFileSync(hou,'synthetic-hou-blob');
  await saveToken(SERVER,TOKEN,f.options);await saveToken(other,'other-synthetic-key',f.options);
  assert.equal(forgetToken(SERVER,f.options),true);
  assert.equal(forgetToken(SERVER,f.options),false);
  assert.equal(await loadToken(SERVER,f.options),'');
  assert.equal(await loadToken(other,f.options),'other-synthetic-key');
  assert.equal(fs.readFileSync(hou,'utf8'),'synthetic-hou-blob');
});

test('forget and newer saves cancel stale encryption completions', async t => {
  const f=fixture(t);
  let finish;
  const pending=saveToken(SERVER,TOKEN,{...f.options,encrypt:()=>new Promise(resolve=>{finish=resolve;})});
  assert.equal(forgetToken(SERVER,f.options),false);
  finish(Buffer.from('synthetic-stale-cipher'));
  assert.equal(await pending,false);
  assert.equal(await loadToken(SERVER,f.options),'');
  const older=saveToken(SERVER,TOKEN,{...f.options,encrypt:()=>new Promise(resolve=>{finish=resolve;})});
  await saveToken(SERVER,'newer-synthetic-token',f.options);
  finish(Buffer.from('synthetic-stale-cipher'));
  assert.equal(await older,false);
  assert.equal(await loadToken(SERVER,f.options),'newer-synthetic-token');
});

test('aborted connection cannot save a credential after validation is cancelled', async t => {
  const f=fixture(t), abort=new AbortController();let finish;
  const pending=saveToken(SERVER,TOKEN,{...f.options,signal:abort.signal,encrypt:()=>new Promise(resolve=>{finish=resolve;})});
  abort.abort();finish(Buffer.from('synthetic-cipher'));
  assert.equal(await pending,false);
  let calls=0;
  assert.equal(await saveToken(SERVER,TOKEN,{...f.options,signal:abort.signal,encrypt:()=>{calls++;}}),false);
  assert.equal(calls,0);assert.equal(fs.existsSync(f.file()),false);
});

test('failed encryption preserves existing key and clears plaintext buffers', async t => {
  const f=fixture(t);await saveToken(SERVER,TOKEN,f.options);
  const before=fs.readFileSync(f.file());let plaintext;
  await assert.rejects(saveToken(SERVER,'synthetic-new-token',{...f.options,encrypt:async value=>{plaintext=value;throw new Error('PRIVATE-UPSTREAM '+TOKEN);}}),safeError);
  assert.equal(plaintext.every(value=>value===0),true);
  assert.deepEqual(fs.readFileSync(f.file()),before);
  let decrypted;
  assert.equal(await loadToken(SERVER,{...f.options,decrypt:async(...args)=>{decrypted=await f.options.decrypt(...args);return decrypted;}}),TOKEN);
  assert.equal(decrypted.every(value=>value===0),true);
  assert.deepEqual(fs.readdirSync(path.dirname(f.file())),[path.basename(f.file())]);
});

test('invalid inputs never write a login or expose upstream data', async t => {
  const f=fixture(t);
  for (const invalid of ['',null,1,'space here','line\nbreak','\u007f','é','x'.repeat(16385)]) await assert.rejects(saveToken(SERVER,invalid,f.options),safeError);
  for (const invalid of ['', 'file:///private', 'https://token@studio.example', 'https://studio.example?token=private']) {
    await assert.rejects(saveToken(invalid,TOKEN,f.options),safeError);
    await assert.rejects(loadToken(invalid,f.options),safeError);
    assert.throws(()=>forgetToken(invalid,f.options),safeError);
  }
  assert.equal(fs.existsSync(path.join(f.local,'Ae-lm')),false);
  await assert.rejects(saveToken(SERVER,TOKEN,{...f.options,env:{LOCALAPPDATA:'relative'}}),safeError);
  await assert.rejects(saveToken(SERVER,TOKEN,{...f.options,platform:'darwin'}),safeError);
  assert.equal(await loadToken(SERVER,{...f.options,platform:'darwin'}),'');
});

test('invalid or malformed saved blobs and envelopes are rejected', async t => {
  const f=fixture(t);fs.mkdirSync(path.dirname(f.file()),{recursive:true});
  for(const blob of [Buffer.alloc(0),MAGIC,Buffer.from('plaintext-not-a-login'),Buffer.alloc(128*1024+1)]) {
    fs.writeFileSync(f.file(),blob);let calls=0;
    await assert.rejects(loadToken(SERVER,{...f.options,decrypt:async()=>{calls++;throw Error('must not decrypt');}}),safeError);
    assert.equal(calls,0);
  }
  fs.writeFileSync(f.file(),Buffer.concat([MAGIC,Buffer.from('synthetic-cipher')]));
  for(const value of [null,[],{version:2,server:SERVER,key:TOKEN},{version:1,server:SERVER+'/',key:TOKEN},{version:1,server:SERVER,key:TOKEN,autoRun:true},{version:1,server:SERVER,key:'space here'}]) {
    await assert.rejects(loadToken(SERVER,{...f.options,decrypt:async()=>Buffer.from(JSON.stringify(value))}),safeError);
  }
  await assert.rejects(loadToken(SERVER,{...f.options,decrypt:async()=>{throw Error('PRIVATE-UPSTREAM '+TOKEN);}}),safeError);
});

test('linked credential directory is rejected without following or deleting its contents', async t => {
  const f=fixture(t), outside=path.join(f.root,'outside');fs.mkdirSync(outside);
  try {fs.symlinkSync(outside,path.join(f.local,'Ae-lm'),process.platform==='win32'?'junction':'dir');}
  catch(error) {if(['EPERM','EACCES'].includes(error.code)){t.skip('Creating a test link is unavailable.');return;}throw error;}
  await assert.rejects(saveToken(SERVER,TOKEN,f.options),safeError);
  await assert.rejects(loadToken(SERVER,f.options),safeError);
  assert.throws(()=>forgetToken(SERVER,f.options),safeError);
  assert.deepEqual(fs.readdirSync(outside),[]);
});

test('failed atomic write cleans temporary ciphertext without replacing prior login', async t => {
  const f=fixture(t);await saveToken(SERVER,TOKEN,f.options);
  const original=fs.renameSync;
  // Synchronous rename has no yield: scope this failure to our destination only.
  fs.renameSync=(source,destination)=>{if(destination===f.file())throw Error('PRIVATE-UPSTREAM '+TOKEN);return original(source,destination);};
  try {await assert.rejects(saveToken(SERVER,'synthetic-new-token',f.options),safeError);}
  finally {fs.renameSync=original;}
  assert.equal(await loadToken(SERVER,f.options),TOKEN);
  assert.deepEqual(fs.readdirSync(path.dirname(f.file())),[path.basename(f.file())]);
});

test('preferences store only the allowlist and retain explicit remember-login opt-out', t => {
  const f=fixture(t);
  assert.equal(readSettings(f.options).rememberLogin,true);
  const allowed=saveSettings({baseUrl:SERVER+'/',model:'studio-test',maxCaptures:24,rememberLogin:false,token:TOKEN,autoRun:true,viewportAccess:true},f.options);
  assert.deepEqual(allowed,{baseUrl:SERVER,model:'studio-test',maxCaptures:24,rememberLogin:false});
  const saved=fs.readFileSync(path.join(f.home,'.aelm-settings.json'),'utf8');
  assert.deepEqual(JSON.parse(saved),allowed);assert.equal(saved.includes(TOKEN),false);
  assert.equal(readSettings(f.options).rememberLogin,false);
  for (const bad of [{baseUrl:'https://key@studio.example'},{maxCaptures:0},{rememberLogin:'false'},{model:{}},null]) assert.throws(()=>saveSettings(bad,f.options),safeError);
  assert.equal(fs.readFileSync(path.join(f.home,'.aelm-settings.json'),'utf8'),saved);
  assert.deepEqual(fs.readdirSync(f.home),['.aelm-settings.json']);
});

test('native Windows DPAPI protects a synthetic key through save, load and forget', {skip:process.platform!=='win32' || !process.env.SystemRoot}, async t => {
  const f=fixture(t), options={home:f.home,env:f.env,platform:'win32'};
  assert.equal(await saveToken(SERVER,TOKEN,options),true);
  assert.equal(fs.readFileSync(f.file()).includes(Buffer.from(TOKEN)),false);
  assert.equal(await loadToken(SERVER,options),TOKEN);
  assert.equal(forgetToken(SERVER,options),true);
  assert.equal(await loadToken(SERVER,options),'');
});


test('DPAPI launcher keeps key material off arguments and uses a hidden bounded process', async t => {
  const childProcess=require('child_process'), original=childProcess.execFile;
  let captured;
  childProcess.execFile=(executable,args,options,callback)=>{
    captured={executable,args,options};
    return {stdin:{on:()=>{},end:input=>{
      captured.input=JSON.parse(input);
      queueMicrotask(()=>callback(null,Buffer.from('synthetic-ciphertext').toString('base64')));
    }}};
  };
  const plain=Buffer.from(TOKEN),entropy=crypto.createHash('sha256').update('synthetic-test-entropy').digest();
  try {
    await protectWindows(plain,entropy,{platform:'win32',env:{SystemRoot:path.resolve('synthetic-windows-root')}});
  } finally {childProcess.execFile=original;}
  assert.equal(captured.options.windowsHide,true);
  assert.equal(captured.options.timeout,15000);
  assert.equal(captured.options.maxBuffer,256*1024);
  assert.equal(captured.args.includes('-NonInteractive'),true);
  assert.equal(JSON.stringify(captured.args).includes(TOKEN),false);
  assert.equal(JSON.stringify(captured.args).includes(plain.toString('base64')),false);
  assert.equal(Buffer.from(captured.input.data,'base64').toString('utf8'),TOKEN);
  assert.match(captured.args[captured.args.length-1],/DataProtectionScope]::CurrentUser/);
});

test('failed preference replacement preserves the previous opt-out and removes its temporary file', t => {
  const f=fixture(t),file=path.join(f.home,'.aelm-settings.json');
  saveSettings({baseUrl:SERVER,rememberLogin:false},f.options);
  const before=fs.readFileSync(file),original=fs.renameSync;
  fs.renameSync=(source,destination)=>{if(destination===file)throw Error('PRIVATE-UPSTREAM '+TOKEN);return original(source,destination);};
  try {assert.throws(()=>saveSettings({baseUrl:SERVER,rememberLogin:true},f.options),safeError);}
  finally {fs.renameSync=original;}
  assert.deepEqual(fs.readFileSync(file),before);
  assert.deepEqual(fs.readdirSync(f.home),['.aelm-settings.json']);
});

const net = require('node:net');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { normalizeEvent, readFrame, screenShareActionId, screenShareKeyAction, screenShareImages } = require('./compatibility.cjs');
const args = process.argv.slice(2);
const portIndex = args.indexOf('-port') + 1;
const uuidIndex = args.indexOf('-pluginUUID') + 1;
const pluginUUID = uuidIndex ? args[uuidIndex] : undefined;
if (!portIndex) throw new Error('Missing -port');
const log = (text) => {
  const file = path.join(__dirname, 'bridge.log');
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.previous');
    fs.appendFileSync(file, new Date().toISOString() + ' ' + text + '\n');
  } catch { /* Logging must not interrupt button delivery. */ }
};
function frame(text) {
  const data = Buffer.from(text);
  const header = Buffer.alloc(data.length < 126 ? 2 : data.length <= 65535 ? 4 : 10);
  header[0] = 0x81;
  if (data.length < 126) header[1] = data.length;
  else if (data.length <= 65535) { header[1] = 126; header.writeUInt16BE(data.length, 2); }
  else { header[1] = 127; header.writeBigUInt64BE(BigInt(data.length), 2); }
  return Buffer.concat([header, data]);
}
let child, upstream, queue = [];
let childShutdown;
let pickerPending = false;
function openScreenSharePicker(context) {
  if (pickerPending) return;
  pickerPending = true;
  execFile(path.join(__dirname, 'AjazzDiscord.exe'), ['--open-share-picker'], {
    windowsHide: true, timeout: 4500
  }, error => {
    pickerPending = false;
    log(error ? 'screen share picker unavailable' : 'screen share picker requested');
    if (error && upstream?.readyState === WebSocket.OPEN) {
      upstream.send(JSON.stringify({ event: 'showAlert', context }));
    }
  });
}

const server = net.createServer(socket => {
  if (upstream) return socket.destroy();
  let pending = Buffer.alloc(0), handshake = false, fragment = '', localClosed = false;
  const actionsByContext = new Map();
  const screenShareButtons = new Map();
  socket.on('error', e => log('local socket ' + e.code));
  socket.on('close', hadError => {
    localClosed = true;
    log('local socket closed error=' + hadError);
    upstream?.close();
    server.close();
    // Give a child that closed its socket time to report its own exit code.
    childShutdown = setTimeout(() => child?.kill(), 500);
  });
  socket.on('data', data => {
    pending = Buffer.concat([pending, data]);
    if (!handshake) {
      const end = pending.indexOf('\r\n\r\n');
      if (end < 0) return;
      const key = /Sec-WebSocket-Key: (.*)/i.exec(pending.subarray(0, end).toString());
      if (!key) return socket.destroy();
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(key[1].trim() + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
      pending = pending.subarray(end + 4); handshake = true;
      upstream = new WebSocket('ws://127.0.0.1:' + args[portIndex]);
      upstream.onopen = () => { queue.forEach(x => upstream.send(x)); queue = []; };
      upstream.onerror = () => log('upstream error');
      upstream.onclose = event => {
        log('upstream closed code=' + event.code);
        if (!localClosed) {
          socket.end(); child?.kill(); server.close();
        }
      };
      upstream.onmessage = event => {
        const message = JSON.parse(event.data);
        normalizeEvent(message, pluginUUID);
        if (message.event === 'willAppear') {
          actionsByContext.set(message.context, message.action);
          if (message.action === screenShareActionId) {
            screenShareButtons.set(message.context, { state: message.payload?.state === 1 ? 1 : 0 });
          }
        }
        if (message.event === 'willDisappear') {
          actionsByContext.delete(message.context);
          screenShareButtons.delete(message.context);
        }
        if (message.event === 'didReceiveGlobalSettings') log('global settings received context=' + !!message.context + ' settingsPresent=' + !!message.payload?.settings + ' fields=' + Object.keys(message.payload?.settings || {}).filter(k => /auth|token|expir/i.test(k)).join(','));
        log('host ' + message.event + ' action=' + (message.action || '') + ' controller=' + (message.payload?.controller || '') + ' state=' + message.payload?.state + ' context=' + message.context + ' device=' + message.device);
        const shareAction = screenShareKeyAction(message, screenShareButtons.get(message.context));
        if (shareAction === 'forward') socket.write(frame(JSON.stringify(message)));
        else if (shareAction === 'openPicker') openScreenSharePicker(message.context);
      };
    }
    while (pending.length) {
      let incoming;
      try {
        incoming = readFrame(pending);
      } catch (error) {
        log(error.message);
        return socket.destroy();
      }
      if (!incoming) return;
      const { opcode, final, payload, bytesRead } = incoming;
      pending = pending.subarray(bytesRead);
      if (opcode === 8) {
        log('local close frame code=' + (payload.length >= 2 ? payload.readUInt16BE(0) : 'none'));
        socket.end(); upstream?.close(); return;
      }
      if (opcode === 9) { const pong = frame(payload); pong[0] = 0x8a; socket.write(pong); continue; }
      if (opcode !== 1 && opcode !== 0) continue;
      fragment += payload.toString(); if (!final) continue;
      const message = JSON.parse(fragment);
      if (message.event === 'logMessage') {
        const value = JSON.stringify(message.payload || {});
        const tags = value.match(/\b(?:ERROR|INVALID_SCOPE|AUTHENTICATE|AUTHORIZE|GET_VOICE_SETTINGS|SET_VOICE_SETTINGS|ECONNREFUSED|ECONNRESET|[45]\d\d\d?|error|failed|connect|disconnect|scope|invalid|timeout|closed|ready|succeeded|success)\b/gi) || [];
        const reasons = [
          [/invalid_grant/i, 'invalid_grant'], [/invalid_token/i, 'invalid_token'],
          [/access_denied/i, 'access_denied'], [/unauthorized_client/i, 'unauthorized_client'],
          [/token.{0,12}expired/i, 'token_expired'], [/token.{0,12}revoked/i, 'token_revoked'],
          [/invalid.{0,12}scope/i, 'invalid_scope'],
        ].filter(([pattern]) => pattern.test(value)).map(([, reason]) => reason);
        const rpc = value.match(/(?:Discord RPC request failed: error_code=\d+|(?:Request: command=|Response: command=)(?:GET_GUILDS?|GET_CHANNELS?|GET_SELECTED_VOICE_CHANNEL|SUBSCRIBE)\b|Failed to process Discord authorization response|Discord RPC authentication succeeded)/g) || [];
        log('diagnostic ' + tags.join(' ').slice(0, 600) + ' reasons=' + reasons.join(',') + ' rpc=' + rpc.join(','));
      }
      const missingScopes = message.payload?.underauthorized;
      if (message.event === 'sendToPropertyInspector' && /\.channel\.(?:text|voice)$/.test(actionsByContext.get(message.context) || '')) {
        const { servers, channels } = message.payload || {};
        log('channel settings action=' + actionsByContext.get(message.context) +
          ' servers=' + (servers ? Object.keys(servers).length : 'missing') +
          ' channels=' + (channels ? Object.keys(channels).length : 'missing'));
      }
      log('plugin ' + message.event + ' state=' + message.payload?.state + ' context=' + message.context + ' disabled=' + !!message.payload?.disabled + ' unauthorized=' + !!message.payload?.unauthorized + ' underauthorized=' + !!missingScopes + (Array.isArray(missingScopes) ? ' missingScopeCount=' + missingScopes.length : ''));
      const streamImages = screenShareImages(message, screenShareButtons.get(message.context));
      if (streamImages) log('screen share icon ' + streamImages[streamImages.length - 1].payload.image);
      for (const outgoing of streamImages ? streamImages.map(image => JSON.stringify(image)) : [fragment]) {
        if (upstream?.readyState === 1) upstream.send(outgoing); else queue.push(outgoing);
      }
      fragment = '';
    }
  });
});
server.listen(0, '127.0.0.1', () => {
  const childArgs = args.slice(); childArgs[portIndex] = String(server.address().port);
  const infoIndex = childArgs.indexOf('-info') + 1;
  if (infoIndex) {
    const info = JSON.parse(childArgs[infoIndex]);
    if (info.application) info.application.language = 'ru';
    childArgs[infoIndex] = JSON.stringify(info);
  }
  child = spawn(path.join(__dirname, 'ESDDiscord.exe'), childArgs, { cwd: __dirname, windowsHide: true });
  child.on('error', e => { log('launch ' + e.code); process.exit(1); });
  child.on('exit', (code, signal) => {
    clearTimeout(childShutdown);
    log('exit ' + code + ' signal=' + (signal || 'none'));
    process.exit(code || 0);
  });
});

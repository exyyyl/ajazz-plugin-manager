function normalizeEvent(message, pluginUUID) {
  if (message.event === 'didReceiveGlobalSettings' && pluginUUID && !message.context) message.context = pluginUUID;
  if (!message.action?.startsWith('com.elgato.discord.') || !message.payload) return message;
  if (['willAppear', 'willDisappear', 'keyDown', 'keyUp', 'didReceiveSettings'].includes(message.event) && !message.payload.controller) {
    message.payload.controller = 'Keypad';
  }
  if (['keyDown', 'keyUp'].includes(message.event) && message.payload.isInMultiAction === false) {
    delete message.payload.userDesiredState;
  }
  return message;
}
const screenShareActionId = 'com.elgato.discord.streamtoggle';

function screenShareKeyAction(message, button) {
  if (message.action !== screenShareActionId ||
      message.payload?.settings?.screenShareMode !== 'picker') return 'forward';
  const state = button?.state ?? message.payload.state;
  if (state === 1) return 'forward';
  if (message.event === 'keyDown') return 'ignore';
  if (message.event === 'keyUp') return 'openPicker';
  return 'forward';
}

function screenShareImages(message, button) {
  if (!button) return null;
  if (message.event === 'setState') {
    const { state } = message.payload || {};
    if (state !== 0 && state !== 1) return null;
    button.state = state;
  } else if (message.event === 'setImage') {
    const image = message.payload?.image;
    const stock = /^images[\\/]actions[\\/]stream_(0_off|0|1)(\.svg)?$/i.exec(image);
    // An omitted or empty image restores the stock artwork when Discord is ready.
    button.image = stock || image == null || image === '' ? (message.payload || {}) : null;
    if (!button.image) return null;
    button.available = stock?.[1].toLowerCase() !== '0_off';
    button.extension = stock?.[2] || '';
  } else return null;

  if (button.image === null || (!button.image && button.state !== 1)) return null;
  // AJAZZ applies setImage to both positions of this key. Repaint after each state change.
  const image = button.state === 1 ? 'stream_1' : button.available ? 'stream_0' : 'stream_0_off';
  const update = {
    event: 'setImage', context: message.context,
    payload: { target: 0, ...button.image, state: button.state, image: 'images/actions/' + image + (button.extension || '') }
  };
  return message.event === 'setState' ? [message, update] : [update];
}

function readFrame(buffer) {
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 15;
  const final = Boolean(buffer[0] & 128);
  const masked = Boolean(buffer[1] & 128);
  const lengthMarker = buffer[1] & 127;
  let length = lengthMarker;
  let offset = 2;
  if (lengthMarker === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (lengthMarker === 127) {
    if (buffer.length < 10) return null;
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  if (length > 32 * 1024 * 1024) throw new RangeError('local frame exceeds size limit');
  const maskOffset = offset;
  if (masked) offset += 4;
  const bytesRead = offset + length;
  if (buffer.length < bytesRead) return null;
  const payload = Buffer.from(buffer.subarray(offset, bytesRead));
  if (masked) {
    for (let i = 0; i < length; i++) payload[i] ^= buffer[maskOffset + i % 4];
  }
  return { opcode, final, payload, bytesRead };
}

module.exports = { normalizeEvent, screenShareActionId, screenShareKeyAction, screenShareImages, readFrame };

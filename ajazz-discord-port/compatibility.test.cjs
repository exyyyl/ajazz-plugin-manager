const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeEvent, screenShareActionId, screenShareImages, screenShareKeyAction } = require('./compatibility.cjs');
test('normal keypad presses toggle instead of forcing the state supplied by AJAZZ', () => {
  for (const event of ['keyDown', 'keyUp']) {
    const message = { event, action: 'com.elgato.discord.mute', payload: { controller: '', isInMultiAction: false, state: 0, userDesiredState: 1, settings: { example: true } } };
    normalizeEvent(message);
    assert.equal(message.payload.controller, 'Keypad');
    assert.equal('userDesiredState' in message.payload, false);
    assert.equal(message.payload.state, 0);
    assert.deepEqual(message.payload.settings, { example: true });
  }
});
test('explicit multi action state and property inspector data are preserved', () => {
  for (const message of [
    { event: 'keyDown', action: 'com.elgato.discord.mute', payload: { isInMultiAction: true, userDesiredState: 1 } },
    { event: 'sendToPlugin', action: 'com.elgato.discord.mute', payload: { grantAccess: true } },
    { event: 'keyDown', action: 'other.plugin', payload: { isInMultiAction: false, userDesiredState: 1 } },
  ]) {
    const original = structuredClone(message);
    normalizeEvent(message);
    if (message.payload.isInMultiAction === true) delete message.payload.controller;
    assert.deepEqual(message, original);
  }
});

test('global settings from AJAZZ get the registered plugin context without changing stored values',()=>{
 const settings={example:true};const message={event:'didReceiveGlobalSettings',payload:{settings}};
 normalizeEvent(message,'plugin-instance');assert.equal(message.context,'plugin-instance');assert.equal(message.payload.settings,settings);
 const present={event:'didReceiveGlobalSettings',context:'original',payload:{settings}};normalizeEvent(present,'other');assert.equal(present.context,'original');
});

test('screen share picker opens once when idle and forwards the press to stop an active share', () => {
  const button = { state: 0 };
  const press = {
    event: 'keyDown', action: screenShareActionId,
    payload: { state: 0, isInMultiAction: false, userDesiredState: 1, settings: { screenShareMode: 'picker' } },
  };
  assert.equal(screenShareKeyAction(press, button), 'ignore');
  press.event = 'keyUp';
  assert.equal(screenShareKeyAction(press, button), 'openPicker');

  screenShareImages({ event: 'setState', payload: { state: 1 } }, button);
  for (const event of ['keyDown', 'keyUp']) {
    press.event = event;
    normalizeEvent(press);
    assert.equal(screenShareKeyAction(press, button), 'forward');
    assert.equal('userDesiredState' in press.payload, false);
  }

  screenShareImages({ event: 'setState', payload: { state: 0 } }, button);
  assert.equal(screenShareKeyAction(press, button), 'openPicker');
  press.payload.settings.screenShareMode = 'foreground';
  assert.equal(screenShareKeyAction(press, button), 'forward');
});

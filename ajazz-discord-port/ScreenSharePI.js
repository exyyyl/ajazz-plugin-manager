function ScreenSharePI(context, language) {
    NeedsVoicePI.call(this, context, language);
    this.actionId = 'com.elgato.discord.streamtoggle';

    const row = document.createElement('div');
    row.className = 'sdpi-item';
    row.innerHTML = `
        <label class="sdpi-item-label" for="screen-share-mode">Режим</label>
        <select class="sdpi-item-value select" id="screen-share-mode">
            <option value="foreground">Активное приложение</option>
            <option value="picker">Выбрать источник в Discord</option>
        </select>`;
    const select = row.querySelector('select');
    document.getElementById('placeholder').prepend(row);

    const syncMode = () => {
        select.value = settings?.screenShareMode === 'picker' ? 'picker' : 'foreground';
    };
    syncMode();
    select.addEventListener('change', () => {
        settings = { ...settings, screenShareMode: select.value };
        this.saveSettings();
    });

    const load = this.load;
    this.load = (data) => {
        load.call(this, data);
        syncMode();
    };
}

(() => {
    const directions = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
    const actions = JSON.parse(document.currentScript?.dataset.actions ?? '{}');
    const pressed = new Map();
    const held = new Set();
    let last = null;
    let scrolling = false;
    let enabled = false;

    const canvas = () => document.querySelector('#root canvas') || document.querySelector('canvas');
    const sendPointer = (target, x, y) => {
        const event = new PointerEvent('pointermove', {
            clientX: x, clientY: y, pointerType: 'mouse', pointerId: 1, isPrimary: true, bubbles: true,
        });
        event.__su = true;
        target.dispatchEvent(event);
    };
    const updateScroll = () => {
        const target = canvas();
        if (!target) return;
        const rect = target.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        if (held.size) {
            const x = last ? Math.min(rect.right - 2, Math.max(rect.left + 2, last[0])) : rect.left + rect.width / 2;
            const y = last ? Math.min(rect.bottom - 2, Math.max(rect.top + 2, last[1])) : rect.top + rect.height / 2;
            const dx = Number(held.has('KeyD')) - Number(held.has('KeyA'));
            const dy = Number(held.has('KeyS')) - Number(held.has('KeyW'));
            scrolling = true;
            sendPointer(target, dx < 0 ? rect.left : dx > 0 ? rect.right - 0.5 : x,
                dy < 0 ? rect.top : dy > 0 ? rect.bottom - 0.5 : y);
        } else if (scrolling) {
            scrolling = false;
            if (last) sendPointer(target, ...last);
        }
    };
    const sendAction = (binding, down, event) => {
        const [code, key, vk] = binding;
        const synthetic = new KeyboardEvent(down ? 'keydown' : 'keyup', {
            code, key, bubbles: true, cancelable: true, repeat: event?.repeat, shiftKey: event?.shiftKey,
        });
        Object.defineProperties(synthetic, { keyCode: { value: vk }, which: { value: vk } });
        synthetic.__su = true;
        window.dispatchEvent(synthetic);
    };
    const release = () => {
        held.clear();
        for (const [code, press] of pressed) {
            if (press === 'action') sendAction(actions[code], false);
            if (press) pressed.set(code, 'released');
        }
        updateScroll();
    };
    const refresh = () => {
        const next = window.bsGame?.phase === 'playing' && window.__BS__?.movementKeysAllowed?.() === true;
        if (enabled && !next) release();
        enabled = next;
        window.suTextMode = !enabled;
    };
    const tick = () => {
        refresh();
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    addEventListener('pointermove', event => {
        if (event.__su || event.pointerType !== 'mouse') return;
        last = [event.clientX, event.clientY];
        if (scrolling) {
            event.stopImmediatePropagation();
            updateScroll();
        }
    }, true);

    const key = (event, down) => {
        if (event.__su) return;
        const { code } = event;
        const direction = directions.has(code);
        const action = actions[code];
        if (!direction && !action) return;
        refresh();
        if (down && !pressed.has(code)) {
            const remap = !event.repeat && enabled && !event.ctrlKey && !event.altKey && !event.metaKey;
            pressed.set(code, remap ? (direction ? 'direction' : 'action') : null);
        }
        const press = pressed.get(code);
        if (!down) pressed.delete(code);
        if (!press) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (press === 'direction' && !event.repeat) {
            if (down) held.add(code); else held.delete(code);
            updateScroll();
        } else if (press === 'action') {
            sendAction(action, down, event);
        }
    };
    addEventListener('keydown', event => key(event, true), true);
    addEventListener('keyup', event => key(event, false), true);
    addEventListener('blur', () => { release(); pressed.clear(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
})();

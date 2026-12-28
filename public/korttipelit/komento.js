// Komentokirjain G (ks. näppäinsuunnitelma.htm): Alt-komennot ilman Alt-näppäintä,
// esim. puhelimen tai tabletin ulkoisella näppäimistöllä. Painetaan ensin G ja
// sitten näppäin: G A tekee saman kuin Alt + A, G 1 saman kuin Alt + 1 ja
// G U saman kuin Alt + Shift + M (kenellä mikrofoni on auki). Alt-komennot
// toimivat edelleen. Yhteinen Bridgen ja korttipelien sivuille.
//
//   const komento = Komento.create({ lang: 'fi', announce, isTyping });
//   document.addEventListener('keydown', (e) => {
//       if (komento.handleKey(e, handleAltKey)) return;
//       ...
//   });
//
// handleKey palauttaa true, kun näppäin kuului komentotilalle. Toinen
// parametri saa "virtuaalisen" Alt-painalluksen ({ code: 'KeyA', altKey: true,
// ... }); jos se ei kutsu preventDefault()-metodia, komentoa ei ollut ja
// käyttäjälle kerrotaan siitä.
(function (root) {
    'use strict';

    const PREFIX = 'g';

    const TEXTS = {
        en: {
            command: 'Command.',
            cancelled: 'Command cancelled.',
            unknown: key => `No command for ${key}.`
        },
        fi: {
            command: 'Komento.',
            cancelled: 'Komento peruttu.',
            unknown: key => `Ei komentoa ${key}.`
        }
    };

    // Pelkät muokkausnäppäimet eivät peru eivätkä käytä komentotilaa
    // (esim. Shift ennen isoa kirjainta).
    const MODIFIER_KEYS = ['shift', 'control', 'alt', 'altgraph', 'meta', 'capslock', 'os', 'fn'];

    // Kirjain tai numero -> fyysisen näppäimen koodi, jolla Alt-käsittelijät
    // tunnistavat komennon. Merkki luetaan e.key-arvosta, koska kaikki
    // näppäimistöt (esim. Androidissa) eivät välitä e.code-arvoa.
    function codeForKey(key) {
        if (/^[a-z]$/.test(key)) return 'Key' + key.toUpperCase();
        if (/^[0-9]$/.test(key)) return 'Digit' + key;
        return null;
    }

    function keyLabel(key) {
        if (key === ' ') return 'space';
        return key.length === 1 ? key.toUpperCase() : key;
    }

    function create(options = {}) {
        const texts = TEXTS[options.lang] || TEXTS.en;
        const announce = options.announce || (() => {});
        const isTyping = options.isTyping || (() => false);
        let active = false;

        function virtualEvent(original, code, shiftKey) {
            const virtual = {
                code,
                key: original.key,
                altKey: true,
                shiftKey,
                ctrlKey: false,
                metaKey: false,
                repeat: false,
                target: original.target,
                isVirtual: true,
                handled: false,
                preventDefault() {
                    virtual.handled = true;
                    original.preventDefault();
                },
                stopPropagation() {
                    if (original.stopPropagation) original.stopPropagation();
                }
            };
            return virtual;
        }

        function handleKey(e, run) {
            const key = (e.key || '').toLowerCase();
            if (MODIFIER_KEYS.includes(key)) return active;
            if (e.ctrlKey || e.metaKey || e.altKey || isTyping()) {
                active = false;
                return false;
            }
            // Pohjassa pidetty näppäin: G ei toistu G G:ksi.
            if (e.repeat) {
                if (active) e.preventDefault();
                return active;
            }

            if (!active) {
                if (key !== PREFIX || e.shiftKey) return false;
                e.preventDefault();
                active = true;
                announce(texts.command);
                return true;
            }

            active = false;
            e.preventDefault();
            if (key === 'escape' || key === 'backspace') {
                announce(texts.cancelled);
                return true;
            }

            // G U: kenellä mikrofoni on auki (Alt + Shift + M).
            const code = key === 'u' ? 'KeyM' : codeForKey(key);
            if (code && run) {
                const virtual = virtualEvent(e, code, key === 'u');
                run(virtual);
                if (virtual.handled) return true;
            }
            announce(texts.unknown(keyLabel(e.key || '')));
            return true;
        }

        return {
            handleKey,
            isActive: () => active,
            reset() { active = false; }
        };
    }

    const api = { create, codeForKey, TEXTS, PREFIX };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.Komento = api;
})(typeof window !== 'undefined' ? window : this);

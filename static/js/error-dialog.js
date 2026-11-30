/*
 * CVErrors — shows problems with the form in a popup, in plain language.
 *
 *   CVErrors.show({ title, intro, errors: [{ message, section, section_id, field }] })
 *   await CVErrors.fromResponse(fetchResponse)   // reads the server's JSON error body
 *
 * Each error can point at a form input (`field` = input name) and/or a form
 * section (`section_id`). Clicking "Go to field" closes the popup, expands and
 * scrolls to that spot, and highlights the input.
 */
(function (global) {
    'use strict';

    let overlay = null;
    let lastFocused = null;

    function el(tag, attrs, children) {
        const node = document.createElement(tag);
        Object.entries(attrs || {}).forEach(([k, v]) => {
            if (k === 'class') node.className = v;
            else if (k === 'text') node.textContent = v;
            else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
            else node.setAttribute(k, v);
        });
        (children || []).forEach(c => c && node.appendChild(c));
        return node;
    }

    function close() {
        if (!overlay) return;
        overlay.remove();
        overlay = null;
        document.removeEventListener('keydown', onKey);
        if (lastFocused && document.contains(lastFocused)) lastFocused.focus();
    }

    function onKey(e) {
        if (e.key === 'Escape') close();
    }

    function clearHighlights() {
        document.querySelectorAll('.cv-field-error').forEach(n => n.classList.remove('cv-field-error'));
    }

    function goTo(err) {
        close();
        const input = err.field ? document.querySelector(`[name="${CSS.escape(err.field)}"]`) : null;
        const section = (input && input.closest('.section')) ||
            (err.section_id ? document.getElementById(err.section_id) : null);
        if (section && global.CVSectionNav) global.CVSectionNav.expand(section);
        const target = input || section;
        if (!target) return;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (input) {
            input.classList.add('cv-field-error');
            input.addEventListener('input', () => input.classList.remove('cv-field-error'), { once: true });
            setTimeout(() => input.focus({ preventScroll: true }), 350);
        }
    }

    function show(opts) {
        close();
        clearHighlights();
        const errors = (opts && opts.errors && opts.errors.length) ? opts.errors
            : [{ message: 'Something went wrong. Please try again.' }];
        lastFocused = document.activeElement;

        // Mark every input we can identify so the user sees all problem spots.
        errors.forEach(err => {
            if (!err.field) return;
            const input = document.querySelector(`[name="${CSS.escape(err.field)}"]`);
            if (input) {
                input.classList.add('cv-field-error');
                input.addEventListener('input', () => input.classList.remove('cv-field-error'), { once: true });
            }
        });

        const list = el('ul', { class: 'cv-error-list' }, errors.map(err => {
            const canJump = !!(err.field || err.section_id);
            return el('li', {}, [
                el('span', { class: 'cv-error-text', text: err.message }),
                canJump ? el('button', {
                    type: 'button', class: 'cv-error-goto', text: 'Go to field',
                    onclick: () => goTo(err)
                }) : null
            ]);
        }));

        const okBtn = el('button', { type: 'button', class: 'cv-error-ok', text: 'OK, I’ll fix it', onclick: close });
        const dialog = el('div', {
            class: 'cv-error-dialog', role: 'alertdialog', 'aria-modal': 'true',
            'aria-labelledby': 'cv-error-title'
        }, [
            el('div', { class: 'cv-error-header' }, [
                el('span', { class: 'cv-error-icon', 'aria-hidden': 'true', text: '!' }),
                el('h3', { id: 'cv-error-title', text: (opts && opts.title) || 'Please check your details' }),
                el('button', { type: 'button', class: 'cv-error-close', 'aria-label': 'Close', text: '×', onclick: close })
            ]),
            el('p', {
                class: 'cv-error-intro',
                text: (opts && opts.intro) || (errors.length === 1
                    ? 'We found one thing to fix:'
                    : `We found ${errors.length} things to fix:`)
            }),
            list,
            el('div', { class: 'cv-error-footer' }, [okBtn])
        ]);

        overlay = el('div', { class: 'cv-error-overlay', onclick: e => { if (e.target === overlay) close(); } }, [dialog]);
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onKey);
        okBtn.focus();
    }

    async function fromResponse(resp) {
        let body = null;
        try { body = await resp.json(); } catch (e) { /* not JSON */ }
        if (body && Array.isArray(body.errors)) {
            show({ title: body.title, errors: body.errors });
        } else {
            show({
                title: 'We couldn’t create your CV',
                errors: [{ message: resp.status >= 500
                    ? 'Something went wrong on our side. Your changes are saved — please try again in a moment.'
                    : 'Your request couldn’t be processed. Please check your details and try again.' }]
            });
        }
    }

    global.CVErrors = { show, close, fromResponse };
})(window);

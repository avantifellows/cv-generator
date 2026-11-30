/*
 * CVTour — a 5-step first-visit walkthrough of the CV form.
 *
 *   1. "+" button        → waits for the user to click it
 *   2. Section picker    → waits for the user to click "Custom Section"
 *   3. Custom section    → plain text vs tabular, then Next
 *   4. Reorder / Edit    → Next
 *   5. Save & Export     → Done
 *
 * Steps 1–2 advance when the user does the thing, by watching the picker and
 * custom-section modals open and close; the rest of form.html is untouched.
 * Shown once per browser (localStorage); CVTour.start() replays it.
 */
(function (global) {
    'use strict';

    const DONE_KEY = 'cvTourDone_v1';
    const $ = sel => document.querySelector(sel);
    const isOpen = id => { const m = document.getElementById(id); return !!m && m.style.display !== 'none' && m.style.display !== ''; };

    const STEPS = [
        {
            targets: ['.cv-add-fab'],
            title: 'Add a section',
            text: 'Tap the + button to add a new section to your CV.',
            hint: 'Click the + button to continue',
            place: ['top-end', 'left', 'top'],
        },
        {
            targets: ['#pickerCustomItem'],
            soft: ['#sectionPickerModal .section-picker-item[data-section]'],
            title: 'Pick a section',
            text: 'Select from a variety of ready-made sections like Projects or Internships — or create your own with a custom section.',
            hint: 'Click "Custom Section" to continue',
            place: ['right', 'left', 'bottom', 'top'],
        },
        {
            targets: ['#typeDefault', '#typeTabular'],
            title: 'Plain text or table',
            text: 'Choose plain text for entries with bullet points (like Projects), or tabular for simple rows and columns (like Languages).',
            next: 'Next',
            place: ['right', 'left', 'bottom', 'top'],
        },
        {
            targets: ['#reorderSectionsBtn', '#fontSettingsBtn'],
            title: 'Make it yours',
            text: 'Reorder your sections, and edit the font size, colour and spacing.',
            next: 'Next',
            place: ['bottom', 'top'],
            before: () => { if (isOpen('customSectionModal') && global.closeCustomSectionModal) global.closeCustomSectionModal();
                            if (isOpen('sectionPickerModal') && global.closeSectionPicker) global.closeSectionPicker(); },
        },
        {
            targets: ['#save-export-btn'],
            title: 'Save & export',
            text: 'Save your CV as a PDF, or share a live view link — or copy your private edit link to come back later.',
            next: 'Done',
            place: ['bottom-end', 'bottom', 'left'],
        },
    ];

    let step = -1;
    let tip = null;
    let observer = null;
    let raf = 0;

    // ---------- tooltip element ----------
    function buildTip() {
        tip = document.createElement('div');
        tip.className = 'cv-tour-tip';
        tip.setAttribute('role', 'dialog');
        tip.setAttribute('aria-live', 'polite');
        tip.innerHTML =
            '<div class="cv-tour-arrow"></div>' +
            '<div class="cv-tour-count"></div>' +
            '<h4 class="cv-tour-title"></h4>' +
            '<p class="cv-tour-text"></p>' +
            '<div class="cv-tour-footer">' +
            '  <button type="button" class="cv-tour-skip">Skip tour</button>' +
            '  <span class="cv-tour-hint"></span>' +
            '  <button type="button" class="cv-tour-next"></button>' +
            '</div>';
        tip.querySelector('.cv-tour-skip').addEventListener('click', finish);
        tip.querySelector('.cv-tour-next').addEventListener('click', () => go(step + 1));
        document.body.appendChild(tip);
    }

    function clearHighlights() {
        document.querySelectorAll('.cv-tour-target, .cv-tour-soft').forEach(n => n.classList.remove('cv-tour-target', 'cv-tour-soft'));
    }

    function targetsFor(s) {
        return s.targets.map(sel => $(sel)).filter(n => n && n.getClientRects().length);
    }

    function unionRect(nodes) {
        const rs = nodes.map(n => n.getBoundingClientRect());
        const left = Math.min(...rs.map(r => r.left)), top = Math.min(...rs.map(r => r.top));
        const right = Math.max(...rs.map(r => r.right)), bottom = Math.max(...rs.map(r => r.bottom));
        return { left, top, right, bottom, width: right - left, height: bottom - top };
    }

    // ---------- positioning ----------
    function position() {
        raf = 0;
        if (step < 0 || !tip) return;
        const s = STEPS[step];
        const nodes = targetsFor(s);
        if (!nodes.length) { tip.style.visibility = 'hidden'; return; }
        tip.style.visibility = 'visible';

        const r = unionRect(nodes);
        const vw = window.innerWidth, vh = window.innerHeight, gap = 14, pad = 10;
        const tw = tip.offsetWidth, th = tip.offsetHeight;
        const fits = {
            top: r.top - gap - th >= pad,
            bottom: r.bottom + gap + th <= vh - pad,
            left: r.left - gap - tw >= pad,
            right: r.right + gap + tw <= vw - pad,
        };
        let place = s.place.find(p => fits[p.split('-')[0]]) || (fits.bottom ? 'bottom' : 'top');
        const side = place.split('-')[0];
        let x, y;
        if (side === 'top' || side === 'bottom') {
            y = side === 'top' ? r.top - gap - th : r.bottom + gap;
            x = place.endsWith('-end') ? r.right - tw : r.left + r.width / 2 - tw / 2;
        } else {
            x = side === 'left' ? r.left - gap - tw : r.right + gap;
            y = r.top + r.height / 2 - th / 2;
        }
        x = Math.max(pad, Math.min(x, vw - tw - pad));
        y = Math.max(pad, Math.min(y, vh - th - pad));
        tip.style.left = x + 'px';
        tip.style.top = y + 'px';
        tip.dataset.side = side;

        // Point the arrow at the middle of the target.
        const arrow = tip.querySelector('.cv-tour-arrow');
        if (side === 'top' || side === 'bottom') {
            arrow.style.left = Math.max(16, Math.min(r.left + r.width / 2 - x, tw - 16)) + 'px';
            arrow.style.top = '';
        } else {
            arrow.style.top = Math.max(16, Math.min(r.top + r.height / 2 - y, th - 16)) + 'px';
            arrow.style.left = '';
        }
    }

    function schedule() { if (!raf) raf = requestAnimationFrame(position); }

    // ---------- step control ----------
    function go(n) {
        if (n >= STEPS.length) return finish();
        step = n;
        const s = STEPS[n];
        if (s.before) s.before();
        clearHighlights();
        const nodes = targetsFor(s);
        nodes.forEach(node => node.classList.add('cv-tour-target'));
        (s.soft || []).forEach(sel => document.querySelectorAll(sel).forEach(node => node.classList.add('cv-tour-soft')));
        if (nodes[0]) {
            const r = unionRect(nodes);
            if (r.top < 0 || r.bottom > window.innerHeight) nodes[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
        }

        tip.querySelector('.cv-tour-count').textContent = `Tip ${n + 1} of ${STEPS.length}`;
        tip.querySelector('.cv-tour-title').textContent = s.title;
        tip.querySelector('.cv-tour-text').textContent = s.text;
        const nextBtn = tip.querySelector('.cv-tour-next');
        const hint = tip.querySelector('.cv-tour-hint');
        nextBtn.hidden = !s.next;
        nextBtn.textContent = s.next || '';
        hint.hidden = !s.hint;
        hint.textContent = s.hint || '';
        tip.querySelector('.cv-tour-skip').hidden = n === STEPS.length - 1;
        schedule();
        // Re-measure once smooth scrolling / modal animations settle.
        setTimeout(schedule, 350);
        if (s.next) setTimeout(() => nextBtn.focus({ preventScroll: true }), 50);
    }

    // React to the user opening / closing the modals during steps 1–3.
    function onModalChange() {
        const picker = isOpen('sectionPickerModal');
        const custom = isOpen('customSectionModal');
        if (step === 0 && picker) go(1);
        else if (step === 1 && custom) go(2);
        else if (step === 1 && !picker && !custom) go(0);
        else if (step === 2 && !custom) go(3);
        else schedule();
    }

    function finish() {
        step = -1;
        clearHighlights();
        if (tip) { tip.remove(); tip = null; }
        if (observer) { observer.disconnect(); observer = null; }
        window.removeEventListener('scroll', schedule, true);
        window.removeEventListener('resize', schedule);
        document.removeEventListener('keydown', onKey);
        try { localStorage.setItem(DONE_KEY, '1'); } catch (e) { /* ignore */ }
    }

    function onKey(e) {
        // Esc skips the tour only when no modal is open (Esc there closes the modal).
        if (e.key === 'Escape' && !isOpen('sectionPickerModal') && !isOpen('customSectionModal')) finish();
    }

    function start() {
        if (tip) finish();
        if (!$('.cv-add-fab')) return;
        buildTip();
        observer = new MutationObserver(onModalChange);
        ['sectionPickerModal', 'customSectionModal'].forEach(id => {
            const m = document.getElementById(id);
            if (m) observer.observe(m, { attributes: true, attributeFilter: ['style'] });
        });
        window.addEventListener('scroll', schedule, true);
        window.addEventListener('resize', schedule);
        document.addEventListener('keydown', onKey);
        go(0);
    }

    function maybeStart() {
        let done = false;
        try { done = localStorage.getItem(DONE_KEY) === '1'; } catch (e) { done = true; }
        if (!done) setTimeout(start, 700);
    }

    global.CVTour = { start, maybeStart, finish };
})(window);

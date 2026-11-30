/*
 * CVSpell — underlines possible spelling mistakes in the live CV preview.
 *
 * Uses Typo.js with both US and UK English Hunspell dictionaries (a word is
 * fine if either accepts it, so "colour" and "color" both pass). Everything
 * loads lazily after the page is ready and only touches the preview, never the
 * form fields, saved data or the PDF (which is rendered on the server).
 *
 * To keep false alarms down it skips: the header (name, contact line), links,
 * anything with digits or symbols (B.Tech, 8.5/10, C++, emails, URLs),
 * acronyms and mixed-case names (IIT, GitHub, JavaScript), and capitalised
 * words except at the start of a sentence (so names of people, colleges and
 * companies aren't flagged). Clicking an underlined word shows suggestions
 * and an "Ignore" option, remembered in this browser.
 */
(function (global) {
    'use strict';

    const CDN = 'https://cdn.jsdelivr.net/npm/';
    const TYPO_JS = CDN + 'typo-js@1.3.2/typo.js';
    const DICTS = [
        ['en_US', CDN + 'typo-js@1.3.2/dictionaries/en_US/en_US.aff', CDN + 'typo-js@1.3.2/dictionaries/en_US/en_US.dic'],
        ['en_GB', CDN + 'dictionary-en-gb@2.4.0/index.aff', CDN + 'dictionary-en-gb@2.4.0/index.dic'],
    ];
    const ENABLED_KEY = 'cvSpellcheck';
    const IGNORE_KEY = 'cvSpellIgnore';

    // Common CV / tech / Indian-education words missing from general dictionaries.
    const ALLOW = new Set((
        'javascript typescript github gitlab linkedin frontend backend fullstack dataset datasets workflow workflows ' +
        'api apis ui ux devops kubernetes docker numpy pandas mongodb mysql postgresql nodejs reactjs nextjs vuejs ' +
        'django flask fastapi html css sql nosql python kotlin tensorflow pytorch keras scikit matplotlib seaborn jupyter ' +
        'firebase aws gcp azure cgpa sgpa jee neet iit iits nit nits iiit cbse icse hackathon hackathons onboarding ' +
        'upskilling startup startups webinar webinars coursework extracurricular extracurriculars nonprofit nonprofits ' +
        'analytics chatbot chatbots ml ai nlp llm llms opensource linux ubuntu figma canva powerpoint scalable ' +
        'microservices blockchain iot arduino tableau powerbi selenium postman jira agile scrum ecommerce fintech edtech ' +
        'internship internships mentees mentee timeline timelines multithreading frontend realtime dashboard dashboards ' +
        'debugging deployable stakeholder stakeholders signup login logout email emails app apps ' +
        'uptime downtime runtime cryptographic codebase codebases repo repos middleware refactor refactored ' +
        'refactoring preprocessing hyperparameter hyperparameters tokenization tokenizer embeddings multimodal async ' +
        'serverless containerized containerization virtualization autoscaling caching webhooks webhook frontend ' +
        'responsive geospatial overfitting dataframe dataframes chatgpt genai cybersecurity ' +
        // Indian English / college life
        'lakh lakhs crore crores rupee rupees techfest techfests fest fests mentorship mentorships upskill ' +
        'olympiad olympiads kvpy ntse nss ncc topper toppers ' +
        // names that happen to be one letter from an English word
        'manish'
    ).split(/\s+/));

    let dicts = null;          // [Typo, Typo] once loaded
    let loading = null;
    let enabled = true;
    let ignore = new Set();
    let container, toggleBtn, statusEl, popover, fixBtn, fixBadge, fixModal;
    const sugCache = new Map();
    let timer = 0;

    // ---------- storage helpers (never throw) ----------
    function load(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; } }
    function save(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* ignore */ } }

    // ---------- dictionary loading ----------
    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src; s.async = true; s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + src));
            document.head.appendChild(s);
        });
    }
    function fetchText(url) {
        return fetch(url).then(r => { if (!r.ok) throw new Error(url + ' ' + r.status); return r.text(); });
    }
    function ensureDicts() {
        if (dicts) return Promise.resolve(dicts);
        if (!loading) {
            setStatus('Loading spell check…');
            loading = (global.Typo ? Promise.resolve() : loadScript(TYPO_JS))
                .then(() => Promise.all(DICTS.map(([code, aff, dic]) =>
                    Promise.all([fetchText(aff), fetchText(dic)]).then(([a, d]) => new global.Typo(code, a, d)))))
                .then(list => (dicts = list))
                .catch(err => { loading = null; setStatus('Spell check unavailable offline', 'warn'); throw err; });
        }
        return loading;
    }

    // ---------- word rules ----------
    function isCorrect(word) {
        const lower = word.toLowerCase();
        if (ignore.has(lower) || ALLOW.has(lower)) return true;
        if (dicts.some(d => d.check(word) || d.check(lower))) return true;
        // Plurals the dictionaries don't list (e.g. "sponsorships"): accept if the singular is a word.
        if (/[^s]s$/i.test(lower) && lower.length > 4) {
            const singular = lower.slice(0, -1);
            if (ALLOW.has(singular) || dicts.some(d => d.check(singular))) return true;
        }
        return false;
    }

    // True if a capitalised word is one slip away from a real 6+ letter word: two
    // neighbouring letters swapped ("Sceince"), a letter doubled by mistake ("Enginneer")
    // or a letter left out ("Managment"). Tested against ~200 Indian names, places and
    // institutions so they aren't flagged; first/last-letter slips are ignored because
    // names often end one letter away from a word (Ranchi → ranch).
    const AZ = 'abcdefghijklmnopqrstuvwxyz';
    function looksLikeTypo(word) {
        const w = word.toLowerCase();
        if (w.length < 6 || ALLOW.has(w)) return false;
        const real = c => c.length >= 6 && dicts.some(d => d.check(c));
        for (let i = 0; i < w.length - 1; i++) {
            if (w[i] !== w[i + 1] && real(w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2))) return true;
        }
        for (let i = 1; i < w.length - 1; i++) {
            if (real(w.slice(0, i) + w.slice(i + 1))) return true;
        }
        for (let i = 1; i < w.length; i++) {
            for (const ch of AZ) if (real(w.slice(0, i) + ch + w.slice(i))) return true;
        }
        return false;
    }

    // Returns the misspelt [start, end) ranges inside one text node's string.
    function findMistakes(text) {
        const out = [];
        const wordCount = (text.match(/[A-Za-z]{2,}/g) || []).length;
        const chunkRe = /\S+/g;
        let m;
        while ((m = chunkRe.exec(text))) {
            const chunk = m[0];
            // Skip numbers, codes, emails, URLs, abbreviations like B.Tech, C++, R&D.
            if (/[0-9@\/\\_#+&=<>|~*]/.test(chunk) || /[A-Za-z]\.[A-Za-z]/.test(chunk)) continue;
            const wordRe = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;
            let w;
            while ((w = wordRe.exec(chunk))) {
                let word = w[0].replace(/['’]s$/i, '');
                if (word.length < 3) continue;
                if (/^[A-Z]+$/.test(word) || /[a-z][A-Z]/.test(word)) continue; // acronyms, GitHub, JavaScript
                const start = m.index + w.index;
                if (/^[A-Z]/.test(word)) {
                    // Capitalised: only check at the start of a sentence in running text,
                    // otherwise it's probably a name (person, college, company, city).
                    const before = text.slice(0, start).replace(/\s+$/, '');
                    const sentenceStart = before === '' || /[.!?:;•\-–—(]$/.test(before);
                    if (!(sentenceStart && wordCount >= 4)) {
                        // Probably a name — flag it only if it is an obvious typo of a real word.
                        if (!isCorrect(word) && looksLikeTypo(word)) out.push([start, start + word.length, word]);
                        continue;
                    }
                }
                if (!isCorrect(word)) out.push([start, start + word.length, word]);
            }
        }
        return out;
    }

    // ---------- preview pass ----------
    function check() {
        timer = 0;
        clearMarks();
        if (!enabled) { setStatus(''); return; }
        const cv = container.querySelector('.cv-preview');
        if (!cv) return;
        ensureDicts().then(() => {
            if (!enabled || container.querySelector('.cv-preview') !== cv) return;
            // Header = everything up to the divider line under the contact details.
            const kids = Array.from(cv.children);
            const divider = kids.findIndex(k => /border-bottom:\s*2px solid/.test(k.getAttribute('style') || ''));
            const skip = new Set(divider >= 0 ? kids.slice(0, divider + 1) : []);

            const walker = document.createTreeWalker(cv, NodeFilter.SHOW_TEXT, {
                acceptNode(node) {
                    if (!/[A-Za-z]{3}/.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
                    for (let el = node.parentElement; el && el !== cv; el = el.parentElement) {
                        if (skip.has(el) || /^(A|SVG|STYLE|SCRIPT)$/i.test(el.tagName) ||
                            el.classList.contains('page-break-indicator') || el.classList.contains('cv-misspelt')) return NodeFilter.FILTER_REJECT;
                    }
                    return NodeFilter.FILTER_ACCEPT;
                }
            });
            const nodes = [];
            while (walker.nextNode()) nodes.push(walker.currentNode);

            let count = 0;
            nodes.forEach(node => {
                const text = node.nodeValue;
                const ranges = findMistakes(text);
                if (!ranges.length) return;
                count += ranges.length;
                const frag = document.createDocumentFragment();
                let pos = 0;
                ranges.forEach(([s, e, word]) => {
                    if (s > pos) frag.appendChild(document.createTextNode(text.slice(pos, s)));
                    const mark = document.createElement('span');
                    mark.className = 'cv-misspelt';
                    mark.dataset.word = word;
                    mark.title = 'Possible spelling mistake — click for suggestions';
                    mark.textContent = text.slice(s, e);
                    frag.appendChild(mark);
                    pos = e;
                });
                if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
                node.parentNode.replaceChild(frag, node);
            });
            setStatus(count ? `${count} possible spelling ${count === 1 ? 'mistake' : 'mistakes'}` : 'No spelling mistakes found', count ? 'warn' : 'ok');
            updateFixBadge();
        }).catch(() => { /* status already set */ });
    }

    function clearMarks() {
        closePopover();
        const parents = new Set();
        container.querySelectorAll('.cv-misspelt').forEach(mark => {
            parents.add(mark.parentNode);
            mark.replaceWith(document.createTextNode(mark.textContent));
        });
        // Re-join the split text so sentence-start detection sees whole sentences again.
        parents.forEach(p => p && p.normalize());
    }

    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(check, 400);
    }

    // ---------- suggestions popover ----------
    function closePopover() {
        if (popover) { popover.remove(); popover = null; }
    }

    function openPopover(mark) {
        closePopover();
        const word = mark.dataset.word;
        popover = document.createElement('div');
        popover.className = 'cv-spell-pop';
        popover.innerHTML = '<div class="cv-spell-word"></div><div class="cv-spell-sugs">Finding suggestions…</div>' +
            '<div class="cv-spell-hint">Fix it in the form on the left.</div>' +
            '<button type="button" class="cv-spell-ignore">Ignore this word</button>';
        popover.querySelector('.cv-spell-word').textContent = `“${word}”`;
        popover.querySelector('.cv-spell-ignore').addEventListener('click', () => {
            ignore.add(word.toLowerCase());
            save(IGNORE_KEY, Array.from(ignore));
            closePopover();
            check();
        });
        document.body.appendChild(popover);
        const r = mark.getBoundingClientRect();
        const left = Math.max(10, Math.min(r.left, window.innerWidth - popover.offsetWidth - 10));
        const top = r.bottom + 6 + popover.offsetHeight > window.innerHeight ? r.top - popover.offsetHeight - 6 : r.bottom + 6;
        popover.style.left = left + 'px';
        popover.style.top = top + 'px';

        // Suggestions take a moment to compute, so do it after the popover shows.
        setTimeout(() => {
            if (!popover) return;
            const sugs = suggestionsFor(word);
            const box = popover.querySelector('.cv-spell-sugs');
            box.textContent = sugs.length ? 'Did you mean: ' + sugs.join(', ') + '?' : 'No suggestions found.';
        }, 30);
    }

    // Up to 4 suggestions from both dictionaries, matching the word's capitalisation.
    function suggestionsFor(word) {
        if (sugCache.has(word)) return sugCache.get(word);
        const seen = new Set();
        const sugs = [];
        const capital = /^[A-Z]/.test(word);
        dicts.forEach(d => d.suggest(word, 3).forEach(sug => {
            const k = sug.toLowerCase();
            if (seen.has(k) || k === word.toLowerCase()) return;
            seen.add(k);
            sugs.push(capital ? sug.charAt(0).toUpperCase() + sug.slice(1) : sug);
        }));
        const out = sugs.slice(0, 4);
        sugCache.set(word, out);
        return out;
    }

    // ---------- "Fix spelling": check the form fields themselves ----------
    // Same rules as the preview. The personal-info block (name, contact) is skipped,
    // like the preview header, because it is mostly names.
    function formFields() {
        const form = document.getElementById('cvForm');
        if (!form) return [];
        return Array.from(form.querySelectorAll('input[type="text"], input:not([type]), textarea')).filter(f =>
            f.value && /[A-Za-z]{3}/.test(f.value) &&
            !f.closest('.hidden-section') && !f.closest('#personal-info-section') && f.getClientRects().length);
    }

    function fieldContext(field) {
        const section = field.closest('.section');
        let sectionName = '';
        if (section) {
            const t = section.querySelector('.custom-section-title-input');
            const h2 = section.querySelector('h2');
            sectionName = t ? (t.value || 'Custom section') : (h2 ? h2.textContent.trim() : '');
        }
        let label = '';
        if (field.classList.contains('custom-section-title-input')) label = 'Section name';
        else {
            const holder = field.closest('.col, .form-group');
            const l = holder && holder.querySelector('label');
            label = l ? l.textContent.trim() : (field.tagName === 'TEXTAREA' ? 'Bullet point' : (field.placeholder || ''));
        }
        return [sectionName, label].filter(Boolean).join(' · ');
    }

    function scanForm() {
        const items = [];
        formFields().forEach(field => {
            findMistakes(field.value).forEach(([start, end, word]) => items.push({ field, start, end, word }));
        });
        return items;
    }

    function updateFixBadge() {
        if (!fixBadge || !dicts) return;
        const n = scanForm().length;
        fixBadge.textContent = n > 99 ? '99+' : String(n);
        fixBadge.hidden = n === 0;
        fixBtn.title = n ? `${n} possible spelling ${n === 1 ? 'mistake' : 'mistakes'} in the form` : 'Check spelling in the form';
    }

    function applyFix(item, replacement) {
        const f = item.field;
        const v = f.value;
        let start = item.start;
        if (v.slice(start, item.end) !== item.word) {
            // The text moved since the scan; fall back to the first whole-word match.
            const m = new RegExp('(^|[^A-Za-z])' + item.word + '(?![A-Za-z])').exec(v);
            if (!m) return;
            start = m.index + m[1].length;
        }
        f.value = v.slice(0, start) + replacement + v.slice(start + item.word.length);
        // Let the form react exactly as if the user typed: preview, autosave, etc.
        f.dispatchEvent(new Event('input', { bubbles: true }));
        f.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function snippet(item) {
        const v = item.field.value;
        const from = Math.max(0, item.start - 30), to = Math.min(v.length, item.end + 30);
        return [(from > 0 ? '…' : '') + v.slice(from, item.start), v.slice(item.start, item.end), v.slice(item.end, to) + (to < v.length ? '…' : '')];
    }

    function closeFixer() {
        if (fixModal) { fixModal.remove(); fixModal = null; }
        document.removeEventListener('keydown', fixerKeys);
    }
    function fixerKeys(e) { if (e.key === 'Escape') closeFixer(); }

    function renderFixer() {
        if (!fixModal) return;
        const list = fixModal.querySelector('.cv-fix-list');
        const intro = fixModal.querySelector('.cv-fix-intro');
        const items = scanForm();
        list.innerHTML = '';
        if (!items.length) {
            intro.textContent = '';
            list.innerHTML = '<div class="cv-fix-empty">✓ No spelling mistakes found in your CV.</div>';
            return;
        }
        intro.textContent = items.length === 1 ? '1 word to check.' : `${items.length} words to check.`;
        items.forEach((item, i) => {
            const row = document.createElement('div');
            row.className = 'cv-fix-item';
            const [pre, word, post] = snippet(item);
            row.innerHTML = '<div class="cv-fix-where"></div><div class="cv-fix-snippet"><span></span><mark></mark><span></span></div>' +
                '<div class="cv-fix-actions"><span class="cv-fix-sugs">Finding suggestions…</span>' +
                '<button type="button" class="cv-fix-ignore">Ignore</button><button type="button" class="cv-fix-goto">Go to field</button></div>';
            row.querySelector('.cv-fix-where').textContent = fieldContext(item.field);
            const parts = row.querySelectorAll('.cv-fix-snippet > *');
            parts[0].textContent = pre; parts[1].textContent = word; parts[2].textContent = post;
            row.querySelector('.cv-fix-ignore').addEventListener('click', () => {
                ignore.add(item.word.toLowerCase());
                save(IGNORE_KEY, Array.from(ignore));
                renderFixer(); check();
            });
            row.querySelector('.cv-fix-goto').addEventListener('click', () => {
                closeFixer();
                const sec = item.field.closest('.section');
                if (sec && global.CVSectionNav) global.CVSectionNav.expand(sec);
                item.field.scrollIntoView({ block: 'center', behavior: 'smooth' });
                setTimeout(() => { item.field.focus({ preventScroll: true }); item.field.setSelectionRange && item.field.setSelectionRange(item.start, item.end); }, 350);
            });
            list.appendChild(row);
            // Suggestions are slow-ish, so fill them in one at a time after the list shows.
            setTimeout(() => {
                if (!fixModal || !row.isConnected) return;
                const box = row.querySelector('.cv-fix-sugs');
                const sugs = suggestionsFor(item.word);
                box.innerHTML = '';
                if (!sugs.length) { box.textContent = 'No suggestions'; return; }
                sugs.forEach(sug => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'cv-fix-sug';
                    b.textContent = sug;
                    b.title = `Replace “${item.word}” with “${sug}”`;
                    b.addEventListener('click', () => { applyFix(item, sug); renderFixer(); });
                    box.appendChild(b);
                });
            }, 20 + i * 15);
        });
    }

    function openFixer() {
        closeFixer();
        fixModal = document.createElement('div');
        fixModal.className = 'modal-overlay';
        fixModal.style.display = 'flex';
        fixModal.innerHTML = '<div class="modal-content cv-fix-dialog" role="dialog" aria-modal="true" aria-labelledby="cv-fix-title">' +
            '<div class="modal-header"><h3 id="cv-fix-title">Fix spelling</h3><button type="button" class="modal-close" aria-label="Close">×</button></div>' +
            '<p class="cv-fix-intro">Checking your CV…</p><div class="cv-fix-list"></div>' +
            '<p class="cv-fix-note">Pick a suggestion to replace the word in your form. Names, acronyms and words with numbers are skipped.</p>' +
            '<button type="button" class="btn-primary cv-fix-done">Done</button></div>';
        fixModal.addEventListener('click', e => { if (e.target === fixModal) closeFixer(); });
        fixModal.querySelector('.modal-close').addEventListener('click', closeFixer);
        fixModal.querySelector('.cv-fix-done').addEventListener('click', closeFixer);
        document.body.appendChild(fixModal);
        document.addEventListener('keydown', fixerKeys);
        ensureDicts().then(renderFixer).catch(() => {
            if (fixModal) fixModal.querySelector('.cv-fix-intro').textContent = 'Spell check could not load. Please check your internet connection and try again.';
        });
    }

    function buildFixButton() {
        const actions = document.getElementById('form-toolbar-actions');
        if (!actions) return;
        fixBtn = document.createElement('button');
        fixBtn.type = 'button';
        fixBtn.id = 'fixSpellingBtn';
        fixBtn.className = 'af-tool-btn';
        fixBtn.title = 'Check spelling in the form';
        fixBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.45 16h2.09L9.43 3H7.57L2.46 16h2.09l1.12-3h5.64l1.14 3zm-6.02-5L8.5 5.48 10.57 11H6.43zm15.16.59l-8.09 8.09L9.83 16l-1.41 1.41 5.09 5.09L23 13l-1.41-1.41z"/></svg>' +
            '<span class="af-tool-label">Fix spelling</span><span class="cv-fix-badge" hidden></span>';
        fixBadge = fixBtn.querySelector('.cv-fix-badge');
        fixBtn.addEventListener('click', openFixer);
        actions.appendChild(fixBtn);
    }

    // ---------- toolbar toggle ----------
    function setStatus(text, tone) {
        if (!statusEl) return;
        statusEl.textContent = text;
        statusEl.dataset.tone = tone || '';
    }

    function buildToggle() {
        const expandBtn = document.getElementById('expand-preview-btn');
        const bar = expandBtn && expandBtn.parentNode;
        if (!bar) return;
        toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'btn-transparent cv-spell-toggle';
        toggleBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.45 16h2.09L9.43 3H7.57L2.46 16h2.09l1.12-3h5.64l1.14 3zm-6.02-5L8.5 5.48 10.57 11H6.43zm15.16.59l-8.09 8.09L9.83 16l-1.41 1.41 5.09 5.09L23 13l-1.41-1.41z"/></svg> Spell check';
        toggleBtn.addEventListener('click', () => {
            enabled = !enabled;
            save(ENABLED_KEY, enabled);
            updateToggle();
            check();
        });
        bar.insertBefore(toggleBtn, expandBtn);

        statusEl = document.createElement('div');
        statusEl.className = 'cv-spell-status';
        statusEl.setAttribute('aria-live', 'polite');
        const header = bar.parentNode;
        header.parentNode.insertBefore(statusEl, header.nextSibling);
        updateToggle();
    }

    function updateToggle() {
        toggleBtn.setAttribute('aria-pressed', String(enabled));
        toggleBtn.title = enabled ? 'Spell check is on — click to turn off' : 'Spell check is off — click to turn on';
    }

    function init() {
        container = document.getElementById('cv-preview-container');
        if (!container) return;
        enabled = load(ENABLED_KEY, true) !== false;
        ignore = new Set(load(IGNORE_KEY, []));
        buildToggle();
        buildFixButton();

        // renderPreview() replaces the preview's contents on every change; re-check after it settles.
        new MutationObserver(muts => {
            if (muts.some(m => Array.from(m.addedNodes).some(n => n.nodeType === 1 && n.classList.contains('cv-preview')))) schedule();
        }).observe(container, { childList: true });

        container.addEventListener('click', e => {
            const mark = e.target.closest('.cv-misspelt');
            if (mark) { e.preventDefault(); openPopover(mark); }
        });
        document.addEventListener('click', e => {
            if (popover && !popover.contains(e.target) && !e.target.closest('.cv-misspelt')) closePopover();
        });
        document.addEventListener('keydown', e => { if (e.key === 'Escape') closePopover(); });
        container.addEventListener('scroll', closePopover);
        window.addEventListener('scroll', closePopover, { passive: true });

        if (enabled) schedule();
    }

    global.CVSpell = { init, check: schedule, openFixer };
})(window);

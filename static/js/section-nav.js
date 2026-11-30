/*
 * CVSectionNav — makes the long CV form easier to move around.
 *
 *  - Sticky toolbar with a "Go to" menu listing every visible section; picking
 *    one scrolls to (and expands) it. The button shows the section you're in.
 *    The toolbar also hosts #form-toolbar-actions (Reorder, Edit) if present.
 *  - Every section gets a collapse / expand chevron.
 *  - A floating "+" button (bottom-right, always visible) opens the existing
 *    Add Section picker.
 *
 * The bar rebuilds itself whenever sections are shown, hidden, added or
 * renamed, so the rest of form.html doesn't need to call into it.
 */
(function (global) {
    'use strict';

    const FORM_ID = 'cvForm';
    let form, nav, gotoBtn, gotoLabel, gotoMenu, toggleAllBtn;
    let currentId = null;
    let rebuildQueued = false;

    function sections() {
        return Array.from(form.querySelectorAll('.section[id]'))
            .filter(s => !s.classList.contains('hidden-section'));
    }

    function sectionLabel(section) {
        const titleInput = section.querySelector('.custom-section-title-input');
        if (titleInput) return titleInput.value.trim() || 'Custom Section';
        const h2 = section.querySelector('h2');
        return h2 ? h2.textContent.trim() : section.id;
    }

    let stickyTop = 0;

    function navOffset() {
        return (nav ? nav.offsetHeight + stickyTop : 0) + 12;
    }

    // The page has fixed buttons (Home, Edit Font) near the top. If they
    // overlap the bar horizontally, stick the bar just below them instead.
    function updateStickyTop() {
        const navRect = nav.getBoundingClientRect();
        let top = 0;
        ['.home-button', '#fontSettingsBtn'].forEach(sel => {
            const node = document.querySelector(sel);
            if (!node || getComputedStyle(node).position !== 'fixed') return;
            const r = node.getBoundingClientRect();
            if (r.width && r.right > navRect.left && r.left < navRect.right) top = Math.max(top, r.bottom + 6);
        });
        stickyTop = Math.round(top);
        nav.style.top = stickyTop + 'px';
        nav.style.setProperty('--cv-nav-cover', stickyTop + 'px');
        updateStuck();
    }

    function updateStuck() {
        nav.classList.toggle('is-stuck', stickyTop > 0 && nav.getBoundingClientRect().top <= stickyTop + 0.5);
    }

    function expand(section) {
        section.classList.remove('cv-collapsed');
        const btn = section.querySelector('.cv-collapse-btn');
        if (btn) btn.setAttribute('aria-expanded', 'true');
        updateToggleAll();
    }

    function setCollapsed(section, collapsed) {
        section.classList.toggle('cv-collapsed', collapsed);
        const btn = section.querySelector('.cv-collapse-btn');
        if (btn) btn.setAttribute('aria-expanded', String(!collapsed));
    }

    function scrollToSection(section) {
        expand(section);
        const top = section.getBoundingClientRect().top + window.scrollY - navOffset();
        window.scrollTo({ top, behavior: 'smooth' });
    }

    function addCollapseButton(section) {
        if (section.querySelector('.cv-collapse-btn')) return;
        const header = section.firstElementChild;
        if (!header) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cv-collapse-btn';
        btn.setAttribute('aria-expanded', 'true');
        btn.setAttribute('aria-label', 'Collapse or expand section');
        btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5z" fill="currentColor"/></svg>';
        btn.addEventListener('click', e => {
            e.preventDefault();
            setCollapsed(section, !section.classList.contains('cv-collapsed'));
            updateToggleAll();
        });
        // Put the chevron right before the section title.
        const title = header.tagName === 'H2' ? header : (header.querySelector('h2') || header.querySelector('.custom-section-title-input'));
        if (title && title.tagName === 'H2') title.prepend(btn);
        else if (title) title.parentNode.insertBefore(btn, title);
        else header.prepend(btn);
    }

    function updateToggleAll() {
        if (!toggleAllBtn) return;
        const list = sections();
        const allCollapsed = list.length > 0 && list.every(s => s.classList.contains('cv-collapsed'));
        toggleAllBtn.textContent = allCollapsed ? 'Expand all' : 'Collapse all';
        toggleAllBtn.dataset.mode = allCollapsed ? 'expand' : 'collapse';
    }

    function rebuild() {
        rebuildQueued = false;
        const list = sections();
        list.forEach(addCollapseButton);
        gotoMenu.innerHTML = '';
        list.forEach(section => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'cv-goto-item';
            item.setAttribute('role', 'menuitem');
            item.dataset.target = section.id;
            item.textContent = sectionLabel(section);
            item.addEventListener('click', () => { closeMenu(); scrollToSection(section); });
            gotoMenu.appendChild(item);
        });
        updateToggleAll();
        updateActive();
    }

    function queueRebuild() {
        if (rebuildQueued) return;
        rebuildQueued = true;
        requestAnimationFrame(rebuild);
    }

    function updateActive() {
        const list = sections();
        if (!list.length) return;
        const line = navOffset() + 40;
        let current = list[0];
        list.forEach(s => { if (s.getBoundingClientRect().top <= line) current = s; });
        // At the very bottom of the page, the last section is the one in view.
        if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
            const visible = list.filter(s => s.getBoundingClientRect().top < window.innerHeight);
            if (visible.length) current = visible[visible.length - 1];
        }
        currentId = current.id;
        gotoLabel.textContent = sectionLabel(current);
        gotoMenu.querySelectorAll('.cv-goto-item').forEach(item => {
            const active = item.dataset.target === currentId;
            item.classList.toggle('active', active);
            if (active) item.setAttribute('aria-current', 'true'); else item.removeAttribute('aria-current');
        });
    }

    function openMenu() {
        gotoMenu.hidden = false;
        gotoBtn.setAttribute('aria-expanded', 'true');
        const active = gotoMenu.querySelector('.cv-goto-item.active') || gotoMenu.firstElementChild;
        if (active) active.focus();
    }

    function closeMenu() {
        if (gotoMenu.hidden) return;
        gotoMenu.hidden = true;
        gotoBtn.setAttribute('aria-expanded', 'false');
    }

    function onMenuKeys(e) {
        if (gotoMenu.hidden) return;
        const items = Array.from(gotoMenu.querySelectorAll('.cv-goto-item'));
        const i = items.indexOf(document.activeElement);
        if (e.key === 'Escape') { closeMenu(); gotoBtn.focus(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); (items[i + 1] || items[0]).focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); (items[i - 1] || items[items.length - 1]).focus(); }
    }

    function buildNav() {
        nav = document.createElement('nav');
        nav.className = 'cv-section-nav';
        nav.setAttribute('aria-label', 'Form sections');

        // "Go to" dropdown
        const gotoWrap = document.createElement('div');
        gotoWrap.className = 'cv-goto';
        gotoBtn = document.createElement('button');
        gotoBtn.type = 'button';
        gotoBtn.className = 'cv-goto-btn';
        gotoBtn.setAttribute('aria-haspopup', 'menu');
        gotoBtn.setAttribute('aria-expanded', 'false');
        gotoBtn.innerHTML = '<span class="cv-goto-prefix">Go to</span><span class="cv-goto-label"></span>' +
            '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5z" fill="currentColor"/></svg>';
        gotoLabel = gotoBtn.querySelector('.cv-goto-label');
        gotoMenu = document.createElement('div');
        gotoMenu.className = 'cv-goto-menu';
        gotoMenu.setAttribute('role', 'menu');
        gotoMenu.hidden = true;
        gotoBtn.addEventListener('click', () => (gotoMenu.hidden ? openMenu() : closeMenu()));
        document.addEventListener('click', e => { if (!gotoWrap.contains(e.target)) closeMenu(); });
        document.addEventListener('keydown', onMenuKeys);
        gotoWrap.appendChild(gotoBtn);
        gotoWrap.appendChild(gotoMenu);

        const spacer = document.createElement('div');
        spacer.className = 'cv-nav-spacer';
        nav.appendChild(gotoWrap);
        nav.appendChild(spacer);
        const actions = document.getElementById('form-toolbar-actions');
        if (actions) nav.appendChild(actions);
        form.parentNode.insertBefore(nav, form);
    }

    function buildFab() {
        if (typeof global.openSectionPicker !== 'function') return;
        const fab = document.createElement('button');
        fab.type = 'button';
        fab.className = 'cv-add-fab';
        fab.setAttribute('aria-label', 'Add section');
        fab.title = 'Add section';
        fab.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z" fill="currentColor"/></svg><span class="cv-add-fab-label">Add section</span>';
        fab.addEventListener('click', () => global.openSectionPicker());
        document.body.appendChild(fab);
    }

    function init() {
        form = document.getElementById(FORM_ID);
        if (!form) return;
        buildNav();
        buildFab();
        rebuild();

        // Rebuild when sections appear/disappear, get added, or are renamed.
        new MutationObserver(muts => {
            if (muts.some(m => m.type === 'childList'
                ? Array.from(m.addedNodes).concat(Array.from(m.removedNodes)).some(n => n.nodeType === 1 && (n.matches('.section') || n.querySelector && n.querySelector('.section')))
                : m.target.classList && m.target.classList.contains('section'))) {
                queueRebuild();
            }
        }).observe(form, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        form.addEventListener('input', e => {
            if (e.target.classList.contains('custom-section-title-input')) queueRebuild();
        });

        let ticking = false;
        window.addEventListener('scroll', () => {
            if (ticking) return;
            ticking = true;
            requestAnimationFrame(() => { ticking = false; updateStuck(); updateActive(); });
        }, { passive: true });
        window.addEventListener('resize', () => { updateStickyTop(); updateActive(); });
        updateStickyTop();
    }

    global.CVSectionNav = { init, expand, rebuild: queueRebuild, scrollToSection };
})(window);

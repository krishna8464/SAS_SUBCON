(function () {
  const token = localStorage.getItem('token');
  const currentPath = window.location.pathname;

  if (!token) {
    if (currentPath !== '/user/login-page') {
      window.location.replace('/user/login-page');
    }
    return;
  }

  if (currentPath === '/user/login-page') {
    window.location.replace('/user/dashboard-view');
    return;
  }

  async function synchronizeNavigation() {
    const header = document.querySelector('header');
    let nav = header ? header.querySelector('nav') : null;
    const headerAction = header && (
      header.querySelector('button[onclick*="handleLogout"]')
      || header.querySelector('button[onclick*="handleSystemLogout"]')
      || header.querySelector('button[id^="btn_print"]')
      || [...header.querySelectorAll('a[href]')].find(link => !link.classList.contains('sas-nav-logo-badge'))
      || header.querySelector('button')
    );
    const headerTools = nav && nav.parentElement
      ? nav.parentElement
      : headerAction && headerAction.parentElement
        ? headerAction.parentElement
        : header && (header.firstElementChild || header);

    if (headerTools) headerTools.classList.add('sas-header-controls');
    if (!nav) {
      nav = document.createElement('nav');
      nav.dataset.sasGenerated = 'true';
    }

    nav.classList.add('sas-page-nav');
    nav.id = nav.id || 'sasApplicationNavigation';
    nav.setAttribute('aria-label', 'Application pages');

    let sidebar = document.getElementById('sasApplicationSidebar');
    let backdrop = document.getElementById('sasSidebarBackdrop');
    if (!sidebar) {
      sidebar = document.createElement('aside');
      sidebar.id = 'sasApplicationSidebar';
      sidebar.className = 'sas-app-sidebar';
      sidebar.setAttribute('role', 'dialog');
      sidebar.setAttribute('aria-modal', 'true');
      sidebar.setAttribute('aria-labelledby', 'sasSidebarTitle');
      sidebar.setAttribute('aria-hidden', 'true');
      sidebar.inert = true;

      const sidebarHeader = document.createElement('div');
      sidebarHeader.className = 'sas-sidebar-header';
      const brand = document.createElement('div');
      brand.className = 'sas-sidebar-brand';
      const logo = document.createElement('img');
      logo.src = '/images/sas-subcon-logo.svg';
      logo.alt = '';
      const brandText = document.createElement('div');
      const brandName = document.createElement('strong');
      brandName.textContent = 'SAS_SUBCON';
      const sidebarTitle = document.createElement('span');
      sidebarTitle.id = 'sasSidebarTitle';
      sidebarTitle.textContent = 'Workspace navigation';
      brandText.append(brandName, sidebarTitle);
      brand.append(logo, brandText);

      const closeButton = document.createElement('button');
      closeButton.type = 'button';
      closeButton.className = 'sas-sidebar-close';
      closeButton.setAttribute('aria-label', 'Close navigation');
      closeButton.textContent = '×';
      sidebarHeader.append(brand, closeButton);
      sidebar.appendChild(sidebarHeader);

      backdrop = document.createElement('button');
      backdrop.id = 'sasSidebarBackdrop';
      backdrop.type = 'button';
      backdrop.className = 'sas-sidebar-backdrop';
      backdrop.setAttribute('aria-label', 'Close navigation');
      backdrop.hidden = true;
      document.body.append(backdrop, sidebar);

      const closeMenu = (restoreFocus) => {
        sidebar.classList.remove('is-open');
        sidebar.setAttribute('aria-hidden', 'true');
        sidebar.inert = true;
        backdrop.hidden = true;
        document.body.classList.remove('sas-sidebar-open');
        const toggle = document.querySelector('.sas-sidebar-toggle');
        if (toggle) {
          toggle.setAttribute('aria-expanded', 'false');
          toggle.setAttribute('aria-label', 'Open navigation');
          if (restoreFocus) toggle.focus();
        }
      };

      closeButton.addEventListener('click', () => closeMenu(true));
      backdrop.addEventListener('click', () => closeMenu(false));
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && sidebar.classList.contains('is-open')) {
          closeMenu(true);
        }
      });
      nav.addEventListener('click', (event) => {
        if (event.target.closest('a[href]')) closeMenu(false);
      });
    }

    if (nav.parentElement !== sidebar) sidebar.appendChild(nav);

    let menuButton = document.querySelector('.sas-sidebar-toggle');
    if (!menuButton) {
      menuButton = document.createElement('button');
      menuButton.type = 'button';
      menuButton.className = 'sas-sidebar-toggle';
      menuButton.setAttribute('aria-controls', sidebar.id);
      menuButton.setAttribute('aria-expanded', 'false');
      menuButton.setAttribute('aria-label', 'Open navigation');
      menuButton.innerHTML = '<span aria-hidden="true"><i></i><i></i><i></i></span>';

      if (header) {
        const logo = header.querySelector('.sas-nav-logo-badge');
        const content = logo && logo.parentElement
          ? logo.parentElement
          : header.firstElementChild || header;
        content.insertBefore(menuButton, logo || content.firstChild);
      } else {
        menuButton.classList.add('sas-sidebar-toggle-floating');
        document.body.appendChild(menuButton);
      }

      menuButton.addEventListener('click', () => {
        const isOpen = sidebar.classList.toggle('is-open');
        sidebar.setAttribute('aria-hidden', String(!isOpen));
        sidebar.inert = !isOpen;
        backdrop.hidden = !isOpen;
        document.body.classList.toggle('sas-sidebar-open', isOpen);
        menuButton.setAttribute('aria-expanded', String(isOpen));
        menuButton.setAttribute('aria-label', isOpen ? 'Close navigation' : 'Open navigation');
        if (isOpen) sidebar.querySelector('.sas-sidebar-close').focus();
      });
    }

    nav.querySelectorAll('a[href]').forEach(link => {
      const path = new URL(link.href, window.location.origin).pathname;
      if (path === currentPath) {
        link.setAttribute('aria-current', 'page');
        link.classList.add('is-current');
      }
    });

    try {
      const response = await fetch('/user/page-access', {
        headers: { 'Authorization': `Bearer ${token}` },
        credentials: 'same-origin'
      });
      if (response.status === 401) {
        localStorage.removeItem('token');
        localStorage.removeItem('role');
        window.location.replace('/user/login-page');
        return;
      }
      if (!response.ok) return;
      const data = await response.json();
      const pages = Array.isArray(data.pages) ? data.pages : [];
      const catalogByPath = new Map();
      (data.catalog || []).forEach(page => {
        const keys = catalogByPath.get(page.path) || [];
        keys.push(page.key);
        catalogByPath.set(page.path, keys);
      });
      if (nav) {
        nav.querySelectorAll('a[href]').forEach(link => {
          const path = new URL(link.href, window.location.origin).pathname;
          const isCurrentPage = path === currentPath;
          if (isCurrentPage) {
            link.setAttribute('aria-current', 'page');
            link.classList.add('is-current');
          } else {
            link.removeAttribute('aria-current');
            link.classList.remove('is-current');
          }
          const pageKeys = catalogByPath.get(path);
          if (pageKeys) {
            const permitted = pageKeys.some(key =>
            data.permissions && data.permissions[key] && data.permissions[key].includes('view')
            );
            link.hidden = !permitted;
            link.classList.toggle('hidden', !permitted);
          }
        });

        pages.filter(page => page.navigation !== false).forEach(page => {
          const existing = [...nav.querySelectorAll('a[href]')].some(link =>
            new URL(link.href, window.location.origin).pathname === page.path
          );
          if (existing) return;
          const link = document.createElement('a');
          link.href = page.path;
          link.textContent = page.label;
          link.className = 'rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700';
          if (page.path === currentPath) {
            link.setAttribute('aria-current', 'page');
            link.classList.add('is-current');
          }
          nav.appendChild(link);
        });
      }

      const dashboard = pages.find(page => page.key === 'dashboard');
      const dashboardAlreadyInNav = nav && [...nav.querySelectorAll('a[href]')].some(link =>
        new URL(link.href, window.location.origin).pathname === '/user/dashboard-view'
      );
      if (dashboard && currentPath !== '/user/dashboard-view' && header
          && !document.querySelector('[data-sas-dashboard-link]') && !dashboardAlreadyInNav) {
        const button = document.createElement('a');
        button.href = dashboard.path;
        button.setAttribute('data-sas-dashboard-link', 'true');
        button.className = 'sas-dashboard-link';
        button.setAttribute('aria-label', 'Go to dashboard');
        button.textContent = 'Dashboard';
        const destination = nav || header.querySelector('.flex.flex-wrap') || header;
        destination.appendChild(button);
      }
    } catch (error) {
      console.error('Unable to synchronize page navigation:', error.message);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', synchronizeNavigation);
  } else {
    synchronizeNavigation();
  }

  window.handleLogout = async function () {
    const authToken = localStorage.getItem('token');
    try {
      await fetch('/user/logout', {
        method: 'POST',
        headers: authToken ? { 'Authorization': `Bearer ${authToken}` } : {}
      });
    } catch (_) {}
    localStorage.clear();
    window.location.href = '/user/login-page';
  };
})();
